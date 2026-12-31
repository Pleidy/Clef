import { afterEach, expect, it, vi } from 'vitest'
import { sessionList, homeSections, defaultView } from '../src/session-list'
import { empty } from '../src/tasks'
import { addModels, defaultServiceModel, Direct, directModelCapability, fetchDirectCapabilities, normalizeHiddenModels,
  preferModel, requestDirect, serviceHostname, shownModels, testDirect, toggleModelVisibility, visibleModels, type DirectModel } from '../src/direct'

const files = new Map<string,string>()
const secrets = new Map<string,string>()
vi.mock('expo',()=>({uuid:{v4:()=> '00000000-0000-4000-8000-000000000001'}}))
vi.mock('expo-file-system',()=>({
  Paths:{document:'doc'},
  File:class {
    constructor(_:string,public name:string){}
    get exists(){return files.has(this.name)}
    textSync(){return files.get(this.name)}
    writeSync(value:string){files.set(this.name,value)}
  },
}))
vi.mock('expo-secure-store',()=>({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY:6,
  getItem:(key:string)=>secrets.get(key),
  setItem:(key:string,value:string)=>secrets.set(key,value),
  getItemAsync:async (key:string)=>secrets.get(key),
  setItemAsync:async (key:string,value:string,options:object)=>{
    expect(options).toEqual({keychainAccessible:6})
    secrets.set(key,value)
  },
  deleteItemAsync:async (key:string)=>secrets.delete(key),
}))
vi.mock('../src/crypto',()=>{
  let id=0
  return {randomId:()=>String(++id)}
})

const config:DirectModel={id:'svc-00000000-0000-4000-8000-000000000001',name:'测试',baseUrl:'https://example.com/v1///',
  protocol:'openai-chat',models:['model-id'],credentialType:'bearer',isDefault:true,source:'local',hasKey:true,hasRemoteKey:false}
const messages=[{role:'user' as const,text:'ping'}]
const payload={model:'model-id',stream:false,messages:[{role:'user',content:'ping'}]}
function respond(body:object,status=200){
  const send=vi.fn(async (_url:string,_options:RequestInit)=>({ok:status===200,status,json:async()=>body}))
  vi.stubGlobal('fetch',send)
  return send
}
afterEach(()=>{
  vi.unstubAllGlobals()
  secrets.clear()
  files.clear()
})

it('displays just the service hostname and keeps an unparseable address',()=>{
  expect(serviceHostname('https://opencode.ai:8443/zen/go/v1')).toBe('opencode.ai')
  expect(serviceHostname('api.openai.com/v1')).toBe('api.openai.com/v1')
})

it('collapses to four models and searches the entire list regardless of expansion',()=>{
  const models=['glm-5.3','gpt-6-luna','deepseek-flash','deepseek-pro','gpt-6']
  expect(visibleModels(models,'',false)).toEqual(models.slice(0,4))
  expect(visibleModels(models,'',true)).toEqual(models)
  expect(visibleModels(models,' GPT ',false)).toEqual(['gpt-6-luna','gpt-6'])
  expect(visibleModels(models,'pro',true)).toEqual(['deepseek-pro'])
})

it('moves the preferred model to the front without reordering the others',()=>{
  expect(preferModel(['first','second','third'],'second')).toEqual(['second','first','third'])
})

it('merges comma and newline separated model IDs once in input order',()=>{
  expect(addModels(['first'],'second, first\nthird，second')).toEqual(['first','second','third'])
})

it('uses non-streaming OpenAI chat completions and forwards cancellation',async()=>{
  const send=respond({choices:[{message:{content:'pong'}}]})
  const {signal}=new AbortController()
  expect(await requestDirect(config,messages,signal,'secret')).toBe('pong')
  const [url,options]=send.mock.calls[0]
  expect(url).toBe('https://example.com/v1/chat/completions')
  expect(options).toMatchObject({method:'POST',headers:{Authorization:'Bearer secret','Content-Type':'application/json'}})
  expect(options.signal).toBe(signal)
  expect(JSON.parse(String(options.body))).toEqual(payload)
})

it('sends the session header only to OpenCode and its subdomains',async()=>{
  const send=respond({choices:[{message:{content:'pong'}}]})
  const go={...config,baseUrl:'https://opencode.ai/zen/go/v1'}
  await requestDirect(go,messages,undefined,'secret',undefined,{sessionId:'chat'})
  await requestDirect({...go,baseUrl:'https://sub.opencode.ai/v1'},messages,undefined,'secret',undefined,{sessionId:'ses_chat'})
  await requestDirect(go,messages,undefined,'secret')
  await requestDirect(config,messages,undefined,'secret',undefined,{sessionId:'chat'})
  expect(send.mock.calls[0][1].headers).toHaveProperty('x-opencode-session','ses_chat')
  expect(send.mock.calls[1][1].headers).toHaveProperty('x-opencode-session','ses_chat')
  expect(send.mock.calls[2][1].headers).toHaveProperty('x-opencode-session','ses_'+config.id)
  expect(send.mock.calls[3][1].headers).not.toHaveProperty('x-opencode-session')
})

it('encodes selected effort per protocol and priority only for OpenAI fast mode',async()=>{
  const send=respond({choices:[{message:{content:'pong'}}],content:[{type:'text',text:'pong'}],
    output:[{content:[{type:'output_text',text:'pong'}]}]})
  const options={effort:'high',fast:true}
  await requestDirect(config,messages,undefined,'secret',undefined,options)
  await requestDirect({...config,protocol:'openai-responses'},messages,undefined,'secret',undefined,options)
  await requestDirect({...config,protocol:'anthropic-messages'},messages,undefined,'secret',undefined,options)
  await requestDirect(config,messages,undefined,'secret',undefined,{fast:false})
  expect(send.mock.calls.map(([,init])=>JSON.parse(String(init.body)))).toEqual([
    {...payload,reasoning_effort:'high',service_tier:'priority'},
    {model:payload.model,input:payload.messages,stream:true,store:false,reasoning:{effort:'high'},service_tier:'priority'},
    {...payload,max_tokens:4096,output_config:{effort:'high'}},
    payload,
  ])
})

it('prefers explicit live capabilities over the same service catalog and protocol choices',async()=>{
  const send=respond({data:[
    {id:'one',capabilities:{reasoning:{supported:false}},efforts:['high']},
    {id:'two'},
    {id:'three',capabilities:{reasoning:{effort:['high','low']}},service_tiers:[{id:'priority'}]},
    {id:'four',supported_reasoning_efforts:['medium'],additional_speed_tiers:['fast']},
  ]})
  const live=await fetchDirectCapabilities(config,undefined,'secret')
  expect(send.mock.calls[0]).toEqual(['https://example.com/v1/models',{method:'GET',headers:{Authorization:'Bearer secret'},signal:undefined}])
  expect(live).toEqual({
    one:{efforts:[],fast:false,declared:true},
    three:{efforts:['low','high'],fast:true,declared:true},
    four:{efforts:['medium'],fast:true,declared:true},
  })
  const catalog={projects:[],profiles:[],routes:[{id:'route',name:'route',models:[
    {id:'one',label:'one',serviceId:'other',efforts:['max']},
    {id:'one',label:'one',serviceId:config.id,efforts:['high'],fast:true},
    {id:'two',label:'two',serviceId:'other',efforts:['max'],fast:true},
  ]}]}
  expect(directModelCapability(config,'one',catalog,live)).toEqual({efforts:[],fast:false,declared:true})
  expect(directModelCapability(config,'one',catalog)).toEqual({efforts:['high'],fast:true,declared:true})
  expect(directModelCapability(config,'two',catalog,live)).toEqual({efforts:['low','medium','high','xhigh'],fast:false,declared:false})
  expect(directModelCapability({...config,protocol:'anthropic-messages'},'two').efforts).toEqual(['low','medium','high','max'])
  expect(directModelCapability(config,'text-embedding-3')).toEqual({efforts:[],fast:false,declared:false})
})

it('sends saved chat options and clears them when retrying after model removal',async()=>{
  const direct=new Direct(()=>{})
  const go={...config,baseUrl:'https://opencode.ai/zen/go/v1',models:['model-id','second']}
  await direct.saveModel(go,'secret')
  const chat=direct.create(go.id)
  chat.model='second'
  chat.effort='high'
  chat.fast=true
  const failed=respond({},400)
  await direct.send(chat,go,'ping')
  const [,init]=failed.mock.calls[0]
  expect(init.headers).toHaveProperty('x-opencode-session','ses_'+chat.id)
  expect(JSON.parse(String(init.body))).toEqual({...payload,model:'second',reasoning_effort:'high',service_tier:'priority'})
  expect(new Direct(()=>{}).chats[0]).toMatchObject({model:'second',effort:'high',fast:true})
  const retry=respond({choices:[{message:{content:'pong'}}]})
  await direct.send(chat,{...go,models:['hidden','model-id'],hiddenModels:['hidden']})
  expect(JSON.parse(String(retry.mock.calls[0][1].body))).toEqual(payload)
  expect(chat.model).toBe('model-id')
  expect(chat.effort).toBeUndefined()
  expect(chat.fast).toBeUndefined()
})

it('sends Anthropic version and token limit and joins only text blocks',async()=>{
  const send=respond({content:[{type:'text',text:'答'},{type:'thinking'},{type:'text',text:'复'}]})
  const answer=await requestDirect({...config,protocol:'anthropic-messages',credentialType:'api-key'},messages,undefined,'secret')
  expect(answer).toBe('答复')
  const [url,options]=send.mock.calls[0]
  expect(url).toBe('https://example.com/v1/messages')
  expect(options).toMatchObject({method:'POST',headers:{'x-api-key':'secret','anthropic-version':'2023-06-01'}})
  expect(JSON.parse(String(options.body))).toEqual({...payload,max_tokens:4096})
})

it('reports HTTP failures with server detail and empty completions',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:400,text:async()=>JSON.stringify({error:{message:'Stream must be set to true'}})})))
  await expect(requestDirect(config,messages,undefined,'secret')).rejects.toThrow('HTTP 400 · Stream must be set to true')
  respond({choices:[]})
  await expect(requestDirect(config,messages,undefined,'secret')).rejects.toThrow('服务未返回回复正文')
})

it('uses streaming Responses API and tests connectivity via GET /models with fallback',async()=>{
  const sse='event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你好"}\n\nevent: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"世界"}\n\n'
  const send=vi.fn(async (_url:string,_options:RequestInit)=>({ok:true,status:200,text:async()=>sse}))
  vi.stubGlobal('fetch',send)
  const respConfig={...config,protocol:'openai-responses' as const}
  expect(await requestDirect(respConfig,messages,undefined,'secret')).toBe('你好世界')
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toMatchObject({stream:true,store:false})

  const modelsFetch=vi.fn(async (_url:string,_options:RequestInit)=>({ok:true,status:200,json:async()=>({data:[]})}))
  vi.stubGlobal('fetch',modelsFetch)
  await testDirect(respConfig,undefined,'secret')
  expect(modelsFetch.mock.calls[0][0]).toBe('https://example.com/v1/models')
  expect(modelsFetch.mock.calls[0][1]).toMatchObject({method:'GET',headers:{Authorization:'Bearer secret'}})
})

it('stores the key only in SecureStore and removes it with its model',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret')
  expect(secrets.get('clef.direct.key.'+config.id)).toBe('secret')
  expect(JSON.parse(files.get('direct-models.json')!)).toEqual([config])
  await direct.deleteModel(config.id)
  expect(secrets.size).toBe(0)
  expect(new Direct(()=>{}).models).toEqual([])
})

it('resumes a separate temporary chat and aborts its old request on reset',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret')
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(direct.create(config.id,true),config,'private')
  direct.open()
  expect(direct.chats).toEqual([])
  expect(files.has('direct-chats.json')).toBe(false)
  const restored=new Direct(()=>{})
  restored.open(restored.temporary)
  expect(restored.active!.messages.map(m=>m.text)).toEqual(['private','pong'])
  const previous=restored.active!
  const normal=restored.create(config.id)
  expect(restored.active).toBe(normal)
  expect(restored.temporary).toBe(previous)
  const request=new AbortController()
  restored.requests.set(previous.id,request)
  const fresh=restored.create(config.id,true)
  expect(request.signal.aborted).toBe(true)
  expect(restored.active).toBe(fresh)
  expect(restored.chats).toEqual([normal])
  expect(new Direct(()=>{}).temporary!.messages).toEqual([])
})

it('merges phone history by activity, searches locally and keeps it out of Mac preferences',()=>{
  const direct=new Direct(()=>{})
  const local=empty()
  local.listView={...defaultView,mode:'none'}
  const now=new Date()
  const recent=direct.create(config.id)
  recent.updatedAt=now.getTime()
  recent.messages.push({id:'message',role:'user',text:'本机关键字',createdAt:recent.updatedAt})
  const older=direct.create(config.id)
  older.updatedAt=now.getTime()-86400000
  const mac={session:'s',title:'Mac',attempt:'a',run:'r',state:'succeeded',provider:'codex',updatedAt:now.getTime()-1000}
  const list=(query='')=>sessionList(local,{type:'phone.summary',sessions:[mac],decisions:[],more:false},query,false,now,'全部',false,direct)
  expect(list().groups[0].rows.map(r=>r.row.session)).toEqual([recent.id,'s',older.id])
  expect(list('关键字').groups[0].rows.map(r=>r.direct)).toEqual([recent])
  expect(homeSections(list().groups,'none',true,now).at(-1)).toMatchObject({key:'idle',rows:[{direct:older}]})
  older.pinned=true
  expect(list().groups[0]).toMatchObject({pinned:true,rows:[{direct:older}]})
  expect(list().order).toEqual(['s'])
  expect(local.chats).toBeUndefined()
})

it('uses Responses with the selected model and Anthropic bearer authentication',async()=>{
  const send=respond({output:[{type:'reasoning'},{type:'message',content:[{type:'output_text',text:'pong'}]}]})
  expect(await requestDirect({...config,protocol:'openai-responses',models:['one','two']},messages,undefined,'secret','two')).toBe('pong')
  const [url,options]=send.mock.calls[0]
  expect(url).toBe('https://example.com/v1/responses')
  expect(JSON.parse(String(options.body))).toEqual({model:'two',input:payload.messages,stream:true,store:false})
  const anthropic=respond({content:[{type:'text',text:'pong'}]})
  await requestDirect({...config,protocol:'anthropic-messages'},messages,undefined,'secret')
  expect(anthropic.mock.calls[0][1].headers).toMatchObject({Authorization:'Bearer secret'})
  expect(anthropic.mock.calls[0][1].headers).not.toHaveProperty('x-api-key')
})

it('migrates V5 service credentials and history together without writing credentials to JSON',()=>{
  secrets.set('clef.direct.key.old','secret')
  files.set('direct-models.json',JSON.stringify([{id:'old',name:config.name,baseUrl:config.baseUrl,model:'model-id',protocol:'openai',isDefault:true}]))
  files.set('direct-chats.json',JSON.stringify([{modelId:'old',messages}]))
  const direct=new Direct(()=>{})
  expect(direct.models).toEqual([config])
  expect(new Direct(()=>{}).chats).toEqual([{modelId:config.id,model:'model-id',messages}])
  expect([...secrets]).toEqual([['clef.direct.key.'+config.id,'secret']])
  expect(files.get('direct-models.json')).not.toContain('secret')
})

it('syncs metadata independently and drops the local key when the Mac changes the URL',async()=>{
  const direct=new Direct(()=>{})
  const {id,name,protocol,baseUrl,credentialType}=config
  const service={id,name,protocol,credentialType,baseUrl,models:['one','two'],hasKey:true}
  direct.sync('host',[service])
  expect(direct.models[0]).toMatchObject({source:'sync',hasKey:false,hasRemoteKey:true,models:service.models})
  await direct.saveModel(service,'secret')
  const changed={...service,baseUrl:'https://changed.invalid'}
  await expect(direct.saveModel(changed,'')).rejects.toThrow('重新输入密钥')
  direct.sync('host',[changed])
  expect(secrets.size).toBe(0)
  expect(direct.models[0].hasKey).toBe(false)
  direct.sync('host',[])
  expect(direct.models).toEqual([])
})

it('rolls back an in-flight image prompt and clears the title when removing the first round',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret')
  const chat=direct.create(config.id)
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(chat,config,'ping')
  const pending=direct.send(chat,config,'',['photo'])
  const request=direct.requests.get(chat.id)!
  const image=chat.messages[2]
  expect(direct.rollback(chat,'missing')).toBeUndefined()
  expect(request.signal.aborted).toBe(false)
  expect(direct.rollback(chat,image.id)).toBe(image)
  expect(request.signal.aborted).toBe(true)
  expect(direct.requests.has(chat.id)).toBe(false)
  await pending
  expect(chat.messages.map(m=>m.text)).toEqual(['ping','pong'])
  expect(chat.title).toBe('ping')
  expect(direct.rollback(chat,chat.messages[0].id)?.text).toBe('ping')
  expect(new Direct(()=>{}).chats[0]).toMatchObject({title:'新建聊天',messages:[]})
})

it('persists the Chat mode and separate model choices and resolves them against keyed services',async()=>{
  const direct=new Direct(()=>{})
  const chat={id:config.id,model:'old',effort:'high',fast:true}
  const ephemeral={id:config.id,model:'second',effort:'low',fast:false}
  await direct.saveModel({...config,models:['first','second','old']},'secret',['first'])
  direct.rememberChatMode('mac')
  direct.rememberEphemeralMode('direct')
  direct.remember('chat',chat)
  direct.remember('ephemeral',ephemeral)
  expect(JSON.parse(files.get('direct-prefs.json')!)).toEqual({chatMode:'mac',ephemeralMode:'direct',chat,ephemeral})
  const restored=new Direct(()=>{})
  expect(restored.prefs.chatMode).toBe('mac')
  expect(restored.prefs.ephemeralMode).toBe('direct')
  expect(restored.resolveChoice('chat')).toEqual(chat)
  expect(restored.resolveChoice('ephemeral')).toEqual(ephemeral)
  await restored.saveModel({...config,models:['first','second']},'')
  expect(restored.resolveChoice('chat')).toEqual({id:config.id,model:'second'})
  restored.models[0].hasKey=false
  expect(restored.resolveChoice('chat')).toBeUndefined()
  await restored.deleteModel(config.id)
  expect(restored.resolveChoice('ephemeral')).toBeUndefined()
})

it('keeps one visible model and uses the first visible model as the default',()=>{
  const models=['a','b','c']
  expect(normalizeHiddenModels(models,['removed'])).toBeUndefined()
  expect(normalizeHiddenModels(models,['a','b','b','removed','c'])).toEqual(['b','c'])
  const hidden=toggleModelVisibility(models,['a'],'b')
  expect(hidden).toEqual(['a','b'])
  expect(toggleModelVisibility(models,hidden,'c')).toBe(hidden)
  expect(toggleModelVisibility(models,hidden,'a')).toEqual(['b'])
  expect(shownModels({models,hiddenModels:hidden})).toEqual(['c'])
  expect(defaultServiceModel({models,hiddenModels:hidden})).toBe('c')
  expect(shownModels({models,hiddenModels:models})).toEqual(models)
})

it('keeps visibility local without changing the default service and handles removal of the only visible model',()=>{
  const direct=new Direct(()=>{})
  const {id,name,protocol,baseUrl,credentialType}=config
  const service={id,name,protocol,baseUrl,credentialType,models:['a','b','c'],hasKey:true}
  direct.sync('host',[service])
  direct.setHiddenModels(id,['b','c','removed'])
  const restored=new Direct(()=>{})
  expect(restored.models[0]).toMatchObject({isDefault:false,hiddenModels:['b','c']})
  restored.sync('host',[service])
  expect(shownModels(restored.models[0])).toEqual(['a'])
  restored.sync('host',[{...service,models:['b','c']}])
  expect(restored.models[0]).toMatchObject({isDefault:false,hiddenModels:['c']})
  expect(shownModels(restored.models[0])).toEqual(['b'])
})
