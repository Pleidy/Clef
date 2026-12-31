import { afterEach, expect, it, vi } from 'vitest'
import { File, Paths } from 'expo-file-system'
import type { PhoneSummary } from '@clef/contracts'
import { exportBackup, exportChat, restoreBackup } from '../src/backup'
import { addBookmark, bookmarks } from '../src/bookmarks'
import { clearTemporaryCache, storageUsage } from '../src/cache'
import { Direct, directImageUri, type DirectModel } from '../src/direct'
import { shortcut, taskNotifications } from '../src/notifications'
import { newPersona, openPersona, personas, savePersonas } from '../src/personas'
import { projectMemo, saveMemo } from '../src/project-memos'
import { speechSentences } from '../src/voice'

const app=await vi.hoisted(async()=>{
  const sodium=await import('react-native-libsodium')
  sodium.loadSumoVersion()
  await sodium.ready
  return {currentState:'active'}
})

const files=new Map<string,Uint8Array>()
const preview={
  scheduleNotification:vi.fn(),
  open:vi.fn(async (_uri:string,_share:boolean)=>true),
  renderShareImage:vi.fn(async()=> 'file://tmp/long.png'),
}
vi.mock('expo',()=>({uuid:{v4:()=>crypto.randomUUID()},requireOptionalNativeModule:()=>preview}))
vi.mock('react-native',()=>({AppState:app}))
vi.mock('expo-secure-store',()=>({WHEN_UNLOCKED_THIS_DEVICE_ONLY:6}))
vi.mock('expo-file-system',()=>{
  class File {
    uri:string
    constructor(base:string|Directory,...parts:string[]){
      this.uri=[typeof base==='string'?base:base.uri,...parts].join('/')
    }
    get name(){return this.uri.split('/').at(-1)!}
    get exists(){return files.has(this.uri)}
    get size(){return files.get(this.uri)?.length ?? 0}
    create(){this.writeSync('')}
    bytes(){return files.get(this.uri)!}
    textSync(){return new TextDecoder().decode(this.bytes())}
    writeSync(data:string|Uint8Array){files.set(this.uri,typeof data==='string'?new TextEncoder().encode(data):data)}
    write(data:Uint8Array){this.writeSync(data)}
    delete(){files.delete(this.uri)}
    moveSync(to:File){to.writeSync(this.bytes());this.delete()}
    open(){
      let offset=0
      return {
        writeBytes:(chunk:Uint8Array)=>this.writeSync(Uint8Array.from([...this.bytes(),...chunk])),
        readBytes:(length:number)=>this.bytes().slice(offset,offset+=length),
        close(){},
      }
    }
  }
  class Directory {
    uri:string
    exists=true
    constructor(root:string|Directory,name?:string){
      this.uri=(typeof root==='string'?root:root.uri)+(name?'/'+name:'')
    }
    get name(){return this.uri.split('/').at(-1)!}
    get size(){return this.keys().reduce((n,path)=>n+files.get(path)!.length,0)}
    create(){}
    keys(){return [...files.keys()].filter(key=>key.startsWith(this.uri+'/'))}
    list(){
      const names=new Set(this.keys().map(path=>path.slice(this.uri.length+1).split('/')[0]))
      return [...names].map(name=>files.has(this.uri+'/'+name)?new File(this,name):new Directory(this,name))
    }
    delete(){this.keys().forEach(key=>files.delete(key))}
  }
  return {File,Directory,Paths:{document:new Directory('file://doc'),cache:new Directory('file://cache')},
    FileMode:{ReadOnly:'r',WriteOnly:'w'}}
})

const model:DirectModel={id:'svc',name:'测试',baseUrl:'https://example.org',protocol:'openai-responses',
  models:['model'],source:'local',credentialType:'bearer',hasKey:true,hasRemoteKey:false,isDefault:true}
const doc=(name:string)=>new File(Paths.document,name)
afterEach(()=>{
  files.clear()
  app.currentState='active'
  vi.clearAllMocks()
  vi.useRealTimers()
})

it('initializes contacts once, persists edits, order and deletions, and resumes the assistant conversation',()=>{
  expect(doc('personas.json').exists).toBe(false)
  const original=personas()
  expect(original.map(p=>p.name)).toEqual(['极速翻译','深度架构顾问','实时百科','文字润色'])
  expect(original[2].webSearch).toBe(true)
  const item={...newPersona(),name:'研发',modelId:model.id,model:'model',systemPrompt:'请用中文回答',effort:'high',webSearch:true}
  savePersonas([item,...original])
  const direct=new Direct(vi.fn())
  direct.models=[model]
  openPersona(direct,personas()[0],vi.fn())
  expect(direct.active).toMatchObject({title:item.name,modelId:'svc',model:'model',systemPrompt:item.systemPrompt,effort:'high',webSearch:true})
  const id=direct.active!.id
  savePersonas([...original.slice(1),{...item,name:'顾问'}])
  openPersona(direct,personas().at(-1)!,vi.fn())
  expect(direct.active).toMatchObject({id,title:'顾问'})
  expect(direct.chats).toHaveLength(1)
  savePersonas([])
  expect(personas()).toEqual([])
})

function conversation(){
  const direct=new Direct(vi.fn())
  const chat=direct.create(model.id)
  chat.title='私人笔记'
  doc('direct-media/photo.jpg').writeSync('photo')
  chat.messages.push({id:'q',role:'user',createdAt:10,text:'问题',images:['photo.jpg']},
    {id:'a',role:'assistant',createdAt:20,text:'答案',thinking:'想法',usage:{input:3,output:2}})
  direct.save(chat)
  return {direct,chat}
}

it('authenticates the archive before restoring chats, media, bookmarks, project notes and assistants',async()=>{
  const {direct,chat}=conversation()
  const bookmark=addBookmark('收藏正文',{sourceKind:'direct',sourceSessionId:chat.id})
  const memo=saveMemo('project','约束',true)
  const assistants=savePersonas(personas().slice(1))
  const archive=await exportBackup(direct,'长口令🔑')
  expect(archive.name.endsWith('.clefbackup')).toBe(true)
  expect(archive.textSync()).not.toContain('私人笔记')
  for(const key of files.keys())if(key.startsWith('file://doc/'))files.delete(key)
  const restored=new Direct(vi.fn())
  await expect(restoreBackup(restored,'错口令',archive)).rejects.toThrow()
  expect(restored.chats).toHaveLength(0)
  expect(doc('bookmarks.json').exists).toBe(false)
  await restoreBackup(restored,'长口令🔑',archive)
  expect(restored.chats[0]).not.toHaveProperty('messages')
  const loaded=new Direct(vi.fn()).loadChat(chat.id)!
  expect(loaded.title).toBe(chat.title)
  expect(loaded.messages[1]).toEqual(chat.messages[1])
  expect(new File(directImageUri(loaded.messages[0].images![0])).textSync()).toBe('photo')
  expect(bookmarks()).toEqual([bookmark])
  expect(projectMemo('project')).toEqual(memo)
  expect(personas()).toEqual(assistants)
})

it('shares Markdown for the whole chat or a native image of one reply',async()=>{
  const {chat}=conversation()
  await exportChat(chat,'md',false)
  const md=new File(preview.open.mock.calls[0][0])
  expect(md.textSync()).toMatch(/私人笔记[\s\S]+问题[\s\S]+答案/)
  await exportChat(chat,'png',true,chat.messages[1])
  expect(preview.renderShareImage).toHaveBeenCalledWith(chat.title,expect.any(String),[expect.objectContaining({role:'assistant',text:'答案'})],true)
  expect(preview.open).toHaveBeenLastCalledWith('file://tmp/long.png',true)
})

it('counts cache bytes and only deletes temporary assets and unreferenced media',()=>{
  const {direct,chat}=conversation()
  const bookmark=addBookmark('保留',{sourceKind:'mac'})
  doc('direct-media/draft.jpg').writeSync('draft')
  direct.setDraft('chat',{text:'草稿',images:['draft.jpg']})
  doc('direct-media/orphan.jpg').writeSync('unused')
  new File(Paths.cache,'clef-media-mac','thumb.jpg').writeSync('12345')
  new File(Paths.cache,'clef-export.md').writeSync('abc')
  const before=storageUsage(direct)
  expect(before.cache).toBe(8)
  expect(before.settings).toBeGreaterThan(0)
  clearTemporaryCache(direct)
  expect(storageUsage(direct)).toEqual({...before,cache:0,chats:before.chats-6})
  expect(new Direct(vi.fn()).loadChat(chat.id)).toEqual(chat)
  expect(doc('direct-media/photo.jpg').exists).toBe(true)
  expect(doc('direct-media/draft.jpg').exists).toBe(true)
  expect(bookmarks()).toEqual([bookmark])
})

it('notifies only for enabled background transitions and coalesces the status snapshot',()=>{
  vi.useFakeTimers()
  const events=taskNotifications()
  function update(state:string,enabled=true){
    const summary:PhoneSummary={type:'phone.summary',more:false,decisions:[],
      sessions:[{session:'s',run:'r',attempt:'a',title:'任务',provider:'codex',state}]}
    events.update(summary,enabled)
  }
  update('running');update('succeeded')
  app.currentState='background'
  update('running');update('failed',false)
  update('queued');update('succeeded');update('succeeded')
  update('running');update('failed')
  update('queued');update('waiting');update('waiting')
  expect(preview.scheduleNotification.mock.calls.map(call=>call[2])).toEqual(['任务已完成','任务失败','等待你确认'])
  expect(doc('widget-snapshot.json').exists).toBe(false)
  vi.advanceTimersByTime(250)
  expect(JSON.parse(doc('widget-snapshot.json').textSync())).toEqual({
    runningCount:0,pendingCount:1,topTitle:'任务',updatedAt:Date.now(),
  })
  events.dispose()
})

it('parses shortcuts and decodes shared text once',()=>{
  expect(shortcut('clef://share?text='+encodeURIComponent('请看 A+B & 100%'))).toEqual({kind:'share',text:'请看 A+B & 100%'})
  expect(shortcut('clef://ephemeral')).toEqual({kind:'ephemeral'})
  expect(shortcut('clef://todo')).toEqual({kind:'todo'})
})

it('streams complete sentences once and flushes the final fragment',()=>{
  const first=speechSentences('第一句。第二')
  expect(first).toEqual({sentences:['第一句。'],rest:'第二'})
  expect(speechSentences(first.rest+'句！下一句？')).toEqual({sentences:['第二句！','下一句？'],rest:''})
  const last=speechSentences('换行\nHello. 结尾')
  expect(last).toEqual({sentences:['换行','Hello.'],rest:'结尾'})
  expect(speechSentences(last.rest,true)).toEqual({sentences:['结尾'],rest:''})
})
