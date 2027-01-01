import { afterEach, expect, it, vi } from 'vitest'
import { globalProxy, resolveEffectiveProxy, saveGlobalProxy, saveProxyPassword } from '../src/proxy'
import { sessionList, homeSections, defaultView } from '../src/session-list'
import { empty } from '../src/tasks'
import { handoffSummary, directImageUri, addModels, defaultServiceModel, Direct, directModelCapability, fetchDirectCapabilities, fetchDirectModels,
  normalizeSelectedModels, requestDirect, serviceHostname, shownModels, testDirect, toggleModelSelection, visibleModels, type DirectModel } from '../src/direct'

const files = new Map<string,string>()
const reads:string[]=[]
const secrets = new Map<string,string>()
const handlers=new Map<string,(event:object)=>void>()
const native={
  proxyRequest:vi.fn(),
  proxyStreamStart:vi.fn(),
  proxyCancel:vi.fn(async(requestId:string)=>handlers.get('proxyStreamError')?.({requestId,error:'cancelled'})),
  addListener(name:string,fn:(event:object)=>void){
    handlers.set(name,fn)
    return {remove:()=>handlers.delete(name)}
  },
}
vi.mock('expo',()=>({uuid:{v4:()=> '00000000-0000-4000-8000-000000000001'},requireOptionalNativeModule:()=>native}))
vi.mock('expo-file-system',()=>{
  class Directory {
    exists=true
    constructor(_:string,public name:string){}
    create(){}
    list(){
      return [...files.keys()].filter(path=>path.startsWith(this.name+'/')).map(path=>new File('doc',path))
    }
  }
  class File {
    path:string
    constructor(base:string|Directory,name?:string){
      this.path=typeof base==='string'?name ?? base.slice('file://doc/'.length):base.name+'/'+name
    }
    get name(){return this.path.split('/').at(-1)!}
    get uri(){return 'file://doc/'+this.path}
    get size(){return files.get(this.path)!.length}
    get exists(){return files.has(this.path)}
    textSync(){reads.push(this.path);return files.get(this.path)}
    base64Sync(){return btoa(files.get(this.path)!)}
    writeSync(value:string,options?:{encoding:string}){
      files.set(this.path,options?.encoding==='base64'?atob(value):value)
    }
    delete(){files.delete(this.path)}
  }
  return {Paths:{document:'doc'},File,Directory}
})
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
const streaming={...payload,stream:true,stream_options:{include_usage:true}}
function respond(body:object,status=200){
  const send=vi.fn(async (_url:string,_options:RequestInit)=>({ok:status===200,status,json:async()=>body}))
  vi.stubGlobal('fetch',send)
  return send
}
afterEach(()=>{
  vi.useRealTimers()
  reads.length=0
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  secrets.clear()
  files.clear()
})

const globalRoute={protocol:'socks5' as const,host:'192.168.1.10',port:7890,enabled:true}
const httpRoute={protocol:'http' as const,host:'localhost',port:8080,username:'clef'}
const custom={...config,proxyMode:'custom' as const,customProxy:httpRoute}

it('resolves the local route without falling through from direct or custom to global',()=>{
  expect(resolveEffectiveProxy(config,globalRoute)).toEqual({...globalRoute,passwordKey:'global'})
  expect(resolveEffectiveProxy(config,{...globalRoute,enabled:false})).toBeUndefined()
  expect(resolveEffectiveProxy(config,{...globalRoute,host:' '})).toBeUndefined()
  expect(resolveEffectiveProxy({...config,proxyMode:'direct'},globalRoute)).toBeUndefined()
  expect(resolveEffectiveProxy(custom,{...globalRoute,enabled:false})).toEqual({...httpRoute,passwordKey:config.id})
  expect(resolveEffectiveProxy({...custom,customProxy:{...httpRoute,port:65536}},globalRoute)).toBeUndefined()
})

it('keeps credentials in separate keychain entries and local proxy settings through Mac sync and save',async()=>{
  const direct=new Direct(()=>{})
  const {id,name,models,protocol,credentialType,baseUrl}=config
  const remote={id,name,models,protocol,credentialType,baseUrl,hasKey:true}
  direct.sync('Mac',[remote])
  await saveGlobalProxy(globalRoute,'global-secret')
  const customProxy=await saveProxyPassword(id,httpRoute,'local-secret')
  direct.updateServiceModels(id,models,models,false,{proxyMode:'custom',customProxy})
  direct.sync('Mac',[{...remote,name:'renamed'}])
  await direct.saveModel(remote,'api-key')
  expect(new Direct(()=>{}).models[0]).toMatchObject({proxyMode:'custom',customProxy})
  expect([...files.values()].join('')).not.toMatch(/global-secret|local-secret|api-key/)
  expect(secrets.get('clef.proxy.password.'+id)).toBe('local-secret')
  expect(secrets.get('clef.proxy.password.global')).toBe('global-secret')
  await saveGlobalProxy({...globalProxy(),enabled:false},'')
  expect(secrets.has('clef.proxy.password.global')).toBe(false)
  direct.sync('Mac',[])
  expect(secrets.has('clef.proxy.password.'+id)).toBe(false)
  await direct.saveModel({...custom,customProxy:await saveProxyPassword(id,httpRoute,'proxy-password')},'api-key')
  await direct.deleteModel(id)
  expect(secrets.size).toBe(0)
})

it('routes model lookup and JSON chat through native HTTP, and bypasses global proxy in direct mode',async()=>{
  const send=respond({choices:[{message:{content:'direct'}}]})
  await saveGlobalProxy({...globalRoute,username:'user'},'global-secret')
  const list={status:200,headers:{},body:JSON.stringify({data:[{id:'m'}]})}
  native.proxyRequest.mockResolvedValueOnce(list).mockResolvedValueOnce(list).mockResolvedValueOnce({
    status:200,headers:{},body:JSON.stringify({choices:[{message:{content:'proxied'}}]}),
  })
  expect(await testDirect(config,undefined,'api')).toBe(true)
  expect(native.proxyRequest.mock.calls[0][1]).toMatchObject({
    url:'https://example.com/v1/models',method:'GET',headers:{Authorization:'Bearer api'},
    proxy:{protocol:'socks5',username:'user',password:'global-secret'},
  })
  expect((await fetchDirectModels(custom,undefined,'api')).models).toEqual(['m'])
  expect(await requestDirect(custom,messages,undefined,'api')).toBe('proxied')
  expect(native.proxyRequest.mock.calls[2][1].proxy).toMatchObject(httpRoute)
  expect(native.proxyRequest.mock.calls[2][1].proxy.password).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  expect(await requestDirect({...config,proxyMode:'direct'},messages,undefined,'api')).toBe('direct')
  await saveGlobalProxy({...globalRoute,enabled:false},'')
  expect(await requestDirect(config,messages,undefined,'api')).toBe('direct')
  expect(send).toHaveBeenCalledTimes(2)
})

it.each(['openai-chat','openai-responses','anthropic-messages'] as const)('streams %s proxy bytes into the same delta and usage parser',async protocol=>{
  const events=protocol==='openai-chat'?[
    {choices:[{delta:{reasoning_content:'思考'}}]}, {choices:[{delta:{content:'答案'}}],usage:{prompt_tokens:3,completion_tokens:2}},
  ]:protocol==='openai-responses'?[
    {type:'response.reasoning_summary_text.delta',delta:'思考'},{type:'response.output_text.delta',delta:'答案'},
    {type:'response.completed',response:{usage:{input_tokens:3,output_tokens:2}}},
  ]:[
    {type:'message_start',message:{usage:{input_tokens:3}}},{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'思考'}},
    {type:'content_block_delta',delta:{type:'text_delta',text:'答案'}},{type:'message_delta',usage:{output_tokens:2}},
  ]
  const onDelta=vi.fn(),onUsage=vi.fn()
  native.proxyStreamStart.mockImplementationOnce(async(requestId,options)=>{
    expect(JSON.parse(options.body).stream).toBe(true)
    expect(options.headers['x-opencode-session']).toBe('ses_chat')
    const bytes=new TextEncoder().encode(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''))
    const split=bytes.indexOf(0xe6)+1
    for(const part of [bytes.slice(0,split),bytes.slice(split)]){
      handlers.get('proxyStreamChunk')!({requestId,data:btoa(String.fromCharCode(...part))})
    }
    expect(onDelta.mock.calls).toEqual([['','思考'],['答案','']])
    handlers.get('proxyStreamEnd')!({requestId,status:200,headers:{},body:''})
  })
  const service={...custom,baseUrl:'https://opencode.ai/v1',protocol}
  expect(await requestDirect(service,messages,undefined,'api','m',{sessionId:'chat',onDelta,onUsage})).toBe('答案')
  expect(onUsage).toHaveBeenLastCalledWith({input:3,output:2})
  expect(handlers.size).toBe(0)
})

it('cancels the native stream by request id and releases the event subscriptions',async()=>{
  const controller=new AbortController()
  native.proxyStreamStart.mockImplementationOnce(async()=>controller.abort())
  await expect(requestDirect(custom,messages,controller.signal,'api','m',{onDelta:vi.fn()})).rejects.toThrow('cancelled')
  expect(native.proxyCancel).toHaveBeenCalledWith(native.proxyStreamStart.mock.calls[0][0])
  expect(handlers.size).toBe(0)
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
    {id:'two'},{id:''},{id:'one'},
    {id:'three',capabilities:{reasoning:{effort:['high','low']}},service_tiers:[{id:'priority'}]},
    {id:'four',supported_reasoning_efforts:['medium'],additional_speed_tiers:['fast']},
  ]})
  const {models,capabilities:live}=await fetchDirectModels(config,undefined,'secret')
  expect(models).toEqual(['one','two','three','four'])
  expect(await fetchDirectCapabilities(config,undefined,'secret')).toEqual(live)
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
  const withBuiltin={projects:[],profiles:[],routes:[
    {id:'codex',name:'Codex',driver:'codex',models:[{id:'gpt-6.3-astra',label:'GPT-6.3-Astra',efforts:['low','medium','high','xhigh'],fast:true}]},
    {id:'claude',name:'Claude Code',driver:'claude',models:[{id:'claude-sonnet',label:'Claude Sonnet',efforts:['low','medium','high','max'],fast:true}]},
    {id:'proxy',name:'Proxy',models:[{id:'gpt-6.3-astra',label:'gpt-6.3-astra',serviceId:config.id,efforts:['low','medium','high','xhigh','max']}]},
  ]}
  expect(directModelCapability(config,'gpt-6.3-astra',withBuiltin)).toEqual({efforts:['low','medium','high','xhigh','max'],fast:true,declared:true})
  expect(directModelCapability({...config,id:'svc-fresh'},'gpt-6.3-astra',withBuiltin)).toEqual({efforts:['low','medium','high','xhigh'],fast:true,declared:true})
  expect(directModelCapability({...config,id:'svc-anthropic',protocol:'anthropic-messages'},'gpt-6.3-astra',withBuiltin)).toEqual({efforts:['low','medium','high','max'],fast:false,declared:false})
  expect(directModelCapability({...config,id:'svc-anthropic',protocol:'anthropic-messages'},'claude-sonnet',withBuiltin)).toEqual({efforts:['low','medium','high','max'],fast:true,declared:true})
  expect(directModelCapability({...config,protocol:'anthropic-messages'},'two').efforts).toEqual(['low','medium','high','max'])
  expect(directModelCapability(config,'text-embedding-3')).toEqual({efforts:[],fast:false,declared:false})
})

it('reports refresh errors while capability lookup stays silent',async()=>{
  respond({data:[]})
  await expect(fetchDirectModels(config,undefined,'secret')).rejects.toThrow('服务未返回模型列表')
  expect(await fetchDirectCapabilities(config,undefined,'secret')).toEqual({})
  respond({},403)
  await expect(fetchDirectModels(config,undefined,'secret')).rejects.toThrow('HTTP 403')
  expect(await fetchDirectCapabilities(config,undefined,'secret')).toEqual({})
})

it('sends saved chat options and clears them when retrying after deselection',async()=>{
  const direct=new Direct(()=>{})
  const go={...config,baseUrl:'https://opencode.ai/zen/go/v1',models:['model-id','second'],selectedModels:['model-id','second']}
  await direct.saveModel(go,'secret',go.selectedModels)
  const chat=direct.create(go.id)
  chat.model='second'
  chat.effort='high'
  chat.fast=true
  const failed=respond({},400)
  await direct.send(chat,go,'ping')
  const [,init]=failed.mock.calls[0]
  expect(init.headers).toHaveProperty('x-opencode-session','ses_'+chat.id)
  expect(JSON.parse(String(init.body))).toEqual({...streaming,model:'second',reasoning_effort:'high',service_tier:'priority'})
  expect(new Direct(()=>{}).chats[0]).toMatchObject({model:'second',effort:'high',fast:true})
  const retry=respond({choices:[{message:{content:'pong'}}]})
  await direct.send(chat,{...go,selectedModels:['model-id']})
  expect(JSON.parse(String(retry.mock.calls[0][1].body))).toEqual(streaming)
  expect(chat.model).toBe('model-id')
  expect(chat.effort).toBeUndefined()
  expect(chat.fast).toBeUndefined()
})

it('saves a user-facing error without sending or rejecting when nothing is selected',async()=>{
  const direct=new Direct(()=>{})
  const send=respond({})
  const chat=direct.create(config.id,false,{id:config.id,model:'model-id',effort:'high',fast:true})
  await direct.send(chat,config,'ping')
  expect(send).not.toHaveBeenCalled()
  expect(direct.requests.has(chat.id)).toBe(false)
  expect(new Direct(()=>{}).loadChat(chat.id)?.messages).toMatchObject([{role:'user',text:'ping',error:'请先在模型服务中勾选可用模型'}])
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

it('keeps text and photos across model mode changes and clears only the sent draft',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret',config.models)
  const temporary=direct.create(config.id,true)
  const chat=direct.setDraft('chat',{text:'chat',images:[btoa('image')]})
  const draft=direct.setDraft(temporary.id,{text:'private',images:[btoa('photo')]})
  direct.rememberChatMode('mac')
  direct.open()
  direct.rememberChatMode('direct')
  direct.open(temporary)
  expect(direct.drafts.get(temporary.id)).toEqual(draft)
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(temporary,direct.models[0],draft.text,draft.images)
  expect(direct.drafts.has(temporary.id)).toBe(false)
  expect(direct.drafts.get('chat')).toEqual(chat)
  await direct.send(direct.create(config.id),direct.models[0],chat.text,chat.images,'chat')
  expect(direct.drafts.size).toBe(0)
})

it('resumes a separate temporary chat and aborts its old request on reset',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret',config.models)
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(direct.create(config.id,true),direct.models[0],'private')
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
  const hit=list('关键字').groups[0].rows[0]
  expect(hit).toMatchObject({direct:recent,match:'message'})
  direct.open(hit.direct,hit.match)
  expect(direct.jump).toBe('message')
  expect(homeSections(list().groups,'none',true,now).at(-1)).toMatchObject({key:'idle',rows:[{direct:older}]})
  older.pinned=true
  expect(list().groups[0]).toMatchObject({pinned:true,rows:[{direct:older}]})
  expect(list().order).toEqual(['s'])
  expect(local.chats).toBeUndefined()
})

it('hands off only the last three rounds after the latest divider without image data, errors or thinking',()=>{
  const user=(text:string)=>({role:'user' as const,id:text,text,createdAt:1,images:['private.jpg']})
  const reply=(text:string)=>({role:'assistant' as const,id:text,text,createdAt:2,thinking:'private'})
  const latest=[user('计划'),reply('分两步'),user('执行'),{...reply('失败'),error:'error'}]
  expect(handoffSummary([user('旧话题'),{...user(''),kind:'divider'},...latest])).toBe('我：计划\n\n助手：分两步\n\n我：执行')
  expect(handoffSummary([user('一'),reply('旧结论'),user('二'),reply('新结论'),...latest])).toMatch(/^我：二/)
  expect(handoffSummary([user('长'.repeat(4000)),reply('答'.repeat(4000)),...latest]).length).toBeLessThanOrEqual(3000)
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
  files.set('direct-chats.json',JSON.stringify([{id:'legacy',modelId:'old',messages}]))
  const direct=new Direct(()=>{})
  expect(direct.models).toEqual([config])
  expect(new Direct(()=>{}).loadChat('legacy')).toMatchObject({modelId:config.id,model:'model-id',messages})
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
  await direct.saveModel(config,'secret',config.models)
  const chat=direct.create(config.id)
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(chat,direct.models[0],'ping')
  const pending=direct.send(chat,direct.models[0],'',[btoa('photo')])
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
  expect(new Direct(()=>{}).loadChat(chat.id)).toMatchObject({title:'新建聊天',messages:[]})
})

it('persists the Chat mode and separate model choices and resolves them against keyed services',async()=>{
  const direct=new Direct(()=>{})
  const chat={id:config.id,model:'old',effort:'high',fast:true}
  const ephemeral={id:config.id,model:'second',effort:'low',fast:false}
  await direct.saveModel({...config,models:['first','second','old']},'secret',['old','second'])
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
  restored.updateServiceModels(config.id,restored.models[0].models,['second'])
  expect(restored.resolveChoice('chat')).toEqual({id:config.id,model:'second'})
  restored.updateServiceModels(config.id,restored.models[0].models,[])
  expect(restored.resolveChoice('chat')).toBeUndefined()
  restored.updateServiceModels(config.id,restored.models[0].models,['second'])
  restored.models[0].hasKey=false
  expect(restored.resolveChoice('chat')).toBeUndefined()
  await restored.deleteModel(config.id)
  expect(restored.resolveChoice('ephemeral')).toBeUndefined()
})

it('starts with no selection and toggles in selection order without changing the model list',()=>{
  const models=['a','b','c']
  expect(shownModels({models})).toEqual([])
  expect(defaultServiceModel({models})).toBeUndefined()
  expect(normalizeSelectedModels(models,['removed'])).toBeUndefined()
  expect(normalizeSelectedModels(models,['c','c','removed','a'])).toEqual(['c','a'])
  const selected=toggleModelSelection(models,['c'],'a')
  expect(shownModels({models,selectedModels:selected})).toEqual(['c','a'])
  expect(defaultServiceModel({models,selectedModels:selected})).toBe('c')
  expect(toggleModelSelection(models,selected,'removed')).toEqual(['c','a'])
  const last=toggleModelSelection(models,selected,'c')
  expect(last).toEqual(['a'])
  expect(toggleModelSelection(models,last,'a')).toEqual([])
  expect(models).toEqual(['a','b','c'])
})

it('keeps refreshed models and selection local across sync until the address or protocol changes',()=>{
  const direct=new Direct(()=>{})
  const {id,name,protocol,baseUrl,credentialType}=config
  const service={id,name,protocol,baseUrl,credentialType,models:['a','b'],hasKey:true}
  direct.sync('host',[service])
  direct.updateServiceModels(id,['b','c'],['c','a','b','c'],true)
  const restored=new Direct(()=>{})
  expect(restored.models[0]).toMatchObject({isDefault:false,models:['b','c'],selectedModels:['c','b'],modelsRefreshed:true})
  restored.sync('host',[{...service,name:'new'}])
  expect(restored.models[0]).toMatchObject({name:'new',models:['b','c'],selectedModels:['c','b'],modelsRefreshed:true})
  const moved={...service,baseUrl:'https://changed.invalid'}
  restored.sync('host',[moved])
  expect(restored.models[0]).toMatchObject({isDefault:false,models:['a','b'],selectedModels:['b']})
  expect(restored.models[0].modelsRefreshed).toBeUndefined()
  restored.updateServiceModels(id,['c'],['c'],true)
  restored.sync('host',[{...moved,protocol:'openai-responses'}])
  expect(restored.models[0].modelsRefreshed).toBeUndefined()
  expect(restored.models[0].selectedModels).toBeUndefined()
})

it('prefers a keyed service with a selection and keeps the default accessible with zero selections',async()=>{
  const direct=new Direct(()=>{})
  const other={...config,id:'other'}
  await direct.saveModel(other,'secret',other.models)
  await direct.saveModel(config,'secret')
  expect(direct.defaultModel?.id).toBe(other.id)
  direct.updateServiceModels(config.id,config.models,config.models)
  expect(direct.defaultModel?.id).toBe(config.id)
  direct.updateServiceModels(config.id,config.models,[])
  direct.updateServiceModels(other.id,other.models,[])
  expect(direct.defaultModel?.id).toBe(config.id)
})

it('shards legacy history, externalizes JPEGs and reads each opened detail only once',async()=>{
  const chats=['a','b'].map(id=>({id,title:id,updatedAt:1,modelId:config.id,pinned:false,archived:false,
    messages:[{id:'m',createdAt:1,role:'user',text:'old '+id,images:[btoa('jpeg'+id)]},
      {id:'r',createdAt:2,role:'assistant',text:'reply'}]}))
  files.set('direct-chats.json',JSON.stringify(chats))
  const direct=new Direct(()=>{})
  expect(files.has('direct-chats.json')).toBe(false)
  expect(JSON.parse(files.get('direct-index.json')!)).toEqual(chats.map(({messages,...chat})=>({...chat,preview:'reply',messageCount:2})))
  expect(files.get('direct-chats/a.json')).not.toContain(btoa('jpega'))
  expect(direct.mediaBytes()).toBe(10)
  reads.length=0
  const restored=new Direct(()=>{})
  expect(reads).toEqual(['direct-index.json'])
  restored.chats[0].pinned=true
  restored.save(restored.chats[0])
  restored.open(restored.chats[0])
  expect(restored.active).toBe(restored.loadChat('a'))
  expect(restored.active?.pinned).toBe(true)
  expect(reads).toEqual(['direct-index.json','direct-chats/a.json'])
  const image=restored.active!.messages[0].images![0]
  const uri=directImageUri(image)
  expect(uri).toBe('file://doc/direct-media/'+image)
  expect(directImageUri(btoa('old'))).toBe('data:image/jpeg;base64,'+btoa('old'))
  const send=respond({choices:[{message:{content:'ok'}}]})
  await requestDirect(config,[{role:'user',text:'',images:[image,uri,btoa('old')]}],undefined,'key')
  expect(JSON.parse(String(send.mock.calls[0][1].body)).messages[0].content.map((c:{image_url:{url:string}})=>c.image_url.url))
    .toEqual(['jpega','jpega','old'].map(value=>'data:image/jpeg;base64,'+btoa(value)))
  restored.remove(restored.chats[1])
  expect(files.has('direct-chats/b.json')).toBe(false)
  expect(restored.mediaBytes()).toBe(5)
})

it('removes local archives and their media in one index update, keeping unarchived chats',()=>{
  const changed=vi.fn()
  const direct=new Direct(changed)
  for(const id of ['keep','a','b']){
    const chat=direct.create(config.id,false,undefined,id)
    chat.archived=id!=='keep'
    direct.save(chat)
    direct.setDraft(id,{text:id,images:[btoa(id)]})
  }
  changed.mockClear()
  direct.remove(...direct.chats.filter(c=>c.archived))
  expect(changed).toHaveBeenCalledOnce()
  const restored=new Direct(()=>{})
  expect(restored.chats.map(c=>c.id)).toEqual(['keep'])
  expect([...restored.drafts.keys()]).toEqual(['keep'])
  expect(restored.mediaBytes()).toBe(4)
  expect([...files.keys()].filter(k=>k.startsWith('direct-chats/'))).toEqual(['direct-chats/keep.json'])
})

it('restores draft paths, transfers sent images and removes only unused media on clear, rollback and reset',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'key',config.models)
  const draft=direct.setDraft('chat',{text:'你好',images:[btoa('a'),btoa('b'),btoa('c')]})
  expect(files.get('direct-drafts.json')).not.toContain(btoa('a'))
  const restored=new Direct(()=>{})
  expect(restored.drafts.get('chat')).toEqual(draft)
  const images=draft.images!.slice(1)
  restored.setDraft('chat',{text:draft.text,images})
  expect(restored.mediaBytes()).toBe(2)
  const chat=restored.create(config.id)
  respond({choices:[{message:{content:'ok'}}]})
  await restored.send(chat,restored.models[0],draft.text,images,'chat')
  expect(new Direct(()=>{}).drafts.size).toBe(0)
  expect(chat.messages[0].images).toEqual(images)
  const temp=restored.create(config.id,true)
  await restored.send(temp,restored.models[0],'',[btoa('temp')])
  restored.setDraft(temp.id,{text:'',images:[btoa('draft')]})
  files.set('direct-media/orphan.jpg','orphan')
  restored.clearUnusedMedia()
  expect(restored.mediaBytes()).toBe(11)
  restored.create(config.id,true)
  expect(restored.mediaBytes()).toBe(2)
  restored.rollback(chat,chat.messages[0].id)
  expect(restored.mediaBytes()).toBe(0)
  restored.setDraft('chat',{text:'',images:[btoa('clear')]})
  restored.setDraft('chat',{text:''})
  expect(restored.mediaBytes()).toBe(0)
})

function sse(...events:object[]){
  return events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('')
}
it('streams split UTF-8 chat deltas locally in batches and persists usage only on completion',async()=>{
  vi.useFakeTimers()
  let stream!:ReadableStreamDefaultController<Uint8Array>
  const body=new ReadableStream<Uint8Array>({start(controller){stream=controller}})
  const send=vi.fn(async (_url:string,_options:RequestInit)=>({ok:true,body}))
  vi.stubGlobal('fetch',send)
  const changed=vi.fn(),listener=vi.fn()
  const direct=new Direct(changed)
  await direct.saveModel(config,'key',config.models)
  const chat=direct.create(config.id)
  const unsubscribe=direct.subscribe(chat.id,listener)
  changed.mockClear()
  const pending=direct.send(chat,direct.models[0],'ping')
  const bytes=new TextEncoder().encode(sse({choices:[{delta:{reasoning_content:'想'}}]},
    {choices:[{delta:{content:'你'}}]},{choices:[{delta:{content:'好'}}]}))
  for(const byte of bytes)stream.enqueue(Uint8Array.of(byte))
  await vi.advanceTimersByTimeAsync(65)
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual(streaming)
  expect(listener).toHaveBeenCalledTimes(1)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(direct.live.get(chat.id)).toMatchObject({text:'你好',thinking:'想'})
  expect(files.get('direct-chats/'+chat.id+'.json')).not.toContain('你好')
  stream.enqueue(new TextEncoder().encode(sse({choices:[],usage:{prompt_tokens:7,completion_tokens:4,
    prompt_tokens_details:{cached_tokens:3},completion_tokens_details:{reasoning_tokens:2}}})+'data: [DONE]'))
  stream.close()
  await pending
  unsubscribe()
  expect(changed).toHaveBeenCalledTimes(2)
  expect(direct.live.size).toBe(0)
  expect(new Direct(()=>{}).loadChat(chat.id)?.messages[1]).toMatchObject({text:'你好',thinking:'想',durationMs:65,
    usage:{input:7,output:4,cached:3,reasoning:2}})
})

it.each(['openai-responses','anthropic-messages'] as const)('parses %s SSE with text fallback, tool and system prompt',async protocol=>{
  const responses=protocol==='openai-responses'
  const raw=responses?sse(
    {type:'response.reasoning_summary_text.delta',delta:'思考'},
    {type:'response.output_text.delta',delta:'正文'},
    {type:'response.completed',response:{output:[{content:[{type:'output_text',text:'正文'}]}],
      usage:{input_tokens:8,output_tokens:5,input_tokens_details:{cached_tokens:3}}}}
  ):sse(
    {type:'message_start',message:{usage:{input_tokens:8,cache_read_input_tokens:3}}},
    {type:'content_block_delta',delta:{type:'thinking_delta',thinking:'思考'}},
    {type:'content_block_delta',delta:{type:'text_delta',text:'正文'}},
    {type:'message_delta',usage:{output_tokens:5}}
  )
  const send=vi.fn(async (_url:string,_options:RequestInit)=>({ok:true,text:async()=>raw}))
  vi.stubGlobal('fetch',send)
  const onUsage=vi.fn(),onDelta=vi.fn()
  expect(await requestDirect({...config,protocol},messages,undefined,'key',undefined,
    {webSearch:true,systemPrompt:'系统',onDelta,onUsage})).toBe('正文')
  expect(onDelta.mock.calls).toEqual([['','思考'],['正文','']])
  expect(onUsage).toHaveBeenLastCalledWith({input:8,output:5,cached:3})
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toMatchObject(responses?
    {stream:true,instructions:'系统',tools:[{type:'web_search_preview'}]}:
    {stream:true,system:'系统',tools:[{type:'web_search_20250305',name:'web_search'}]})
  await requestDirect({...config,protocol},messages,undefined,'key',undefined,{webSearch:false})
  expect(JSON.parse(String(send.mock.calls[1][1].body))).not.toHaveProperty('tools')
})

it('filters after the last divider and regenerates in place with the original model and only earlier context',async()=>{
  const direct=new Direct(()=>{})
  const models=['one','two']
  await direct.saveModel({...config,models},'key',models)
  const chat=direct.create(config.id)
  const model=direct.models[0]
  const send=respond({choices:[{message:{content:'答案'}}]})
  await direct.send(chat,model,'# **123456789012345**')
  expect(chat.title).toBe('123456789012')
  direct.divider(chat)
  await direct.send(chat,model,'中间')
  direct.divider(chat)
  const divider=chat.messages.at(-1)!
  chat.systemPrompt='系统'
  chat.webSearch=true
  await direct.send(chat,model,'新问题')
  const target=chat.messages.at(-1)!
  chat.model='two'
  await direct.send(chat,model,'后续')
  const body=JSON.parse(String(send.mock.calls[2][1].body))
  expect(body.messages).toEqual([{role:'system',content:'系统'},{role:'user',content:'新问题'}])
  expect(body).not.toHaveProperty('tools')
  const redo=respond({choices:[{message:{content:'新答案'}}]})
  await direct.regenerate(chat,target)
  expect(JSON.parse(String(redo.mock.calls[0][1].body))).toEqual(body)
  expect(chat.messages.slice(-3).map(m=>m.text)).toEqual(['新答案','后续','答案'])
  expect(chat.model).toBe('two')
  direct.divider(chat,divider.id)
  await direct.send(chat,model,'继续')
  expect(JSON.parse(String(redo.mock.calls[1][1].body)).messages.map((m:{content:string})=>m.content))
    .toEqual(['系统','中间','答案','新问题','新答案','后续','答案','继续'])
  const manual=direct.create(config.id)
  manual.title='手动标题'
  await direct.send(manual,model,'首轮')
  expect(manual.title).toBe('手动标题')
})
