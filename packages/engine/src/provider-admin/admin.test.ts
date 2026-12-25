import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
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
import { initialState, transition } from '@clef/orchestrator'
import classic from '../../../providers/test/fixtures/gemini-0.20.0.json' with { type: 'json' }
import current from '../../../providers/test/fixtures/gemini-0.74.0.json' with { type: 'json' }
import { exitNetwork, mockExit } from '../../test/trace.ts'
import { effects } from '../effects.ts'
import { externalReader } from '../extensions/phone/external.ts'
import { providerAdmin } from './index.ts'
import { credentialRef, launchAuth } from '@clef/provider-admin'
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
    mkdirSync(join(home.path, '.local'), { recursive: true })
    const claude = join(home.path, '.local', 'claude')
    writeFileSync(claude, `#!/bin/sh
echo called >> "$HOME/started"
[ -z "\${CLAUDE_CONFIG_DIR+x}" ] || exit 1
case "$*" in
  --version) echo '2.0.1' ;;
  *'auth status') echo status >> "$HOME/status"; echo '{"loggedIn":true}' ;;
esac
`, { mode: 0o700 })
    mkdirSync(join(home.path, '.claude'), { recursive: true })
    writeFileSync(join(home.path, '.claude/settings.json'), JSON.stringify({ availableModels: ['local'] }))
    const config = JSON.parse(readFileSync(file, 'utf8'))
    config.customProviders.push({ id: 'official', runMode: 'direct', protocol: 'anthropic',
      baseUrl: 'https://anthropic.com', network: { mode: 'direct' } })
    config.providerPaths.claude = claude
    config.providerKeys.claude = credentialRef('claude')
    const { trace } = await mockExit()
    writeFileSync(file, JSON.stringify(config))
    expect(await request({ kind: 'inspect', driver: 'claude' }))
      .toMatchObject({ installed: true, version: null, authorized: null, reason: 'exit-required' })
    for (const kind of ['catalog', 'check'] as const)
      expect(await request({ kind, routeId: 'claude' })).toEqual({ kind: 'error', code: 'exit-required' })
    expect(await request({ kind: 'login', driver: 'claude' })).toEqual({ kind: 'error', code: 'exit-required' })
    expect(existsSync(join(home.path, 'started'))).toBe(false)
    expect(await request({ kind: 'catalog', routeId: 'official' })).toEqual({ kind: 'error', code: 'exit-required' })
    expect(trace.urls).toEqual([])
    const unsupported = { kind: 'error', code: 'unsupported-auth' }
    for (const authMode of ['oauth', 'gateway', undefined] as const) {
      config.providers.claude = { authMode, network: exitNetwork }
      writeFileSync(file, JSON.stringify(config))
      expect(await request({ kind: 'list' })).toMatchObject({ providers: expect.arrayContaining([
        expect.objectContaining({ driver: 'claude', authMode: 'native_env', hasCredential: false }),
      ]) })
      expect(await request({ kind: 'check', routeId: 'claude', model: 'local' }))
        .toMatchObject({ authorized: true, modelListed: true })
      if (authMode) expect(await request({ kind: 'configure', driver: 'claude', authMode })).toEqual(unsupported)
    }
    const started = readFileSync(join(home.path, 'started'), 'utf8')
    delete config.providers.claude.network
    writeFileSync(file, JSON.stringify(config))
    expect(await request({ kind: 'inspect', driver: 'claude' }))
      .toMatchObject({ version: '2.0.1', source: 'script', runnable: false, reason: 'exit-required' })
    expect(readFileSync(join(home.path, 'started'), 'utf8')).toBe(started)
    config.providers.claude.network = exitNetwork
    writeFileSync(file, JSON.stringify(config))
    expect(await request({ kind: 'credential', routeId: 'claude', enabled: true })).toEqual(unsupported)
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

function geminiCli(file: string, tape: typeof classic | typeof current) {
  writeFileSync(file, `#!/bin/sh
case "$1" in
  --version) echo '${tape.version}'; exit ;;
  --help) echo '${tape.help.join('\n')}'; exit ;;
  ${tape.args[0]}) ;;
  *) exit 1 ;;
esac
read -r frame
echo "$frame" >> "$HOME/probes"
echo '${JSON.stringify(tape.init[0])}'
read -r frame
echo "$frame" >> "$HOME/probes"
echo '${JSON.stringify(tape.open[0])}'
`, { mode: 0o700 })
}

it('reports a bad interpreter before checking Gemini configuration', async () => {
  using home = mkdtempDisposableSync('/tmp/admin-broken-')
  const directory = setup(home.path)
  const file = join(home.path, 'gemini')
  writeFileSync(file, `#!${home.path}/missing-node\n`, { mode: 0o700 })
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ providerPaths: { gemini: file } }))
  mkdirSync(join(home.path, '.gemini'))
  writeFileSync(join(home.path, '.gemini/settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }))
  const admin = providerAdmin(directory, initialState, work => work(), vi.fn())
  const { result } = await admin.request({ type: 'provider.admin', requestId: 'bad', command: { kind: 'inspect', driver: 'gemini' } })
  expect(result).toMatchObject({ installed: true, runnable: false, version: null, environmentConfigured: false,
    authorized: null, reason: expect.stringMatching(/启动错误.*bad interpreter/), repairCommand: 'npm install -g @google/gemini-cli@latest' })
  await admin.close()
})

it('keeps the recorded Gemini catalog and its source across restart without a conversation', async () => {
  using home = mkdtempDisposableSync('/tmp/admin-models-')
  const directory = setup(home.path)
  vi.stubEnv('GEMINI_CLI_HOME', home.path)
  const file = join(home.path, 'gemini')
  geminiCli(file, classic)
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ providerPaths: { gemini: file },
    providers: { gemini: { authMode: 'oauth', network: { mode: 'direct' } } } }))
  const start = () => providerAdmin(directory, initialState, work => work(), vi.fn())
  const admin = start()
  const inspect = { type: 'provider.admin', requestId: 'first', command: { kind: 'inspect', driver: 'gemini' } } as const
  expect((await admin.request(inspect)).result).toMatchObject({ runnable: true, version: classic.version, authorized: null })
  await admin.close()
  const state = JSON.parse(readFileSync(join(directory, 'providers/gemini/capabilities.json'), 'utf8'))
  expect(state).toMatchObject({ acp: { args: classic.args }, models: { source: 'builtin', ids: expect.arrayContaining(['gemini-2.5-flash']) } })
  const restarted = start()
  const catalog = { type: 'provider.admin', requestId: 'catalog', command: { kind: 'catalog', routeId: 'gemini' } } as const
  expect((await restarted.request(catalog)).result).toMatchObject({ source: 'builtin', acpProvidesModels: false, updatedAt: state.models.updatedAt,
    models: expect.arrayContaining([expect.objectContaining({ id: 'gemini-2.5-flash' })]) })
  const requests = readFileSync(join(home.path, 'probes'), 'utf8').trim().split('\n')
  expect(requests.map(line => JSON.parse(line).method)).toEqual(['initialize', 'session/new'])
  await restarted.close()
})

it('distinguishes Gemini configuration from verified ACP authorization and permits takeover without attributing unrelated ACP processes', async () => {
  using home = mkdtempDisposableSync('/tmp/admin-gemini-')
  const directory = setup(home.path)
  vi.stubEnv('GEMINI_CLI_HOME', home.path)
  const file = join(home.path, 'gemini')
  geminiCli(file, classic)
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ providerPaths: { gemini: file },
    providers: { gemini: { authMode: 'oauth', network: { mode: 'direct' } } } }))
  const hash = createHash('sha256').update(home.path).digest('hex')
  const chats = join(home.path, '.gemini/tmp', hash, 'chats')
  mkdirSync(chats, { recursive: true })
  const nativeId = randomUUID()
  writeFileSync(join(chats, 'session-' + nativeId.slice(0, 8) + '.json'), JSON.stringify({ sessionId: nativeId, messages: [] }))
  const { state } = transition(initialState(), { type: 'dispatch', operationId: 'start', taskId: 'task', runId: 'run',
    attemptId: 'a', sessionId: 's', turnId: 't', name: 'Gemini', input: 'test', workspaceId: home.path, execution: { routeId: 'gemini' } }, 1)
  const admin = providerAdmin(directory, () => state, work => work(), async ({ operationId }) => ({
    type: 'receipt', operationId, recordedAt: 1, digest: 'test', result: { status: 'accepted' },
  }))
  const request = async (command: ProviderAdminCommand) =>
    (await admin.request({ type: 'provider.admin', requestId: randomUUID(), command })).result
  const inspect = () => request({ kind: 'inspect', driver: 'gemini' })
  expect(await inspect()).toMatchObject({ version: '0.20.0', environmentConfigured: false, authorized: null })
  writeFileSync(join(home.path, '.gemini/oauth_creds.json'), '{}')
  expect(await inspect()).toMatchObject({ environmentConfigured: true, authorized: null })
  await admin.geminiResult((await admin.geminiLaunch()).account, [])
  expect(await inspect()).toMatchObject({ authorized: true })
  expect(await request({ kind: 'catalog', routeId: 'gemini' })).toMatchObject({ source: 'builtin' })
  const detail = () => request({ kind: 'detail', driver: 'gemini', nativeId, limit: 0 })
  expect(await detail()).toMatchObject({ session: { cwd: home.path, writer: null, loadSession: false } })
  expect(await request({ kind: 'history', driver: 'gemini' })).toMatchObject({ sessions: [{ loadSession: false }] })
  expect(await request({ kind: 'takeover', driver: 'gemini', runId: 'r', nativeId, prompt: 'test' }))
    .toEqual({ kind: 'error', code: 'gemini-upgrade-required' })
  geminiCli(file, current)
  Object.assign(state.sessions.s, { providerSessionId: nativeId })
  expect(await admin.checkGemini('s', nativeId)).toBeUndefined()
  expect((await admin.geminiLaunch()).args).toEqual(current.args)
  expect(await request({ kind: 'catalog', routeId: 'gemini' })).toMatchObject({ source: 'builtin', authorized: false })
  delete (state.sessions.s as { providerSessionId?: string }).providerSessionId
  const script = join(home.path, 'gemini.js')
  writeFileSync(script, 'console.log("ready"); process.stdin.resume()')
  const terminal = spawn(process.execPath, [script, '--experimental-acp'], { cwd: home.path, detached: true })
  try {
    await once(terminal.stdout, 'data')
    expect(await detail()).toMatchObject({ session: { writer: null, loadSession: true, ownership: { detectable: false, fork: false } } })
    expect(await request({ kind: 'takeover', driver: 'gemini', runId: 'r', nativeId, prompt: 'test' }))
      .toMatchObject({ kind: 'takeover', receipt: { result: { status: 'accepted' } } })
    Object.assign(state.sessions.s, { providerSessionId: nativeId })
    expect(await detail()).toMatchObject({ session: { writer: 'headless', sessionId: 's' } })
    expect(await request({ kind: 'takeover', driver: 'gemini', runId: 'r', nativeId, prompt: 'test' }))
      .toEqual({ kind: 'error', code: 'native-busy' })
  } finally {
    terminal.stdin.end()
    await once(terminal, 'exit')
    await admin.close()
  }
})

it('checks the exit once per turn before launching or writing to a resident Claude stub', async () => {
  using home = mkdtempDisposableSync('/tmp/cf-guard-')
  const directory = setup(home.path)
  const { trace } = await mockExit()
  const binary = join(home.path, 'claude')
  const log = join(home.path, 'writes')
  writeFileSync(binary, `#!${process.execPath}
const fs = require('node:fs')
const log = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + '\\n')
log(process.argv.slice(2))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const frame = JSON.parse(line)
  if (frame.request_id === 'initialize') console.log(JSON.stringify({ type:'control_response', response:{ request_id:'initialize', subtype:'success' } }))
  if (frame.type === 'user') {
    log(frame.uuid)
    console.log(JSON.stringify({type:'system', subtype:'init', session_id:'thread'}))
    if (frame.uuid === 'failure') {
      console.log(JSON.stringify({type:'assistant', error:'server_error', message:{id:'m',content:[{type:'text',text:'HTTP 526'}]}}))
    } else if (frame.uuid.startsWith('hold')) {
      console.log(JSON.stringify({type:'system', subtype:'api_retry', attempt:3, max_retries:10, error_status:526, error:'server_error'}))
    } else console.log(JSON.stringify({type:'result', subtype:'success'}))
  }
})
`, { mode: 0o700 })
  const configure = (network: object) => writeFileSync(join(directory, 'settings.json'), JSON.stringify({
    providerPaths: { claude: binary }, providers: { claude: { network } },
  }))
  configure({ mode: 'direct' })
  const execution = { routeId: 'claude', fast: true }
  const state = initialState()
  Object.assign(state.sessions, { s: { execution, access: 'read-only' } })
  Object.assign(state.attempts, { a: { taskId: 'task' } })
  Object.assign(state.tasks, { task: { workspaceId: home.path } })
  const admin = providerAdmin(directory, () => state, work => work(), vi.fn())
  const submit = vi.fn(async () => true)
  const timers = new Map<() => void, number>()
  const clock = { now: Date.now, schedule(ms: number, callback: () => void) {
    timers.set(callback, ms)
    return () => { timers.delete(callback) }
  } }
  async function tick(ms: number) {
    expect([...timers.values()]).toEqual([ms])
    const [callback] = timers.keys()
    timers.delete(callback)
    await callback()
  }
  const retry = vi.fn()
  const desktop = { received: vi.fn(), output: { retry, command: vi.fn(), finish: vi.fn(), children: () => ({ observe: vi.fn() }) } }
  const runtime = effects(directory, submit, () => state, {} as Parameters<typeof effects>[3],
    desktop as unknown as Parameters<typeof effects>[4], admin, clock, vi.fn())
  const run = (turnId: string, thread?: string) => {
    Object.assign(state.turns, { [turnId]: { sessionId: 's' } })
    return runtime.run({
      sessionId: 's', attemptId: 'a', turnId, effectId: turnId, workspaceId: home.path, status: 'sent', recoveries: 0,
      intent: { kind: 'start', input: turnId, access: 'read-only' },
    }, execution, thread)
  }
  try {
    expect(await admin.health({ type:'provider.health.get', driver:'claude', requestId:'refresh', refresh:true }))
      .toMatchObject({ installed:true, version:null, loggedIn:null })
    await run('unconfigured')
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ reason: 'exit-required' }))
    expect(existsSync(log)).toBe(false)
    expect(trace.urls).toEqual([])
    const proxy = 'http://127.0.0.1:7890'
    configure({ ...exitNetwork, mode: 'proxy', proxyUrl: proxy })
    await run('first')
    expect(runtime.idle.has('s')).toBe(true)
    const [args, sent] = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(sent).toBe('first')
    expect(args.filter((arg: string) => arg === '--settings')).toHaveLength(1)
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({ fastMode: true, env: {
      HTTP_PROXY: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, https_proxy: proxy, ALL_PROXY: '', all_proxy: '',
      NO_PROXY: 'localhost,127.0.0.1,::1,[::1]', no_proxy: 'localhost,127.0.0.1,::1,[::1]',
    } })
    trace.ip = '192.0.2.2'
    await run('second', 'thread')
    const hosts = ['https://api.anthropic.com/cdn-cgi/trace', 'https://claude.ai/cdn-cgi/trace']
    expect(trace.urls).toEqual([...hosts, ...hosts])
    expect(timers.size).toBe(0)
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ reason: 'exit-blocked' }))
    expect(runtime.idle.has('s')).toBe(false)
    expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2)
    trace.ip = '192.0.2.1'
    await run('third', 'thread')
    configure(exitNetwork)
    await run('fourth', 'thread')
    const writes = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(writes.slice(2)).toEqual([expect.any(Array), 'third', expect.any(Array), 'fourth'])
    expect(JSON.parse(writes[4][writes[4].indexOf('--settings') + 1]).env.HTTPS_PROXY).toBe('')
    expect(trace.urls).toHaveLength(8)
    trace.claudeIp = '192.0.2.2'
    const before = submit.mock.calls.length
    await tick(300_000)
    expect(runtime.idle.has('s')).toBe(false)
    expect(submit).toHaveBeenCalledTimes(before)
    expect(timers.size).toBe(0)
    trace.claudeIp = ''
    await run('failure', 'thread')
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'finish', summary: 'server_error: HTTP 526' }))
    const active = run('hold-1', 'thread')
    await vi.waitFor(() => expect(retry).toHaveBeenCalledWith('hold-1', '正在重试 3/10 · 服务器错误（HTTP 526）'))
    trace.unavailable = true
    await tick(60_000)
    await tick(10_000)
    trace.unavailable = false
    await tick(10_000)
    configure({ ...exitNetwork, exitCheck: { ...exitNetwork.exitCheck, allowedIps: ['192.0.2.3'] } })
    await tick(60_000)
    await active
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'hold-1', completed: false, summary: 'exit-changed' }))
    configure(exitNetwork)
    const lost = run('hold-2', 'thread')
    await vi.waitFor(() => expect(retry).toHaveBeenCalledWith('hold-2', expect.any(String)))
    trace.unavailable = true
    await tick(60_000)
    await tick(10_000)
    await tick(10_000)
    await lost
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ turnId: 'hold-2', completed: false, summary: 'exit-lost' }))
    expect(readFileSync(log, 'utf8').split('\n').filter(line => line.includes('hold-'))).toEqual(['"hold-1"', '"hold-2"'])
    expect(timers.size).toBe(0)
    trace.unavailable = false
    await run('last', 'thread')
    expect(timers.size).toBe(1)
  } finally { await runtime.close(false) }
  expect(timers.size).toBe(0)
})

it('shares the runtime check across direct streams and aborts both when the Claude exit changes', async () => {
  using home = mkdtempDisposableSync('/tmp/cf-direct-')
  const directory = setup(home.path)
  const { trace } = await mockExit()
  const execution = { routeId: 'official', model: 'fixture' }
  writeFileSync(join(directory, 'settings.json'), JSON.stringify({ customProviders: [{
    id: execution.routeId, protocol: 'anthropic', runMode: 'direct', baseUrl: 'https://api.anthropic.com', network: exitNetwork,
  }] }))
  const state = initialState()
  const admin = providerAdmin(directory, () => state, work => work(), vi.fn(), {
    reference: () => 'fixture', resolveSecret: async () => 'fixture',
  })
  const submit = vi.fn(async () => true)
  const desktop = { received: vi.fn(), output: { finish: vi.fn() } }
  const timers = new Set<() => void>()
  const runtime = effects(directory, submit, () => state, {} as Parameters<typeof effects>[3],
    desktop as unknown as Parameters<typeof effects>[4], admin, { now: Date.now, schedule(_, check) {
      timers.add(check)
      return () => { timers.delete(check) }
    } }, vi.fn())
  try {
    const runs = ['one', 'two'].map(id => {
      Object.assign(state.sessions, { [id]: { sessionId: id, execution, access: 'read-only' } })
      Object.assign(state.attempts, { [id]: { taskId: id } })
      Object.assign(state.tasks, { [id]: { workspaceId: home.path } })
      Object.assign(state.turns, { [id]: { turnId: id, sessionId: id, attemptId: id, input: id } })
      return runtime.run({
        sessionId: id, attemptId: id, turnId: id, effectId: id, workspaceId: home.path, status: 'sent', recoveries: 0,
        intent: { kind: 'start', input: id, access: 'read-only' },
      }, execution)
    })
    await vi.waitFor(() => expect(submit.mock.calls).toMatchObject([
      [{ type: 'confirmed' }], [{ type: 'confirmed' }],
    ]))
    expect(timers.size).toBe(1)
    expect(trace.urls).toHaveLength(4)
    trace.claudeIp = '192.0.2.2'
    await [...timers][0]()
    await Promise.all(runs)
    expect(trace.urls).toHaveLength(6)
    for (const turnId of ['one', 'two']) expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'finish', turnId, completed: false, summary: 'exit-changed',
    }))
  } finally { await runtime.close(false) }
})

it('explains an old Codex CLI rejecting compressed history on thread/resume',async()=>{
  using home=mkdtempDisposableSync('/tmp/clef-codex-resume-')
  const directory=setup(home.path)
  const mock=join(home.path,'codex')
  writeFileSync(mock,`#!${process.execPath}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {method,id}=JSON.parse(line)
  if(method==='initialize')console.log(JSON.stringify({id,result:{}}))
  if(method==='thread/resume')console.log(JSON.stringify({id,error:{code:-1,message:'stream did not contain valid UTF-8'}}))
})
`,{mode:0o700})
  writeFileSync(join(directory,'settings.json'),JSON.stringify({providerPaths:{codex:mock},providers:{codex:{network:{mode:'direct'}}}}))
  const execution={routeId:'codex'}
  const state=initialState()
  Object.assign(state.sessions,{s:{execution,access:'read-only'}})
  Object.assign(state.attempts,{a:{taskId:'t'}})
  Object.assign(state.tasks,{t:{workspaceId:home.path}})
  Object.assign(state.turns,{turn:{sessionId:'s'}})
  const admin=providerAdmin(directory,()=>state,work=>work(),vi.fn())
  const submit=vi.fn(async()=>true)
  const desktop={received:vi.fn(),output:{finish:vi.fn(),children:()=>({observe:vi.fn()})}}
  const runtime=effects(directory,submit,()=>state,{} as Parameters<typeof effects>[3],
    desktop as unknown as Parameters<typeof effects>[4],admin,undefined,vi.fn())
  try {
    await runtime.run({sessionId:'s',attemptId:'a',turnId:'turn',effectId:'e',workspaceId:home.path,status:'sent',recoveries:0,
      intent:{kind:'start',input:'go',access:'read-only'}},execution,'original')
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({type:'processDied',reason:'当前 Codex CLI 读不了压缩的会话记录，请升级后再继续'}))
  } finally {await runtime.close(false)}
})

it('targets the current Claude record when a phone continues an old ID', async () => {
  using home = mkdtempDisposableSync('/tmp/clef-continue-')
  const directory = setup(home.path)
  const old = randomUUID(), current = randomUUID()
  const project = join(home.path,'.claude/projects/p')
  const desktop = join(home.path,'Library/Application Support/Claude/claude-code-sessions')
  mkdirSync(project,{recursive:true})
  mkdirSync(desktop,{recursive:true})
  writeFileSync(join(desktop,'local_test.json'),JSON.stringify({sessionId:'local_test',cliSessionId:current,priorCliSessionIds:[old]}))
  for (const id of [old,current]) writeFileSync(join(project,id+'.jsonl'),JSON.stringify({
    type:'user',cwd:join(home.path,id),message:{role:'user',content:id}
  }))
  const sent = vi.fn(), send = vi.fn()
  const admin = providerAdmin(directory,initialState,work=>work(),async (command,target)=>{
    sent(command.body,target)
    return {type:'receipt',operationId:command.operationId,recordedAt:1,digest:'test',result:{status:'accepted'}}
  })
  const phone = externalReader({admin} as Parameters<typeof externalReader>[0],()=> 'Claude Code',()=>true,send)
  const request = {type:'phone.history',session:old,request:'r'} as const
  await phone(request)
  const {ticket} = send.mock.lastCall![0]
  await phone({...request,submit:{ticket,prompt:'continue'}})
  expect(sent).toHaveBeenCalledWith(expect.objectContaining({projectId:join(home.path,current)}),expect.objectContaining({nativeId:current}))
  mkdirSync(join(home.path,'.claude/sessions'))
  writeFileSync(join(home.path,'.claude/sessions',process.pid+'.json'),JSON.stringify({sessionId:current}))
  await phone(request)
  expect(send.mock.lastCall![0].state).toBe('busy')
  await admin.close()
})
