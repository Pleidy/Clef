import { uuid } from 'expo'
import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import type { Catalog, PhoneService } from '@clef/contracts'
import { randomId } from './crypto'

export type DirectModel = PhoneService & {
  source:'local'|'sync', host?:string, hasKey:boolean, hasRemoteKey:boolean, isDefault:boolean
}
type Legacy = {id:string,name:string,baseUrl:string,model:string,protocol:'openai'|'anthropic',isDefault:boolean}
export type DirectMessage = {
  id:string, role:'user'|'assistant', text:string, createdAt:number, error?:string, images?:string[]
}
export type LocalChat = {
  id:string, title:string, modelId:string, model?:string, updatedAt:number, pinned:boolean, archived:boolean, messages:DirectMessage[]
}
export const serviceId=()=> 'svc-'+uuid.v4()

export function serviceHostname(baseUrl:string){
  try{return new URL(baseUrl).hostname || baseUrl}
  catch{return baseUrl}
}

export function visibleModels(models:string[],query:string,expanded:boolean){
  const term=query.trim().toLowerCase()
  if(term)return models.filter(id=>id.toLowerCase().includes(term))
  return expanded?models:models.slice(0,4)
}

export function preferModel(models:string[],id:string){
  return [id,...models.filter(model=>model!==id)]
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

export async function testDirect(config:PhoneService, signal?:AbortSignal, apiKey?:string) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const base=config.baseUrl.replace(/\/+$/,'')
  const url=base+(config.protocol==='openai-responses' || /\/v1$/i.test(base)?'/models':'/v1/models')
  const response=await fetch(url,{method:'GET',headers:serviceHeaders(config,token,false),signal})
  if(response.ok)return
  if(response.status===404 || response.status===405){
    await requestDirect(config,[{role:'user',text:'ping'}],signal,token)
    return
  }
  throw await httpError(response)
}

export async function requestDirect(config:PhoneService, messages:Pick<DirectMessage,'role'|'text'|'images'>[],
  signal?:AbortSignal, apiKey?:string, model=config.models[0]) {
  const token=apiKey || await serviceKey(config.id)
  if(!token)throw Error('请填写 API Key')
  const anthropic=config.protocol==='anthropic-messages'
  const responses=config.protocol==='openai-responses'
  const headers=serviceHeaders(config,token,true)
  const input=messages.map(({role,text,images})=>{
    if(!images?.length)return {role,content:text}
    const content=images.map(data=>anthropic?
      {type:'image',source:{type:'base64',media_type:'image/jpeg',data}}:responses?
      {type:'input_image',image_url:'data:image/jpeg;base64,'+data}:
      {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data}})
    return {role,content:text?[...content,{type:responses?'input_text':'text',text}]:content}
  })
  const body={model,stream:responses,...(responses?{input,store:false}:{messages:input}),...(anthropic && {max_tokens:4096})}
  const base=config.baseUrl.replace(/\/+$/,'')
  const path=anthropic?'/messages':responses?'/responses':'/chat/completions'
  const url=(anthropic?base.replace(/\/v1(?:\/messages)?$/i,'')+'/v1':base+(/\/v1$/i.test(base)?'':'/v1'))+path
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
  models:DirectModel[]=[]
  chats:LocalChat[]=this.history.exists?JSON.parse(this.history.textSync()):[]
  active?:LocalChat
  temporary?:LocalChat=this.temporaryFile.exists?JSON.parse(this.temporaryFile.textSync()):undefined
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
  get defaultModel(){return this.models.find(m=>m.isDefault && m.hasKey) ?? this.models.find(m=>m.hasKey)}
  private store(models:DirectModel[]){
    this.models=models
    this.configs.writeSync(JSON.stringify(models))
    this.changed()
  }
  sync(host:string,services:NonNullable<Catalog['modelServices']>){
    const next=this.models.filter(m=>m.host!==host || services.some(s=>s.id===m.id))
    for(const m of this.models)if(!next.includes(m))void SecureStore.deleteItemAsync(key(m.id),access)
    for(const {hasKey:hasRemoteKey,...service} of services){
      const index=next.findIndex(m=>m.id===service.id)
      const old=next[index]
      const hasKey=!!old?.hasKey && old.baseUrl===service.baseUrl
      if(old?.hasKey && !hasKey)void SecureStore.deleteItemAsync(key(service.id),access)
      const model:DirectModel={...service,source:'sync',host,hasRemoteKey,hasKey,isDefault:!!old?.isDefault}
      if(old)next[index]=model
      else next.push(model)
    }
    if(JSON.stringify(next)!==JSON.stringify(this.models))this.store(next)
  }
  async saveModel({id,name,protocol,baseUrl,models,credentialType}:PhoneService,apiKey:string){
    const old=this.models.find(m=>m.id===id)
    if(!apiKey && old?.hasKey && old.baseUrl!==baseUrl)throw Error('服务地址已改变，请重新输入密钥')
    if(apiKey)await SecureStore.setItemAsync(key(id),apiKey,access)
    const service:DirectModel={id,name,protocol,baseUrl,models,credentialType,isDefault:true,
      source:old?.source ?? 'local',host:old?.host,hasKey:!!apiKey || !!old?.hasKey,hasRemoteKey:!!old?.hasRemoteKey}
    this.store([service,...this.models.filter(m=>m.id!==id).map(m=>({...m,isDefault:false}))])
  }
  async deleteModel(id:string){
    await SecureStore.deleteItemAsync(key(id),access)
    const models=this.models.filter(m=>m.id!==id)
    if(models.length)models[0].isDefault=true
    this.store(models)
  }
  open(chat?:LocalChat){
    this.active=chat
    this.changed()
  }
  create(modelId:string,temporary=false){
    const chat:LocalChat={id:randomId(),modelId,title:'新建聊天',updatedAt:Date.now(),pinned:false,archived:false,messages:[]}
    if(temporary){
      if(this.temporary)this.requests.get(this.temporary.id)?.abort()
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
  remove(chat:LocalChat){
    this.requests.get(chat.id)?.abort()
    this.chats=this.chats.filter(c=>c!==chat)
    if(this.active===chat)this.active=undefined
    this.history.writeSync(JSON.stringify(this.chats))
    this.changed()
  }
  async send(chat:LocalChat,model:DirectModel,text?:string,images?:string[]){
    const request=new AbortController()
    this.requests.set(chat.id,request)
    chat.updatedAt=Date.now()
    if(text!=null){
      if(!chat.messages.length)chat.title=text.slice(0,36) || '图片'
      chat.messages.push({id:randomId(),role:'user',text,images,createdAt:chat.updatedAt})
    }
    const prompt=chat.messages.at(-1)!
    delete prompt.error
    this.save(chat)
    try{
      const answer=await requestDirect(model,chat.messages.filter(m=>!m.error),request.signal,undefined,chat.model)
      chat.messages.push({id:randomId(),role:'assistant',text:answer,createdAt:Date.now()})
    } catch(e){
      prompt.error=request.signal.aborted?'已停止':(e as Error).message
    } finally {
      this.requests.delete(chat.id)
      chat.updatedAt=Date.now()
      this.save(chat)
    }
  }
}
