import { readFile, writeFile } from 'node:fs/promises'
import { homedir, release } from 'node:os'
import { join } from 'node:path'
import { Driver, PROTOCOL_VERSION } from '@clef/contracts'
import { readConfig } from '@clef/provider-admin'
import { route, settings } from '../provider-env/settings.ts'
import type { Declaration } from '../provider-admin/cli.ts'
import { save } from '@clef/export'
import type { Event, State } from '@clef/orchestrator'
import type { Store } from '@clef/store'

const product = new URL(import.meta.url.endsWith('.ts') ? '../../../../package.json' : './package.json', import.meta.url)

// The rest of a stderr line or failed command summary can include a prompt or credentials.
function reason(text: string) {
  const signals = [
    ...text.match(/--version|--help|登录 Shell|启动错误|超时|未返回版本号|未返回 PATH|非零退出|该版本不支持 ACP|未返回会话 ID|认证失败/g) ?? [],
    ...text.match(/执行端启动后 60 秒内未完成握手|执行端已退出|退出码 -?\d+|收到信号|bad interpreter|请先在终端运行 agy 完成登录|agy 未指定有效模型，无法启动执行器|agy 网关请求失败（HTTP \d{3}）/g) ?? [],
    ...text.match(/\b(?:ENOENT|EACCES|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|missingKey|provider-unavailable|provider-exited|incomplete-provider-output|invalid_request_error|review)\b/g) ?? [],
  ]
  const http = text.match(/(?:^|HTTP )([45]\d\d)\b/)
  if (http && !signals.length) signals.push('HTTP ' + http[1])
  return signals.length ? [...new Set(signals)].join(' · ') : '执行端返回错误（原文已隐藏）'
}

export async function diagnostics(path: string, directory: string, state: State, store: Store) {
  const config = settings(directory)
  const home = homedir()
  const privateValues = new Set(Object.values(process.env))
  JSON.stringify(config, (field, value) => {
    if (typeof value === 'string' && /key|token|password|secret/i.test(field)) privateValues.add(value)
    return value
  })
  function clean(value: string) {
    const label = value.replaceAll(home, '~')
    return privateValues.has(label) || /:\/\/|^sk-|bearer\s|(?:token|key)=/i.test(label) ? '[已隐藏]' : label
  }
  const providers = await Promise.all(Driver.options.map(async driver => {
    const caps: Partial<Declaration> = await readConfig(join(directory, 'providers', driver, 'capabilities.json'))
    const { inspection: info, versionSource, modified, ownership, fileChanges, acp, models } = caps
    const status = !info ? '未检测' : !info.installed ? '未安装' : !info.runnable ? '无法运行' :
      info.authorized ? '已登录' : (info.environmentConfigured || config.providerKeys?.[driver]) &&
        !(driver === 'gemini' && info.authorized === false) ? '已配置' :
      info.authorized === false || caps.authChecked ? '未配置' : '未检测'
    return {
      driver, version: info?.version ?? null, status, reason: info?.reason && reason(info.reason), updatedAt: info?.updatedAt,
      capabilities: { file: caps.file && clean(caps.file), modified, versionSource, source: info?.source,
        installed: info?.installed, runnable: info?.runnable, authorized: info?.authorized, environmentConfigured: info?.environmentConfigured,
        ownership, fileChanges, acp, models: models && { source: models.source, ids: models.ids.map(clean), updatedAt: models.updatedAt } },
    }
  }))
  const { version } = JSON.parse(await readFile(product, 'utf8'))
  const sessions = new Map(Object.keys(state.sessions).map((id, i) => [id, i + 1]))
  const turns = new Map(Object.keys(state.turns).map((id, i) => [id, i + 1]))
  const report = {
    renderer: await readConfig(join(directory, 'diagnostics', 'renderer.json')),
    version, protocol: PROTOCOL_VERSION, generatedAt: Date.now(), redacted: true,
    platform: process.platform, os: release(), arch: process.arch,
    node: process.versions.node, sqlite: process.versions.sqlite,
    uptimeSeconds: process.uptime(), memory: process.memoryUsage(),
    store: store.metrics(), runs: Object.keys(state.runs).length, queued: state.queue.length,
    sessions: Object.values(state.sessions).map(s => ({
      session: sessions.get(s.sessionId), parent: sessions.get(s.parentSessionId!), status: s.status, process: s.process,
    })),
    turns: Object.values(state.turns).map(t => ({
      session: sessions.get(t.sessionId), turn: turns.get(t.turnId), status: t.status, work: t.outcome?.work,
      checks: t.outcome?.checks, checkpoint: t.checkpoint, merge: t.merge, startedAt: t.startedAt, endedAt: t.endedAt,
    })),
    decisions: Object.values(state.decisions).map(d => ({
      turn: turns.get(d.turnId), kind: d.request.kind, status: d.status, requestedAt: d.requestedAt, deliveredAt: d.deliveredAt,
    })),
    effects: Object.values(state.effects).map(e => ({
      turn: turns.get(e.turnId), intent: e.intent.kind, status: e.status, recoveries: e.recoveries,
    })),
  }

  return save(path, true, async directory => {
    const routes = new Map<string, string>()
    const failures = new Map<Driver, { at: number; reason: string }>()
    const timeline: string[] = []
    let after = 0
    for (;;) {
      const rows = await store.events({ after, limit: 128 })
      for (const row of rows) {
        after = row.seq
        const event = row.payload as Event
        const { at } = event
        if (event.type === 'sessionChanged' && event.session.execution) {
          routes.set(event.session.sessionId, event.session.execution.routeId)
        }
        if (event.type === 'delivered' && event.delivery.kind === 'completion' && event.delivery.outcome.work === 'failed') {
          const id = routes.get(event.delivery.sessionId)
          const driver = id && route(config, id)?.driver
          if (driver) failures.set(driver, { at, reason: reason(event.delivery.outcome.summary) })
        }
        timeline.push(JSON.stringify({ seq: row.seq, at, type: row.type, session: sessions.get(row.sessionId) }))
      }
      if (rows.length < 128) break
    }
    const data = { ...report, providers: providers.map(p => ({ ...p, lastFailure: failures.get(p.driver) ?? null })) }
    await writeFile(join(directory, 'diagnostics.json'), JSON.stringify(data, null, 2) + '\n')
    await writeFile(join(directory, 'events.jsonl'), timeline.join('\n') + '\n')
  })
}
