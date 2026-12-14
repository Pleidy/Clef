import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { distribution } from './measure.mjs'

function metrics({ hot, cold }) {
  const values = {}
  for (const [label, run] of [['已运行', hot], ['未启动', cold]]) {
    for (const key of ['preload', 'content', 'settings', 'fcp', 'shown', 'clickable', 'localInteractive']) {
      values[`启动 · ${label} · ${key} (ms)`] = run.startup[key]
    }
  }
  for (const [label, idle] of [['无窗口', hot.noWindow], ['未配对', hot.unpaired]]) {
    values[`空闲 · ${label} · RSS (MB)`] = idle.end.rssBytes / 1e6
    values[`空闲 · ${label} · footprint (MB)`] = idle.end.footprintBytes / 1e6
    for (const key of ['cpuMs', 'interruptWakeups', 'idleWakeups', 'diskWriteBytes', 'networkBytes']) {
      values[`空闲 · ${label} · ${key}`] = idle[key]
    }
  }
  for (const [label, memory] of [['打开', hot.memory], ['生成', cold.memory]]) {
    const last = memory.samples.at(-1)
    for (const [role, bytes] of Object.entries(last.footprint)) {
      values[`20 个${label} · ${role} (MB)`] = bytes / 1e6
      values[`每个${label} · ${role} (MB)`] = memory.perSession.footprint[role] / 1e6
    }
  }
  for (const key of ['hostEngine', 'engineIpc', 'ipcReceive', 'receiveCommit', 'commitFrame', 'total']) {
    values[`回放 · ${key} p95 (ms)`] = hot.output[key].p95
  }
  const { fps, frameMs, droppedRate, inputMs, longTasks, growth } = cold.load
  values['回放 · fps'] = fps
  values['回放 · 帧间隔 p50 (ms)'] = frameMs.p50
  values['回放 · 帧间隔 p95 (ms)'] = frameMs.p95
  values['回放 · 掉帧 (%)'] = droppedRate * 100
  values['回放 · 长任务数'] = longTasks
  values['回放 · 输入 p50 (ms)'] = inputMs.p50
  if (inputMs.p95 !== undefined) values['回放 · 输入 p95 (ms)'] = inputMs.p95
  for (const [name, value] of Object.entries(growth)) values['回放增长 · ' + name] = value
  return values
}

function calibrate(samples) {
  const runs = samples.map(metrics)
  return Object.fromEntries(Object.keys(runs[0]).map(key => {
    const values = runs.map(run => run[key])
    const range = runs.length > 1 ? Math.max(...values) - Math.min(...values) : null
    return [key, { ...distribution(values), range }]
  }))
}

const fmt = value => value == null ? '—' : Number(value.toFixed(3))
export function report(result, dir) {
  mkdirSync(dir, { recursive: true })
  const { metadata, samples, ownership } = result
  const smoke = metadata.mode === 'smoke'
  const title = smoke ? '非安静机器，不作基线' : '正式基线'
  const powers = [...new Set(samples.flatMap(({ hot, cold }) =>
    [hot.system.power, hot.endSystem.power, cold.system.power, cold.endSystem.power]))]
  const { machine, macOS, node, electron, workload } = metadata
  const conditions = JSON.stringify({ machine, macOS, node, workload, powers })
  const history = []
  if (!smoke && powers.length === 1) {
    for (const file of readdirSync(dir).filter(name => /^baseline-.*\.json$/.test(name)).sort()) {
      const prior = JSON.parse(readFileSync(join(dir, file), 'utf8'))
      if (prior.conditions === conditions) history.push({ file, summary: prior.summary })
    }
  }
  const previous = history.at(-1)
  const first = history[0]
  const summary = calibrate(samples)
  const table = []
  for (const [key, entry] of Object.entries(summary)) {
    const prior = previous?.summary[key]
    const origin = first?.summary[key]
    if (prior) {
      entry.noise = Math.max(entry.range, prior.range)
      entry.delta = entry.p50 - prior.p50
      entry.cumulative = entry.p50 - origin.p50
      entry.regression = (key.endsWith('fps') ? -entry.delta : entry.delta) > entry.noise
    }
    table.push(`| ${key} | ${fmt(entry.p50)} | ${fmt(entry.range)} | ${fmt(prior?.p50)} | ${fmt(entry.noise)} | ${entry.regression ? '🔴 ' : ''}${fmt(entry.delta)} | ${fmt(entry.cumulative)} |`)
  }
  const prefix = join(dir, metadata.mode + '-' + metadata.created.replaceAll(':', '-'))
  const lines = [
    '# Clef 性能测量 · ' + title, '',
    `${metadata.created} · ${metadata.commit} · ${machine} · macOS ${macOS} · Node ${node} · Electron ${electron}`,
    '', `电源 ${powers.join(' → ')}。独立样本 ${samples.length} 组，每组静置 ${workload.seconds} 秒 × 2，长会话回放 ${workload.duration / 1000} 秒。`,
    `峰值进程 ${ownership.peakProcesses}，峰值负载 ${ownership.peakLoad.toFixed(2)}，残留 ${ownership.residualProcesses}。`, '',
    '启动测实际设置页。打开和生成测本机引擎会话，桌面只显示计数。输出经测试 IPC 和临时窗格绘制，帧率及延迟仅代表回放。已配对空闲与缓存切换待接入。', '',
    previous ? `对比 ${previous.file}，累计从 ${first.file} 起算。🔴 表示退化超过两轮组内极差的较大值，需另核对用户影响。` :
      smoke ? '短跑仅验证采集链路，未参与基线校准或比较。' : '无同条件历史或电源发生变化，本轮只校准波动。', '',
    '| 指标 | 本次中位数 | 本次极差 | 上次中位数 | 噪声 | 增量 | 累计 |',
    '|---|---:|---:|---:|---:|---:|---:|', ...table, '',
  ]
  writeFileSync(prefix + '.json', JSON.stringify({
    title, ...result, conditions, previous: previous?.file, first: first?.file, summary,
  }, null, 2) + '\n')
  writeFileSync(prefix + '.md', lines.join('\n'))
  console.log(title, prefix + '.json', prefix + '.md')
}
