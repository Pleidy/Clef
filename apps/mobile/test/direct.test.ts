import { afterEach, expect, it, vi } from 'vitest'
import { sessionList, homeSections, defaultView } from '../src/session-list'
import { empty } from '../src/tasks'
import { Direct, requestDirect, type DirectModel } from '../src/direct'

const files = new Map<string,string>()
const secrets = new Map<string,string>()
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

const config:DirectModel={id:'one',name:'测试',baseUrl:'https://example.com/v1///',protocol:'openai',model:'model-id',isDefault:true}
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

it('sends Anthropic version and token limit and joins only text blocks',async()=>{
  const send=respond({content:[{type:'text',text:'答'},{type:'thinking'},{type:'text',text:'复'}]})
  const answer=await requestDirect({...config,protocol:'anthropic'},messages,undefined,'secret')
  expect(answer).toBe('答复')
  const [url,options]=send.mock.calls[0]
  expect(url).toBe('https://example.com/v1/messages')
  expect(options).toMatchObject({method:'POST',headers:{'x-api-key':'secret','anthropic-version':'2023-06-01'}})
  expect(JSON.parse(String(options.body))).toEqual({...payload,max_tokens:4096})
})

it('reports HTTP failures and empty completions',async()=>{
  respond({},401)
  await expect(requestDirect(config,messages,undefined,'secret')).rejects.toThrow('HTTP 401')
  respond({choices:[]})
  await expect(requestDirect(config,messages,undefined,'secret')).rejects.toThrow('服务未返回回复正文')
})

it('stores the key only in SecureStore and removes it with its model',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret')
  expect(secrets.get('clef.direct.key.one')).toBe('secret')
  expect(JSON.parse(files.get('direct-models.json')!)).toEqual([config])
  await direct.deleteModel(config.id)
  expect(secrets.size).toBe(0)
  expect(new Direct(()=>{}).models).toEqual([])
})

it('discards temporary history on exit and persists it only when kept',async()=>{
  const direct=new Direct(()=>{})
  await direct.saveModel(config,'secret')
  respond({choices:[{message:{content:'pong'}}]})
  await direct.send(direct.create(config.id,true),config,'private')
  direct.open()
  expect(direct.chats).toEqual([])
  expect(files.has('direct-chats.json')).toBe(false)
  await direct.send(direct.create(config.id,true),config,'ping')
  direct.keep()
  const saved=new Direct(()=>{}).chats
  expect(saved).toHaveLength(1)
  expect(saved[0].messages.map(m=>m.text)).toEqual(['ping','pong'])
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
