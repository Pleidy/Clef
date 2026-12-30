import { execFileSync, fork, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cli } from '@clef/cli'
import { LocalEngine } from '@clef/client-runtime/local'
import type { Command } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { createServer } from '@clef/mcp'
import { dataDirectory } from '@clef/product'
import { openStore } from '@clef/store'
import { beginTurn } from '@clef/workspace'
import { localSocketPath } from '@clef/wire'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it } from 'vitest'
import { exitNetwork, mockExit } from './trace.ts'

// Only this directory is on PATH. Respond after the real driver has written its prompt.
function fixture(dir: string, provider: string) {
  const tape = JSON.parse(readFileSync(fileURLToPath(import.meta.resolve('@clef/providers/fixtures/' + provider)), 'utf8'))
  writeFileSync(join(dir, provider), `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const { appendFileSync } = require('node:fs')
if (process.env.MallocSpaceEfficient || process.execArgv.length) throw Error('writer options leaked')
const reply = ${JSON.stringify(tape.reply)}
const send = value => console.log(JSON.stringify(value))
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ id: msg.id, result: {} })
  if (msg.request_id === 'initialize') send({ type: 'control_response', response: { subtype: 'success', request_id: 'initialize' } })
  if (msg.method === 'thread/start') reply.splice(0, 2).forEach(send)
  if (msg.method === 'turn/start' || msg.type === 'user') {
    if ((msg.params?.input ?? msg.message.content)[0].text !== '合成任务') process.exit(1)
    appendFileSync('pids', process.pid + ' ' + process.ppid + '\\n')
    reply.forEach(send)
  }
})
`, { mode: 0o700 })
}

it.each(['codex', 'claude'])('dispatches %s once and persists both the receipt and consumption across restart', async provider => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-cli-'))
  const cwd = dir.path
  const data = join(cwd, 'data')
  const path = localSocketPath(data)
  const registry = new ProcessRegistry('clefd-' + provider)
  symlinkSync(process.execPath, join(cwd, 'node'))
  fixture(cwd, provider)
  let entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
  if (provider === 'claude') {
    const { url } = await mockExit()
    mkdirSync(data)
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ providers: { claude: { network: exitNetwork } } }))
    // The supervisor forks this same entry for the writer.
    entry = join(cwd, 'engine.ts')
    writeFileSync(entry, `import https from 'node:https'
import http from 'node:http'
import { runService } from '${new URL('../src/lifecycle/service.ts', import.meta.url)}'
https.request = (_, options, cb) => http.request('${url}', { signal: options.signal }, cb)
const writer = process.argv[2] === '--writer'
if (writer) {
  const { deepStrictEqual } = await import('node:assert')
  deepStrictEqual(process.execArgv, ['--max-semi-space-size=2'])
  deepStrictEqual(process.env.MallocSpaceEfficient, '1')
}
await runService(process.env.CLEF_DATA_DIR, import.meta.filename)
if (writer && process.env.MallocSpaceEfficient) throw Error('writer environment leaked')`)
  }
  async function launch() {
    const child = spawn(process.execPath, [entry], {
      cwd, detached: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: { PATH: cwd, HOME: cwd, TMPDIR: cwd, CLEF_DATA_DIR: data },
    })
    registry.registerGroup(child.pid!)
    const exited = once(child, 'exit')
    const [line] = await Promise.race([once(child.stdout, 'data'),
      exited.then(() => { throw new Error('clefd exited before listening') })])
    expect(JSON.parse(String(line))).toEqual({ type: 'listening', path })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    return async () => {
      child.kill('SIGTERM')
      expect(await exited).toEqual([0, null])
      expect(existsSync(path)).toBe(false)
    }
  }

  const engine = new LocalEngine(path)
  const server = createServer(new LocalEngine(path, 'mcp'))
  const client = new Client({ name: 'clef', version: 'test' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const operationId = 'op'
  const request: Command = { type: 'command', operationId, body: {
    kind: 'dispatch', runId: 'run', taskId: operationId, projectId: cwd, execution: { routeId: provider }, prompt: '合成任务',
  } }
  const peek: Command = { type: 'command', operationId: 'peek', body: {
    kind: 'peek', target: { runId: 'run' }, consumerId: 'reader',
  } }
  let stop: (() => Promise<void>) | undefined
  try {
    stop = await launch()
    await server.connect(b)
    await client.connect(a)
    const start = JSON.parse(await cli(['start', '--provider', provider, '--run', 'run', '--cwd', cwd,
      '--operation-id', operationId, '--prompt', '合成任务', '--json'], engine))
    const first = await engine.request({ type: 'receipt.get', operationId })
    expect(start).toMatchObject({ state: 'started', attempt: expect.any(String) })
    expect(first.result).toMatchObject({ status: 'accepted', attemptId: start.attempt })
    const short = await cli(['wait', '--run', 'run', '--peek', '--consumer', 'reader'], engine, AbortSignal.timeout(9000))
    expect(short).toContain('summary=你好')
    expect(short).not.toContain('合成任务')
    const inbox = await engine.request(peek)
    expect(inbox.result).toMatchObject({ status: 'inbox', delivery: {
      seq: 1, summary: '你好', payload: { kind: 'completed', checks: 'notRun' },
    } })
    const response = await client.callTool({ name: 'agent_wait', arguments: { run_id: 'run', consumer: 'reader', json: true } })
    const [{ text }] = response.content as { text: string }[]
    const received = JSON.parse(text)
    expect(received).toMatchObject({ state: 'done', summary: '你好', next: { seq: 1 } })
    expect(short).toContain('result=' + received.result)
    const wait = await cli(['wait', '--run', 'run', '--consumer', 'reader', '--cursor', JSON.stringify(received.next),
      '--timeout', '0', '--json'], engine)
    expect(JSON.parse(wait)).not.toHaveProperty('result')
    expect(await engine.request(request)).toEqual(first)
    await expect(engine.request({ ...request, body: { ...request.body, prompt: '不同' } as Command['body'] }))
      .rejects.toThrow('conflict')
    await stop()
    stop = undefined
    stop = await launch()
    expect(await engine.request(request)).toEqual(first)
    expect((await engine.request({ ...peek, operationId: 'again' })).result).toMatchObject({ delivery: null })
    expect(await engine.request(peek)).toEqual(inbox)
    const take: Command = { type: 'command', operationId: 'take', body: {
      kind: 'take', target: { attemptId: start.attempt }, consumerId: 'other',
    } }
    const taken = await engine.request(take)
    expect(taken.result).toMatchObject({ delivery: { resultId: received.result } })
    expect(await engine.request(take)).toEqual(taken)
    expect((await engine.request({ ...take, operationId: 'next' })).result).toMatchObject({ delivery: null })
    expect(readdirSync(join(data, 'outputs')).filter(name => name.endsWith('.blocks'))).toHaveLength(1)
    const pids = readFileSync(join(cwd, 'pids'), 'utf8').trim().split(/\s+/).map(Number)
    expect(pids).toHaveLength(2)
    for (const pid of pids) registry.registerDetached(pid)
  } finally {
    await client.close()
    await server.close()
    await stop?.()
    const report = registry.sample()
    console.log(JSON.stringify(report))
    expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
  }
}, 15000)

it.each([false, true])('only retries Git ref deletion in the default writer directory (default=%s)', async useDefault => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'cf-writer-'))
  const data = useDefault ? dataDirectory(dir.path) : join(dir.path, 'copy')
  const cwd = join(dir.path, 'repo')
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q'], { cwd })
  const base = await beginTurn(cwd, 'deleted')
  const store = await openStore(data)
  await store.commit({ operationId: 'retry', target: 'cleanup', content: null, events: [],
    projections: [{ key: 'cleanup/delete-retry', state: { sessions: [], turns: [], attempts: [], commands: [],
      attachments: [], trees: [], scratch: [], git: { [cwd]: ['deleted'] } } }] }, 'control')
  await store.close()
  const child = fork(new URL('../src/index.ts', import.meta.url), ['--writer'], {
    cwd: dir.path, execArgv: [], env: { HOME: dir.path, CLEF_DATA_DIR: data, TMPDIR: tmpdir(), PATH: '/usr/bin:/bin' },
  })
  child.once('message', () => child.send('activate'))
  child.on('message', value => { if (value === 'active') child.send('close') })
  expect(await once(child, 'exit')).toEqual([0, null])
  expect(execFileSync('git', ['for-each-ref', '--format=%(objectname)', 'refs/clef'], { cwd, encoding: 'utf8' }).trim())
    .toBe(useDefault ? '' : base)
  const reopened = await openStore(data)
  try { expect(await reopened.cleanup()).toEqual([]) } finally { await reopened.close() }
}, 15000)
