import { uuid } from 'expo'
import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import type { Catalog, PhoneService } from '@clef/contracts'
import { orderedEfforts } from '../../../packages/providers/src/efforts.ts'
import { randomId } from './crypto'

export type DirectChoice = { id:string, model:string, effort?:string, fast?:boolean }
export type DirectPrefs = { chatMode?:'direct'|'mac', ephemeralMode?:'direct'|'mac', chat?:DirectChoice, ephemeral?:DirectChoice }
export type DirectCapability = { efforts:string[], fast:boolean, declared?:boolean }
export type DirectModel = PhoneService & {
  selectedModels?:string[]
  modelsRefreshed?:boolean
  source:'local'|'sync', host?:string, hasKey:boolean, hasRemoteKey:boolean, isDefault:boolean
}
type Legacy = {id:string,name:string,baseUrl:string,model:string,protocol:'openai'|'anthropic',isDefault:boolean}
export type DirectMessage = {
  id:string, role:'user'|'assistant', text:string, createdAt:number, error?:string, images?:string[]
}
export type LocalChat = {
  id:string, title:string, modelId:string, model?:string, effort?:string, fast?:boolean,
  updatedAt:number, pinned:boolean, archived:boolean, messages:DirectMessage[]
}
export const serviceId=()=> 'svc-'+uuid.v4()

export function serviceHostname(baseUrl:string){
  try{return new URL(baseUrl).hostname || baseUrl}
  catch{return baseUrl}
}

function isOpenCode(url:string){
  try{
    const {hostname}=new URL(url)
    return hostname==='opencode.ai' || hostname.endsWith('.opencode.ai')
  }catch{return false}
}

export function directModelCapability(service:DirectModel,modelId:string,catalog?:Catalog,live?:Record<string,DirectCapability>):DirectCapability{
  if(live?.[modelId])return live[modelId]
  const family=service.protocol==='anthropic-messages'?'claude':'codex'
  let serviceMatch:NonNullable<NonNullable<Catalog['routes']>[number]['models']>[number]|undefined
  let builtinMatch:NonNullable<NonNullable<Catalog['routes']>[number]['models']>[number]|undefined
  for(const route of catalog?.routes ?? []){
    serviceMatch??=route.models?.find(m=>m.serviceId===service.id && m.id===modelId)
    if(!builtinMatch && (route.id===family || route.driver===family))
      builtinMatch=route.models?.find(m=>!m.serviceId && m.id===modelId)
  }
  if(serviceMatch && (serviceMatch.efforts.length || serviceMatch.fast!=null))
    return {efforts:serviceMatch.efforts,fast:!!serviceMatch.fast || !!builtinMatch?.fast,declared:true}
  if(builtinMatch && (builtinMatch.efforts.length || builtinMatch.fast!=null))
    return {efforts:builtinMatch.efforts,fast:!!builtinMatch.fast,declared:true}
  const efforts=/embedding|tts|whisper|dall-e|moderation/i.test(modelId)?[]:
    ['low','medium','high',service.protocol==='anthropic-messages'?'max':'xhigh']
  return {efforts,fast:false,declared:false}
}

export function normalizeSelectedModels(models:string[],selected?:string[]):string[]|undefined{
  const ids=new Set(selected?.filter(id=>models.includes(id)))
  return ids.size?[...ids]:undefined
}

export function shownModels(service:Pick<DirectModel,'models'|'selectedModels'>):string[]{
  return normalizeSelectedModels(service.models,service.selectedModels) ?? []
}

export function defaultServiceModel(service:Pick<DirectModel,'models'|'selectedModels'>):string|undefined{
  return shownModels(service)[0]
}

export function toggleModelSelection(models:string[],selected:string[],target:string):string[]{
  if(selected.includes(target))return selected.filter(id=>id!==target)
  return models.includes(target)?[...selected,target]:selected
}

export function visibleModels(models:string[],query:string,expanded:boolean){
  const term=query.trim().toLowerCase()
  if(term)return models.filter(id=>id.toLowerCase().includes(term))
  return expanded?models:models.slice(0,4)
}

export function addModels(models:string[],input:string){
  const ids=input.split(/[,，\n]/).map(id=>id.trim()).filter(Boolean)
  return [...new Set([...models,...ids])]
}

const key=(id:string)=>'clef.direct.key.'+id
const access={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY}
export const serviceKey=(id:string)=>SecureStore.getItemAsync(key(id),access)

function serviceHeaders(config:PhoneService, token:string, json=true) {
  const anthropic=config.protocol==='anthropic-messages'
  const headers:Record<string,string>=json?{'Content-Type':'application/json'}:{}
  if(anthropic)headers['anthropic-version']='2023-06-01'
  if(anthropic && config.credentialType==='api-key')headers['x-api-key']=token
  else headers.Authorization='Bearer '+token
  return headers
}

async function httpError(response:Response) {
  let detail=''
  try {
    const raw=typeof response.text==='function'?await response.text():''
    if(raw){
      try {
        const parsed=JSON.parse(raw)
        detail=String(parsed?.error?.message ?? parsed?.message ?? parsed?.detail ?? '').trim()
      } catch { detail=raw.trim() }
    }
  } catch {}
  const suffix=detail ? ' · '+detail.replace(/\s+/g,' ').slice(0,120) : ''
  return Error('请求失败 · HTTP '+response.status+suffix)
}

function responsesText(data:{output?:{content?:{type:string,text?:string}[]}[]}) {
  return data.output?.flatMap(item=>item.content?.filter(b=>b.type==='output_text').map(b=>b.text ?? '') ?? []).join('') ?? ''
}

function parseResponsesSSE(raw:string) {
  let delta='', completed=''
  for(const line of raw.split('\n')){
    const trimmed=line.trim()
    if(!trimmed.startsWith('data:'))continue
    const payload=trimmed.slice(5).trim()
    if(!payload || payload==='[DONE]')continue
    try {
      const event=JSON.parse(payload)
      if(event.type==='response.output_text.delta' && typeof event.delta==='string')delta+=event.delta
      else if(event.type==='response.completed' && event.response)completed=responsesText(event.response)
    } catch {}
  }
  return delta || completed
}

async function requestModels(config:PhoneService, signal?:AbortSignal, apiKey?:string) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const base=config.baseUrl.replace(/\/+$/,'')
  const url=base+(config.protocol==='openai-responses' || /\/v1$/i.test(base)?'/models':'/v1/models')
  const response=await fetch(url,{method:'GET',headers:serviceHeaders(config,token,false),signal})
  return {response,token}
}

export async function fetchDirectModels(config:PhoneService,signal?:AbortSignal,apiKey?:string):Promise<{models:string[],capabilities:Record<string,DirectCapability>}>{
  const {response}=await requestModels(config,signal,apiKey)
  if(!response.ok)throw await httpError(response)
  const models=new Set<string>()
  const capabilities:Record<string,DirectCapability>={}
  for(const item of (await response.json()).data){
    if(typeof item.id!=='string' || !item.id)continue
    models.add(item.id)
    const reasoning=item.capabilities?.reasoning
    const levels=[reasoning?.effort,item.efforts,item.supported_reasoning_efforts]
    if([reasoning,...levels,item.fast,item.supports_fast_mode,
      item.additional_speed_tiers,item.service_tiers].every(v=>v===undefined))continue
    const fast=item.fast===true || item.supports_fast_mode===true || item.additional_speed_tiers?.includes('fast') ||
      item.service_tiers?.some((t:string|{id?:string,name?:string})=>typeof t==='string'?t==='fast' || t==='priority':
        t.id==='fast' || t.id==='priority' || /^fast$/i.test(t.name ?? ''))
    const efforts=reasoning?.supported===false?[]:orderedEfforts(levels.find(v=>Array.isArray(v) && v.length))
    capabilities[item.id]={efforts,fast:!!fast,declared:true}
  }
  if(!models.size)throw Error('服务未返回模型列表')
  return {models:[...models],capabilities}
}

export async function fetchDirectCapabilities(config:PhoneService,signal?:AbortSignal,apiKey?:string):Promise<Record<string,DirectCapability>>{
  try{return (await fetchDirectModels(config,signal,apiKey)).capabilities}
  catch{return {}}
}

export async function testDirect(config:PhoneService, signal?:AbortSignal, apiKey?:string) {
  const {response,token}=await requestModels(config,signal,apiKey)
  if(response.ok)return
  if(response.status===404 || response.status===405){
    await requestDirect(config,[{role:'user',text:'ping'}],signal,token)
    return
  }
  throw await httpError(response)
}

export async function requestDirect(config:PhoneService, messages:Pick<DirectMessage,'role'|'text'|'images'>[],
  signal?:AbortSignal, apiKey?:string, model=config.models[0], options?:{effort?:string,fast?:boolean,sessionId?:string}) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const anthropic=config.protocol==='anthropic-messages'
  const responses=config.protocol==='openai-responses'
  const base=config.baseUrl.replace(/\/+$/,'')
  const path=anthropic?'/messages':responses?'/responses':'/chat/completions'
  const url=(anthropic?base.replace(/\/v1(?:\/messages)?$/i,'')+'/v1':base+(/\/v1$/i.test(base)?'':'/v1'))+path
  const headers=serviceHeaders(config,token,true)
  const {effort,fast,sessionId}=options ?? {}
  if(isOpenCode(url))headers['x-opencode-session']=sessionId?.startsWith('ses_')?sessionId:'ses_'+(sessionId || config.id)
  const input=messages.map(({role,text,images})=>{
    if(!images?.length)return {role,content:text}
    const content=images.map(data=>anthropic?
      {type:'image',source:{type:'base64',media_type:'image/jpeg',data}}:responses?
      {type:'input_image',image_url:'data:image/jpeg;base64,'+data}:
      {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data}})
    return {role,content:text?[...content,{type:responses?'input_text':'text',text}]:content}
  })
  const body={model,stream:responses,...(responses?{input,store:false}:{messages:input}),...(anthropic && {max_tokens:4096}),
    ...(effort && (responses?{reasoning:{effort}}:anthropic?{output_config:{effort}}:{reasoning_effort:effort})),
    ...(fast===true && !anthropic && {service_tier:'priority'})}
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal})
  if(!response.ok)throw await httpError(response)
  if(responses){
    const raw=typeof response.text==='function'?await response.text():JSON.stringify(await response.json())
    const answer=raw.trimStart().startsWith('{') ? responsesText(JSON.parse(raw)) : parseResponsesSSE(raw)
    if(!answer)throw Error('服务未返回回复正文')
    return answer
  }
  const data=await response.json()
  const answer=anthropic ? data.content?.filter((b:{type:string})=>b.type==='text').map((b:{text:string})=>b.text).join('') :
    data.choices?.[0]?.message?.content
  if(!answer)throw Error('服务未返回回复正文')
  return answer as string
}

export class Direct {
  private configs=new File(Paths.document,'direct-models.json')
  private history=new File(Paths.document,'direct-chats.json')
  private temporaryFile=new File(Paths.document,'direct-temporary.json')
  private prefsFile=new File(Paths.document,'direct-prefs.json')
  prefs:DirectPrefs=this.prefsFile.exists?JSON.parse(this.prefsFile.textSync()):{}
  models:DirectModel[]=[]
  capabilities=new Map<string,Record<string,DirectCapability>>()
  chats:LocalChat[]=this.history.exists?JSON.parse(this.history.textSync()):[]
  active?:LocalChat
  temporary?:LocalChat=this.temporaryFile.exists?JSON.parse(this.temporaryFile.textSync()):undefined
  drafts=new Map<string,{text:string,photo?:string}>()
  requests=new Map<string,AbortController>()
  constructor(private changed:()=>void){
    if(!this.configs.exists)return
    const saved:(DirectModel|Legacy)[]=JSON.parse(this.configs.textSync())
    const migrated:string[]=[]
    this.models=saved.map(m=>{
      if('models' in m)return m
      const id=serviceId()
      const secret=SecureStore.getItem(key(m.id),access)
      if(secret)SecureStore.setItem(key(id),secret,access)
      migrated.push(m.id)
      for(const chat of this.chats)if(chat.modelId===m.id){chat.modelId=id;chat.model=m.model}
      const anthropic=m.protocol==='anthropic'
      return {id,name:m.name,baseUrl:m.baseUrl,models:[m.model],isDefault:m.isDefault,source:'local',
        protocol:anthropic?'anthropic-messages':'openai-chat',credentialType:anthropic?'api-key':'bearer',
        hasKey:!!secret,hasRemoteKey:false}
    })
    if(migrated.length){
      this.configs.writeSync(JSON.stringify(this.models))
      this.history.writeSync(JSON.stringify(this.chats))
      for(const id of migrated)void SecureStore.deleteItemAsync(key(id),access)
    }
  }
  get defaultModel(){
    return this.models.find(m=>m.isDefault && m.hasKey && shownModels(m).length>0) ??
      this.models.find(m=>m.hasKey && shownModels(m).length>0) ??
      this.models.find(m=>m.isDefault && m.hasKey) ?? this.models.find(m=>m.hasKey)
  }
  remember(bucket:'chat'|'ephemeral',choice:DirectChoice){
    this.prefs[bucket]=choice
    this.prefsFile.writeSync(JSON.stringify(this.prefs))
    this.changed()
  }
  rememberChatMode(mode:'direct'|'mac'){
    this.prefs.chatMode=mode
    this.prefsFile.writeSync(JSON.stringify(this.prefs))
    this.changed()
  }
  rememberEphemeralMode(mode:'direct'|'mac'){
    this.prefs.ephemeralMode=mode
    this.prefsFile.writeSync(JSON.stringify(this.prefs))
    this.changed()
  }
  resolveChoice(bucket:'chat'|'ephemeral'):DirectChoice|undefined{
    const choice=this.prefs[bucket]
    if(!choice)return
    const service=this.models.find(m=>m.id===choice.id && m.hasKey)
    if(!service)return
    if(shownModels(service).includes(choice.model))return choice
    const model=defaultServiceModel(service)
    if(model)return {id:service.id,model}
  }
  private store(models:DirectModel[]){
    this.models=models
    this.configs.writeSync(JSON.stringify(models))
    this.changed()
  }
  sync(host:string,services:NonNullable<Catalog['modelServices']>){
    const next=this.models.filter(m=>m.host!==host || services.some(s=>s.id===m.id))
    for(const m of this.models)if(!next.includes(m)){
      this.capabilities.delete(m.id)
      void SecureStore.deleteItemAsync(key(m.id),access)
    }
    for(const {hasKey:hasRemoteKey,...service} of services){
      const index=next.findIndex(m=>m.id===service.id)
      const old=next[index]
      const hasKey=!!old?.hasKey && old.baseUrl===service.baseUrl
      if(old?.hasKey && !hasKey)void SecureStore.deleteItemAsync(key(service.id),access)
      const keep=old?.modelsRefreshed && old.baseUrl===service.baseUrl && old.protocol===service.protocol
      const models=keep?old.models:service.models
      const model:DirectModel={...service,models,source:'sync',host,hasRemoteKey,hasKey,isDefault:!!old?.isDefault,
        selectedModels:normalizeSelectedModels(models,old?.selectedModels),modelsRefreshed:keep || undefined}
      if(JSON.stringify(old)===JSON.stringify(model))continue
      this.capabilities.delete(service.id)
      if(old)next[index]=model
      else next.push(model)
    }
    if(next.length!==this.models.length || next.some((m,i)=>m!==this.models[i]))this.store(next)
  }
  async saveModel({id,name,protocol,baseUrl,models,credentialType}:PhoneService,apiKey:string,selectedModels?:string[],modelsRefreshed?:boolean){
    const old=this.models.find(m=>m.id===id)
    if(!apiKey && old?.hasKey && old.baseUrl!==baseUrl)throw Error('服务地址已改变，请重新输入密钥')
    if(apiKey)await SecureStore.setItemAsync(key(id),apiKey,access)
    if(!modelsRefreshed)this.capabilities.delete(id)
    const service:DirectModel={id,name,protocol,baseUrl,models,credentialType,isDefault:true,
      selectedModels:normalizeSelectedModels(models,selectedModels ?? old?.selectedModels),
      modelsRefreshed:old && (old.baseUrl!==baseUrl || old.protocol!==protocol)?undefined:modelsRefreshed || old?.modelsRefreshed,
      source:old?.source ?? 'local',host:old?.host,hasKey:!!apiKey || !!old?.hasKey,hasRemoteKey:!!old?.hasRemoteKey}
    this.store([service,...this.models.filter(m=>m.id!==id).map(m=>({...m,isDefault:false}))])
  }
  updateServiceModels(id:string,models:string[],selectedModels:string[],modelsRefreshed?:boolean){
    this.store(this.models.map(m=>m.id===id?{...m,models,selectedModels:normalizeSelectedModels(models,selectedModels),modelsRefreshed}:m))
  }
  async deleteModel(id:string){
    await SecureStore.deleteItemAsync(key(id),access)
    this.capabilities.delete(id)
    const models=this.models.filter(m=>m.id!==id)
    if(models.length)models[0].isDefault=true
    this.store(models)
  }
  open(chat?:LocalChat){
    this.active=chat
    this.changed()
  }
  create(modelId:string,temporary=false,choice?:DirectChoice){
    const chat:LocalChat={id:randomId(),modelId:choice?.id ?? modelId,model:choice?.model,effort:choice?.effort,fast:choice?.fast,
      title:'新建聊天',updatedAt:Date.now(),pinned:false,archived:false,messages:[]}
    if(temporary){
      if(this.temporary){
        this.requests.get(this.temporary.id)?.abort()
        this.drafts.delete(this.temporary.id)
      }
      this.temporary=chat
      this.temporaryFile.writeSync(JSON.stringify(chat))
    } else this.chats=[chat,...this.chats]
    this.open(chat)
    return chat
  }
  save(chat:LocalChat){
    if(chat===this.temporary)this.temporaryFile.writeSync(JSON.stringify(chat))
    else if(this.chats.includes(chat)){
      this.chats=[...this.chats]
      this.history.writeSync(JSON.stringify(this.chats))
    }
    this.changed()
  }
  rollback(chat:LocalChat,messageId:string):DirectMessage|undefined{
    const index=chat.messages.findIndex(m=>m.id===messageId)
    if(index<0)return
    this.requests.get(chat.id)?.abort()
    this.requests.delete(chat.id)
    const removed=chat.messages[index]
    chat.messages=chat.messages.slice(0,index)
    if(!chat.messages.length)chat.title='新建聊天'
    chat.updatedAt=Date.now()
    this.save(chat)
    return removed
  }
  remove(chat:LocalChat){
    this.drafts.delete(chat.id)
    this.requests.get(chat.id)?.abort()
    this.chats=this.chats.filter(c=>c!==chat)
    if(this.active===chat)this.active=undefined
    this.history.writeSync(JSON.stringify(this.chats))
    this.changed()
  }
  async send(chat:LocalChat,model:DirectModel,text?:string,images?:string[],draftKey=chat.id){
    const shown=shownModels(model)
    if(!chat.model || !shown.includes(chat.model)){
      chat.model=shown[0]
      chat.effort=undefined
      chat.fast=undefined
    }
    chat.updatedAt=Date.now()
    if(text!=null){
      if(!chat.messages.length)chat.title=text.slice(0,36) || '图片'
      chat.messages.push({id:randomId(),role:'user',text,images,createdAt:chat.updatedAt})
    }
    if(!chat.model){
      const prompt=chat.messages.findLast(m=>m.role==='user')
      if(prompt)prompt.error='请先在模型服务中勾选可用模型'
      this.save(chat)
      return
    }
    const submitted=text!=null && this.drafts.get(draftKey)
    const prompt=chat.messages.at(-1)!
    const request=new AbortController()
    this.requests.set(chat.id,request)
    delete prompt.error
    this.save(chat)
    let answer:string|undefined
    try{
      answer=await requestDirect(model,chat.messages.filter(m=>!m.error),request.signal,undefined,chat.model,
        {effort:chat.effort,fast:chat.fast,sessionId:chat.id})
    } catch(e){
      prompt.error=request.signal.aborted?'已停止':(e as Error).message
    }
    if(this.requests.get(chat.id)!==request)return
    this.requests.delete(chat.id)
    chat.updatedAt=Date.now()
    if(answer){
      if(submitted && this.drafts.get(draftKey)===submitted)this.drafts.delete(draftKey)
      chat.messages.push({id:randomId(),role:'assistant',text:answer,createdAt:chat.updatedAt})
    }
    this.save(chat)
  }
}
