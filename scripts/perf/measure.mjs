import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { loadavg } from 'node:os'

export const now = () => Number(process.hrtime.bigint()) / 1e6
export const read = (file, ...args) => execFileSync(file, args, { encoding: 'utf8' }).trim()
export const difference = (after, before) => Object.fromEntries(
  Object.keys(before).map(key => [key, after[key] - before[key]]))

export function system() {
  return {
    load: loadavg(), vmStat: read('/usr/bin/vm_stat'),
    pressure: Number(read('/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level')),
    power: read('/usr/bin/pmset', '-g', 'batt').split('\n')[0],
  }
}

// Apple's JavaScript bridge reads Darwin's rusage_info_v2 (sys/resource.h).
// The first 16 bytes are the executable UUID. No native build or elevated privileges.
const counters = `
function run(pids) {
  ObjC.import('Foundation')
  ObjC.bindFunction('mach_timebase_info', ['int', ['void *']])
  ObjC.bindFunction('proc_pid_rusage', ['int', ['int', 'int', 'void *']])
  const scale = $.NSMutableData.dataWithLength(8)
  const data = $.NSMutableData.dataWithLength(160)
  $.mach_timebase_info(scale.mutableBytes)
  return JSON.stringify([ObjC.unwrap(scale.base64EncodedStringWithOptions(0)), pids.map(pid => {
    if ($.proc_pid_rusage(Number(pid), 2, data.mutableBytes)) throw Error('proc_pid_rusage ' + pid)
    return ObjC.unwrap(data.base64EncodedStringWithOptions(0))
  })])
}`

function usage(bin, pids) {
  const [scale, rows] = JSON.parse(execFileSync('/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', counters, ...pids.map(String)], { env: { HOME: bin, TMPDIR: bin } }))
  const timebase = Buffer.from(scale, 'base64')
  const tickMs = timebase.readUInt32LE(0) / timebase.readUInt32LE(4) / 1e6
  return rows.map((row, i) => {
    const bytes = Buffer.from(row, 'base64')
    const field = offset => Number(bytes.readBigUInt64LE(offset))
    return {
      pid: pids[i], cpuMs: (field(16) + field(24)) * tickMs, idleWakeups: field(32),
      interruptWakeups: field(40), rssBytes: field(64), footprintBytes: field(72), diskWriteBytes: field(152),
    }
  })
}

export async function idle(bin, pids, seconds, launch) {
  const totals = () => usage(bin, pids).reduce((sum, row) => {
    for (const [key, value] of Object.entries(row)) if (key !== 'pid') sum[key] = (sum[key] ?? 0) + value
    return sum
  }, {})
  const start = totals()
  const t = now()
  // The first nettop sample is cumulative. Subsequent samples are deltas.
  const monitor = launch('/usr/bin/nettop', ['-P', '-n', '-x', '-d', '-s', '1',
    '-L', String(seconds + 1), ...pids.flatMap(pid => ['-p', String(pid)]), '-J', 'bytes_in,bytes_out'])
  let sample = -1, inbound = 0, outbound = 0
  for await (const line of monitor.lines) {
    const [name, rx, tx] = line.split(',')
    if (rx === 'bytes_in' && tx === 'bytes_out') sample++
    if (sample > 0 && pids.some(pid => name.endsWith('.' + pid))) {
      inbound += Number(rx)
      outbound += Number(tx)
    }
  }
  assert.equal((await monitor.exited).code, 0)
  assert.equal(sample, seconds)
  const end = totals()
  const { cpuMs, interruptWakeups, idleWakeups, diskWriteBytes } = difference(end, start)
  return {
    elapsedMs: now() - t, pids, start, end, cpuMs, interruptWakeups, idleWakeups,
    diskWriteBytes, inbound, outbound, networkBytes: inbound + outbound,
  }
}

export function memory(bin, processes) {
  const roles = { main: 0, renderer: 0, GPU: 0, helper: 0, clefd: 0, host: 0, MCP: 0, CLI: 0 }
  const rss = { ...roles }, footprint = { ...roles }
  const rows = usage(bin, processes.map(p => p.pid))
  for (const [i, row] of rows.entries()) {
    row.role = processes[i].role
    rss[row.role] += row.rssBytes
    footprint[row.role] += row.footprintBytes
  }
  for (const values of [rss, footprint]) {
    values.desktop = values.main + values.renderer + values.GPU + values.helper
    values.total = values.desktop + values.clefd + values.host + values.MCP + values.CLI
  }
  return { rows, rss, footprint }
}

export function memorySeries(samples) {
  const deltas = samples.slice(1).map((sample, i) => ({
    sessions: i + 1, rss: difference(sample.rss, samples[i].rss),
    footprint: difference(sample.footprint, samples[i].footprint),
  }))
  const average = key => Object.fromEntries(Object.entries(difference(samples.at(-1)[key], samples[0][key]))
    .map(([role, value]) => [role, value / deltas.length]))
  return { samples, deltas, perSession: { rss: average('rss'), footprint: average('footprint') } }
}

export function distribution(values) {
  assert.ok(values.length > 0 && values.every(Number.isFinite), 'Missing timing samples')
  const sorted = values.toSorted((a, b) => a - b)
  const q = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { n: sorted.length, p50: q(0.5), ...(sorted.length >= 20 && { p95: q(0.95) }) }
}

export function latency(frames, points, { offset, rttMs }) {
  const samples = frames.map(({ seq, ipc, received, commit, nextFrame }) => {
    const { host, engine } = points[seq]
    return { seq, host, engine, ipc, received: received + offset, commit: commit + offset, nextFrame: nextFrame + offset }
  })
  const span = (from, to) => distribution(samples.map(sample => sample[to] - sample[from]))
  return {
    rttMs, samples, hostEngine: span('host', 'engine'), engineIpc: span('engine', 'ipc'),
    ipcReceive: span('ipc', 'received'), receiveCommit: span('received', 'commit'),
    commitFrame: span('commit', 'nextFrame'), total: span('host', 'nextFrame'),
  }
}

export async function loadTest(duration, cwd, desktop, snapshot) {
  const snapshotAll = async () => {
    const { heapBytes, nodes, listeners } = await desktop('snapshot')
    const files = readdirSync(cwd, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length
    const { rows, footprint } = await snapshot()
    assert.equal(rows.filter(p => p.role === 'CLI').length, 20)
    return { heapBytes, nodes, listeners, files, processes: rows.length, footprintBytes: footprint.total }
  }
  const before = await snapshotAll()
  const { intervals, input, longTasks } = await desktop('run', duration)
  const after = await snapshotAll()
  const elapsedMs = intervals.reduce((a, b) => a + b, 0)
  const dropped = intervals.reduce((sum, ms) => sum + Math.max(0, Math.round(ms * 60 / 1000) - 1), 0)
  return {
    before, after, growth: difference(after, before), elapsedMs, fps: intervals.length * 1000 / elapsedMs,
    frameMs: distribution(intervals), inputMs: distribution(input), longTasks,
    droppedRate: dropped / (intervals.length + dropped),
  }
}

// N3 supplies marks for valid-cache switches only, in one renderer clock domain.
export function sessionSwitch(marks) {
  const hits = marks.filter(m => m.validCache)
  if (!hits.length) return { status: '待接入桌面会话页', firstPaintMs: null, caughtUpMs: null, blockingReads: null }
  return {
    firstPaintMs: distribution(hits.map(m => m.painted - m.click)),
    caughtUpMs: distribution(hits.map(m => m.caughtUp - m.click)),
    blockingReads: hits.reduce((sum, m) => sum + m.blockingReads, 0),
  }
}
