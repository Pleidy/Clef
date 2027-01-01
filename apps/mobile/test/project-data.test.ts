import { afterEach, expect, it, vi } from 'vitest'
import { addBookmark, bookmarks, findBookmarks, updateBookmark } from '../src/bookmarks'
import { projectMemo, saveMemo, taskPrompt } from '../src/project-memos'
import { linkSession, relaySummary, sessionLinks } from '../src/session-links'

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
