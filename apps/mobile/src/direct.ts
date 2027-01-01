import { uuid } from 'expo'
import { Directory, File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import type { Catalog, PhoneService } from '@clef/contracts'
import { orderedEfforts } from '../../../packages/providers/src/efforts.ts'
import { mediaBytes, mediaFiles } from './cache'
import { randomId } from './crypto'
import { deleteProxyPassword, globalProxy, resolveEffectiveProxy, type ServiceProxy } from './proxy'
import { proxyFetch } from './preview'

export type DirectChoice = { id:string, model:string, effort?:string, fast?:boolean }
export type DirectPrefs = { chatMode?:'direct'|'mac', ephemeralMode?:'direct'|'mac', chat?:DirectChoice, ephemeral?:DirectChoice }
export type DirectCapability = { efforts:string[], fast:boolean, declared?:boolean }
type Service = PhoneService & ServiceProxy
export type DirectModel = Service & {
  selectedModels?:string[]
  modelsRefreshed?:boolean
  source:'local'|'sync', host?:string, hasKey:boolean, hasRemoteKey:boolean, isDefault:boolean
}
type Legacy = {id:string,name:string,baseUrl:string,model:string,protocol:'openai'|'anthropic',isDefault:boolean}
export type DirectUsage = {input:number,output:number,cached?:number,reasoning?:number}
export type DirectDraft = {text:string,images?:string[]}
export type DirectMessage = {
  kind?:'divider', thinking?:string, usage?:DirectUsage, durationMs?:number, choice?:DirectChoice
  id:string, role:'user'|'assistant', text:string, createdAt:number, error?:string, images?:string[]
}
export function handoffSummary(messages:DirectMessage[]){
  const lines:string[]=[]
  let rounds=0
  for(let i=messages.length-1;i>=0 && rounds<3;i--){
    const m=messages[i]
    if(m.kind==='divider')break
    if(m.error)continue
    if(m.role==='user')rounds++
    if(m.text.trim())lines.unshift((m.role==='user'?'我':'助手')+'：'+m.text.trim())
  }
  const limit=Math.floor(3000/Math.max(lines.length,1))-2
  return lines.map(line=>line.slice(0,limit)).join('\n\n')
}

export type ChatIndex = {
  id:string, title:string, modelId:string, model?:string, effort?:string, fast?:boolean,
  updatedAt:number, pinned:boolean, archived:boolean, webSearch?:boolean, systemPrompt?:string,
  preview:string, messageCount:number
}
export type LocalChat = ChatIndex & {messages:DirectMessage[]}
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

const media=()=>new Directory(Paths.document,'direct-media')
function imageFile(value:string){
  if(value.startsWith('file://'))return new File(value)
  if(value.endsWith('.jpg'))return new File(media(),value.split('/').at(-1)!)
}
export function directImageUri(value:string){
  return imageFile(value)?.uri ?? 'data:image/jpeg;base64,'+value
}
function storeImage(value:string){
  if(value.startsWith('file://') || value.endsWith('.jpg'))return value
  const file=new File(media(),randomId()+'.jpg')
  file.writeSync(value,{encoding:'base64'})
  return file.name
}
function removeImages(images?:string[]){
  for(const value of images ?? []){
    const file=imageFile(value)
    if(file?.exists)file.delete()
  }
}

type RequestOptions = {
  effort?:string,fast?:boolean,sessionId?:string,webSearch?:boolean,systemPrompt?:string,
  onDelta?(text:string,thinking:string):void,onUsage?(usage:DirectUsage):void
}

async function readReply(request:(feed:(text:string)=>void)=>Promise<Response>,protocol:PhoneService['protocol'],options:RequestOptions){
  let answer='',hasThought=false,pending=''
  const usage:DirectUsage={input:0,output:0}
  function append(text='',thought=''){
    if(!text && !thought)return
    answer+=text
    if(thought)hasThought=true
    options.onDelta?.(text,thought)
  }
  function parse(payload:string){
    if(!payload || payload==='[DONE]')return
    const event=JSON.parse(payload)
    const data=event.response ?? (event.type==='message_start'?event.message:event)
    if(event.type==='error' || event.type==='response.failed' || data.error)
      throw Error(data.error?.message ?? event.message ?? '请求失败')
    const u=data.usage
    if(u){
      usage.input=u.input_tokens ?? u.prompt_tokens ?? usage.input
      usage.output=u.output_tokens ?? u.completion_tokens ?? usage.output
      const cached=u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens
      const reasoning=u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens
      if(cached!=null)usage.cached=cached
      if(reasoning!=null)usage.reasoning=reasoning
      options.onUsage?.({...usage})
    }
    if(protocol==='openai-chat'){
      const choice=data.choices?.[0]
      const delta=choice?.delta ?? choice?.message
      append(delta?.content ?? '',delta?.reasoning_content ?? '')
    }else if(protocol==='anthropic-messages'){
      if(event.type==='content_block_delta')append(event.delta.text,event.delta.thinking)
      else for(const block of data.content ?? []){
        if(block.type==='text')append(block.text)
        if(block.type==='thinking')append('',block.thinking)
      }
    }else if(event.type==='response.output_text.delta')append(event.delta)
    else if(event.type?.startsWith('response.reasoning') && event.type.endsWith('.delta'))append('',event.delta)
    else if(data.output){
      let text='',thought=''
      for(const item of data.output){
        for(const block of item.content ?? [])if(block.type==='output_text')text+=block.text
        for(const block of item.summary ?? [])thought+=block.text
      }
      append(answer?'':text,hasThought?'':thought)
    }
  }
  function feed(chunk:string){
    pending+=chunk
    if(pending.trimStart().startsWith('{'))return
    const lines=pending.split('\n')
    pending=lines.pop()!
    for(const line of lines)if(line.startsWith('data:'))parse(line.slice(5).trim())
  }
  const response=await request(feed)
  if(!response.ok)throw await httpError(response)
  const reader=response.body?.getReader?.()
  if(reader){
    const decoder=new TextDecoder()
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      feed(decoder.decode(value,{stream:true}))
    }
    feed(decoder.decode())
  }else feed(typeof response.text==='function'?await response.text():JSON.stringify(await response.json()))
  if(pending.trimStart().startsWith('{'))parse(pending)
  else feed('\n')
  if(!answer)throw Error('服务未返回回复正文')
  return answer
}

async function requestModels(config:Service, signal?:AbortSignal, apiKey?:string, password?:string) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const base=config.baseUrl.replace(/\/+$/,'')
  const url=base+(config.protocol==='openai-responses' || /\/v1$/i.test(base)?'/models':'/v1/models')
  const route=resolveEffectiveProxy(config,globalProxy())
  const options={method:'GET',headers:serviceHeaders(config,token,false),signal}
  const response=await (route?proxyFetch(route,url,options,undefined,password):fetch(url,options))
  return {response,token,proxied:!!route}
}

export async function fetchDirectModels(config:Service,signal?:AbortSignal,apiKey?:string,password?:string):Promise<{models:string[],capabilities:Record<string,DirectCapability>}>{
  const {response}=await requestModels(config,signal,apiKey,password)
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

export async function fetchDirectCapabilities(config:Service,signal?:AbortSignal,apiKey?:string):Promise<Record<string,DirectCapability>>{
  try{return (await fetchDirectModels(config,signal,apiKey)).capabilities}
  catch{return {}}
}

export async function testDirect(config:Service, signal?:AbortSignal, apiKey?:string, password?:string) {
  const {response,token,proxied}=await requestModels(config,signal,apiKey,password)
  if(response.ok)return proxied
  if(response.status===404 || response.status===405){
    await requestDirect(config,[{role:'user',text:'ping'}],signal,token,undefined,{},password)
    return proxied
  }
  throw await httpError(response)
}

export async function requestDirect(config:Service, messages:Pick<DirectMessage,'role'|'text'|'images'|'kind'|'error'>[],
  signal?:AbortSignal, apiKey?:string, model=config.models[0], options:RequestOptions={},password?:string) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const anthropic=config.protocol==='anthropic-messages'
  const responses=config.protocol==='openai-responses'
  const base=config.baseUrl.replace(/\/+$/,'')
  const path=anthropic?'/messages':responses?'/responses':'/chat/completions'
  const url=(anthropic?base.replace(/\/v1(?:\/messages)?$/i,'')+'/v1':base+(/\/v1$/i.test(base)?'':'/v1'))+path
  const headers=serviceHeaders(config,token,true)
  const {effort,fast,sessionId,webSearch,systemPrompt,onDelta}=options
  if(isOpenCode(url))headers['x-opencode-session']=sessionId?.startsWith('ses_')?sessionId:'ses_'+(sessionId || config.id)
  const start=messages.findLastIndex(m=>m.kind==='divider')+1
  const input:{role:string,content:unknown}[]=messages.slice(start).filter(m=>!m.error).map(({role,text,images})=>{
    if(!images?.length)return {role,content:text}
    const content=images.map(value=>{
      const data=imageFile(value)?.base64Sync() ?? value
      return anthropic?{type:'image',source:{type:'base64',media_type:'image/jpeg',data}}:responses?
      {type:'input_image',image_url:'data:image/jpeg;base64,'+data}:
      {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data}}
    })
    return {role,content:text?[...content,{type:responses?'input_text':'text',text}]:content}
  })
  if(systemPrompt && !responses && !anthropic)input.unshift({role:'system',content:systemPrompt})
  const body={model,stream:responses || !!onDelta,...(responses?{input,store:false}:{messages:input}),...(anthropic && {max_tokens:4096}),
    ...(onDelta && !responses && !anthropic && {stream_options:{include_usage:true}}),
    ...(systemPrompt && responses && {instructions:systemPrompt}),
    ...(systemPrompt && anthropic && {system:systemPrompt}),
    ...(webSearch && responses && {tools:[{type:'web_search_preview'}]}),
    ...(webSearch && anthropic && {tools:[{type:'web_search_20250305',name:'web_search'}]}),
    ...(effort && (responses?{reasoning:{effort}}:anthropic?{output_config:{effort}}:{reasoning_effort:effort})),
    ...(fast===true && !anthropic && {service_tier:'priority'})}
  const route=resolveEffectiveProxy(config,globalProxy())
  const init={method:'POST',headers,body:JSON.stringify(body),signal}
  return readReply(feed=>route?proxyFetch(route,url,init,body.stream?feed:undefined,password):fetch(url,init),config.protocol,options)
}

export class Direct {
  private configs=new File(Paths.document,'direct-models.json')
  private index=new File(Paths.document,'direct-index.json')
  private details=new Directory(Paths.document,'direct-chats')
  private draftsFile=new File(Paths.document,'direct-drafts.json')
  private temporaryFile=new File(Paths.document,'direct-temporary.json')
  private prefsFile=new File(Paths.document,'direct-prefs.json')
  prefs:DirectPrefs=this.prefsFile.exists?JSON.parse(this.prefsFile.textSync()):{}
  models:DirectModel[]=[]
  capabilities=new Map<string,Record<string,DirectCapability>>()
  chats:(ChatIndex|LocalChat)[]=this.index.exists?JSON.parse(this.index.textSync()):[]
  active?:LocalChat
  temporary?:LocalChat=this.temporaryFile.exists?JSON.parse(this.temporaryFile.textSync()):undefined
  drafts=new Map<string,DirectDraft>(this.draftsFile.exists?Object.entries<DirectDraft>(JSON.parse(this.draftsFile.textSync())):[])
  live=new Map<string,{messageId:string,text:string,thinking:string,startedAt:number}>()
  private streamListeners=new Map<string,Set<()=>void>>()
  requests=new Map<string,AbortController>()
  constructor(private changed:()=>void){
    this.details.create({idempotent:true})
    media().create({idempotent:true})
    const legacy=new File(Paths.document,'direct-chats.json')
    const migrate=!this.index.exists && legacy.exists
    if(migrate)this.chats=JSON.parse(legacy.textSync())
    const saved:(DirectModel|Legacy)[]=this.configs.exists?JSON.parse(this.configs.textSync()):[]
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
    if(migrate){
      for(const chat of this.chats as LocalChat[]){
        for(const message of chat.messages)if(message.images)message.images=message.images.map(storeImage)
        this.writeChat(chat)
      }
      this.writeIndex()
      this.chats=JSON.parse(this.index.textSync())
      legacy.delete()
    }
    if(this.temporary?.messages.some(m=>m.images?.some(value=>!imageFile(value)))){
      for(const m of this.temporary.messages)if(m.images)m.images=m.images.map(storeImage)
      this.temporaryFile.writeSync(JSON.stringify(this.temporary))
    }
    if(migrated.length){
      this.configs.writeSync(JSON.stringify(this.models))
      if(!migrate)this.writeIndex()
      for(const id of migrated)void SecureStore.deleteItemAsync(key(id),access)
    }
  }
  private detail(id:string){return new File(this.details,id+'.json')}
  private writeChat(chat:LocalChat){
    const last=chat.messages.at(-1)
    chat.preview=last?.kind==='divider'?'已清除上下文':last?.text.slice(0,100) || (last?.images?.length?'[图片]':'')
    chat.messageCount=chat.messages.length
    this.detail(chat.id).writeSync(JSON.stringify(chat))
  }
  private writeIndex(){
    this.chats=[...this.chats]
    this.index.writeSync(JSON.stringify(this.chats.map(({id,title,modelId,model,effort,fast,webSearch,systemPrompt,
      updatedAt,pinned,archived,preview,messageCount})=>({id,title,modelId,model,effort,fast,webSearch,systemPrompt,
      updatedAt,pinned,archived,preview,messageCount}))))
  }
  restoreIndex(rows:ChatIndex[]){
    const ids=new Set(rows.map(r=>r.id))
    this.chats=[...rows,...this.chats.filter(c=>!ids.has(c.id))]
    this.writeIndex()
    this.changed()
  }
  loadChat(id:string){
    const chat=this.chats.find(c=>c.id===id)
    if(!chat)return
    if('messages' in chat)return chat
    return Object.assign(chat,{messages:this.messagesFor(chat)})
  }
  messagesFor(chat:ChatIndex|LocalChat):DirectMessage[]{
    return 'messages' in chat?chat.messages:JSON.parse(this.detail(chat.id).textSync()).messages
  }
  mediaBytes(){return mediaBytes(media())}
  clearUnusedMedia(){
    const used=new Set<string>()
    const collect=({images}:Pick<DirectMessage,'images'>)=>images?.forEach(value=>used.add(directImageUri(value)))
    for(const chat of this.chats)this.messagesFor(chat).forEach(collect)
    this.temporary?.messages.forEach(collect)
    this.drafts.forEach(collect)
    for(const file of mediaFiles(media()))if(!used.has(file.uri))file.delete()
  }
  setDraft(id:string,draft:DirectDraft,submitted?:string[]){
    const previous=this.drafts.get(id)
    const images=draft.images?.map(storeImage)
    const next={text:draft.text,images}
    if(next.text || images?.length)this.drafts.set(id,next)
    else this.drafts.delete(id)
    this.draftsFile.writeSync(JSON.stringify(Object.fromEntries(this.drafts)))
    removeImages(previous?.images?.filter(value=>!images?.includes(value) && !submitted?.includes(value)))
    return next
  }
  subscribe(id:string,listener:()=>void){
    const listeners=this.streamListeners.get(id) ?? new Set()
    listeners.add(listener)
    this.streamListeners.set(id,listeners)
    return ()=>{
      listeners.delete(listener)
      if(!listeners.size)this.streamListeners.delete(id)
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
      if(m.customProxy?.hasPassword)void deleteProxyPassword(m.id)
    }
    for(const {hasKey:hasRemoteKey,...service} of services){
      const index=next.findIndex(m=>m.id===service.id)
      const old=next[index]
      const hasKey=!!old?.hasKey && old.baseUrl===service.baseUrl
      if(old?.hasKey && !hasKey)void SecureStore.deleteItemAsync(key(service.id),access)
      const keep=old?.modelsRefreshed && old.baseUrl===service.baseUrl && old.protocol===service.protocol
      const models=keep?old.models:service.models
      const model:DirectModel={...service,models,source:'sync',host,hasRemoteKey,hasKey,isDefault:!!old?.isDefault,
        proxyMode:old?.proxyMode,customProxy:old?.customProxy,
        selectedModels:normalizeSelectedModels(models,old?.selectedModels),modelsRefreshed:keep || undefined}
      if(JSON.stringify(old)===JSON.stringify(model))continue
      this.capabilities.delete(service.id)
      if(old)next[index]=model
      else next.push(model)
    }
    if(next.length!==this.models.length || next.some((m,i)=>m!==this.models[i]))this.store(next)
  }
  async saveModel({id,name,protocol,baseUrl,models,credentialType,proxyMode,customProxy}:Service,apiKey:string,selectedModels?:string[],modelsRefreshed?:boolean){
    const old=this.models.find(m=>m.id===id)
    if(!apiKey && old?.hasKey && old.baseUrl!==baseUrl)throw Error('服务地址已改变，请重新输入密钥')
    if(apiKey)await SecureStore.setItemAsync(key(id),apiKey,access)
    if(!modelsRefreshed)this.capabilities.delete(id)
    const service:DirectModel={id,name,protocol,baseUrl,models,credentialType,isDefault:true,
      proxyMode:proxyMode ?? old?.proxyMode,customProxy:customProxy ?? old?.customProxy,
      selectedModels:normalizeSelectedModels(models,selectedModels ?? old?.selectedModels),
      modelsRefreshed:old && (old.baseUrl!==baseUrl || old.protocol!==protocol)?undefined:modelsRefreshed || old?.modelsRefreshed,
      source:old?.source ?? 'local',host:old?.host,hasKey:!!apiKey || !!old?.hasKey,hasRemoteKey:!!old?.hasRemoteKey}
    this.store([service,...this.models.filter(m=>m.id!==id).map(m=>({...m,isDefault:false}))])
  }
  updateServiceModels(id:string,models:string[],selectedModels:string[],modelsRefreshed?:boolean,proxy?:ServiceProxy){
    this.store(this.models.map(m=>m.id===id?{...m,...proxy,models,selectedModels:normalizeSelectedModels(models,selectedModels),modelsRefreshed}:m))
  }
  async deleteModel(id:string){
    await SecureStore.deleteItemAsync(key(id),access)
    await deleteProxyPassword(id)
    this.capabilities.delete(id)
    const models=this.models.filter(m=>m.id!==id)
    if(models.length)models[0].isDefault=true
    this.store(models)
  }
  voice=false
  voiceMode(enabled:boolean){
    this.voice=enabled
    this.changed()
  }
  interruptVoice(chat:LocalChat){
    const live=this.live.get(chat.id)
    if(!live)return
    this.cancel(chat.id)
    if(live.text)chat.messages.push({id:live.messageId,role:'assistant',text:live.text,createdAt:Date.now()})
    this.save(chat)
  }
  jump?:string
  open(chat?:ChatIndex|LocalChat,jump?:string){
    this.voice=false
    this.jump=jump
    this.active=chat && ('messages' in chat?chat:this.loadChat(chat.id))
    this.changed()
  }
  create(modelId:string,temporary=false,choice?:DirectChoice,id=randomId()){
    const chat:LocalChat={id,modelId:choice?.id ?? modelId,model:choice?.model,effort:choice?.effort,fast:choice?.fast,
      title:'新建聊天',updatedAt:Date.now(),pinned:false,archived:false,preview:'',messageCount:0,messages:[]}
    if(temporary){
      if(this.temporary)this.discard(this.temporary)
      this.temporary=chat
      this.temporaryFile.writeSync(JSON.stringify(chat))
    }else{
      this.chats=[chat,...this.chats]
      this.writeChat(chat)
    }
    this.open(chat)
    return chat
  }
  save(chat:ChatIndex|LocalChat){
    if(chat===this.temporary)this.temporaryFile.writeSync(JSON.stringify(chat))
    else if(this.chats.includes(chat)){
      if('messages' in chat)this.writeChat(chat)
      this.writeIndex()
    }
    this.changed()
  }
  divider(chat:LocalChat,id?:string){
    if(id)chat.messages=chat.messages.filter(m=>m.id!==id)
    else chat.messages.push({id:randomId(),role:'user',kind:'divider',text:'',createdAt:Date.now()})
    chat.updatedAt=Date.now()
    this.save(chat)
  }
  private cancel(id:string){
    this.requests.get(id)?.abort()
    this.requests.delete(id)
    this.live.delete(id)
  }
  private discard(chat:ChatIndex){
    this.cancel(chat.id)
    if(this.drafts.has(chat.id))this.setDraft(chat.id,{text:''})
    for(const m of this.messagesFor(chat))removeImages(m.images)
  }
  rollback(chat:LocalChat,messageId:string):DirectMessage|undefined{
    const index=chat.messages.findIndex(m=>m.id===messageId)
    if(index<0)return
    this.cancel(chat.id)
    const removed=chat.messages.splice(index)
    for(const m of removed)removeImages(m.images)
    if(!chat.messages.length)chat.title='新建聊天'
    chat.updatedAt=Date.now()
    this.save(chat)
    return removed[0]
  }
  remove(...chats:ChatIndex[]){
    const ids=new Set(chats.map(chat=>chat.id))
    for(const chat of chats)this.discard(chat)
    this.chats=this.chats.filter(c=>!ids.has(c.id))
    if(this.active && ids.has(this.active.id))this.active=undefined
    this.writeIndex()
    for(const id of ids){
      const file=this.detail(id)
      if(file.exists)file.delete()
    }
    this.changed()
  }
  async send(chat:LocalChat,model:DirectModel,text?:string,images?:string[],draftKey:string|null=chat.id){
    const shown=shownModels(model)
    if(!chat.model || !shown.includes(chat.model)){
      chat.model=shown[0]
      chat.effort=undefined
      chat.fast=undefined
    }
    chat.updatedAt=Date.now()
    if(text!=null){
      const stored=images?.map(storeImage)
      chat.messages.push({id:randomId(),role:'user',text,images:stored,createdAt:chat.updatedAt})
      if(draftKey && this.drafts.has(draftKey))this.setDraft(draftKey,{text:''},stored)
    }
    const prompt=chat.messages.at(-1)!
    if(!chat.model){
      prompt.error='请先在模型服务中勾选可用模型'
      this.save(chat)
      return
    }
    delete prompt.error
    return this.generate(chat,model,{id:model.id,model:chat.model,effort:chat.effort,fast:chat.fast},prompt)
  }
  async regenerate(chat:LocalChat,message:DirectMessage){
    const service=this.models.find(m=>m.id===(message.choice?.id ?? chat.modelId))
    if(!service)return '原模型服务已删除'
    const choice=message.choice ?? {id:chat.modelId,model:chat.model ?? service.models[0],effort:chat.effort,fast:chat.fast}
    return this.generate(chat,service,choice,message)
  }
  private async generate(chat:LocalChat,model:DirectModel,choice:DirectChoice,target:DirectMessage){
    const replacing=target.role==='assistant'
    const input=replacing?chat.messages.slice(0,chat.messages.indexOf(target)):chat.messages
    const request=new AbortController()
    const live={messageId:replacing?target.id:randomId(),text:'',thinking:'',startedAt:Date.now()}
    this.requests.set(chat.id,request)
    this.live.set(chat.id,live)
    this.save(chat)
    let timer:ReturnType<typeof setTimeout>|undefined
    let usage:DirectUsage|undefined
    let error:string|undefined
    try{
      await requestDirect(model,input,request.signal,undefined,choice.model,{
        effort:choice.effort,fast:choice.fast,sessionId:chat.id,systemPrompt:chat.systemPrompt,webSearch:chat.webSearch,
        onUsage:value=>{usage=value},
        onDelta:(text,thinking)=>{
          live.text+=text
          live.thinking+=thinking
          timer??=setTimeout(()=>{
            timer=undefined
            this.streamListeners.get(chat.id)?.forEach(listener=>listener())
          },64)
        },
      })
    }catch(e){error=(e as Error).message}
    clearTimeout(timer)
    if(this.requests.get(chat.id)!==request)return
    this.requests.delete(chat.id)
    this.live.delete(chat.id)
    chat.updatedAt=Date.now()
    if(request.signal.aborted)error='已停止'
    if(error){
      if(!replacing)target.error=error
    }else{
      const reply:DirectMessage={id:live.messageId,role:'assistant',text:live.text,thinking:live.thinking || undefined,
        createdAt:chat.updatedAt,durationMs:chat.updatedAt-live.startedAt,usage,choice}
      if(replacing)chat.messages[chat.messages.indexOf(target)]=reply
      else{
        if(chat.title==='新建聊天' && !chat.messages.some(m=>m.role==='assistant')){
          const clean=target.text.replace(/[`*#_~>]/g,'').replace(/\s+/g,' ').trim()
          chat.title=Array.from(clean).slice(0,12).join('') || '图片'
        }
        chat.messages.push(reply)
      }
    }
    this.save(chat)
    return error
  }
}
