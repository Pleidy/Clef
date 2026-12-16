import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { once } from 'node:events'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Driver } from '../packages/contracts/src/index.ts'
import { dataDirectory } from '../packages/product/src/index.ts'
import { readConfig } from '../packages/provider-admin/src/index.ts'
import { macKeychain } from '../packages/keychain/src/index.ts'

let args
try {
  args = parseArgs({ options: { service: { type: 'string' }, model: { type: 'string' } } }).values
  if (!args.service || !args.model) throw new Error('--service 和 --model 均为必填参数')
} catch (error) {
  console.error(error.message)
  console.error('用法：node scripts/verify-providers.mjs --service <Clef 模型服务名> --model <模型 ID>')
  process.exit(1)
}

const { service: serviceName, model } = args
const settings = await readConfig(join(dataDirectory(homedir()), 'settings.json'))
const service = settings.modelServices?.find(s => s.name === serviceName && s.models.includes(model))
const ref = service && settings.providerKeys?.[service.id]
const key = ref && await macKeychain().get(ref).catch(() => undefined)
const openai = key && service.protocol === 'openai-responses'
const anthropic = key && service.protocol === 'anthropic'
const provider = 'clef-verify'

// Only the loopback relay sees the service credential.
const token = randomUUID()
const agySession = randomUUID()
let httpError
const proxy = createServer((req, res) => {
  const path = req.url.split('?')[0]
  const route = path === '/v1/messages' ? anthropic :
    ['/v1/responses', '/v1/chat/completions', '/v1/models'].includes(path) ? openai : undefined
  const { authorization, 'x-api-key': apiKey } = req.headers
  if (!route || (authorization !== 'Bearer ' + token && apiKey !== token)) return res.writeHead(403).end()
  const base = new URL(service.baseUrl.replace(/\/(v1\/?)?$/, ''))
  const url = new URL(base + req.url)
  const call = request(url, { method: req.method, headers: { ...req.headers, host: base.host,
    ...(path === '/v1/chat/completions' && { 'x-opencode-session': agySession }),
    ...(apiKey && { 'x-api-key': key }), ...(authorization && { authorization: 'Bearer ' + key }) } }, upstream => {
    if (upstream.statusCode >= 400) httpError = '网关 HTTP ' + upstream.statusCode
    res.writeHead(upstream.statusCode, upstream.headers)
    upstream.pipe(res)
  })
  call.on('error', error => { httpError = error.code; res.writeHead(502).end() })
  req.pipe(call)
})
proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
const gateway = 'http://127.0.0.1:' + proxy.address().port

using scratch = mkdtempDisposableSync('/tmp/cf-verify-')
const home = realpathSync(scratch.path)
const directory = join(home, 'clef')
function config(file, data) {
  const path = join(home, file)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
  return path
}
const url = gateway + '/v1'
const { PATH } = process.env
for (const name of Object.keys(process.env)) delete process.env[name]
Object.assign(process.env, { HOME: home, TMPDIR: home, PATH, SHELL: '/bin/bash', CLEF_HOME: directory, CLEF_DATA_DIR: directory, LANG: 'en_US.UTF-8' })
const providers = Object.fromEntries(Driver.options.map(driver => [driver, { authMode: 'native_env', network: { mode: 'direct' } }]))
// DSH accepts a provider override through Clef's --patch launch.
const customProviders = openai ? [{ id: provider, driver: 'dsh', protocol: 'openai-responses', baseUrl: url,
  models: [model], defaultModel: model, network: { mode: 'direct' } }] : []
config('clef/settings.json', { providers, providerPaths: settings.providerPaths, customProviders })
if (openai) {
  config('.codex/config.toml', [
    `model_provider = "${provider}"`, 'model = ' + JSON.stringify(model), '[features]', 'shell_snapshot = false',
    `[model_providers.${provider}]`, `name = "${provider}"`, 'base_url = ' + JSON.stringify(url), 'env_key = "OPENAI_API_KEY"',
    'wire_api = "responses"', 'requires_openai_auth = false',
  ].join('\n'))
  const opencode = config('.config/opencode/opencode.json', { enabled_providers: [provider], model: provider + '/' + model,
    provider: { [provider]: { npm: '@ai-sdk/openai', name: provider, env: ['OPENCODE_API_KEY'],
      options: { baseURL: url, apiKey: '{env:OPENCODE_API_KEY}' }, models: { [model]: { name: model } } } } })
  config('.pi/agent/models.json', { providers: { [provider]: {
    baseUrl: url, api: 'openai-responses', apiKey: '$PI_API_KEY', models: [{ id: model }] } } })
  Object.assign(process.env, { OPENAI_API_KEY: token, CODEX_HOME: join(home, '.codex'),
    AGY_LLM_GATEWAY_API_KEY: token, AGY_LLM_GATEWAY_MODELS: model, AGY_LLM_GATEWAY_URL: url, AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'openai',
    OPENCODE_CONFIG: opencode, OPENCODE_API_KEY: token, PI_API_KEY: token, PI_CODING_AGENT_DIR: join(home, '.pi/agent') })
}
if (anthropic) {
  config('.claude/settings.json', { availableModels: [model] })
  Object.assign(process.env, { ANTHROPIC_API_KEY: token, ANTHROPIC_BASE_URL: gateway, ANTHROPIC_MODEL: model,
    CLAUDE_CONFIG_DIR: join(home, '.claude') })
}

const { openLedger } = await import('../packages/engine/src/ledger.ts')
const engine = await openLedger(directory, {
  reference: id => id === provider ? id : undefined, resolveSecret: async () => token,
})
const admin = async command => (await engine.admin.request({ type: 'provider.admin', requestId: randomUUID(), command })).result
async function verify(driver) {
  const info = await admin({ kind: 'inspect', driver })
  if (info.kind === 'error') return '失败 · 检测 ' + info.code
  if (!info.installed) return '未覆盖 · 未安装'
  if (!info.runnable) return '未覆盖 · 无法运行 · ' + info.reason
  const routeId = driver === 'dsh' && openai ? provider : driver
  const state = info.authorized ? '已登录' : info.environmentConfigured || routeId !== driver ? '已配置' : '未配置'
  const catalog = await admin({ kind: 'catalog', routeId })
  const selected = catalog.models?.find(m => m.id === model || m.id === provider + '/' + model)?.id
  const detail = [info.version, state, catalog.source && '模型来源 ' + catalog.source, selected ?? catalog.code ?? '无可用模型'].filter(Boolean).join(' · ')
  if (!service) return '未覆盖 · ' + detail + ' · 未找到指定的服务和模型'
  const route = driver === 'claude' ? anthropic : driver !== 'gemini' && openai
  if (key && !route) return '未覆盖 · ' + detail + ' · 此执行端未接入指定服务的协议'
  if (!key || state === '未配置') return '未覆盖 · ' + detail + ' · 缺少凭据'
  if (!selected || !catalog.source) return '失败 · ' + detail + ' · 未找到指定模型或来源'
  const projectId = join(home, 'project-' + driver)
  mkdirSync(projectId)
  const file = 'proof.txt'
  const prompt = '只使用内置的文件写入或补丁工具创建当前目录下的 proof.txt，内容为 OK。禁止 shell 和其他命令，完成后只回复 OK。'
  httpError = undefined
  const { result } = await engine.serial(() => engine.command({ type: 'command', operationId: randomUUID(), body: {
    kind: 'dispatch', runId: driver, taskId: driver, sessionId: driver === 'agy' ? agySession : undefined,
    projectId, prompt, execution: { routeId, model: selected, permissionMode: 'full-access' },
  } }))
  if (result.status !== 'accepted') return '失败 · ' + detail + ' · ' + result.reason
  for (;;) {
    const turn = engine.desktopState().turns[result.turnId]
    if (turn.status === 'waiting') return '失败 · ' + detail + ' · 执行端要求人工确认'
    if (engine.desktop.sessionSummary(result.sessionId)?.stalled) return '失败 · ' + detail + ' · 5 分钟无事件'
    if (turn.endedAt !== undefined && turn.checkpoint !== 'pending') {
      if (turn.outcome?.work !== 'succeeded') return '失败 · ' + detail + ' · ' + (httpError ?? turn.interruptionReason ?? turn.outcome?.summary ?? turn.status)
      if (!turn.outcome.summary.trim()) return '失败 · ' + detail + ' · 没有助手回复'
      if (!turn.writtenFiles?.includes(file)) return '失败 · ' + detail + ' · 未收到写文件事件'
      if (!turn.changes?.files.some(f => f.path === file && !f.possible)) return '失败 · ' + detail + ' · ' + (turn.checkpointError ?? '检查点未记录文件')
      if (readFileSync(join(projectId, file), 'utf8').trim() !== 'OK') return '失败 · ' + detail + ' · 写入内容不符'
      return '通过 · ' + detail + ' · 对话及写文件事件正常'
    }
    await sleep(200)
  }
}
try {
  for (const driver of Driver.options) {
    const result = await verify(driver).catch(e => '失败 · ' + e.message)
    let line = result.replaceAll(token, '[已隐藏]').replaceAll(home, '~')
    if (key) line = line.replaceAll(key, '[已隐藏]')
    console.log(driver, line.trim().split(/[\r\n]/)[0])
    if (result.startsWith('失败')) process.exitCode = 1
  }
} finally {
  await engine.close()
  proxy.closeAllConnections()
  proxy.close()
}
