import { randomUUID } from 'node:crypto'
import { saveService, deleteService } from '@clef/provider-admin'
import { keychainServices, type macKeychain } from '@clef/keychain'
import type { Catalog, PhoneAction, CatalogModel, PhoneRoute } from '@clef/contracts'
import type { Settings } from '../../provider-env/settings.ts'

type Runner = NonNullable<Settings['customProviders']>[number]
type Binding = NonNullable<Runner['bindings']>[number]
type Model = NonNullable<PhoneRoute['models']>[number]

export function boundModels(config: Settings, runner: Runner, binding: Binding, remote: CatalogModel[] = []): Model[] {
  const service = config.modelServices?.find(s => s.id === binding.serviceId)
  if (!service) return []
  const source = runner.bindings?.[0]?.serviceId
  const configured = source === binding.serviceId ? runner.models : undefined
  const models: Model[] = []
  for (const id of binding.models) {
    if (!service.models.includes(id)) continue
    const local = configured?.find((m): m is CatalogModel => typeof m !== 'string' && m.id === id)
    const listed = remote.find(m => m.id === id)
    const efforts = listed?.efforts.length ? listed.efforts : local?.efforts ?? []
    const fast = listed?.fast ?? local?.fast
    models.push({ id, serviceId: service.id, label: service.name ? id + ' · ' + service.name : id,
      efforts, ...(fast !== undefined && { fast }) })
  }
  return models
}

export function phoneServices(config:Settings): NonNullable<Catalog['modelServices']> {
  return (config.modelServices ?? []).map(({id,name,baseUrl,protocol,credentialType,models})=>({
    id,name:name || id,baseUrl,models,protocol:protocol==='anthropic'?'anthropic-messages':protocol,
    credentialType:credentialType ?? (protocol==='anthropic'?'api-key':'bearer'),hasKey:!!config.providerKeys?.[id],
  }))
}

export type ServiceSync = {keys:ReturnType<typeof macKeychain>, changed():void}
type ServiceAction = Extract<PhoneAction,{kind:'saveService'|'deleteService'|'pullServiceKey'|'pushServiceKey'}>

export async function serviceAction(action:ServiceAction, admin:{read():Settings,save(config:Settings):void},
  sync:ServiceSync, guard:()=>void) {
  guard()
  const config=admin.read()
  const id='service' in action?action.service.id:action.id
  const old=config.providerKeys?.[id]
  if(action.kind==='pullServiceKey'){
    const service=config.modelServices?.find(s=>s.id===id)
    if(service?.baseUrl!==action.baseUrl || old?.service!==keychainServices.provider)throw Error('请核对电脑上的服务地址与密钥')
    const key=await sync.keys.get(old)
    guard()
    return {key}
  }
  const ref=action.kind==='pushServiceKey'?{service:keychainServices.provider,account:id+'-'+randomUUID()}:undefined
  if(action.kind==='deleteService')deleteService(config,id)
  else {
    const {protocol,...service}=action.service
    saveService(config,{...service,protocol:protocol==='anthropic-messages'?'anthropic':protocol},ref)
  }
  if(ref && action.kind==='pushServiceKey'){
    await sync.keys.set(ref,action.key)
    try {
      guard()
      admin.save(config)
    } catch(error){
      await sync.keys.delete?.(ref)
      throw error
    }
  } else admin.save(config)
  sync.changed()
  if((ref || action.kind==='deleteService') && old?.service===keychainServices.provider)await sync.keys.delete?.(old)
  return {id}
}
