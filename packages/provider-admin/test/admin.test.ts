import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ProviderAdminRequest, ProviderNetwork, type ProviderInspection } from '@clef/contracts'
import { claude, codex, startProvider } from '@clef/providers'
import { expect, it, vi } from 'vitest'
import {
  authEnvironment, checkExit, cliCatalog, credentialRef, endpointCatalog, gatewayGrant, installers, installPlan,
  nativeHistory, networkEnv, providerFetch, templates,
} from '../src/index.ts'

const temporary = () => mkdtempDisposableSync('/tmp/admin-')
function json(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, JSON.stringify(data), { mode: 0o600 })
}

it('separates OAuth, inherited provider variables and a private grant bound to the applied local gateway', async () => {
  using home = temporary()
  const env = { OPENAI_API_KEY: 'a', ANTHROPIC_AUTH_TOKEN: 'b', GITHUB_TOKEN: 'unrelated' }
  expect(await authEnvironment('codex', 'oauth', home.path, home.path, env)).toEqual({ CODEX_HOME: home.path })
  expect(Object.keys(await authEnvironment('claude', 'native_env', home.path, home.path, env)).sort())
    .toEqual(['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR'])
  const gateway = { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:8081', AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai' }
  expect(await authEnvironment('agy', 'native_env', home.path, home.path, { ...env, ...gateway })).toEqual(gateway)
  expect(await authEnvironment('agy', 'oauth', home.path, home.path, gateway)).toEqual({})
  const support = join(home.path, 'Library/Application Support')
  json(join(support, 'Claude/claude_desktop_config.json'), { deploymentMode: '3p' })
  json(join(support, 'Claude-3p/configLibrary/_meta.json'), { appliedId: 'local' })
  const baseUrl = 'http://127.0.0.1:8081/a'
  json(join(support, 'Claude-3p/configLibrary/local.json'), { inferenceProvider: 'gateway', inferenceGatewayBaseUrl: baseUrl })
  const file = join(home.path, '.cc-switch-clients/clef-' + createHash('sha256').update(baseUrl).digest('hex') + '.json')
  const grant = { version: 1, client: 'clef', scope: 'claude-desktop:inference', baseUrl, token: 'ccsl1_' + randomBytes(32).toString('hex') }
  json(file, grant)
  const child = await authEnvironment('claude', 'gateway', home.path, home.path, env)
  expect(child.ANTHROPIC_AUTH_TOKEN === grant.token).toBe(true)
  expect(child.NO_PROXY).toBe('127.0.0.1')
  json(file, { ...grant, baseUrl: baseUrl + '/other' })
  expect(Boolean(await gatewayGrant(home.path))).toBe(false)
  json(file, grant)
  chmodSync(file, 0o644)
  expect(Boolean(await gatewayGrant(home.path))).toBe(false)
})

it('uses a simulated package manager for install, update, failure, cancellation and post-install inspection', async () => {
  using home = temporary()
  const env = { HOME: home.path, PATH: home.path + ':/bin' }
  const npm = join(home.path, 'npm')
  writeFileSync(npm, '#!/bin/sh\necho "$$" >> "$HOME/pids"\necho "$*" >> "$HOME/args"\nexit 0\n', { mode: 0o700 })
  const inspect = vi.fn(async (driver): Promise<ProviderInspection> => ({
    driver, installed: true, source: 'npm', version: '2.1.0', environmentConfigured: false,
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
  expect(await checkExit(network, env, trace)).toEqual({ allowed: true, region: null })
  expect(trace).not.toHaveBeenCalled()
  expect(await checkExit({ ...network, exitCheck: { enabled: true, allowedRegions: ['us'], blockedRegions: [] } }, env, trace))
    .toEqual({ allowed: false, region: 'NL' })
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
  const history = nativeHistory(home.path, 'codex', owner, async () => 'tui')
  expect((await history.detail('s')).messages).toEqual([{ role: 'assistant', text: 'ok' }])
  await expect(history.available('s')).rejects.toThrow('native-busy')
  const path = join(home.path, 'projects/root/c.jsonl')
  json(path, { sessionId: 'c', cwd: home.path, entrypoint: 'sdk-cli', message: { role: 'user', content: 'hi' } })
  const before = readFileSync(path)
  const second = nativeHistory(home.path, 'claude', owner, async () => null)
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
