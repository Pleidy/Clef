import type { UsageLedger, Agent } from './usage-source'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { basename, resolve } from 'node:path'
import { metricSources } from './metric-sources'
import { activityLife, activitySource, expires, transition, type Activity } from './metric-activity'
import { chartSeconds, duration, referenceMs, windowMs, windowRate, type SpeedTrace } from './metric-speed'
import { snapshots, eventTime } from './source-records'
import type { MeterQuota, MetricSource, NativeStats } from './types'

export const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0,32)
const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0
export function localDay(at:number) {
  const date = new Date(at)
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
}
export function quota(routeId:string, window:string, used:number, at:number, reset:number|null):MeterQuota {
  return {routeId, family:routeId,window,usedPercent:used,updatedAt:at,resetsAt:reset,source:'local',
    remainingMs:reset ? Math.max(0,reset-Date.now()):null,stale:reset !== null && reset<=Date.now()}
}
export function desktopWindows(data:unknown, now:number) {
  const sample = (data as {samples?:{t:number;u?:{fh?:number;sd?:number}}[]})?.samples?.at(-1)
  if (!sample?.u || !Number.isSafeInteger(sample.t) || sample.t>now+60000) return []
  return (['fh','sd'] as const).flatMap(key=>{
    const used=sample.u?.[key]
    if (typeof used !== 'number' || !(used>=0 && used<=100)) return []
    // The cache has no reset time. Never invent one.
    return [{...quota('Claude Desktop',key==='fh'?'5h':'weekly',used,sample.t,null),
      source:'Claude Desktop',stale:now-sample.t>3600000}]
  })
}

type Checkpoint = {
  agyTimed?:boolean
  pendingAgy?:{key:string;file:string;at:number;out:number;inp:number;cache:number;reason:number;model:unknown;provider:unknown}
  request?:number; modern?:boolean; timed?:boolean; metadata?:boolean; firstOrdinal?:number; created?:number
  sid:string; last?:number; total?:number; entry?:string; model?:string; effort?:string; skip?:boolean; activity?:Activity; tracked?:boolean }
type Cursor = { pos:number; ino:string; modified:number; state:string }
const chunkSize=1024*1024
const codexMarkers=['"token_usage_record"','"token_count"','"session_meta"','"turn_context"'].map(s=>Buffer.from(s))
const claudeMarkers=['"usage"','"entrypoint"','"call-started"','"permission_request"','"turn_duration"',
  '"assistant"','"user"','"turn_complete"','"turn_aborted"','"interrupted"'].map(s=>Buffer.from(s))
const agyMarkers=['"PLANNER_RESPONSE"','"USER_INPUT"','"GENERIC"','"ERROR_MESSAGE"'].map(s=>Buffer.from(s))
const otherMarkers=[...codexMarkers,...claudeMarkers,Buffer.from('"tokenUsage"'),Buffer.from('"token_usage"')]
const codexEvent=/"type"\s*:\s*"(?:event_msg|response_item)"[^\n]*?"payload"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/
function lifecycle(line:Buffer,source:MetricSource){
  if(source!=='codex')return false
  const type=codexEvent.exec(line.toString('utf8',0,360))?.[1]
  if(type==='message')return /"role"\s*:\s*"(?:user|developer|system)"/.test(line.toString('utf8',0,512))
  return !!type&&!['item_completed','item_started','reasoning','token_count'].includes(type)
}

export class LocalIndex {
  db:DatabaseSync
  ledger?:UsageLedger
  private beforeWindow
  sampleFrom(since?:number){
    if(since!==this.ledger?.since)this.ledger=since==null?undefined:new this.Ledger!(since,duration)
  }
  private selected
  private put
  private putWindow
  private recorded
  private dirty=new Set<string>()
  private cache=new Map<string,{native:{ms:number;timed:number};day:NativeStats['daily'][string];ids:[MetricSource,string][]}>()
  private models=new Map<string,{model?:string;effort?:string}>()
  private phases=new Map<string,{sid:string;activity:Activity;request?:number}>()
  private modern=new Set<string>()
  private spans=''
  private selection=''
  private invalidate(){
    this.cache.clear()
    this.dirty=new Set(this.db.prepare('SELECT DISTINCT day FROM samples').all().map(r=>String(r.day)))
  }
  private buf=Buffer.alloc(chunkSize)
  constructor(file:string,private Ledger?:new (since:number,measure:typeof duration)=>UsageLedger) {
    const db=this.db=new DatabaseSync(file)
    db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-2048;
      CREATE TABLE IF NOT EXISTS cursor(file TEXT PRIMARY KEY, pos INTEGER, ino TEXT, modified REAL, state TEXT);
      CREATE TABLE IF NOT EXISTS samples(file TEXT,id TEXT,sid TEXT,source TEXT,at INTEGER,day TEXT,
        inp INTEGER,out INTEGER,cache INTEGER,reason INTEGER,ms INTEGER, PRIMARY KEY(file,id));
      CREATE INDEX IF NOT EXISTS event ON samples(id);
      CREATE INDEX IF NOT EXISTS days ON samples(day);
      CREATE INDEX IF NOT EXISTS recent ON samples(at);
      CREATE TABLE IF NOT EXISTS windows(file TEXT,name TEXT,used REAL,at INTEGER,reset INTEGER,PRIMARY KEY(file,name));
      CREATE TEMP TABLE selected(file TEXT,source TEXT,PRIMARY KEY(file,source));
      CREATE TEMP TABLE native(sid TEXT,start INTEGER,finish INTEGER);
      CREATE INDEX temp.time ON native(sid,start);
    `)
    this.put=db.prepare('INSERT OR REPLACE INTO samples VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    this.beforeWindow=db.prepare('SELECT 1 FROM samples WHERE id=? AND at<? LIMIT 1')
    this.selected=db.prepare('SELECT 1 FROM selected WHERE file=? AND source=?')
    this.recorded=db.prepare('SELECT at,ms FROM samples WHERE file=? AND id=?')
    this.putWindow=db.prepare('INSERT OR REPLACE INTO windows VALUES (?,?,?,?,?)')
  }
  setNative(spans:[string,number,number][]) {
    const next=JSON.stringify(spans)
    if(next===this.spans)return
    this.spans=next
    this.invalidate()
    const stmt=this.db.prepare('INSERT INTO native VALUES(?,?,?)')
    this.db.exec('DELETE FROM native')
    for(const [id,start,end] of spans) stmt.run(hash(id),start-1000,end?end+1000:Number.MAX_SAFE_INTEGER)
  }
  select(files:Map<string,Set<MetricSource>>) {
    const signature=JSON.stringify([...files].map(([path,ids])=>[path,...ids]))
    if(this.selection===signature)return
    this.selection=signature
    this.invalidate()
    const stmt=this.db.prepare('INSERT OR IGNORE INTO selected VALUES(?,?)')
    this.db.exec('DELETE FROM selected')
    const selected=new Set<string>()
    for(const [file,sources] of files){
      const fid=hash(file)
      selected.add(fid)
      for(const source of sources)stmt.run(fid,source)
    }
    for(const file of this.phases.keys())if(!selected.has(file))this.phases.delete(file)
  }
  private remember(fid:string,state:Checkpoint){
    this.models.set(state.sid,{model:state.model,effort:state.effort})
    if(state.activity&&state.activity.at>=Date.now()-activityLife)this.phases.set(fid,{sid:state.sid,activity:state.activity,request:state.request})
    else this.phases.delete(fid)
    if(state.modern)this.modern.add(state.sid)
  }
  // Recover a live turn from a pre-upgrade cursor without re-indexing the transcript.
  private restore(file:string,source:MetricSource,old:Cursor,state:Checkpoint){
    if(state.tracked||!activitySource(source)||old.modified<Date.now()-activityLife||!old.pos)return
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const offset=Math.max(0,old.pos-chunkSize)
      const n=readSync(fd,this.buf,0,old.pos-offset,offset)
      const data=this.buf.subarray(0,n)
      let from=0
      while(from<n){
        const end=data.indexOf(10,from)
        if(end<0)break
        const line=data.subarray(from,end)
        if((from||!offset)&&(source==='codex'?lifecycle(line,source):line.length<256*1024)){
          try{this.track(JSON.parse(line.toString()),source,state)}catch{ /* skip unrelated records */ }
        }
        from=end+1
      }
      state.tracked=true
    }finally{closeSync(fd)}
  }
  private track(r:any,source:MetricSource,state:Checkpoint){
    if(source==='claude'||source==='desktop'){
      if(r.entrypoint)state.entry=r.entrypoint==='claude-desktop'||r.entrypoint==='desktop'?'desktop':'claude'
      if(typeof r.sessionId==='string')state.sid=hash(r.sessionId)
      source=state.entry==='desktop'?'desktop':'claude'
    }
    state.activity=transition(state.activity,r,source)
  }
  // Read bounded chunks. Checkpoints never contain transcript text, prompts or file paths.
  read(file:string, source:MetricSource): {more:boolean; changed:boolean} {
    const fid=hash(file)
    const stored=this.db.prepare('SELECT * FROM cursor WHERE file=?').get(fid) as Cursor|undefined
    // Rebuild files with legacy provider timing once, in bounded chunks.
    const claude=source==='claude'||source==='desktop'
    const old=stored&&((source==='codex'&&JSON.parse(stored.state).modern===undefined)||
      (claude&&JSON.parse(stored.state).timed===undefined)||(source==='agy'&&!JSON.parse(stored.state).agyTimed))?undefined:stored
    const stat=statSync(file)
    let ino=String(stat.dev)+'/'+stat.ino
    if(/\.(sqlite3?|db)$/.test(file)){
      const wal=statSync(file+'-wal',{throwIfNoEntry:false})
      if(wal)ino+='/'+wal.ino+'/'+wal.mtimeMs+'/'+wal.size
    }
    if(old && old.ino===ino && old.pos===stat.size && old.modified===stat.mtimeMs){
      const state:Checkpoint=JSON.parse(old.state)
      if(!state.tracked){
        this.restore(file,source,old,state)
        if(state.tracked)this.db.prepare('UPDATE cursor SET state=? WHERE file=?').run(JSON.stringify(state),fid)
      }
      this.remember(fid,state)
      return {more:false,changed:false}
    }
    if(/\.(json|sqlite3?|db)$/.test(file)){
      const state={sid:hash(basename(file))}
      this.db.exec('BEGIN')
      try{
        this.reset(fid)
        for(const row of snapshots(file,source))this.record(row,fid,source,state)
        this.db.prepare('INSERT OR REPLACE INTO cursor VALUES(?,?,?,?,?)').run(fid,stat.size,ino,stat.mtimeMs,JSON.stringify(state))
        this.db.exec('COMMIT')
        return {more:false,changed:true}
      }catch(e){this.db.exec('ROLLBACK');throw e}
    }
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      const s=fstatSync(fd)
      if(!s.isFile() || s.ino!==stat.ino) throw Error('file changed')
      const reset=!old || old.ino!==ino || old.pos>s.size || (old.pos===s.size&&old.modified!==s.mtimeMs)
      let pos=reset?0:old.pos
      const state:Checkpoint=reset?{sid:hash(basename(file,'.jsonl').match(/[\da-f-]{36}$/i)?.[0]??basename(file,'.jsonl'))}:JSON.parse(old.state)
      if(!reset)this.restore(file,source,old,state)
      if(activitySource(source))state.tracked=true
      if(source==='codex')state.modern??=false
      if(claude)state.timed=true
      if(source==='agy'){state.agyTimed=true;state.sid=hash(basename(resolve(file,'../../..')))}
      const n=readSync(fd,this.buf,0,chunkSize,pos)
      this.db.exec('BEGIN')
      try {
        if(reset)this.reset(fid)
        let from=0
        const markers=source==='codex'?codexMarkers:source==='agy'?agyMarkers:
          source==='claude'||source==='desktop'?claudeMarkers:otherMarkers
        const data=this.buf.subarray(0,n)
        while(from<n) {
          const end=data.indexOf(10,from)
          if(end<0) {
            if(from===0 && n===chunkSize) { state.skip=true; from=n }
            break
          }
          const line=data.subarray(from,end)
          if(!state.skip && (state.pendingAgy||markers.some(m=>line.includes(m))||lifecycle(line,source))) {
            let record
            try {record=JSON.parse(line.toString())} catch { /* incomplete or unrelated provider line */ }
            if(record && typeof record==='object') this.record(record,fid,source,state)
          }
          state.skip=false
          from=end+1
        }
        pos+=from
        this.db.prepare('INSERT OR REPLACE INTO cursor VALUES(?,?,?,?,?)').run(fid,pos,ino,s.mtimeMs,JSON.stringify(state))
        this.db.exec('COMMIT')
        this.remember(fid,state)
        return {more:pos<s.size && n===chunkSize,changed:reset||from>0}
      } catch(e) { this.db.exec('ROLLBACK'); throw e }
    } finally {closeSync(fd)}
  }
  private reset(fid:string){
    for(const row of this.db.prepare('SELECT DISTINCT day FROM samples WHERE file=?').all(fid))this.dirty.add(String(row.day))
    this.db.prepare('DELETE FROM samples WHERE file=?').run(fid)
    this.db.prepare('DELETE FROM windows WHERE file=?').run(fid)
  }
  private record(r:any,file:string,source:MetricSource,state:Checkpoint) {
    const p=r.payload
    if((r.type==='session_meta'||p?.type==='session_meta') && typeof p.id==='string'){
      if(state.metadata)return
      state.metadata=true
      state.sid=hash(p.id)
      if(source==='codex'){
        state.created=eventTime(r.timestamp)
        if(Number.isSafeInteger(p.subagent_history_start_ordinal))state.firstOrdinal=p.subagent_history_start_ordinal
      }
      return
    }
    const at=eventTime(r.timestamp??r.created_at??r.createdAt??r.message?.timestamp)
    if(source==='codex'&&((state.firstOrdinal!=null&&r.ordinal<state.firstOrdinal)||
      (state.created&&at&&at<state.created-1000)))return
    if(r.type==='turn_context'||r.message?.model){
      const raw=r.type==='turn_context'?p:r.message
      if(typeof raw?.model==='string'&&/^[a-z0-9_+.:/-]{1,80}$/i.test(raw.model))state.model=raw.model
      if(typeof raw?.effort==='string'&&/^[a-z0-9_-]{1,24}$/i.test(raw.effort))state.effort=raw.effort
    }
    const previous=state.activity
    if(activitySource(source))this.track(r,source,state)
    if(!Number.isFinite(at)||at<1||at>Date.now()+60000)return
    const pending=state.pendingAgy
    if(pending){
      state.pendingAgy=undefined
      const ms=at-pending.at
      if(ms>=1000 && ms<=15*60000){
        const {key,file,inp,out,cache,reason,model,provider}=pending
        this.dirty.add(localDay(pending.at))
        this.dirty.add(localDay(at))
        this.db.prepare('UPDATE samples SET at=?,day=?,ms=? WHERE file=? AND id=?').run(at,localDay(at),ms,file,key)
        if(this.ledger && this.selected.get(file,source))this.ledger.record({
          key,at,source,input:inp,output:out,cachedInput:cache,cacheWriteInput:0,reasoning:reason,ms,model,provider,partial:false,
        },Date.now())
      }
    }
    if(source==='codex'){
      const kind=p?.type
      const input=r.type==='event_msg'&&['task_started','turn_started','user_message'].includes(kind)||
        r.type==='response_item'&&(kind?.endsWith?.('_output')||
          kind==='message'&&['user','developer','system'].includes(p.role))
      if(input&&state.activity?.phase!=='done')state.request=at
      if(state.activity!==previous&&state.activity?.phase==='done')state.request=undefined
    }else if(state.activity!==previous&&state.activity?.phase==='generating'&&
      (previous?.phase!=='generating'||r.type==='user'||r.type==='USER_INPUT'))state.request=at
    let id:string, input:number, output:number, cache:number, reasoning:number
    let cacheWriteInput=0
    const modern=source==='codex'&&r.type==='token_usage_record'
    if(modern){
      const u=p?.usage
      if(!u||!num(u.input_tokens)&&!num(u.output_tokens))return
      id='response:'+String(p.response_id??p.thread_token_usage?.total_tokens??at)
      state.modern=true
      input=num(u.input_tokens);output=num(u.output_tokens)
      cache=num(u.cached_input_tokens);reasoning=num(u.reasoning_output_tokens)
    }else if(p?.type==='token_count' && (source==='codex'||source==='dsh')) {
      for (const w of [p.rate_limits?.primary,p.rate_limits?.secondary]) {
        if(!w || typeof w.used_percent!=='number' || w.used_percent<0 || w.used_percent>100 || !num(w.window_minutes))continue
        const key=w.window_minutes===10080?'weekly':w.window_minutes===300?'5h':w.window_minutes+'m'
        const reset=num(w.resets_at)
        if (source==='codex') this.putWindow.run(file,key,w.used_percent,at,reset?(reset<1e12?reset*1000:reset):null)
      }
      // Modern logs repeat usage after tool execution. Keep quotas, never count that output twice.
      if(state.modern)return
      const u=p.info?.last_token_usage, total=p.info?.total_token_usage?.total_tokens
      if(!u || (total!=null && total===state.total))return
      state.total=num(total)||undefined
      id=String(total??at)
      input=num(u.input_tokens);output=num(u.output_tokens)
      cache=num(u.cached_input_tokens);reasoning=num(u.reasoning_output_tokens)
    } else if(source==='agy'&&r.type==='PLANNER_RESPONSE'){
      id=String(r.step_index??at)
      cache=num(r.cache_read_tokens)
      input=num(r.input_tokens)+cache
      output=num(r.output_tokens)
      reasoning=num(r.reasoning_tokens)
    } else if(source!=='codex') {
      const u=r.message?.usage??r.usage??r.tokenUsage??r.token_usage??r.response?.usage
      if(!u)return
      if(source==='claude'||source==='desktop'){
        if(r.type!=='assistant')return
        source=state.entry==='desktop'?'desktop':'claude'
      }
      const sid=r.sessionId??r.session_id
      if(typeof sid==='string'||typeof sid==='number')state.sid=hash(String(sid))
      id=String(r.requestId??r.message?.id??r.uuid??r.id??at)
      cache=num(u.cache_read_input_tokens??u.cached_input_tokens??u.cacheRead??u.cached??u.cacheReadTokens)
      cacheWriteInput=num(u.cache_creation_input_tokens??u.cacheWrite??u.cacheCreationTokens)
      const includesCache=u.prompt_tokens!=null||u.cached_input_tokens!=null||source==='gemini'||source==='dsh'
      input=num(u.input_tokens??u.prompt_tokens??u.input??u.inputTokens)
        +(includesCache?0:cache+cacheWriteInput)
      output=num(u.output_tokens??u.completion_tokens??u.output??u.outputTokens)
      reasoning=num(u.output_tokens_details?.thinking_tokens??u.reasoning_tokens??u.reasoning??u.thoughts)
    } else return
    if(!input&&!output)return
    const key=hash(source+':'+state.sid+':'+id)
    if(modern&&this.recorded.get(file,key))return
    // Legacy records without a start can only approximate short gaps between reports.
    const gap=state.last&&source!=='hermes'&&source!=='opencode'?at-state.last:0
    const model=r.message?.model??p?.model??r.model??r.model_id??r.usage?.model??state.model
    const provider=r.provider??p?.provider??r.message?.provider??r.usage?.provider
    if(source==='agy'&&r.type==='PLANNER_RESPONSE')state.pendingAgy={key,file,at,out:output,inp:input,cache,reason:reasoning,model,provider}
    let ms=source==='agy'?0:num(r.duration)||(state.request!=null||modern?duration(state.request,at):
      gap>=500&&gap<=120000?gap:0)
    if(this.ledger&&this.selected.get(file,source)){
      if(!this.ledger.has(key)&&at>=this.ledger.since&&this.beforeWindow.get(key,this.ledger.since))this.ledger.exclude(key)
      this.ledger.record({key,at,source,input,output,cachedInput:cache,cacheWriteInput,reasoning,ms,start:source==='agy'?undefined:state.request,
        partial:(source==='claude'||source==='desktop')&&r.message?.stop_reason===null,
        model,provider},Date.now())
    }
    state.last=at
    state.request=undefined
    if(source==='claude'||source==='desktop'){
      const old=this.recorded.get(file,key)
      if(old){
        // Tool results between Claude usage lines can overwrite the request start.
        ms=old.ms?duration(Number(old.at)-Number(old.ms),at):0
        this.dirty.add(localDay(Number(old.at)))
      }
    }
    this.dirty.add(localDay(at))
    this.put.run(file,key,state.sid,source,at,localDay(at),input,output,cache,reasoning,ms)
  }
  // Report the ten-minute base set independently of the shorter tray visibility rules.
  recentAgents(now:number){
    const agents=new Map<string,Agent>()
    const rows=this.db.prepare('SELECT sid,s.source,MAX(at) AS at FROM samples s JOIN selected f ON f.file=s.file AND f.source=s.source WHERE at>? GROUP BY sid')
    for(const row of rows.iterate(now-600000)){
      const sid=String(row.sid)
      agents.set(sid,{source:row.source as MetricSource,at:Number(row.at),model:this.models.get(sid)?.model})
    }
    for(const [file,{sid,activity:a}] of this.phases){
      if(a.at<=now-600000||!this.selected.get(file,a.source))continue
      if(a.phase==='silent'){agents.delete(sid);continue}
      const old=agents.get(sid)
      if(old?.phase&&old.at>a.at)continue
      agents.set(sid,{source:a.source,at:Math.max(old?.at??0,a.at),phase:a.phase,model:this.models.get(sid)?.model})
    }
    return agents
  }
  summary(now:number,codexQuota:boolean) {
    const speeds=new Map<string,SpeedTrace>()
    const stats:NativeStats & {speeds:Map<string,SpeedTrace>}={daily:{},files:{},current:[],quotas:[],busy:false,errors:0,speeds}
    const seen=new Map<string,Set<string>>()
    const recent=new Map<string,NativeStats['current'][number]>()
    const select=`FROM samples s JOIN selected f ON f.file=s.file AND f.source=s.source`
    const bound='EXISTS (SELECT 1 FROM native WHERE sid=s.sid AND s.at BETWEEN start AND finish)'
    // Clef already accounts for native token totals. Only use the request timing from their logs.
    const query=this.db.prepare(`SELECT source,sid,owned,count(*) as n,sum(inp) as inp,sum(out) as out,
       sum(cache) as cache,sum(reason) as reason,sum(ms) as ms,sum(case when ms>0 then out else 0 end) as timed
       FROM (SELECT s.*,MAX(s.at),${bound} AS owned ${select} WHERE s.day=? GROUP BY s.id) GROUP BY source,sid,owned`)
    for(const date of this.dirty){
      const day:NativeStats['daily'][string]={}
      const ids:[MetricSource,string][]=[]
      const native={ms:0,timed:0}
      for(const r of query.iterate(date)){
        if(r.owned){
          native.ms+=Number(r.ms)
          native.timed+=Number(r.timed)
          continue
        }
        const source=r.source as MetricSource
        const name=metricSources[source][0]
        const b=day[name]??={input:0,output:0,cache:0,reasoning:0,count:0,ms:0,timed:0,cost:null}
        b.count+=Number(r.n)
        b.input+=Number(r.inp)
        b.output+=Number(r.out)
        b.cache+=Number(r.cache)
        b.reasoning+=Number(r.reason)
        b.ms+=Number(r.ms)
        b.timed+=Number(r.timed)
        ids.push([source,String(r.sid)])
      }
      if(ids.length||native.ms)this.cache.set(date,{day,ids,native})
      else this.cache.delete(date)
    }
    this.dirty.clear()
    for(const [date,{day,ids,native}] of this.cache){
      if(ids.length)stats.daily[date]=day
      if(native.ms)(stats.nativeTiming??={})[date]=native
      for(const [source,sid] of ids){
        if(!seen.has(source))seen.set(source,new Set())
        seen.get(source)!.add(sid)
      }
    }
    // Keep the chart plus at most three older reference requests per session.
    const samples=this.db.prepare(`SELECT s.sid,s.source,s.out,s.inp,s.ms,MAX(s.at) as at,${bound} AS owned ${select}
      WHERE s.at>? AND s.at<=? AND s.ms>0 AND s.out>0 GROUP BY s.id ORDER BY at DESC`)
    for(const r of samples.iterate(now-referenceMs,now)){
      const sid=String(r.sid),at=Number(r.at),source=r.source as MetricSource
      let trace=speeds.get(sid)
      if(!trace){
        trace={source,samples:[],inferred:!this.modern.has(sid)}
        speeds.set(sid,trace)
        if(!r.owned&&at>now-windowMs)recent.set(sid,{...this.models.get(sid),sid,
          name:metricSources[source][0]+' · '+sid.slice(0,5),at,rate:0,until:at+windowMs})
      }
      if(trace.samples.length<3||at>now-chartSeconds*1000-windowMs)
        trace.samples.push({at,ms:Number(r.ms),out:Number(r.out),inp:Number(r.inp)})
    }
    for(const trace of speeds.values())trace.samples.reverse()
    // A terminal event closes the row, but completed output still belongs to its 3s window.
    const latest=new Map<string,{activity:Activity;request?:number}>()
    const included=this.selected
    const native=this.db.prepare('SELECT 1 FROM native WHERE sid=? AND ? BETWEEN start AND finish')
    for(const [file,{sid,activity:a,request}] of this.phases){
      if(a.at<now-activityLife||a.at<(latest.get(sid)?.activity.at??0)||!included.get(file,a.source))continue
      latest.set(sid,{activity:a,request})
    }
    stats.finished=[]
    for(const [sid,{activity:a,request}] of latest){
      const trace=speeds.get(sid)
      if(a.phase==='done'||a.phase==='silent'||expires(a)<=now){
        if(a.result && a.at>now-8000)stats.finished.push({sid,state:a.result})
        recent.delete(sid)
        continue
      }
      if(trace)trace.phase=a.phase
      if(trace&&request&&a.phase==='generating'){
        trace.start=request
        trace.lastEvent=Math.max(request,a.at)
      }
      if(native.get(sid,a.at)){
        recent.delete(sid)
        continue
      }
      const name=metricSources[a.source][0]+' · '+sid.slice(0,5)
      recent.set(sid,{...this.models.get(sid),sid,name,start:a.start,phase:a.phase,until:expires(a),rate:0,at:a.at})
    }
    for(const [sid,row] of recent){
      const trace=speeds.get(sid)
      if(trace)Object.assign(row,windowRate(trace,now))
    }
    stats.current=[...recent.values()]
    for(const [id,set] of seen)stats.files[id as MetricSource]=set.size
    if(codexQuota) for(const q of this.db.prepare(`SELECT name,used,MAX(at) as at,reset FROM windows JOIN selected USING(file)
        WHERE source='codex' GROUP BY name`).all())
      stats.quotas.push(quota('codex',String(q.name),Number(q.used),Number(q.at),Number(q.reset)||null))
    return stats
  }
}
