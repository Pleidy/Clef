import { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { MetricSource } from '../ports'

export function eventTime(value:unknown){
  const n=typeof value==='number'?value:typeof value==='string'?Date.parse(value):0
  if(!Number.isFinite(n)||n<=0)return 0
  return Math.round(n<1e11?n*1000:n)
}

const queries:Partial<Record<MetricSource,string>>={
  zcode:`SELECT id,session_id,coalesce(completed_at,started_at) AS timestamp,duration_ms,
    input_tokens,output_tokens,reasoning_tokens,cache_creation_input_tokens,cache_read_input_tokens FROM model_usage`,
  hermes:`SELECT id,id AS session_id,coalesce(ended_at,started_at) AS timestamp,input_tokens,output_tokens,
    reasoning_tokens,cache_read_tokens AS cache_read_input_tokens,cache_write_tokens AS cache_creation_input_tokens FROM sessions`,
  opencode:`SELECT id,session_id,time_updated AS timestamp,
    json_extract(data,'$.modelID') AS model,json_extract(data,'$.providerID') AS provider,
    json_extract(data,'$.tokens.input') AS input_tokens,json_extract(data,'$.tokens.output') AS output_tokens,
    json_extract(data,'$.tokens.reasoning') AS reasoning_tokens,json_extract(data,'$.tokens.cache.read') AS cache_read_input_tokens,
    json_extract(data,'$.tokens.cache.write') AS cache_creation_input_tokens FROM message WHERE json_valid(data)`,
}

// Unknown schemas may still expose explicit numeric usage columns. Never read chat text or blobs.
function numericQuery(db:DatabaseSync){
  for(const table of ['model_usage','token_usage','messages','message','sessions']){
    const fields=new Set(db.prepare('PRAGMA table_info('+table+')').all().map(r=>String(r.name)))
    const pick=(...names:string[])=>names.find(n=>fields.has(n))
    const id=pick('id','message_id','request_id'),sid=pick('session_id','conversation_id','thread_id')??id
    const time=pick('timestamp','completed_at','updated_at','created_at','time_created')
    const input=pick('input_tokens','prompt_tokens'),output=pick('output_tokens','completion_tokens')
    const model=pick('model','model_id','model_name'),provider=pick('provider','provider_id')
    if(id&&sid&&time&&input&&output)
      return `SELECT ${id} AS id,${sid} AS session_id,${time} AS timestamp,${input} AS input_tokens,${output} AS output_tokens,
        ${model??'NULL'} AS model,${provider??'NULL'} AS provider FROM ${table}`
  }
  throw Error('Unrecognized usage schema')
}

export function* snapshots(path:string,source:MetricSource){
  if(/\.(db|sqlite|sqlite3)$/.test(path)){
    // Avoid creating sidecars in provider folders. An active WAL is read only with its existing shm.
    const wal=existsSync(path+'-wal')&&existsSync(path+'-shm')
    const uri=pathToFileURL(path).href+'?mode=ro'+(wal?'':'&immutable=1')
    const db=new DatabaseSync(uri,{readOnly:true,allowExtension:false})
    try{
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100')
      let query=queries[source]??numericQuery(db)
      if(source==='zcode'||source==='hermes'){
        const table=source==='zcode'?'model_usage':'sessions'
        const fields=new Set(db.prepare('PRAGMA table_info('+table+')').all().map(r=>r.name))
        const columns=['model','model_id','provider'].filter(name=>fields.has(name))
        if(columns.length)query=query.replace(' FROM ',','+columns.join(',')+' FROM ')
      }
      for(const r of db.prepare(query).iterate()){
        yield {id:r.id,model:r.model??r.model_id,sessionId:r.session_id,timestamp:r.timestamp,usage:r,duration:r.duration_ms}
      }
    }finally{db.close()}
    return
  }
  const stat=statSync(path)
  if(stat.size>32*1024*1024)throw Error('Usage file exceeds limit')
  const data=JSON.parse(readFileSync(path,'utf8'))
  const rows=Array.isArray(data)?data:Array.isArray(data?.messages)?data.messages:[data]
  for(const row of rows){
    if(!row||typeof row!=='object')continue
    const usage=row.usage??row.tokens??row.tokenUsage??row.token_usage??row
    yield {id:row.id??row.requestId??row.timestamp??basename(path),
      sessionId:row.sessionId??data.sessionId??row.session_id??basename(path,'.settings.json'),
      model:row.model??data.model,provider:row.provider??data.provider,
      timestamp:row.timestamp??row.updatedAt??row.created_at??stat.mtimeMs,usage,duration:row.duration_ms}
  }
}
