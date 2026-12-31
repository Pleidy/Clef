import { File, Paths } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import { randomId } from './crypto'

export type DirectModel = {
  id:string, name:string, protocol:'openai'|'anthropic', baseUrl:string, model:string, isDefault:boolean
}
export type DirectMessage = {
  id:string, role:'user'|'assistant', text:string, createdAt:number, error?:string, images?:string[]
}
export type LocalChat = {
  id:string, title:string, modelId:string, updatedAt:number, pinned:boolean, archived:boolean, messages:DirectMessage[]
}
const key=(id:string)=>'clef.direct.key.'+id
const access={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY}

export async function requestDirect(config:DirectModel, messages:Pick<DirectMessage,'role'|'text'|'images'>[], signal?:AbortSignal, apiKey?:string) {
  const token=apiKey || await SecureStore.getItemAsync(key(config.id),access)
  if(!token)throw Error('请填写 API Key')
  const anthropic=config.protocol==='anthropic'
  const headers:Record<string,string>={'Content-Type':'application/json'}
  if(anthropic){
    headers['x-api-key']=token
    headers['anthropic-version']='2023-06-01'
  } else headers.Authorization='Bearer '+token
  const body={
    model:config.model,...(anthropic && {max_tokens:4096}),stream:false,
    messages:messages.map(({role,text,images})=>{
      if(!images?.length)return {role,content:text}
      const content=images.map(data=>anthropic?
        {type:'image',source:{type:'base64',media_type:'image/jpeg',data}}:
        {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data}})
      return {role,content:text?[...content,{type:'text',text}]:content}
    }),
  }
  const response=await fetch(config.baseUrl.replace(/\/+$/,'')+(anthropic?'/messages':'/chat/completions'),
    {method:'POST',headers,body:JSON.stringify(body),signal})
  if(!response.ok)throw Error('请求失败 · HTTP '+response.status)
  const data=await response.json()
  const answer=anthropic ? data.content?.filter((b:{type:string})=>b.type==='text').map((b:{text:string})=>b.text).join('') :
    data.choices?.[0]?.message?.content
  if(!answer)throw Error('服务未返回回复正文')
  return answer as string
}

export class Direct {
  private configs=new File(Paths.document,'direct-models.json')
  private history=new File(Paths.document,'direct-chats.json')
  models:DirectModel[]=this.configs.exists?JSON.parse(this.configs.textSync()):[]
  chats:LocalChat[]=this.history.exists?JSON.parse(this.history.textSync()):[]
  active?:LocalChat
  temporary?:LocalChat
  requests=new Map<string,AbortController>()
  constructor(private changed:()=>void){}
  get defaultModel(){return this.models.find(m=>m.isDefault)}

  async saveModel({id,name,protocol,baseUrl,model}:DirectModel,apiKey:string){
    if(apiKey)await SecureStore.setItemAsync(key(id),apiKey,access)
    this.models=[{id,name,protocol,baseUrl,model,isDefault:true},...this.models.filter(m=>m.id!==id).map(m=>({...m,isDefault:false}))]
    this.configs.writeSync(JSON.stringify(this.models))
    this.changed()
  }
  async deleteModel(id:string){
    await SecureStore.deleteItemAsync(key(id),access)
    this.models=this.models.filter(m=>m.id!==id)
    if(this.models.length)this.models[0].isDefault=true
    this.configs.writeSync(JSON.stringify(this.models))
    this.changed()
  }
  open(chat?:LocalChat){
    if(this.temporary){
      this.requests.get(this.temporary.id)?.abort()
      this.temporary=undefined
    }
    this.active=chat
    this.changed()
  }
  create(modelId:string,temporary=false){
    const chat:LocalChat={id:randomId(),modelId,title:'新建聊天',updatedAt:Date.now(),pinned:false,archived:false,messages:[]}
    if(temporary)this.temporary=chat
    else this.chats=[chat,...this.chats]
    this.active=chat
    this.changed()
    return chat
  }
  keep(){
    const chat=this.temporary!
    this.temporary=undefined
    this.chats=[chat,...this.chats]
    this.save(chat)
  }
  save(chat:LocalChat){
    if(this.chats.includes(chat)){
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
      const answer=await requestDirect(model,chat.messages.filter(m=>!m.error),request.signal)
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
