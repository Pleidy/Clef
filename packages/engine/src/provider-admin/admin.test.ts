import { execFile } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { LocalEngine } from '@clef/client-runtime/local'
import { WireFrame, type AdminResult, type ProviderAdminCommand } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { connectUnix, versions } from '@clef/wire'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, expect, it, vi } from 'vitest'
import { launchAuth } from '@clef/provider-admin'
import { startEngine } from '../server.ts'

afterEach(() => vi.unstubAllEnvs())

it('declares the active Codex native credential for host launch', async () => {
  using home = mkdtempDisposableSync('/tmp/cf-native-env-')
  writeFileSync(join(home.path, 'config.toml'), 'model_provider = "test"\n[model_providers.test]\nenv_key = "CUSTOM_AUTH"\n')
  const auth = await launchAuth('codex', 'native_env', home.path, home.path, { CUSTOM_AUTH:'test-value', OTHER:'excluded' })
  expect(auth).toEqual({ secretEnvKey:'CUSTOM_AUTH', env:{ CODEX_HOME:home.path, CUSTOM_AUTH:'test-value' } })
})

async function desktop(path: string) {
  const hello = Promise.withResolvers<void>()
  const waiting = new Map<string, PromiseWithResolvers<AdminResult>>()
  const link = await connectUnix(path, {
    onMessage(raw) {
      const frame = WireFrame.parse(raw)
      if (frame.type === 'welcome') hello.resolve()
      if (frame.type === 'provider.admin.result') waiting.get(frame.requestId)!.resolve(frame.result)
    },
  })
  link.send({ type: 'hello', versions, client: 'desktop' })
  await hello.promise
  return async (command: ProviderAdminCommand) => {
    const requestId = randomUUID()
    const response = Promise.withResolvers<AdminResult>()
    waiting.set(requestId, response)
    link.send({ type: 'provider.admin', requestId, command })
    return response.promise
  }
}

function setup(root: string) {
  const directory = join(root, 'data')
  mkdirSync(directory)
  vi.stubEnv('HOME', root)
  vi.stubEnv('CODEX_HOME', join(root, '.codex'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  vi.stubEnv('SHELL', '/bin/sh')
  vi.stubEnv('PATH', [root, dirname(process.execPath), '/usr/bin', '/bin'].join(':'))
  return directory
}

function verify(registry: ProcessRegistry) {
  const result = registry.sample()
  console.log(JSON.stringify(result))
  expect(result).toMatchObject({ residualProcesses: 0, unknown: [] })
}

it('uses desktop Wire to inspect, disable and verify a saved service by route ID, and registers discoverable MCP tools', async () => {
  using home = mkdtempDisposableSync('/tmp/admin-wire-')
  const directory = setup(home.path)
  const registry = new ProcessRegistry('integration')
  const key = randomBytes(24).toString('hex')
  const paths: string[] = []
  await using service = createServer((req, res) => {
    paths.push(req.method + ' ' + req.url)
    res.statusCode = req.headers.authorization === 'Bearer ' + key ? 200 : 401
    res.end(JSON.stringify({ data: [{ id: 'fixture' }] }))
  })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const file = join(directory, 'settings.json')
  const mock = join(home.path, 'codex')
  writeFileSync(mock, '#!/bin/sh\necho "$$" >> "$HOME/pids"\ncase "$*" in\n--version) echo codex-2.0.1;;\n"login status") echo "Logged in using ChatGPT";;\n*) exit 1;;\nesac\n', { mode: 0o700 })
  writeFileSync(file, JSON.stringify({ providerPaths: { codex: mock }, customProviders: [{
    id: 'endpoint', driver: 'codex', baseUrl: 'http://127.0.0.1:' + (service.address() as AddressInfo).port + '/v1',
    protocol: 'openai-responses', network: { mode: 'direct' },
  }] }))
  const engine = await startEngine(directory, undefined, { reference: () => undefined,
    resolveSecret: async id => id === 'endpoint' ? key : '' })
  try {
    const request = await desktop(engine.desktopPath)
    expect(await request({ kind: 'list' })).toMatchObject({ kind: 'list', templates: expect.arrayContaining([expect.objectContaining({ id: 'deepseek' })]) })
    await request({ kind: 'configure', driver: 'codex', enabled: false, authMode: 'oauth' })
    const client = new LocalEngine(engine.desktopPath, 'desktop')
    const receipt = await client.request({ type: 'command', operationId: 'disabled',
      body: { kind: 'dispatch', taskId: 't', runId: 'r', execution: { routeId: 'codex' }, prompt: 'blocked' } })
    expect(receipt.result).toEqual({ status: 'rejected', reason: 'provider-disabled' })
    await request({ kind: 'configure', driver: 'codex', enabled: true })
    await request({ kind: 'network', routeId: 'codex', network: { mode: 'direct' } })
    expect(await request({ kind: 'inspect', driver: 'codex' })).toMatchObject({
      installed: true, authorized: true, version: '2.0.1', environmentConfigured: false, modelUsable: null,
    })
    for (const pid of readFileSync(join(home.path, 'pids'), 'utf8').trim().split('\n')) registry.registerDetached(Number(pid))
    expect(await request({ kind: 'credential', routeId: 'endpoint', enabled: true })).toEqual({ kind: 'ok' })
    const result = await request({ kind: 'check', routeId: 'endpoint', model: 'fixture' })
    expect(result).toMatchObject({ kind: 'catalog', authorized: true, modelListed: true, modelUsable: null })
    expect(paths).toEqual(['GET /v1/models'])
    expect((readFileSync(file, 'utf8') + JSON.stringify(result)).includes(key)).toBe(false)
    const action = { driver: 'claude', enabled: true } as const
    const preview = await request({ kind: 'preview', ...action })
    if (preview.kind !== 'preview') throw new Error(JSON.stringify(preview))
    const applied = await request({ kind: 'apply', ...action, revision: preview.revision })
    if (applied.kind !== 'applied') throw new Error(JSON.stringify(applied))
    const registration = JSON.parse(readFileSync(join(home.path, '.claude.json'), 'utf8')).mcpServers['clef']
    const transport = new StdioClientTransport({ ...registration, cwd: home.path, env: { HOME: home.path, ...registration.env } })
    const mcp = new Client({ name: 'integration', version: '1' })
    try {
      await mcp.connect(transport)
      registry.registerDetached(transport.pid!)
      const tools = await mcp.listTools()
      expect(tools.tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['agent_start', 'agent_wait', 'agent_reply']))
    } finally { await mcp.close() }
    const status = promisify(execFile)(process.execPath, [fileURLToPath(new URL('./status.ts', import.meta.url)), directory],
      { env: { HOME: home.path, CLEF_PARENT_ATTEMPT: 'a' } })
    registry.registerDetached(status.child.pid!)
    expect((await status).stdout).toContain('子会话 · 运行 0 · 待处理 0')
    expect(await request({ kind: 'undo', transactionId: applied.transactionId! })).toMatchObject({ kind: 'applied' })
  } finally {
    await engine.close()
    verify(registry)
  }
}, 20000)

it.each(['local', 'archive', 'borrowed'])('claims a %s native thread once through the host and replays usage after restart', async kind => {
  using home = mkdtempDisposableSync('/tmp/admin-history-')
  const directory = setup(home.path)
  const registry = new ProcessRegistry('native-takeover')
  const archive = kind === 'archive'
  const runId = kind === 'borrowed' ? 'clef-external/s1/' + randomUUID() : 'run'
  const root = join(home.path, archive ? 'archive/codex-home' : '.codex')
  const sessions = join(root, 'sessions')
  mkdirSync(sessions, { recursive: true })
  const source = join(sessions, 'rollout.jsonl')
  const native = { driver: 'codex', nativeId: archive ? 'prior' : 's1' } as const
  const line = JSON.stringify({ type: 'session_meta', payload: { id: native.nativeId, source: 'cli', cwd: home.path } })
  const rollout = line + '\n' + JSON.stringify({ type: 'response_item', payload: { role: 'user', content: 'prior context' } }) + '\n'
  writeFileSync(source, rollout)
  if (archive) {
    using db = new DatabaseSync(join(root, 'state_5.sqlite'))
    db.exec('CREATE TABLE threads (id, cwd, rollout_path, title, updated_at, source, archived)')
    db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?)').run('prior', home.path,
      join(home.path, '.clef/codex-home/sessions/rollout.jsonl'), 'archived', 123, 'cli', 0)
  }
  const tape = JSON.parse(readFileSync(new URL('../../../providers/test/fixtures/codex.json', import.meta.url), 'utf8'))
  const mock = join(home.path, 'codex')
  writeFileSync(mock, `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const { createInterface } = require('node:readline')
const tape = ${JSON.stringify(tape)}
const send = value => console.log(JSON.stringify(value))
writeFileSync('pids', process.pid + ' ' + process.ppid)
createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') tape.init.forEach(send)
  if (msg.method === 'thread/resume' || msg.method === 'thread/fork') {
    writeFileSync('target', JSON.stringify([msg.method, msg.params.threadId, msg.params.path, process.env.CODEX_HOME]))
    send({ id: msg.id, result: { thread: { id: 's1' } } })
  }
  if (msg.method === 'turn/start' && msg.params.threadId === 's1') tape.reply.slice(2).forEach(send)
})
`, { mode: 0o700 })
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ codexHistoryRoots: archive ? [root] : [],
    providerPaths: { codex: mock }, providers: { codex: { network: { mode: 'direct' } } } }))
  const engine = await startEngine(directory)
  try {
    const request = await desktop(engine.desktopPath)
    expect(await request({ kind: 'history', driver: 'codex' })).toMatchObject({
      sessions: [{ ...native, origin: 'tui', writer: null }],
    })
    expect(await request({ kind: 'detail', ...native })).toMatchObject({ messages: [{ role: 'user', text: 'prior context' }] })
    const action = { ...native, kind: 'takeover', runId, prompt: 'offline-fixture' } as const
    if (archive) expect(await request({ ...action, runId: 'clef-external/prior/' + randomUUID() }))
      .toEqual({ kind: 'error', code: 'archive-read-only' })
    const [first, second] = await Promise.all([request(action), request(action)])
    expect(first).toMatchObject({ kind: 'takeover', receipt: { result: { status: 'accepted' } } })
    expect(second).toEqual({ kind: 'error', code: 'native-busy' })
    await engine.drain()
    for (const pid of readFileSync(join(home.path, 'pids'), 'utf8').split(' ')) registry.registerDetached(Number(pid))
    expect(JSON.parse(readFileSync(join(home.path, 'target'), 'utf8'))).toEqual([
      archive ? 'thread/fork' : 'thread/resume', native.nativeId, archive ? source : null, join(home.path, '.codex')])
    expect(readFileSync(source, 'utf8')).toBe(rollout)
    if (kind === 'borrowed') {
      expect(await request({ kind: 'detail', ...native, limit: 0 })).toMatchObject({ session: { writer: null }, messages: [] })
    }
    expect(await request({ kind: 'usage', runId })).toMatchObject({ totals: { input: 8085, output: 3, cacheRead: 3584 } })
  } finally {
    await engine.close()
    verify(registry)
  }
  const restored = await startEngine(directory)
  try {
    const request = await desktop(restored.desktopPath)
    expect(await request({ kind: 'usage', runId })).toMatchObject({
      turns: [{ routeId: 'codex', source: 'codex.tokenUsage', input: 8085, output: 3, cacheWrite: null }],
    })
  } finally { await restored.close() }
}, 20000)
