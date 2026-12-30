import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseSystemNotification, ProviderAdminRequest, ProviderAdminResult, ProviderNetwork, type ProviderInspection } from '@clef/contracts'
import classic from '../../providers/test/fixtures/gemini-0.20.0.json' with { type: 'json' }
import { claude, codex, gemini, startProvider } from '@clef/providers'
import { expect, it, vi } from 'vitest'
import {
  authEnvironment, checkExit, cliCatalog, credentialRef, endpointCatalog, geminiModels, installers, installPlan,
  nativeHistory, nativeRoot, networkEnv, providerFetch, requiresExit, templates,
} from '../src/index.ts'

const temporary = () => mkdtempDisposableSync(join(tmpdir(), 'admin-'))
function json(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 })
}

it('separates OAuth from inherited provider variables and respects the native Claude configuration directory', async () => {
  using home = temporary()
  const env = { OPENAI_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'b', GITHUB_TOKEN: 'unrelated' }
  expect(await authEnvironment('codex', 'oauth', home.path, home.path, env)).toEqual({ CODEX_HOME: home.path })
  const root = nativeRoot('claude', home.path, env)
  expect(await authEnvironment('claude', 'native_env', root, home.path, env)).toEqual({ ANTHROPIC_AUTH_TOKEN: 'b' })
  const explicit = { CLAUDE_CONFIG_DIR: root }
  expect(await authEnvironment('claude', 'native_env', root, home.path, explicit)).toEqual(explicit)
  const gateway = { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:8081', AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai' }
  expect(await authEnvironment('agy', 'native_env', home.path, home.path, { ...env, ...gateway })).toEqual(gateway)
  expect(await authEnvironment('agy', 'oauth', home.path, home.path, gateway)).toEqual({})
})

it('uses a simulated package manager for install, update, failure, cancellation and post-install inspection', async () => {
  using home = temporary()
  const env = { HOME: home.path, PATH: home.path + ':/bin' }
  const npm = join(home.path, 'npm')
  writeFileSync(npm, '#!/bin/sh\necho "$$" >> "$HOME/pids"\necho "$*" >> "$HOME/args"\nexit 0\n', { mode: 0o700 })
  const inspect = vi.fn(async (driver): Promise<ProviderInspection> => ({
    driver, installed: true, runnable: true, source: 'npm', version: '2.1.0', environmentConfigured: false,
    authorized: false, modelUsable: null, updatedAt: 4,
  }))
  const enable = vi.fn()
  const runner = installers(inspect, enable)
  const install = { driver: 'codex', action: 'install', method: 'npm' } as const
  const update = { ...install, action: 'update' } as const
  expect(await installPlan(update, 'npm', async (_file, args) => args[0] === 'view' ? '2.1.0' : home.path, home.path))
    .toMatchObject({ location: home.path, latest: '2.1.0' })
  runner.start('a', { ...install, enableAfter: true }, null, env)
  expect(await runner.wait('a')).toMatchObject({ state: 'succeeded', inspection: { version: '2.1.0', authorized: false } })
  expect(enable).toHaveBeenCalledOnce()
  runner.start('b', update, 'npm', env)
  expect((await runner.wait('b')).state).toBe('succeeded')
  expect(() => runner.start('c', update, 'homebrew', env)).toThrow('install-source-mismatch')
  writeFileSync(npm, '#!/bin/sh\nexit 2\n')
  runner.start('d', install, null, env)
  expect(await runner.wait('d')).toMatchObject({ state: 'failed', exitCode: 2 })
  writeFileSync(npm, '#!/bin/sh\nexec /bin/cat /dev/zero\n')
  runner.start('e', install, null, env)
  expect((await runner.cancel('e')).state).toBe('cancelled')
  await runner.close()
  expect(readFileSync(join(home.path, 'args'), 'utf8').trim().split('\n')).toHaveLength(2)
  for (const pid of readFileSync(join(home.path, 'pids'), 'utf8').trim().split('\n')) {
    expect(() => process.kill(Number(pid), 0)).toThrow()
  }
})

it('publishes per-model efforts and fast only when advertised, preserving a CLI default', async () => {
  using dir = temporary()
  writeFileSync(join(dir.path, 'config.toml'), 'model = "alpha"')
  json(join(dir.path, 'models_cache.json'), { models: [{ slug: 'alpha', visibility: 'list',
    supported_reasoning_levels: [{ effort: 'high' }], service_tiers: ['fast'] }, { slug: 'private', visibility: 'hide' }] })
  const run = vi.fn()
  const catalog = await cliCatalog('codex', dir.path, {}, run)
  expect(catalog).toMatchObject({ defaultModel: 'alpha', models: [{ id: 'alpha', efforts: ['high'], fast: true }] })
  const params = codex.startTurn({ home: dir.path, stateDir: dir.path, cwd: dir.path,
    profile: { id: 'profile', alias: 'profile', model: catalog.defaultModel, effort: catalog.models[0].efforts[0], fast: catalog.models[0].fast } },
  's', 't', 'test').params
  expect(params).toMatchObject({ model: 'alpha', effort: 'high', serviceTier: 'fast' })
  json(join(dir.path, 'cache/model-catalog/models.json'), { catalog: { config: {
    models: [{ id: 'beta', runtime: { effort_levels: ['low'] } }],
  } } })
  const second = await cliCatalog('claude', dir.path, {}, run)
  expect(second.models[0]).toEqual({ id: 'beta', label: 'beta', efforts: ['low'] })
  expect(run).not.toHaveBeenCalled()
})

it('recognizes all Codex fast tier formats and preserves all seven effort levels', async () => {
  using dir = temporary()
  const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
  const tiers = [{ additional_speed_tiers: ['fast'] }, { service_tiers: [{ id: 'priority' }] },
    { service_tiers: [{ name: 'FAST' }] }]
  json(join(dir.path, 'models_cache.json'), { models: tiers.map((tier, i) => ({
    slug: i ? 'other-' + i : 'gpt-6.3-astra', visibility: 'list', ...tier,
    supported_reasoning_levels: levels.toReversed().map(effort => ({ effort })),
  })) })
  const catalog = await cliCatalog('codex', dir.path, {}, vi.fn())
  expect(catalog.models.map(m => m.fast)).toEqual([true, true, true])
  expect(catalog.models[0].efforts).toEqual(levels)
})

it('fills synced and configured model IDs only when upstream reasoning is undeclared and levels are empty', async () => {
  const request = async () => Response.json({ data: [{ id: 'synced' }, { id: 'explicit', efforts: ['high'] },
    { id: 'off', capabilities: { reasoning: { supported: false } } }] })
  const catalog = await endpointCatalog('clef-verify', { ...templates[0], models: ['synced', 'off', 'local'] },
    undefined, {}, undefined, request, ['max', 'low', 'medium', 'high'])
  const levels = ['low', 'medium', 'high', 'max']
  expect(catalog.models.map(m => m.efforts)).toEqual([levels, ['high'], [], levels])
})

it('shares an isolated HTTP proxy with CLI children and direct requests, without a default exit check', async () => {
  const seen: string[] = []
  await using proxy = createServer((req, res) => { seen.push(req.url!); res.end('ok') })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const proxyUrl = 'http://127.0.0.1:' + (proxy.address() as AddressInfo).port
  const network = ProviderNetwork.parse({ mode: 'proxy', proxyUrl })
  const env = await networkEnv(network, {})
  expect(env.https_proxy).toBe(proxyUrl)
  const response = await providerFetch('http://service.invalid/stream', { method: 'POST', body: 'fixture' }, env)
  expect(await response.text()).toBe('ok')
  expect(seen).toEqual(['http://service.invalid/stream'])
  expect((await networkEnv({ mode: 'direct' }, { HTTPS_PROXY: proxyUrl })).HTTPS_PROXY).toBe('')
  expect((await networkEnv({ mode: 'system' }, {}, async () => ({ http: proxyUrl }))).HTTPS_PROXY).toBe(proxyUrl)
  const trace = vi.fn(async () => new Response('loc=NL\n'))
  expect(await checkExit(network, env, trace)).toEqual({ allowed: true, region: null, ip: null })
  expect(trace).not.toHaveBeenCalled()
  expect(await checkExit({ ...network, exitCheck: { enabled: true, allowedRegions: ['us'], blockedRegions: [] } }, env, trace))
    .toEqual({ allowed: false, region: 'NL', ip: null })
  expect(trace).toHaveBeenCalledWith('https://www.cloudflare.com/cdn-cgi/trace', expect.anything(), env)
})

it('requires a matching exit on native Claude and Anthropic hosts, including IP-only checks', async () => {
  expect(requiresExit('claude')).toBe(true)
  expect(requiresExit('direct', 'https://anthropic.com')).toBe(true)
  expect(requiresExit('service', 'https://api.anthropic.com/v1')).toBe(true)
  expect(requiresExit('custom', 'https://otheranthropic.com')).toBe(false)
  const network = ProviderNetwork.parse({ mode: 'direct', exitCheck: {
    enabled: true, allowedRegions: [], blockedRegions: [], allowedIps: ['192.0.2.1', '2001:db8::1'],
  } })
  const env = await networkEnv(network)
  const trace = vi.fn(async () => new Response('loc=US\nip=192.0.2.2\n'))
  const guard = network.exitCheck!
  for (const exitCheck of [{ ...guard, enabled: false }, { ...guard, allowedIps: [] }]) {
    await expect(checkExit({ ...network, exitCheck }, env, trace, true)).rejects.toThrow('exit-required')
  }
  expect(trace).not.toHaveBeenCalled()
  expect(await checkExit(network, env, trace, true)).toEqual({ allowed: false, region: 'US', ip: '192.0.2.2' })
  for (const blocked of ['api.anthropic.com', 'claude.ai']) {
    const result = await checkExit(network, env, async url =>
      new Response('ip=' + (new URL(url).hostname === blocked ? '192.0.2.2' : '192.0.2.1')), true)
    expect(result).toEqual({ allowed: false, ip: '192.0.2.2', region: null })
  }
  trace.mockResolvedValueOnce(new Response('ip=2001:db8::1\n')).mockResolvedValueOnce(new Response('ip=192.0.2.1\n'))
  expect(await checkExit(network, env, trace, true)).toMatchObject({ allowed: true, region: null })
  guard.allowedRegions.push('US')
  expect((await checkExit(network, env, trace, true)).allowed).toBe(false)
  trace.mockRejectedValueOnce(new DOMException('timeout', 'AbortError'))
  expect(await checkExit(network, env, trace, true)).toEqual({ allowed: false, region: 'US', ip: '192.0.2.2' })
  trace.mockImplementation(async () => new Response('loc=US\nip=192.0.2.1\n'))
  for (const body of ['loc=US\n', 'ip=192.0.2.1\n']) {
    trace.mockResolvedValueOnce(new Response(body))
    await expect(checkExit(network, env, trace, true)).rejects.toThrow('exit-unavailable')
  }
  trace.mockRejectedValueOnce(new DOMException('timeout', 'AbortError'))
  await expect(checkExit(network, env, trace, true)).rejects.toThrow('exit-unavailable')
})

it('checks authenticated catalogs without inference and never projects a credential or error body', async () => {
  const key = randomBytes(24).toString('hex')
  const requests: string[] = []
  await using server = createServer((req, res) => {
    requests.push(req.method + ' ' + req.url)
    if (req.headers['x-api-key'] !== key) { res.writeHead(401); return res.end(key) }
    res.end(JSON.stringify({ data: [{ id: 'small', efforts: ['low'] }, { id: key }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const template = { ...templates[0], baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port }
  const catalog = await endpointCatalog('service', template, key, {}, 'small')
  expect(catalog).toMatchObject({ authorized: true, modelListed: true, modelUsable: null })
  expect(catalog.models[0]).toEqual({ id: 'small', label: 'small', efforts: ['low'] })
  const failed = await endpointCatalog('service', template, undefined, {})
  expect(failed).toMatchObject({ authorized: false, httpStatus: 401, modelUsable: null })
  expect(JSON.stringify([catalog, failed]).includes(key)).toBe(false)
  expect(requests).toEqual(['GET /v1/models', 'GET /v1/models'])
})

it('keeps the key out of Wire, launch plans and argv and delivers it only to the selected driver', async () => {
  using home = temporary()
  const key = randomBytes(20).toString('hex')
  const ref = credentialRef('custom')
  const request = { type: 'provider.admin', requestId: 'a', command: { kind: 'credential', routeId: 'custom', enabled: true } }
  expect(ProviderAdminRequest.safeParse({ ...request, command: { ...request.command, key } }).success).toBe(false)
  const plan = claude.buildLaunch({ cwd: home.path, home: home.path, stateDir: home.path, apiKeyRef: ref.account })
  await startProvider(plan, {
    resolveSecret: async account => account === ref.account ? key : '',
    async start(child) {
      expect(child.env.ANTHROPIC_API_KEY === key).toBe(true)
      expect(JSON.stringify([ref, plan, child.args, request]).includes(key)).toBe(false)
      return { stdout: (async function* () {})(), writeStdin: async () => {} }
    },
  })
})

it('browses native Codex SQLite and Claude JSONL read-only and rejects a TUI writer', async () => {
  using home = temporary()
  const file = join(home.path, 'thread.jsonl')
  json(file, { type: 'response_item', payload: { role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] } })
  {
    using db = new DatabaseSync(join(home.path, 'state_5.sqlite'))
    db.exec('CREATE TABLE threads (id, cwd, rollout_path, title, updated_at, source, archived)')
    db.prepare('INSERT INTO threads VALUES (?,?,?,?,?,?,?)').run('s', home.path, file, 'Read only', 123, 'cli', 0)
  }
  const owner = () => ({ writer: null })
  const history = nativeHistory(home.path, 'codex', () => ({ writer: 'tui' }))
  expect((await history.detail('s')).messages).toEqual([{ role: 'assistant', text: 'ok', state:'completed' }])
  await expect(history.available('s')).rejects.toThrow('native-busy')
  const path = join(home.path, 'projects/root/c.jsonl')
  json(path, { type: 'user', sessionId: 'c', cwd: home.path, entrypoint: 'sdk-cli', message: { role: 'user', content: 'hi' } })
  const before = readFileSync(path)
  const second = nativeHistory(home.path, 'claude', owner)
  expect(await second.available('c')).toMatchObject({ nativeId: 'c', origin: 'headless', writer: null })
  expect((await second.detail('c')).messages).toEqual([{ role: 'user', text: 'hi' }])
  expect(readFileSync(path)).toEqual(before)
})

it('groups Antigravity variants in increasing effort order without relabeling them', async () => {
  const result = await cliCatalog('agy', '', {}, async () => [
    'gemini-4-neon-high\tGemini 4 Neon (High)', 'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
    'gemini-4-neon-low\tGemini 4 Neon (Low)', 'gemini-pro-orchestrator-argon\tOrchestrator (Argon)',
    'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  ].join('\n'))
  expect(result.models).toEqual([
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high', 'xhigh'] },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)', efforts: [] },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', efforts: ['medium'] },
  ])
})

it('reads Antigravity by UUID with full text, recent pages and no takeover', async () => {
  using home = temporary()
  const id='12345678-1234-1234-1234-123456789abc'
  const logs=join(home.path,id,'.system_generated','logs')
  const user={type:'USER_INPUT',source:'USER_EXPLICIT',content:'<USER_REQUEST>hello</USER_REQUEST>\n<ADDITIONAL_METADATA>private'}
  const history=nativeHistory(home.path,'agy',()=>({writer:null}))
  json(join(logs,'transcript.jsonl'),user)
  expect((await history.detail(id)).messages).toEqual([{role:'user',text:'hello'}])
  writeFileSync(join(logs,'transcript_full.jsonl'),[user,{type:'TOOL_RESULT',content:'private'},
    {type:'PLANNER_RESPONSE',source:'MODEL',content:'full',thinking:'private',tool_calls:[{}]},
    {...user,content:'again'}].map(r=>JSON.stringify(r)).join('\n'))
  expect(await history.detail(id,0,2,true)).toMatchObject({messages:[{role:'assistant',text:'full'},{text:'again'}],next:1})
  expect((await history.detail(id,1,2,true)).messages).toEqual([{role:'user',text:'hello'}])
  await expect(history.detail('../'+id)).rejects.toThrow('unknown-native-session')
  await expect(history.available(id)).rejects.toThrow('archive-read-only')
  expect(ProviderAdminRequest.safeParse({type:'provider.admin',requestId:'r',command:{
    kind:'takeover',driver:'agy',nativeId:id,runId:'run',prompt:'no'}}).success).toBe(false)
})

it('pages Antigravity image-only and mixed user inputs and excludes paths outside the upload directory', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const logs = join(home.path, id, '.system_generated', 'logs')
  const uploads = join(home.path, id, '.user_uploaded')
  mkdirSync(logs, { recursive: true })
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT' }
  writeFileSync(join(logs, 'transcript.jsonl'), [
    { ...user, content: 'look', media: [
      { uri: uploads + '/photo.JPG' }, { uri: uploads + '/paste', mime_type: 'image/png' },
      ...['', '../escape.png', 'nested/a.png', 'nested\\b.png', 'note.txt'].map(file => ({ uri: uploads + '/' + file })),
      { uri: uploads + '-other/a.png' },
    ] },
    { ...user, content: '', media: [{ uri: uploads + '/only.webp' }] },
  ].map(r => JSON.stringify(r)).join('\n'))
  const history = nativeHistory(home.path, 'agy', () => ({ writer: null }))
  const mixed = { role: 'user', text: 'look', meta: { images: [{ name: 'photo.JPG', file: 'photo.JPG' }, { name: 'paste', file: 'paste' }] } }
  const only = { role: 'user', text: '', meta: { images: [{ name: 'only.webp', file: 'only.webp' }] } }
  expect((await history.detail(id)).messages).toEqual([mixed, only])
  expect((await history.detail(id, 1, 1)).messages).toEqual([only])
  expect(await history.detail(id, 0, 1, true)).toMatchObject({ messages: [only], next: 1 })
  expect(await history.detail(id, 1, 1, true)).toMatchObject({ messages: [mixed], next: null })
})

it('tracks Antigravity steps, tools, background work and calibrated edits until the final reply or timeout', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const history = nativeHistory(home.path, 'agy', () => ({ writer: null }))
  const path = '/workspace/clef/packages/engine/build.ts'
  const steps = [{ title: 'Edit', status: 'in_progress' }]
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const generic = { type: 'GENERIC', source: 'MODEL', status: 'DONE' }
  const start = '2026-12-15T01:00:00Z'
  const end = '2026-12-15T01:00:02Z'
  json(file, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start', created_at: start })
  function append(...rows: unknown[]) {
    writeFileSync(file, rows.map(row => '\n' + JSON.stringify(row)).join(''), { flag: 'a' })
  }
  expect((await history.detail(id)).live?.phase).toBe('thinking')
  append({ ...planner, thinking: 'Plan', tool_calls: [
    { name: 'update_steps', args: { steps: JSON.stringify(steps) } },
    { name: 'update_focus', args: { focus: '"Check"' } },
    { name: 'edit_file', args: { Path: JSON.stringify(path), Target: 'old\n'.repeat(4), Replacement: 'new\n'.repeat(12) } },
    { name: 'run_command', args: { toolSummary: '"test"' } },
  ] }, generic, generic, { ...generic, content: `Made 1 replacement in ${path} starting at line 23 (+9/-1 lines).` })
  expect((await history.detail(id)).live?.phase).toBe('working')
  append({ ...generic, status: 'RUNNING', content: 'Created At: ' + start + '\nCompleted At: ' + end +
    '\nTool is running as a background task with task id: x/task-1' })
  const result = await history.detail(id)
  ProviderAdminResult.parse({ type: 'provider.admin.result', requestId: 'r', result })
  expect(result.live).toMatchObject({ active: true, phase: 'waiting_tasks', backgroundTasks: 1,
    startedAt: Date.parse(start), focus: 'Check', steps, thinking: 'Plan',
    tools: [{ name: 'edit_file' }, { summary: 'test', status: 'running', durationMs: 2000 }] })
  expect(result.files).toMatchObject([{ path, additions: 9, deletions: 1, patch: expect.stringContaining('-old\n+new') }])
  utimesSync(file, 1, 1)
  expect((await history.detail(id)).live?.active).toBe(false)
  append({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'Task id "x/task-1" finished' })
  expect((await history.detail(id)).live?.backgroundTasks).toBe(0)
  append({ ...planner, created_at: end, content: 'x'.repeat(8001) })
  const page = await history.detail(id, 0, 12, true)
  expect(page.live?.active).toBe(false)
  expect(page.messages[1].meta).toBeUndefined()
  expect(page.messages[2]).toMatchObject({ text: 'x', meta: { durationMs: 2000, thinking: 'Plan', steps: [{ title: 'Edit', status: 'pending' }], files: result.files,
    tools: [{ status: 'done' }, { status: 'done' }] } })
})

it('keeps pending Antigravity tools aligned after an unrelated edit receipt', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const path = '/workspace/a.ts'
  const generic = { type: 'GENERIC', source: 'MODEL', status: 'DONE' }
  json(file, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' })
  writeFileSync(file, [
    { type: 'PLANNER_RESPONSE', source: 'MODEL', tool_calls: [
      { name: 'edit_file', args: { Path: path, Target: 'old', Replacement: 'new' } },
      { name: 'run_command', args: { CommandLine: 'test' } },
    ] },
    { ...generic, content: 'Made 1 replacement in /other/file.ts (+1/-0 lines).' },
    { ...generic, content: `Made 1 replacement in ${path} (+4/-2 lines).\nCreated At: 2026-12-15T01:00:00Z\nCompleted At: 2026-12-15T01:00:01Z` },
    { ...generic, status: 'FAILED', content: 'Created At: 2026-12-15T01:00:01Z\nCompleted At: 2026-12-15T01:00:04Z' },
  ].map(row => '\n' + JSON.stringify(row)).join(''), { flag: 'a' })
  const result = await nativeHistory(home.path, 'agy', () => ({ writer: null })).detail(id)
  expect(result.live?.tools).toMatchObject([
    { name: 'edit_file', status: 'done', durationMs: 1000 },
    { name: 'run_command', summary: 'test', status: 'failed', durationMs: 3000 },
  ])
  expect(result.files).toMatchObject([{ path, additions: 4, deletions: 2 }])
})

it('keeps only the latest steps on the last Antigravity reply and archives unclosed tools', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const update = (status: string) => ({ name: 'update_steps', args: { steps: [{ title: 'Test', status }] } })
  json(file, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' })
  writeFileSync(file, [
    { ...planner, content: 'progress', tool_calls: [update('in_progress'), { name: 'run_command' }] },
    { ...planner, tool_calls: [update('done')] },
    { ...planner, content: 'finished' },
  ].map(row => '\n' + JSON.stringify(row)).join(''), { flag: 'a' })
  const page = await nativeHistory(home.path, 'agy', () => ({ writer: null })).detail(id)
  expect(page.messages[1].meta?.steps).toBeUndefined()
  expect(page.messages[1].meta?.tools?.[0].status).toBe('done')
  expect(page.messages[2].meta?.steps).toEqual([{ title: 'Test', status: 'done' }])
})

it('times the main reply from the background task wake-up after a progress message', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  json(file, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' })
  writeFileSync(file, [
    { ...planner, created_at: '2026-12-15T01:00:00Z', content: 'progress' },
    { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'Task id "x" finished', created_at: '2026-12-15T01:10:59Z' },
    { ...planner, created_at: '2026-12-15T01:12:59Z', content: 'done' },
  ].map(row => '\n' + JSON.stringify(row)).join(''), { flag: 'a' })
  const page = await nativeHistory(home.path, 'agy', () => ({ writer: null })).detail(id)
  expect(page.messages.at(-1)?.meta?.durationMs).toBe(120000)
})

it('keeps edits on the last reply of each Antigravity turn and limits the summary by last edit', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const history = nativeHistory(home.path, 'agy', () => ({ writer: null }))
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' }
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const write = (Path: string) => ({ name: 'write_file', args: { Path, Content: 'one' } })
  const paths = Array.from({ length: 21 }, (_, i) => '/project/' + i + '.ts')
  json(file, user)
  writeFileSync(file, '\n' + [
    { ...planner, tool_calls: [write(paths[0]), write(join(home.path, id, 'scratch', 'tmp.ts'))] },
    { type:'GENERIC',source:'MODEL',status:'DONE' },
    { ...planner, content: 'progress' },
    { ...planner, content: 'final' },
    user,
    { ...planner, tool_calls: [...paths.slice(1).map(write), write(paths[0])] },
    ...paths.map(()=>({type:'GENERIC',source:'MODEL',status:'DONE'})),
    { ...planner, content: 'done' },
  ].map(row => JSON.stringify(row)).join('\n'), { flag: 'a' })
  const page = await history.detail(id)
  expect(page.messages[1].meta?.files).toBeUndefined()
  expect(page.messages[2].meta?.files).toMatchObject([{ path: paths[0], additions: 1 }])
  expect(page.messages[4].meta?.files?.at(-1)).toMatchObject({ path: paths[0], additions: 1 })
  expect(page.files?.map(f => f.path)).toEqual([...paths.slice(2), paths[0]])
  expect(page.files?.at(-1)?.additions).toBe(2)
  const phone = await history.detail(id, 0, 12, true)
  expect(phone.files?.map(f => f.path)).toEqual([...paths.slice(-7), paths[0]])
})

it('ignores quoted task notices, clears killed tasks and expires old tasks only after a later completed turn', async () => {
  using home = temporary()
  const id = '12345678-1234-1234-1234-123456789abc'
  const file = join(home.path, id, '.system_generated', 'logs', 'transcript.jsonl')
  const history = nativeHistory(home.path, 'agy', () => ({ writer: null }))
  const user = { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'start' }
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL' }
  const final = { ...planner, content: 'done' }
  const task = (key: string, age = 0) => ({ type: 'GENERIC', source: 'MODEL', status: 'RUNNING',
    created_at: new Date(Date.now() - age).toISOString(), content: 'Tool is running as a background task with task id: ' + key })
  function append(...rows: unknown[]) {
    writeFileSync(file, rows.map(row => '\n' + JSON.stringify(row)).join(''), { flag: 'a' })
  }
  json(file, user)
  append({ ...task('quoted'), status: 'DONE' }, task('a'), task('b'), task('c'), task('d'),
    { ...planner, tool_calls: [{ name: 'manage_task', args: { Action: '"kill"', TaskId: '"a"' } }] },
    { type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'Task id "b" stopped\nTask id "c" killed\nTask id "d" exited' }, final)
  expect((await history.detail(id)).live?.active).toBe(false)
  append(user, task('old', 3 * 60 * 60 * 1000), final)
  expect((await history.detail(id)).live?.backgroundTasks).toBe(1)
  append(user, final)
  expect((await history.detail(id)).live?.active).toBe(false)
})

it('keeps long system notifications in one parseable recent history entry', async () => {
  using home = temporary()
  const history = nativeHistory(home.path, 'claude', () => ({ writer: null }))
  const path = join(home.path, 'projects/root/c.jsonl')
  const content = '<task-notification><status>completed</status><output-file>/tmp/log</output-file>' +
    '<summary>Built</summary><result>' + 'x'.repeat(9000) + '</result></task-notification>'
  json(path, { type: 'user', sessionId: 'c', cwd: home.path, message: { role: 'user', content } })
  const page = await history.detail('c', 0, 10, true)
  expect(page.messages).toHaveLength(1)
  expect(page.next).toBeNull()
  expect(page.messages[0].text).toHaveLength(8000)
  expect(parseSystemNotification(page.messages[0].text)).toMatchObject({ status: 'completed', summary: 'Built', outputFile: '/tmp/log' })
})

it('plans Gemini installation and upgrades with the original package manager', async () => {
  const run = async (_file: string, args: string[]) => args[0] === 'info' ?
    '{"formulae":[{"versions":{"stable":"1.1.0"}}]}' : args[0] === 'view' ? '1.1.0' : '/prefix'
  expect(await installPlan({ driver: 'gemini', action: 'install', method: 'npm' }, null, run, '/home'))
    .toMatchObject({ command: 'npm install -g @google/gemini-cli@latest', latest: '1.1.0' })
  expect(await installPlan({ driver: 'gemini', action: 'update', method: 'homebrew' }, 'homebrew', run, '/home'))
    .toMatchObject({ command: 'brew upgrade gemini-cli', latest: '1.1.0' })
})

it('uses the Gemini CLI home and its own API and Vertex variables without sending a models prompt', async () => {
  using home = temporary()
  const env = { GEMINI_CLI_HOME: home.path, GEMINI_API_KEY: 'api', GOOGLE_API_KEY: 'google',
    GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'project', GOOGLE_CLOUD_LOCATION: 'global',
    GOOGLE_APPLICATION_CREDENTIALS: '/credential' }
  const root = nativeRoot('gemini', '/home', env)
  expect(root).toBe(join(home.path, '.gemini'))
  expect(await authEnvironment('gemini', 'native_env', root, '/home', { ...env, GEMINI_HOME: '/agy', AGY_LLM_GATEWAY_API_KEY: 'other' })).toEqual(env)
  expect(await authEnvironment('gemini', 'oauth', root, '/home', env)).toEqual({ GEMINI_CLI_HOME: home.path })
  const run = vi.fn()
  expect((await cliCatalog('gemini', root, {}, run)).models).toEqual([])
  json(join(root, 'settings.json'), { model: { name: 'local' } })
  expect(await cliCatalog('gemini', root, {}, run)).toMatchObject({ defaultModel: 'local', models: [{ id: 'local' }] })
  const session = gemini.createSession({ home: home.path, stateDir: root, cwd: home.path, routeId: 'gemini', attemptId: 'probe' }, vi.fn())
  await session.initialize()
  await session.receive(classic.init[0])
  await session.receive(classic.open[0])
  const models = geminiModels(session.capabilities().models!)
  const catalog = await cliCatalog('gemini', root, { GEMINI_MODEL: 'env' }, run, models)
  expect(catalog).toMatchObject({ source: 'builtin', defaultModel: 'env' })
  expect(catalog.models.map(m => m.id)).toEqual(expect.arrayContaining(['env', 'local', 'gemini-2.5-pro']))
  expect(run).not.toHaveBeenCalled()
})

it('resolves legacy Gemini hashes only from known projects and keeps unmatched sessions read-only', async () => {
  using home = temporary()
  const cwd = '/project'
  const hash = createHash('sha256').update(cwd).digest('hex')
  const sessionId = '12345678-1234-1234-1234-123456789abc'
  const data = { sessionId, messages: [{ type: 'user', content: [{ text: 'hello' }] }, { type: 'gemini', content: 'reply' }] }
  json(join(home.path, 'tmp', hash, 'chats/session-12345678.json'), data)
  json(join(home.path, 'antigravity/brain/tmp/other/chats/session-other.json'), { ...data, sessionId: 'agy' })
  const owner = () => ({ writer: null })
  const history = nativeHistory(home.path, 'gemini', owner, [cwd])
  expect(await history.list()).toMatchObject({ sessions: [{ nativeId: sessionId, title: 'hello', cwd }] })
  expect(await history.available(sessionId)).toMatchObject({ cwd, writer: null })
  const unknown = nativeHistory(home.path, 'gemini', owner)
  expect(await unknown.detail(sessionId)).toMatchObject({ session: { cwd: 'unresolved', writer: 'unknown' },
    messages: [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'reply' }] })
  await expect(unknown.available(sessionId)).rejects.toThrow('native-busy')
})

it('reads migrated Gemini JSONL once, excludes subagents and preserves tool-only messages on both pages', async () => {
  using home = temporary()
  const project = join(home.path, 'tmp/demo')
  const file = join(project, 'chats/session-12345678.json')
  const header = { sessionId: '12345678-full', kind: 'main' }
  const tool = { type: 'gemini', id: 'call', content: '', thoughts: [{ subject: 'Plan', description: 'inspect' }],
    toolCalls: [{ name: 'read_file', description: 'file.ts', status: 'success' }] }
  json(join(home.path, 'projects.json'), { projects: { '/project': 'demo' } })
  json(file, { ...header, messages: [] })
  writeFileSync(join(project, '.project_root'), '/project\n')
  writeFileSync(file + 'l', [header, { type: 'user', content: 'start' }, tool, { type: 'gemini', content: 'done' }]
    .map(row => JSON.stringify(row)).join('\n'))
  json(join(project, 'chats/session-agent.jsonl'), { sessionId: 'child', kind: 'subagent' })
  const history = nativeHistory(home.path, 'gemini', () => ({ writer: null }))
  expect((await history.list()).sessions).toMatchObject([{ nativeId: header.sessionId, cwd: '/project' }])
  const expected = { role: 'assistant', text: '', meta: { thinking: 'Plan\ninspect',
    tools: [{ name: 'read_file', summary: 'file.ts', status: 'done' }] } }
  expect((await history.detail(header.sessionId, 1, 1)).messages).toEqual([expected])
  expect((await history.detail(header.sessionId, 0, 2, true)).messages).toMatchObject([expected, { text: 'done' }])
  writeFileSync(join(project, '.project_root'), '/different')
  await expect(history.available(header.sessionId)).rejects.toThrow('native-busy')
})
