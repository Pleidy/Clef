import { EventEmitter } from 'node:events'
import { nativeTheme } from 'electron'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'vite'
import { expect, it, vi } from 'vitest'
import { extensionHost } from '../../main/extensions'
import { fileSettings } from '../../main/settings'
import * as usage from './main'
import { defaults } from './source-defaults'
import type { MetricSnapshot } from './types'

const windows=new Set<EventEmitter>()
vi.mock('./tray-metrics',()=>({systemMemory:()=>42,trayImage:()=>undefined}))
vi.mock('electron',()=>({
  nativeTheme:new EventEmitter(),
  screen:Object.assign(new EventEmitter(),{
    getCursorScreenPoint:()=>({x:0,y:0}),
    getDisplayNearestPoint:()=>({workArea:{x:0,y:0,width:1440,height:900}}),
  }),
  BrowserWindow:class extends EventEmitter{
    webContents=Object.assign(new EventEmitter(),{ipc:new EventEmitter(),setWindowOpenHandler(){}})
    loadURL(){windows.add(this)}
    isVisible(){return false}
    setVisibleOnAllWorkspaces(){}
    destroy(){windows.delete(this);this.emit('closed')}
  },
}))

it('stops the worker, timers and gauge, then restores saved display settings and indexed history',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'clef-usage-'))
  const directory=dir.path
  await build({configFile:false,logLevel:'silent',ssr:{noExternal:true,external:['electron']},build:{
    ssr:join(import.meta.dirname,'metrics-worker.ts'),target:'node24',outDir:directory,emptyOutDir:false,
    rolldownOptions:{external:['electron'],output:{entryFileNames:'metrics-worker.js'}},
  }})
  const settings=defaults(directory)
  settings.agyQuota=false
  mkdirSync(settings.folders.codex[0],{recursive:true})
  writeFileSync(join(settings.folders.codex[0],'turn.jsonl'),[
    {type:'session_meta',payload:{id:'one'}},
    {timestamp:Date.now()-1000,payload:{type:'token_count',rate_limits:{primary:{window_minutes:300,used_percent:32}},info:{
      total_token_usage:{total_tokens:100},last_token_usage:{input_tokens:70,output_tokens:30,cached_input_tokens:10}}}},
  ].map(r=>JSON.stringify(r)+'\n').join(''))
  writeFileSync(join(directory,'local-metrics.json'),JSON.stringify({settings}))
  const host=extensionHost([usage],{
    directory,store:fileSettings(directory),keychain:{get:vi.fn(),set:vi.fn()},open:vi.fn(),notify:vi.fn(),publish:vi.fn(),t:zh=>zh,
    desktop:{catalogChanged:new Set(),home:directory,mainDirectory:directory,link:{item:async()=>[],query:async()=>({kind:'usage',turns:[],quotas:[]})} as never,
      summaries:new Map(),masterTitles:new Map(),chats:undefined,notices:[],watch:vi.fn(),navigate:vi.fn(),openLink:vi.fn(),
      popup:()=>false,sessions:()=>undefined,running:()=>1,alarm:()=>undefined,locked:()=>false},
  })
  const post=vi.spyOn(Worker.prototype,'postMessage')
  const read=async()=>await host.command('usage',{action:'read'}) as MetricSnapshot
  vi.useFakeTimers()
  try{
    await host.initialize()
    await vi.waitFor(async()=>expect((await read()).total.output).toBe(30))
    const key=host.activity()!.tray().key
    Object.assign(nativeTheme,{shouldUseDarkColors:true})
    nativeTheme.emit('updated')
    expect(host.activity()!.tray().key).not.toBe(key)
    const published=()=>JSON.parse(readFileSync(join(directory,'quota-windows.json'),'utf8'))
    expect(published()).toEqual([{routeId:'codex',family:'codex',window:'5h',usedPercent:32,
      updatedAt:expect.any(Number),resetsAt:null}])
    const history=(await read()).history
    const worker=post.mock.contexts[0] as Worker
    await host.command('usage',{action:'toggle',key:'floating',value:true})
    expect(windows.size).toBe(1)
    expect(worker.threadId).toBeGreaterThan(0)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await host.manage('usage','disable')
    expect(published()).toEqual([])
    expect(nativeTheme.listenerCount('updated')).toBe(0)
    expect(worker.threadId).toBe(-1)
    expect(vi.getTimerCount()).toBe(0)
    expect(windows.size).toBe(0)
    expect(host.popupSettings()).toBeUndefined()
    await host.manage('usage','enable')
    expect(host.popupSettings()).toBe('usage')
    expect(windows.size).toBe(1)
    await vi.waitFor(async()=>expect((await read()).history).toEqual(history))
  }finally{
    await host.stop()
    vi.useRealTimers()
    post.mockRestore()
  }
})
