import { afterEach, expect, it, vi } from 'vitest'
import { addBookmark, bookmarks, findBookmarks, updateBookmark } from '../src/bookmarks'
import { projectMemo, saveMemo, taskPrompt } from '../src/project-memos'
import { linkSession, relaySummary, sessionLinks } from '../src/session-links'
import { deliveries, recentDeliveries } from '../src/deliverables'
import type { Client } from '../src/client'

const disk=new Map<string,string>()
let next=0
vi.mock('expo',()=>({uuid:{v4:()=>String(++next)}}))
vi.mock('expo-file-system',()=>({
  Paths:{document:'doc'},
  File:class {
    constructor(_:string,public name:string){}
    get exists(){return disk.has(this.name)}
    textSync(){return disk.get(this.name)}
    writeSync(text:string){disk.set(this.name,text)}
  }
}))
afterEach(()=>disk.clear())

it('saves text and source IDs, filters by title, text or category and persists recategorization and deletion',()=>{
  expect(disk.size).toBe(0)
  const source={sourceKind:'mac' as const,sourceTitle:'清单',sourceSessionId:'s',sourceTurnId:'t'}
  const item=addBookmark('Run test',source)
  const code=addBookmark('```ts\nrun()\n```',{sourceKind:'direct'})
  expect(JSON.parse(disk.get('bookmarks.json')!)).toEqual([code,item])
  expect(findBookmarks(bookmarks(),'清单')).toEqual([item])
  expect(findBookmarks(bookmarks(),'RUN','代码')).toEqual([code])
  updateBookmark(item.id,'指令')
  expect(findBookmarks(bookmarks(),'','指令')).toEqual([{...item,category:'指令'}])
  updateBookmark(code.id)
  expect(bookmarks().map(b=>b.id)).toEqual([item.id])
})

it('keeps project memos independent and attaches an enabled memo once to a new prompt',()=>{
  const memo=saveMemo('project','只改手机端',true)
  saveMemo('other','不附带',false)
  expect(JSON.parse(disk.get('project-memos.json')!).project).toEqual(memo)
  const prompt=taskPrompt('实现收藏',projectMemo('project'))
  expect(prompt).toBe('实现收藏\n\n【项目协作备忘】\n只改手机端')
  expect(taskPrompt(prompt,memo)).toBe(prompt)
  expect(taskPrompt('问题',projectMemo('other'))).toBe('问题')
  expect(taskPrompt('问题',saveMemo('other',' ',true))).toBe('问题')
  expect(taskPrompt('继续')).toBe('继续')
})

it('prepares a relay from the final conclusion, deduplicates outputs and records multiple downstream sessions',()=>{
  const summary=relaySummary('发布计划',{result:['已完成'],files:[{path:'a.md',additions:2,deletions:0}],
    images:[{id:'a',name:'a.md',input:false,size:4},{id:'b',name:'图.png',input:false,size:5}]})
  expect(summary).toBe('接力自：发布计划\n\n结论：\n已完成\n\n修改与交付文件：\na.md\n图.png')
  linkSession('next','first')
  linkSession('third','next')
  expect(sessionLinks()).toEqual({next:'first',third:'next'})
  expect(disk.has('session-links.json')).toBe(true)
})

const row={session:'s',attempt:'a',title:'任务',run:'r',provider:'codex',state:'succeeded'}
it('groups activity and external deliveries by turn, preserving asset indices and removing input, process and duplicate files',()=>{
  const image={id:'photo',input:false,name:'a.png',size:2,path:'out/a.png'}
  const groups=deliveries(row,[{type:'phone.activity',turnId:'t',subscriptionId:'sub',steps:[],endedAt:12,assets:[
    {...image,input:true},{...image,purpose:'process'},image,{id:'pdf',input:false,size:5,name:'b.pdf'}
  ]}],undefined,[{turnId:'t',result:'![图](out/a.png)'}])
  expect(groups).toMatchObject([{session:'s',turn:'t',at:12,files:[
    {name:'a.png',image:true,index:2},{name:'b.pdf',image:false,index:3}]}])
  const external=deliveries(row,undefined,{type:'phone.external',request:'q',session:'s',messages:[],next:null,state:'available',
    turns:[{number:7,deliveries:[{index:0,files:['draft.md','draft.md','view.jpg']}],status:'completed',process:[],files:[],
      operations:0,fileCount:0,processCount:0,omittedOperations:0,omittedFiles:0,omittedProcess:0}]})
  expect(external).toMatchObject([{turn:'7',files:[{name:'draft.md',image:false},{name:'view.jpg',image:true}]}])
})

it('uses only Mac-confirmed paths from recent conclusions and retains the turn to jump to',async()=>{
  const tool=vi.fn().mockResolvedValueOnce({turns:[{turnId:'one',result:'[文档](out/spec.md) 和 `gone.pdf`'}]})
    .mockResolvedValueOnce({paths:['out/spec.md']})
  const signal=new AbortController().signal
  const groups=await recentDeliveries({tool} as unknown as Client,row,signal)
  expect(tool).toHaveBeenLastCalledWith({kind:'paths',session:'s',paths:['out/spec.md','gone.pdf']},false,signal)
  expect(groups).toMatchObject([{turn:'one',files:[{path:'out/spec.md'}]}])
})
