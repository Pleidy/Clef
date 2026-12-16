import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ApiProtocol, Driver, Execution, supportsProtocol as compatible } from '@clef/contracts'
import { hasGeminiRoute } from '../resources'
import type { Settings } from '../ports'

const id = z.string().trim().min(1)
const model = Execution.omit({ routeId: true, profile: true, transport: true }).extend({ id, alias: id, serviceId: id.optional(), guardrails: z.object({ enabled: z.boolean(), text: z.string() }).optional() }).strip()
const binding = z.object({ serviceId: id, routeId: id, models: z.array(id).min(1) })
const endpoint = z.object({
  id, name: id, protocol: ApiProtocol, baseUrl: z.url({ protocol: /^https?$/ }).refine(value => {
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash
  }),
  bindings: z.array(binding).min(1).optional(),
  runMode: z.enum(['direct', 'proxy']).optional(), defaultDriver: Driver.optional(), driver: Driver.optional(),
  defaultModel: id.optional(), credentialType: z.enum(['api-key', 'bearer']).optional(), enabled: z.boolean().optional(),
})
export const service = endpoint.pick({ id: true, name: true, protocol: true, baseUrl: true, credentialType: true }).extend({ models: z.array(id) })
export type ModelService = z.infer<typeof service>
export type Binding = z.infer<typeof binding>
export type Model = z.infer<typeof model>
export type Endpoint = z.infer<typeof endpoint>
export type ModelSettings = { profiles: Record<string, Model[]>; endpoints: Endpoint[]; services: (ModelService & { hasKey: boolean })[] }
export const edit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('service'), value: service, key: z.string().min(1).optional() }),
  z.strictObject({ kind: z.literal('runner'), id, name: id, tool: z.union([Driver, z.literal('direct')]), enabled: z.boolean(),
    bindings: z.array(binding.omit({ routeId: true })).min(1) }),
  z.strictObject({ kind: z.literal('model'), routeId: id, id, value: model.optional() }),
  z.strictObject({ kind: z.literal('endpoint'), id, enabled: z.boolean().optional() }),
])
export type ModelEdit = z.infer<typeof edit>
export function updateModels(settings: Settings, edit: ModelEdit) {
  if (edit.kind === 'service') return saveService(settings, edit.value)
  if (edit.kind === 'runner') return saveRunner(settings, edit)
  if (edit.kind === 'endpoint') {
    const endpoints = settings.customProviders ??= []
    const found = endpoints.find(p => p.id === edit.id)
    ensure(found, 'unknown-route')
    if (edit.enabled === undefined) {
      settings.customProviders = endpoints.filter(p => p !== found)
      delete settings.providerKeys?.[edit.id]
    } else found.enabled = edit.enabled
  } else {
    const driver = Driver.safeParse(edit.routeId)
    const provider = driver.success && !(driver.data === 'gemini' && hasGeminiRoute(settings.customProviders)) ? ((settings.providers ??= {})[driver.data] ??= {}) :
      settings.customProviders?.find(p => p.id === edit.routeId)
    if (!provider) throw Error('unknown-route')
    const profiles = provider.modelProfiles ??= []
    const current = profiles.find(p => p.id === edit.id)
    ensure(edit.value || edit.id !== 'default', 'default-required')
    if (edit.value) {
      const next = edit.value
      const names = [norm(next.id),norm(next.alias)]
      ensure(edit.id === next.id && !/[「」]/.test(next.alias) && !profiles.some(p => p !== current &&
        (names.includes(norm(p.alias)) || names.includes(norm(p.id)))), 'duplicate-profile')
      const target = settings.customProviders?.find(p => p.id === edit.routeId)
      if (target?.bindings) {
        const binding = target.bindings.find(b => (!next.serviceId || b.serviceId === next.serviceId) && next.model && b.models.includes(next.model))
        ensure(binding, 'invalid-model')
        next.serviceId = binding.serviceId
        if (next.id === 'default') target.defaultModel = next.model
      }
    }
    if (!edit.value) provider.modelProfiles = profiles.filter(p => p !== current)
    else if (current) Object.assign(current, { model: undefined, effort: undefined, permissionMode: undefined }, edit.value)
    else profiles.push(edit.value)
  }
}


function ensure(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code)
}
const norm = (v: string) => v.replace(/\s/g, '').toLowerCase()

export function modelSettings(source: Settings): ModelSettings {
  const settings = structuredClone(source)
  settings.customProviders = settings.customProviders?.filter(p => p.bindings?.length)
  const routes = [...Driver.options.filter(id => id !== 'gemini' || !hasGeminiRoute(source.customProviders)).map(id => ({ id, ...settings.providers?.[id] })), ...settings.customProviders ?? []]
  return {
    profiles: Object.fromEntries(routes.map(p => [p.id, (p.modelProfiles ?? []).map(v => model.parse(v))])),
    endpoints: (settings.customProviders ?? []).map(p => endpoint.parse({ ...p, name: p.name || p.id })),
    services: (settings.modelServices ?? []).map(s => ({ ...service.parse(s), hasKey: !!settings.providerKeys?.[s.id] })),
  }
}

function saveService(settings: Settings, data: ModelService) {
  const services = settings.modelServices ??= []
  const prev = services.find(s => s.id === data.id)
  ensure(!(settings.customProviders ?? []).some(p => p.id === data.id), 'duplicate-service')
  ensure(prev || /^svc-[a-f0-9-]{36}$/.test(data.id), 'invalid-service')
  ensure(!services.some(s => s.id !== data.id && norm(s.name) === norm(data.name)), 'duplicate-service')
  data.models = [...new Set(data.models)]
  for (const p of settings.customProviders ?? []) {
    const match = p.bindings?.find(b => b.serviceId === data.id)
    if (!match) continue
    ensure(match.models.every(m => data.models.includes(m)), 'model-in-use')
    ensure(compatible(p.runMode === 'direct' ? 'direct' : p.driver ?? p.defaultDriver ?? 'direct', data.protocol), 'incompatible-service')
    if (p.bindings?.[0] === match) Object.assign(p,{ baseUrl:data.baseUrl, protocol:data.protocol, credentialType:data.credentialType })
  }
  if (prev) Object.assign(prev, data)
  else services.push(data)
}

function saveRunner(settings: Settings, data: Extract<ModelEdit,{kind:'runner'}>) {
  const list = settings.customProviders ??= []
  const found = list.find(p => p.id === data.id)
  const names = [norm(data.id), norm(data.name)]
  ensure(!settings.modelServices?.some(s => s.id === data.id), 'duplicate-route')
  ensure(found || !/--svc-[0-9a-f]{12}$/.test(data.id) && /^[a-zA-Z0-9_.-]+$/.test(data.id) && !['.','..','__proto__','constructor','prototype'].includes(data.id), 'invalid-route')
  ensure(![...Driver.options,'antigravity'].some(d => names.includes(d) && !(d === 'gemini' && found && hasGeminiRoute([found]))) &&
    !list.some(p => p !== found && (names.includes(norm(p.name || p.id)) || names.includes(norm(p.id)) ||
    p.bindings?.some(b => b.routeId === data.id))), 'duplicate-route')
  ensure(new Set(data.bindings.map(b => b.serviceId)).size === data.bindings.length, 'duplicate-binding')
  const bindings = data.bindings.map(({serviceId,models}) => {
    const s = settings.modelServices?.find(m => m.id === serviceId)
    ensure(s && compatible(data.tool, s.protocol) && models.every(m => s.models.includes(m)), 'invalid-binding')
    const old = found?.bindings?.find(b => b.serviceId === serviceId)
    // A new service gets its own stable CLI state directory, even for identical model IDs.
    return { serviceId, routeId: old && (old.routeId !== data.id || data.bindings.length === 1) ? old.routeId : data.id + '--svc-' + randomUUID().replaceAll('-','').slice(0,12), models:[...new Set(models)] }
  })
  const first = settings.modelServices!.find(m => m.id === bindings[0].serviceId)!
  const profiles = found?.modelProfiles ?? []
  const primary = profiles.find(p => p.id === 'default')
  if (!primary) profiles.unshift({ id:'default', alias:'默认', serviceId:bindings[0].serviceId,
    model:bindings[0].models[0] })
  for (const p of profiles) {
    if (!p.model) continue
    const item = bindings.find(b => (!p.serviceId || b.serviceId === p.serviceId) && b.models.includes(p.model!))
    ensure(item, 'model-in-use')
    p.serviceId = item.serviceId
  }
  const entry = { id:data.id, name:data.name, enabled:data.enabled, bindings, modelProfiles:profiles,
    baseUrl:first.baseUrl, protocol:first.protocol, credentialType:first.credentialType, defaultModel:primary?.model ?? bindings[0].models[0],
    runMode:data.tool === 'direct' ? 'direct' as const : 'proxy' as const, driver:data.tool === 'direct' ? undefined : data.tool, defaultDriver:undefined }
  if (found) Object.assign(found, entry)
  else list.push(entry)
}

