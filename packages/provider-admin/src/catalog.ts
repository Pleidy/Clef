import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { AdminResult, ApiProtocol, CatalogModel, Driver } from '@clef/contracts'
import { agy, claude, codex, orderedEfforts } from '@clef/providers'
import { readConfig } from './auth.ts'
import { AdminError, providerFetch } from './network.ts'

export const templates: Extract<AdminResult, { kind: 'list' }>['templates'] = [
  { id: 'deepseek', name: 'DeepSeek', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic',
    models: ['deepseek-v4-pro', 'deepseek-flash'], defaultDriver: 'claude' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1', models: [], defaultDriver: 'codex' },
  { id: 'anthropic', name: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: [], defaultDriver: 'claude' },
]

export type Catalog = Extract<AdminResult, { kind: 'catalog' }>
export type Endpoint = {
  protocol: ApiProtocol
  baseUrl: string
  credentialType?: 'api-key' | 'bearer'
  models?: (string | CatalogModel)[]
  defaultModel?: string
}

type ListedModel = {
  id: string
  name?: string
  display_name?: string
  efforts?: string[]
  supported_reasoning_efforts?: string[]
  capabilities?: { reasoning?: { supported?: boolean; effort?: string[] } }
  fast?: boolean
}

const plain = (id: string): CatalogModel => ({ id, label: id, efforts: [] })
const fast = (available: boolean) => available ? { fast: true } : {}

// Only GET the catalog. A listed model is not proof of an inference entitlement.
export async function endpointCatalog(routeId: string, endpoint: Endpoint, key: string | undefined,
  env: Record<string, string>, model?: string, request = providerFetch, fallbackEfforts?: string[]): Promise<Catalog> {
  const { protocol, defaultModel } = endpoint
  const base = new URL(endpoint.baseUrl)
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new AdminError('invalid-endpoint')
  }
  const path = base.href.replace(/\/+$/, '')
  const url = path + (protocol === 'openai-responses' || /\/v1$/i.test(path) ? '/models' : '/v1/models')
  const headers: Record<string, string> = {}
  if (protocol === 'anthropic') headers['anthropic-version'] = '2023-06-01'
  if (key) {
    if (protocol === 'anthropic' && endpoint.credentialType !== 'bearer') headers['x-api-key'] = key
    else headers.Authorization = 'Bearer ' + key
  }
  const response = await request(url, { headers, signal: AbortSignal.timeout(6000) }, env)
  const models = new Map<string, CatalogModel>()
  const declared = new Set<string>()
  if (response.ok) {
    const data = (await response.json()).data as ListedModel[]
    if (!Array.isArray(data)) throw new AdminError('invalid-catalog')
    for (const item of data) {
      if (typeof item.id !== 'string' || !item.id) continue
      const reasoning = item.capabilities?.reasoning
      if (reasoning !== undefined) declared.add(item.id)
      const levels = reasoning?.supported === false ? [] :
        [reasoning?.effort, item.efforts, item.supported_reasoning_efforts].find(v => Array.isArray(v) && v.length)
      const value = { id: item.id, label: item.display_name || item.name || item.id,
        efforts: orderedEfforts(levels), ...fast(item.fast === true) }
      if (!key || !JSON.stringify(value).includes(key)) models.set(item.id, value)
    }
  } else await response.body?.cancel()
  const modelListed = model && response.ok ? models.has(model) : null
  for (const configured of endpoint.models ?? []) {
    const item = typeof configured === 'string' ? plain(configured) : configured
    const listed = models.get(item.id)
    if (!listed) models.set(item.id, { id: item.id, label: item.label || item.id, efforts: orderedEfforts(item.efforts), ...fast(item.fast === true) })
    else if (!declared.has(item.id) && !listed.efforts.length) listed.efforts = orderedEfforts(item.efforts)
  }
  for (const model of models.values()) {
    if (!declared.has(model.id) && !model.efforts.length && fallbackEfforts?.length) {
      model.efforts = orderedEfforts(fallbackEfforts)
    }
  }
  return { kind: 'catalog', routeId, source: 'models', models: [...models.values()], defaultModel,
    updatedAt: Date.now(), authorized: [401, 403].includes(response.status) ? false : response.ok && key ? true : null,
    httpStatus: response.status, modelListed, modelUsable: null }
}

export function geminiModels(ids: string[]) {
  return ids.length ? { source: 'acp', ids } : {
    source: 'builtin', ids: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-3-pro-preview'],
  }
}

export async function cliCatalog(driver: Driver, root: string, env: Record<string, string>,
  run: (args: string[]) => Promise<string>, discovered?: { source: string; ids: string[] }): Promise<Catalog> {
  const result: Catalog = { kind: 'catalog', routeId: driver, source: 'cli', updatedAt: Date.now(),
    authorized: null, modelListed: null, modelUsable: null, models: [] }
  if (driver === 'codex') {
    const config = await readConfig(join(root, 'config.toml'))
    const cache = await readConfig(join(root, 'models_cache.json'))
    const models = cache.models ?? []
    result.defaultModel = config.profiles?.[config.profile]?.model ?? config.model
    result.source = !models.length && result.defaultModel ? 'config.toml' : 'models_cache.json'
    result.models = codex.listModels(models).map(model => {
      const raw = models.find((m: { slug: string }) => m.slug === model.id)
      return { ...model, efforts: orderedEfforts(model.efforts), ...fast(raw.supports_fast_mode ||
        raw.additional_speed_tiers?.includes('fast') || raw.service_tiers?.some((t: string | { id?: string; name?: string }) =>
          typeof t === 'string' ? t === 'fast' : t.id === 'fast' || t.id === 'priority' || /^fast$/i.test(t.name ?? ''))) }
    })
  } else if (driver === 'claude') {
    const dir = join(root, 'cache/model-catalog')
    const files = await readdir(dir).catch(() => [])
    const catalogs = await Promise.all(files.filter(f => f.endsWith('.json')).map(async name => {
      const file = join(dir, name)
      const data = await readConfig(file)
      return { data, time: Number(data.fetchedAt) || (await stat(file)).mtimeMs }
    }))
    const cache = catalogs.sort((a, b) => b.time - a.time).find(c => c.data.catalog?.config?.models?.length)
    const config = await readConfig(join(root, 'settings.json'))
    result.defaultModel = env.ANTHROPIC_MODEL || config.env?.ANTHROPIC_MODEL || config.model
    result.source = cache ? 'model-catalog' : 'cli'
    const backend = ['bedrock', 'vertex', 'foundry'].find(name =>
      /^(1|true)$/i.test(env['CLAUDE_CODE_USE_' + name.toUpperCase()] ?? config.env?.['CLAUDE_CODE_USE_' + name.toUpperCase()] ?? ''))
    result.models = claude.listModels(cache?.data, backend).map(model => {
      const raw = cache?.data.catalog.config.models.find((m: CatalogModel) => m.id === model.id)
      return { ...model, ...fast(raw?.runtime?.supports_fast_mode || raw?.supports_fast_mode) }
    })
    if (Array.isArray(config.availableModels)) {
      result.source = 'settings.json'
      result.models = config.availableModels.map((id: string) => result.models.find(m => m.id === id) ?? plain(id))
    }
  } else if (driver === 'gemini') {
    const config = await readConfig(join(root, 'settings.json'))
    const configured = typeof config.model === 'string' ? config.model : config.model?.name
    result.defaultModel = env.GEMINI_MODEL || configured
    result.source = discovered?.source ?? 'settings.json'
    const ids = new Set<string>([env.GEMINI_MODEL, configured, ...discovered?.ids ?? []].filter(Boolean))
    result.models = [...ids].map(plain)
  } else if (driver === 'agy') {
    result.models = agy.listModels(stripVTControlCharacters(await run(['models'])))
  } else if (driver === 'dsh') {
    const config = await run(['--profile', 'headless', '--dump-config'])
    const section = config.split(/^\s*- id:/m).find(part => /^\s*agent-default-model\s/.test(part))
    const provider = section?.match(/^\s+provider:\s*['"]?([\w.:-]+)/m)?.[1]
    const model = section?.match(/^\s+model:\s*['"]?([\w./:-]+)/m)?.[1]
    if (provider && model) result.defaultModel = provider + '/' + model
  } else if (driver === 'opencode' || driver === 'pi') {
    const output = await run(driver === 'pi' ? ['--list-models'] : ['models'])
    for (const line of stripVTControlCharacters(output).trim().split(/\r?\n/)) {
      const [first, second, context] = line.trim().replace(/^[*•]\s+/, '').split(/\s+/)
      if (driver === 'pi' && /^\d/.test(context)) result.models.push(plain(first + '/' + second))
      if (driver === 'opencode' && first.includes('/')) result.models.push(plain(first))
    }
  }
  if (result.defaultModel && !result.models.some(m => m.id === result.defaultModel)) result.models.unshift(plain(result.defaultModel))
  return result
}
