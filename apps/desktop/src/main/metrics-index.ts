import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { basename, resolve } from 'node:path'
import { metricSources } from '../metric-sources'
import { activityLife, activitySource, expires, transition, type Activity } from './metric-activity'
import { snapshots, eventTime } from './source-records'
import type { MeterQuota, MetricSource, NativeStats } from '../ports'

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

type Checkpoint = { sid:string; last?:number; total?:number; entry?:string; model?:string; effort?:string; skip?:boolean; activity?:Activity; tracked?:boolean }
type Cursor = { pos:number; ino:string; modified:number; state:string }
const chunkSize=1024*1024
const codexMarkers=['"token_count"','"session_meta"','"turn_context"'].map(s=>Buffer.from(s))
const claudeMarkers=['"usage"','"entrypoint"','"call-started"','"permission_request"','"turn_duration"',
  '"assistant"','"user"','"turn_complete"','"turn_aborted"','"interrupted"'].map(s=>Buffer.from(s))
const agyMarkers=['"PLANNER_RESPONSE"','"USER_INPUT"','"GENERIC"','"ERROR_MESSAGE"'].map(s=>Buffer.from(s))
const otherMarkers=[...codexMarkers,...claudeMarkers,Buffer.from('"tokenUsage"'),Buffer.from('"token_usage"')]
const codexEvent=/"type"\s*:\s*"(?:event_msg|response_item)"[^\n]*?"payload"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/
function lifecycle(line:Buffer,source:MetricSource){
  if(source!=='codex')return false
  const type=codexEvent.exec(line.toString('utf8',0,360))?.[1]
  return !!type&&!['item_completed','item_started','message','reasoning','token_count'].includes(type)
}

export class LocalIndex {
  db:DatabaseSync
  private put
  private putWindow
  private dirty=new Set<string>()
  private cache=new Map<string,{day:NativeStats['daily'][string];ids:[MetricSource,string][]}>()
  private models=new Map<string,{model?:string;effort?:string}>()
  private phases=new Map<string,{sid:string;activity:Activity}>()
  private spans=''
  private selection=''
  private invalidate(){
    this.cache.clear()
    this.dirty=new Set(this.db.prepare('SELECT DISTINCT day FROM samples').all().map(r=>String(r.day)))
  }
  private buf=Buffer.alloc(chunkSize)
  constructor(file:string) {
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
    if(state.activity&&state.activity.at>=Date.now()-activityLife)this.phases.set(fid,{sid:state.sid,activity:state.activity})
    else this.phases.delete(fid)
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
    const old=this.db.prepare('SELECT * FROM cursor WHERE file=?').get(fid) as Cursor|undefined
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
      if(source==='agy')state.sid=hash(basename(resolve(file,'../../..')))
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
          if(!state.skip && (markers.some(m=>line.includes(m))||lifecycle(line,source))) {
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
    if((r.type==='session_meta'||p?.type==='session_meta') && typeof p.id==='string') {state.sid=hash(p.id);return}
    if(r.type==='turn_context'||r.message?.model){
      const raw=r.type==='turn_context'?p:r.message
      if(typeof raw?.model==='string'&&/^[a-z0-9_+.:/-]{1,80}$/i.test(raw.model))state.model=raw.model
      if(typeof raw?.effort==='string'&&/^[a-z0-9_-]{1,24}$/i.test(raw.effort))state.effort=raw.effort
    }
    if(activitySource(source))this.track(r,source,state)
    const at=eventTime(r.timestamp??r.created_at??r.createdAt??r.message?.timestamp)
    if(!Number.isFinite(at)||at<1||at>Date.now()+60000)return
    let id:string, input:number, output:number, cache:number, reasoning:number
    if(p?.type==='token_count' && (source==='codex'||source==='dsh')) {
      for (const w of [p.rate_limits?.primary,p.rate_limits?.secondary]) {
        if(!w || typeof w.used_percent!=='number' || w.used_percent<0 || w.used_percent>100 || !num(w.window_minutes))continue
        const key=w.window_minutes===10080?'weekly':w.window_minutes===300?'5h':w.window_minutes+'m'
        const reset=num(w.resets_at)
        if (source==='codex') this.putWindow.run(file,key,w.used_percent,at,reset?(reset<1e12?reset*1000:reset):null)
      }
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
      const includesCache=u.prompt_tokens!=null||u.cached_input_tokens!=null||source==='gemini'||source==='dsh'
      input=num(u.input_tokens??u.prompt_tokens??u.input??u.inputTokens)
        +(includesCache?0:cache+num(u.cache_creation_input_tokens??u.cacheWrite??u.cacheCreationTokens))
      output=num(u.output_tokens??u.completion_tokens??u.output??u.outputTokens)
      reasoning=num(u.output_tokens_details?.thinking_tokens??u.reasoning_tokens??u.reasoning??u.thoughts)
    } else return
    if(!input&&!output)return
    const diff=num(r.duration)||(state.last&&source!=='hermes'&&source!=='opencode'?at-state.last:0)
    state.last=at
    this.dirty.add(localDay(at))
    this.put.run(file,hash(source+':'+state.sid+':'+id),state.sid,source,at,localDay(at),input,output,cache,reasoning,
      diff>=500 && diff<=120000?diff:0)
  }
  summary(now:number,codexQuota:boolean):NativeStats {
    const stats:NativeStats={daily:{},files:{},current:[],quotas:[],busy:false,errors:0}
    const seen=new Map<string,Set<string>>()
    const recent=new Map<string,NativeStats['current'][number]>()
    const select=`FROM samples s JOIN selected f ON f.file=s.file AND f.source=s.source
       WHERE NOT EXISTS (SELECT 1 FROM native WHERE sid=s.sid AND s.at BETWEEN start AND finish)`
    const query=this.db.prepare(`SELECT source,sid,count(*) as n,sum(inp) as inp,sum(out) as out,
       sum(cache) as cache,sum(reason) as reason,sum(ms) as ms,sum(case when ms>0 then out else 0 end) as timed
       FROM (SELECT s.*,MAX(s.at) ${select} AND s.day=? GROUP BY s.id) GROUP BY source,sid`)
    for(const date of this.dirty){
      const day:NativeStats['daily'][string]={}
      const ids:[MetricSource,string][]=[]
      for(const r of query.iterate(date)){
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
      if(ids.length)this.cache.set(date,{day,ids})
      else this.cache.delete(date)
    }
    this.dirty.clear()
    for(const [date,{day,ids}] of this.cache){
      stats.daily[date]=day
      for(const [source,sid] of ids){
        if(!seen.has(source))seen.set(source,new Set())
        seen.get(source)!.add(sid)
      }
    }
    for(const r of this.db.prepare(`SELECT s.sid,s.source,s.out,s.ms,MAX(s.at) as at ${select}
      AND s.at>? AND s.ms>0 AND s.out>0 GROUP BY s.sid ORDER BY at DESC LIMIT 32`).iterate(now-30000)){
      const name=metricSources[r.source as MetricSource][0],sid=String(r.sid)
      recent.set(sid,{...this.models.get(sid),name:name+' · '+sid.slice(0,5),rate:Number(r.out)*1000/Number(r.ms),at:Number(r.at)})
    }
    // A terminal event beats a recent speed sample, including copies in another folder.
    const latest=new Map<string,Activity>()
    const included=this.db.prepare('SELECT 1 FROM selected WHERE file=? AND source=?')
    const native=this.db.prepare('SELECT 1 FROM native WHERE sid=? AND ? BETWEEN start AND finish')
    for(const [file,{sid,activity:a}] of this.phases){
      if(a.at<now-activityLife||a.at<(latest.get(sid)?.at??0)||!included.get(file,a.source))continue
      latest.set(sid,a)
    }
    for(const [sid,a] of latest){
      const speed=recent.get(sid)
      if(a.phase==='done'||expires(a)<=now||native.get(sid,a.at)){
        recent.delete(sid)
        continue
      }
      const name=metricSources[a.source][0]+' · '+sid.slice(0,5)
      recent.set(sid,{...this.models.get(sid),name,phase:a.phase,until:expires(a),
        rate:speed?.rate??0,at:speed?.at??a.at})
    }
    stats.current=[...recent.values()]
    for(const [id,set] of seen)stats.files[id as MetricSource]=set.size
    if(codexQuota) for(const q of this.db.prepare(`SELECT name,used,MAX(at) as at,reset FROM windows JOIN selected USING(file)
        WHERE source='codex' GROUP BY name`).all())
      stats.quotas.push(quota('codex',String(q.name),Number(q.used),Number(q.at),Number(q.reset)||null))
    return stats
  }
}
