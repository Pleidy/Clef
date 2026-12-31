import { supportsProtocol as compatible, type ApiProtocol, type Driver } from '@clef/contracts'
import type { KeyRef } from '@clef/keychain'

type Service = {
  id:string, name?:string, protocol:ApiProtocol, baseUrl:string, credentialType?:'api-key'|'bearer', models:string[]
}
type Services = {
  modelServices?: Service[]
  providerKeys?: Record<string,KeyRef>
  customProviders?: {
    id:string, driver?:Driver, defaultDriver?:Driver, runMode?:'direct'|'proxy',
    bindings?: {serviceId:string, models:string[]}[]
  }[]
}

function ensure(condition:unknown, code:string):asserts condition {
  if (!condition) throw Error(code)
}
const norm = (v:string) => v.replace(/\s/g,'').toLowerCase()

export function deleteService(settings:Services,id:string) {
  ensure(settings.modelServices && settings.modelServices.some(s=>s.id===id),'unknown-service')
  ensure(!settings.customProviders?.some(p=>p.bindings?.some(b=>b.serviceId===id)),'model-in-use')
  settings.modelServices=settings.modelServices.filter(s=>s.id!==id)
  delete settings.providerKeys?.[id]
}

export function saveService(settings: Services, data: Service & {name:string}, newKey?:KeyRef) {
  const services = settings.modelServices ??= []
  const prev = services.find(s => s.id === data.id)
  ensure(!(settings.customProviders ?? []).some(p => p.id === data.id), 'duplicate-service')
  ensure(prev || /^svc-[a-f0-9-]{36}$/.test(data.id), 'invalid-service')
  ensure(!services.some(s => s.id !== data.id && norm(s.name ?? '') === norm(data.name)), 'duplicate-service')
  ensure(newKey || !prev || !settings.providerKeys?.[data.id] || prev.baseUrl===data.baseUrl,'re-enter-key')
  data.models = [...new Set(data.models)]
  for (const p of settings.customProviders ?? []) {
    const match = p.bindings?.find(b => b.serviceId === data.id)
    if (!match) continue
    ensure(match.models.every(m => data.models.includes(m)), 'model-in-use')
    ensure(compatible(p.runMode === 'direct' ? 'direct' : p.driver ?? p.defaultDriver ?? 'direct', data.protocol), 'incompatible-service')
    if (p.bindings?.[0] === match) Object.assign(p,{ baseUrl:data.baseUrl, protocol:data.protocol, credentialType:data.credentialType })
  }
  if(newKey)(settings.providerKeys ??= {})[data.id]=newKey
  if (prev) Object.assign(prev, data)
  else services.push(data)
}
