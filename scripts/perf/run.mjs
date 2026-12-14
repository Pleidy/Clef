import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { LocalEngine } from '../../packages/client-runtime/src/local.ts'
import { ProcessRegistry } from '../../packages/host/src/ownership.ts'
import { idle, latency, loadTest, memory, memorySeries, now, read, sessionSwitch, system } from './measure.mjs'
import { line } from './replay.mjs'
import { report } from './report.mjs'

const here = import.meta.dirname
const root = resolve(here, '../..')
const node = process.execPath
const smoke = process.argv[2] === '--smoke'
assert.ok(smoke || process.argv[2] === '--baseline', 'Use --smoke or --baseline')
assert.equal(process.versions.node, '24.23.0')
const seconds = smoke ? 2 : 300
const duration = smoke ? 3000 : 30 * 60_000
const traceCount = smoke ? 30 : 600
const registry = new ProcessRegistry('next-perf')
const desktopDir = join(root, 'apps/desktop')
const engineDir = join(root, 'packages/engine')
const electron = createRequire(join(desktopDir, 'package.json'))('electron')

function environment(cwd) {
  return { HOME: cwd, TMPDIR: cwd, PATH: cwd, CLEF_DATA_DIR: join(cwd, 'data') }
}

function launch(cwd, file, args, env = environment(cwd)) {
  const child = spawn(file, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }))
  registry.registerGroup(child.pid)
  const lines = createInterface({ input: child.stdout })
  let next
  return { child, lines, exited, next: ms => (next ??= reader(lines, args[0]))(ms) }
}

function reader(lines, label) {
  const iterator = lines[Symbol.asyncIterator]()
  return async (limit = 30_000) => {
    const { done, value } = await within(iterator.next(), label, limit)
    if (done) throw new Error(`${label} ended before its next event`)
    return value
  }
}

async function within(promise, label, ms = 30_000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function build(bin) {
  const env = { ...environment(bin), PATH: dirname(node) + ':/usr/bin:/bin' }
  for (const [cwd, file, args] of [
    [engineDir, node, ['build.ts']],
    [desktopDir, node, ['node_modules/electron-vite/bin/electron-vite.js', 'build']],
  ]) {
    const job = launch(cwd, file, args, env)
    job.lines.on('line', line => console.log(line))
    assert.equal((await job.exited).code, 0, 'Build failed')
  }
  cpSync(join(desktopDir, 'out'), join(bin, 'out'), { recursive: true })
  cpSync(join(engineDir, 'dist'), join(bin, 'dist'), { recursive: true })
  cpSync(join(bin, 'dist/package.json'), join(bin, 'package.json'))
  for (const file of ['desktop.mjs', 'preload.cjs', 'trace.mjs']) cpSync(join(here, file), join(bin, file))
  // Only the measured hot-service run needs a host observer entry alongside the engine.
  for (const file of ['index.js', 'worker.js']) cpSync(join(bin, 'dist', file), join(bin, file))
  cpSync(join(here, 'host.mjs'), join(bin, 'clef-host.js'))
  // The coordinator forks the same bundle for its writer. Instrument only the staged files.
  for (const entry of ['index.js', 'dist/index.js']) {
    const file = join(bin, entry)
    const trace = entry === 'index.js' ? "import './trace.mjs'\n" : ''
    const pid = "if (process.argv[2] === '--writer') (await import('node:fs')).writeFileSync('writer.pid', String(process.pid))\n"
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^#!.*\n/, line => line + trace + pid))
  }
}

async function connectMcp(cwd) {
  const mcp = launch(cwd, node, [join(root, 'packages/mcp/src/main.ts')])
  const send = (method, params, id) => mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'perf', version: '1' } }, 1)
  assert.equal(JSON.parse(await mcp.next()).result.serverInfo.name, 'clef')
  send('notifications/initialized', {})
  send('tools/call', { name: 'agent_view', arguments: { run_id: 'perf' } }, 2)
  assert.ok(JSON.parse(await mcp.next()).result.content[0].text.includes('items='))
  return mcp
}

async function scenario(bin, hot) {
  using directory = mkdtempDisposableSync('/tmp/cnp-')
  const cwd = directory.path
  symlinkSync(node, join(cwd, 'node'))
  symlinkSync(join(here, 'replay.mjs'), join(cwd, 'replay.mjs'))
  writeFileSync(join(cwd, 'codex'), '#!/bin/sh\nexec node "$HOME/replay.mjs"\n', { mode: 0o700 })
  const server = createServer()
  server.listen(join(cwd, 'replay.sock'))
  await once(server, 'listening')
  const active = new Map()
  const result = { system: system() }
  let app, mcp, host
  let started = now()
  const engine = launch(cwd, node, [join(bin, hot ? 'index.js' : 'dist/index.js')])
  const monitor = (file, args) => launch(cwd, file, args)
  try {
    const ready = JSON.parse(await engine.next())
    assert.equal(ready.type, 'listening')
    const local = new LocalEngine(ready.path)
    result.engineMs = now() - started
    const writer = Number(readFileSync(join(cwd, 'writer.pid'), 'utf8'))
    registry.registerDetached(writer)
    const service = [engine.child.pid, writer]
    if (hot) {
      console.log('clefd · no window')
      result.noWindow = await idle(bin, service, seconds, monitor)
      started = now()
    }
    const appStart = now()
    app = launch(cwd, electron, [join(bin, 'desktop.mjs')], { ...environment(cwd), PATH: '/usr/bin:/bin' })
    const receive = async (ms) => {
      for (;;) {
        const line = await app.next(ms)
        if (line.startsWith('perf ')) return JSON.parse(line.slice(5))
      }
    }
    const send = (op, value) => app.child.stdin.write(JSON.stringify({ op, value }) + '\n')
    const desktop = (op, value) => {
      send(op, value)
      return receive(op === 'run' ? duration + 30_000 : 30_000)
    }
    const { marks, rttMs, processes } = await receive()
    for (const { pid } of processes) if (pid !== app.child.pid) registry.registerDetached(pid)
    const times = Object.fromEntries(Object.entries(marks).map(([key, ms]) => [key, ms - started]))
    result.startup = { ...times, rttMs, appLaunch: appStart - started,
      localInteractive: Math.max(times.settings, times.shown) }
    if (hot) {
      console.log('clefd · unpaired')
      result.unpaired = await idle(bin, service, seconds, monitor)
    }

    mcp = await connectMcp(cwd)
    const snapshot = async () => memory(bin, [
      ...await desktop('processes'), ...service.map(pid => ({ pid, role: 'clefd' })), { pid: mcp.child.pid, role: 'MCP' },
      ...(host ? [{ pid: host, role: 'host' }] : []),
      ...Array.from(active.values(), cli => ({ pid: cli.pid, role: 'CLI' })),
    ])

    async function dispatch(id, command) {
      const connected = once(server, 'connection')
      const reply = await local.call('agent_start', { operationId: id, run_id: id,
        prompt: id, cwd, read_only: true }, AbortSignal.timeout(30_000))
      assert.equal(reply.state, 'started')
      const [socket] = await within(connected, 'replay CLI')
      const next = reader(createInterface({ input: socket }), id)
      const registration = JSON.parse(await next())
      assert.equal(registration.id, id)
      registry.registerGroup(registration.pid)
      if (host !== registration.host) registry.registerDetached(registration.host)
      host = registration.host
      const closed = once(socket, 'close')
      active.set(id, { ...registration, socket })
      socket.write(command + '\n')
      if (command === 'complete') {
        await delivery(id, 'done')
        await within(closed, 'CLI exit')
        active.delete(id)
      } else {
        assert.equal(await next(), 'streaming')
      }
    }

    async function delivery(id, kind) {
      for await (const frame of local.subscribe({ run_id: id, consumer: 'perf' }, AbortSignal.timeout(30_000))) {
        assert.equal(frame.delivery.kind, kind)
        return
      }
      throw new Error('Missing delivery')
    }

    console.log(hot ? '20 open sessions' : '20 generating sessions')
    const samples = [await snapshot()]
    for (let i = 1; i <= 20; i++) {
      await dispatch('s' + i, hot ? 'complete' : 'stream 0')
      samples.push(await snapshot())
    }
    result.memory = memorySeries(samples)
    if (hot) {
      console.log('output timeline')
      engine.child.stdin.end('trace\n')
      assert.equal(JSON.parse(await engine.next()).type, 'tracing')
      const calibration = await desktop('trace', traceCount)
      await dispatch('trace', 'stream ' + traceCount)
      const points = Array.from({ length: traceCount }, () => ({}))
      for (let i = 0; i < traceCount * 2; i++) {
        const event = JSON.parse(await engine.next())
        Object.assign(points[event.seq], event)
        if (event.engine) send('output', event)
      }
      const { frames } = await receive()
      assert.equal(frames.length, traceCount)
      result.output = latency(frames, points, calibration)
    } else {
      console.log('100,000 foreground lines + 19 active background sessions')
      active.get('s1').socket.write('history\n')
      await delivery('s1', 'question')
      const history = Array.from({ length: 100_000 }, (_, i) => line(i)).join('')
      assert.equal((await desktop('history', history)).lines, 100_000)
      result.load = await loadTest(duration, cwd, desktop, snapshot)
    }
    result.endSystem = system()
    registry.sample()
    return result
  } finally {
    server.close()
    if (mcp) mcp.child.stdin.end()
    if (app) app.child.stdin.end('{"op":"quit"}\n')
    engine.child.stdin.end()
    if (engine.child.exitCode === null) engine.child.kill('SIGTERM')
    const children = [mcp, app, engine].filter(Boolean)
    const statuses = await within(Promise.all(children.map(item => item.exited)), 'process shutdown')
    for (const status of statuses) assert.equal(status.code, 0, JSON.stringify(status))
  }
}

async function main() {
  using staging = mkdtempDisposableSync('/tmp/cnp-bin-')
  const recording = createHash('sha256')
    .update(readFileSync(join(root, 'packages/providers/test/fixtures/codex.json')))
    .update(readFileSync(join(root, 'packages/providers/test/fixtures/codex.synthetic.json')))
    .update(readFileSync(join(here, 'replay.mjs'))).digest('hex')
  const metadata = {
    mode: smoke ? 'smoke' : 'baseline', created: new Date().toISOString(), commit: read('git', 'rev-parse', 'HEAD'),
    machine: cpus()[0].model, macOS: read('/usr/bin/sw_vers', '-productVersion'),
    node: process.versions.node, electron: createRequire(join(desktopDir, 'package.json'))('electron/package.json').version,
    workload: { recording, seconds, duration, traceCount, foregroundLines: 100_000, lineBytes: Buffer.byteLength(line(0)),
      backgroundSessions: 19, updatesPerSecond: 60, visibleRows: 40 },
  }
  const samples = []
  await build(staging.path)
  for (let i = 0; i < (smoke ? 1 : 3); i++) {
    console.log(`sample ${i + 1} · ${metadata.mode}`)
    const hot = await scenario(staging.path, true)
    const cold = await scenario(staging.path, false)
    samples.push({ hot, cold, paired: null, switch: sessionSwitch([]) })
  }
  return { metadata, samples }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    console.log(await registry.cleanup())
    process.exit(1)
  })
}
let result
try {
  result = await main()
} finally {
  const ownership = await registry.cleanup()
  console.log(JSON.stringify(ownership))
  assert.equal(ownership.residualProcesses, 0)
  assert.deepEqual(ownership.unknown, [])
  if (result) result.ownership = ownership
}
report(result, join(here, 'results'))
