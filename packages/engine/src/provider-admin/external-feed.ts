import { watch, watchFile, unwatchFile, type FSWatcher } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { readLabel } from '@clef/wire'
import type { State } from '@clef/orchestrator'
import type { ShellMessage } from '@clef/contracts'
import { agyMasters, agySummary, codexTitles, type nativeHistory } from '@clef/provider-admin'
import { continuation, nativeParents } from '../delete.ts'

type Frame=Extract<ShellMessage,{type:'desktop.external'}>
type Row=Frame['rows'][number]
type Driver=Row['driver']
type Source={row:Row,model?:string,path:string,stamp:string,watcher?:FSWatcher,reading?:boolean,dirty?:boolean}
const drivers:Record<string,Driver>={'Claude Code':'claude',Codex:'codex',Antigravity:'agy','Gemini CLI':'gemini'}

// One watcher per resolved master, shared by all clients. Only the provider resolver
// supplies paths. Never let a device nominate a path or discover an arbitrary ID.
export function externalFeed(read:()=>State, history:(driver:Driver)=>ReturnType<typeof nativeHistory>,
  enabled:()=>boolean, codex:string, claude:string, agy:string[]=[]) {
  const listeners=new Set<(frame:Frame)=>void>()
  const sources=new Map<string,Source>()
  const discovered=new Map<string,string>()
  let linkedIds=new Set<string>()
  const directories:FSWatcher[]=[]
  const changed=new Set<string>()
  let timer:NodeJS.Timeout|undefined, scanTimer:NodeJS.Timeout|undefined, poll:NodeJS.Timeout|undefined
  const titleWatchers=new Map<string,()=>void>()
  let indexWatcher:FSWatcher|undefined
  let scanning=false, again=false, lastScan=0, previous='[]', discovering=false
  let activeUntil=0, pollingFast=false
  function active(){
    return Date.now()<activeUntil || [...sources.values()].some(s=>s.row.running)
  }
  function wake(){
    activeUntil=Date.now()+120000
    if(poll && !pollingFast)schedulePoll()
  }
  function schedulePoll(){
    clearTimeout(poll)
    pollingFast=active()
    poll=setTimeout(()=>{
      if(!indexWatcher)watchIndex()
      for(const source of sources.values())void probe(source)
      if(read().sessions!==sessions)refresh()
      else if(!scanning && !scanTimer && Date.now()-lastScan>=(discovering && active()?15000:60000))
        void scan().catch(()=>{})
      schedulePoll()
    },pollingFast?3000:10000).unref()
  }
  let sessions:State['sessions']|undefined
  function snapshot():Frame {
    return {type:'desktop.external',changed:[...changed],rows:[...sources.values()].map(({row})=>({...row,title:linkedIds.has(row.session) || discovered.has(row.session) ? row.title || discovered.get(row.session) : undefined}))}
  }
  function publish(id?:string) {
    if(!listeners.size)return
    if(id)changed.add(id)
    timer??=setTimeout(()=>{
      timer=undefined
      const frame=snapshot()
      changed.clear()
      const key=JSON.stringify(frame.rows)
      if(key===previous && !frame.changed.length)return
      previous=key
      for(const listener of listeners)listener(frame)
    },90)
  }
  async function status(source:Source) {
    if(source.reading){source.dirty=true;return}
    source.reading=true
    const row=source.row
    try {
      do {
        source.dirty=false
        const native=history(row.driver)
        // A cold transcript can be hundreds of MB. Resolve its tail before
        // loading live tool state, including when only bookkeeping was appended.
        if(!row.running && row.updatedAt && Date.now()-row.updatedAt>600000) {
          await native.locate(row.session)
          if(sources.get(row.session)!==source)return
          if(Date.now()-row.updatedAt>600000)continue
        }
        const detail=row.driver==='codex' ? await native.detail(row.session,0,1,'tail') : await native.detail(row.session,0,Infinity)
        if(sources.get(row.session)!==source)return
        if(!!row.running!==!!detail.live?.active)wake()
        row.running=!!detail.live?.active
        publish()
      }while(source.dirty)
    }catch{ /* A file can be between segments. The next probe will re-resolve it. */ }
    finally{source.reading=false}
  }
  function mark(source:Source,stamp:string) {
    if(source.stamp===stamp)return
    wake()
    source.stamp=stamp
    // Invalidate detail pages even when the last conversation time is unchanged.
    publish(source.row.session)
    void status(source)
  }
  async function probe(source:Source) {
    const {session}=source.row
    const info=await stat(source.path).catch(()=>undefined)
    if(sources.get(session)!==source)return
    if(!info){
      source.watcher?.close()
      sources.delete(session)
      discovered.delete(session)
      publish(session)
      refresh()
      return
    }
    if(!source.watcher)attach(source)
    mark(source,[info.ino,info.size,info.mtimeMs].join('/'))
    if(source.row.running && Date.now()-(source.row.updatedAt || info.mtimeMs)>600000){source.row.running=false;wake();publish(session)}
  }
  function rename(row:Row,title?:string) {
    if(!title || row.title===title)return
    wake()
    row.title=title
    if(discovered.has(row.session))discovered.set(row.session,title)
    publish()
  }
  function observe(session:string,driver:Driver,path:string,stamp:string,updatedAt:number,title?:string,model?:string) {
    if(!listeners.size || !session || !Number.isSafeInteger(updatedAt) || updatedAt<0)return
    const old=sources.get(session)
    if(old?.path===path){
      rename(old.row,title)
      if(old.model!==model){old.model=model;publish(session)}
      if(old.stamp!==stamp){wake();void probe(old)}
      else if(old.row.updatedAt!==updatedAt){
        wake()
        old.row.updatedAt=updatedAt
        publish()
      }
      return
    }
    wake()
    old?.watcher?.close()
    const source:Source={path,stamp,model,row:{session,driver,updatedAt,title}}
    if(title && discovered.has(session))discovered.set(session,title)
    sources.set(session,source)
    if(driver==='agy')watchSummaries(resolve(path,'../../../..'))
    attach(source)
    publish(old ? session : undefined)
    if(!updatedAt || Date.now()-updatedAt<600000)void status(source)
  }
  function attach(source:Source){
    const path=source.path
    try {
      const watcher=source.watcher=watch(path,{persistent:false},event=>{
        wake()
        if(event==='rename'){watcher.close();source.watcher=undefined;refresh()}
        void probe(source)
      })
      watcher.on('error',()=>{watcher.close();source.watcher=undefined})
    }catch{ /* The stat sweep also covers unsupported filesystems. */ }
  }
  function refresh(){
    if(!listeners.size)return
    wake()
    if(discovered.size && !enabled()){
      discovered.clear()
      publish()
    }
    scheduleScan()
  }
  function scheduleScan(){
    if(scanning){again=true;return}
    if(scanTimer)return
    const requested=Date.now()
    scanTimer=setTimeout(()=>{scanTimer=undefined;void scan(requested).catch(()=>{})},500)
  }
  async function scan(requested=Date.now()){
    if(!poll)schedulePoll()
    scanning=true
    try{
      const state=read()
      sessions=state.sessions
      lastScan=requested
      const linked=new Map<string,string>()
      const aliases=await agyMasters(agy)
      const owned=nativeParents(state)
      for(const s of Object.values(state.sessions)){
        const a=state.attempts[s.attemptId]
        if(a.archived || s.parentSessionId)continue
        const tag=readLabel(s.name)
        const id=continuation(state.tasks[a.taskId].runId) ?? tag.master_session_id
        if(id && !state.sessions[id] && !owned.has(id) && tag.master_source!=='Mobile' && tag.master_source!=='Clef')
          linked.set(aliases.get(id) ?? id,tag.master_source ?? 'CLI')
      }
      linkedIds=new Set(linked.keys())
      for(const [id,name] of linked){
        if(!listeners.size)return
        const known=sources.get(id)?.row.driver ?? drivers[name]
        const candidates:Driver[]=known?[known]:['codex','claude','agy','gemini']
        for(const driver of candidates) {
          try{await history(driver).locate(id);break}catch{ /* Try the next native source. */ }
        }
      }
      const next=new Map<string,string>()
      discovering=enabled()
      if(discovering){
        for(const driver of ['codex','claude','agy'] as const){
          const native=history(driver)
          const rows=await native.recent(12).catch(()=>undefined)
          if(!rows){
            // Keep access stable across short-lived native index locks.
            for(const [id,title] of discovered)if(!linked.has(id) && sources.get(id)?.row.driver===driver)next.set(id,title)
            continue
          }
          for(const {nativeId:id,title} of rows){
            if(!listeners.size)return
            if(!id || linked.has(id) || owned.has(id) || state.sessions[id] || next.has(id))continue
            try{await native.locate(id)}catch{continue}
            const path=sources.get(id)?.path
            if([...linked.keys()].some(key=>sources.get(key)?.path===path))continue
            next.set(id,sources.get(id)?.row.title || title || (driver==='codex'?'Codex':driver==='agy'?'Antigravity':'Claude')+' · '+id.slice(0,8))
          }
        }
      }
      if(!listeners.size)return
      discovered.clear()
      if(enabled())for(const [id,title] of next)discovered.set(id,title)
      for(const [id,source] of sources)if(!linked.has(id)&&!discovered.has(id)){
        wake()
        source.watcher?.close()
        sources.delete(id)
      }
      for(const [root,close] of titleWatchers)if(![...sources.values()].some(s=>s.path.startsWith(root+'/'))){
        close()
        titleWatchers.delete(root)
      }
      publish()
    }finally{
      scanning=false
      if(again){again=false;refresh()}
    }
  }
  function watchIndex(){
    if(indexWatcher)return
    try{
      const w=indexWatcher=watch(join(codex,'session_index.jsonl'),{persistent:false},event=>{
        wake()
        if(event==='rename'){w.close();indexWatcher=undefined;watchIndex()}
        void codexTitles(codex).then(titles=>{
          if(titles)for(const {row} of sources.values())if(row.driver==='codex')rename(row,titles.get(row.session)?.slice(0,120))
        }).catch(()=>{})
      })
      w.on('error',()=>{w.close();indexWatcher=undefined})
    }catch{ /* Codex creates the index on first use. */ }
  }
  function watchSummaries(root:string){
    if(titleWatchers.has(root))return
    const file=join(dirname(root),'conversation_summaries.db')
    let timer:NodeJS.Timeout|undefined
    function schedule(){
      wake()
      clearTimeout(timer)
      timer=setTimeout(async()=>{
        const tracked=[...sources.values()].filter(s=>s.row.driver==='agy' && s.path.startsWith(root+'/'))
        if(!tracked.length)return
        const titles=await agySummary(root)
        for(const {path,row} of tracked)rename(row,titles.get(basename(resolve(path,'../../..')))?.title?.slice(0,120))
      },1500)
    }
    // macOS directory watches can miss appends to an already open WAL.
    for(const path of [file,file+'-wal'])watchFile(path,{persistent:false,interval:4000},schedule)
    titleWatchers.set(root,()=>{
      clearTimeout(timer)
      for(const path of [file,file+'-wal'])unwatchFile(path,schedule)
    })
  }
  function start(){
    watchIndex()
    for(const dir of [...agy,join(codex,'sessions'),join(claude,'projects'),join(claude,'../Library/Application Support/Claude/claude-code-sessions')]){
      try{
        const w=watch(dir,{persistent:false,recursive:true},(event,name)=>{
          if(name && /(^|\/)(node_modules|\.git|\.tmp)(\/|$)/.test(name))return
          if(event==='rename'||name?.endsWith('.json'))refresh()
          else wake()
        })
        w.on('error',()=>w.close())
        directories.push(w)
      }catch{ /* Roots can be missing until the provider starts. */ }
    }
    scheduleScan()
  }
  function stop(){
    indexWatcher?.close();indexWatcher=undefined
    for(const close of titleWatchers.values())close()
    titleWatchers.clear()
    clearTimeout(poll);clearTimeout(timer);clearTimeout(scanTimer)
    poll=timer=scanTimer=undefined
    for(const w of directories.splice(0))w.close()
    for(const s of sources.values())s.watcher?.close()
    sources.clear();discovered.clear();changed.clear();listeners.clear()
    activeUntil=0
    previous='[]'
  }
  return {observe,publish,refresh,stop,snapshot,model:(id:string)=>sources.get(id)?.model,isDiscovered:(id:string)=>discovered.has(id),subscribe(listener:(frame:Frame)=>void){
    listeners.add(listener)
    if(listeners.size===1)start()
    listener(snapshot())
    return ()=>{listeners.delete(listener);if(!listeners.size)stop()}
  }}
}
