import { backwards } from './activity.ts'
import { existsSync } from 'node:fs'
import { constants, open, readdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import { setImmediate } from 'node:timers/promises'

export type HistoryBase = {thread_id:string, end_ordinal_exclusive:number, end_byte_offset:number}

export function rolloutPath(root:string, path:string, extra:boolean) {
  const file=extra ? path.replace(/^.*\/sessions\//,()=>join(root,'sessions/')) : path
  return file.replace(/\.zst$/,'')
}

export function rolloutFile(path:string) {
  if(existsSync(path))return path
  if(existsSync(path+'.zst'))return path+'.zst'
}

export function rolloutId(file:string) {
  const name=basename(file).replace(/\.jsonl(?:\.zst)?$/,'')
  return name.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)?.[0] ?? name
}

export async function rolloutFiles(dir:string) {
  const files=new Set<string>()
  for(const entry of await readdir(dir,{recursive:true,withFileTypes:true})){
    if(entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name))files.add(join(entry.parentPath,entry.name.replace(/\.zst$/,'')))
  }
  return files
}

export async function rolloutSources(file:string) {
  const at=file.lastIndexOf('/sessions/')
  const dirs=at<0 ? [dirname(file)] : ['sessions','archived_sessions'].map(dir=>join(file.slice(0,at),dir))
  const paths=new Map<string,string>()
  for(const dir of dirs)if(existsSync(dir)){
    for(const path of await rolloutFiles(dir))paths.set(rolloutId(path),path)
  }
  return paths
}

export type RolloutPart={path:string,file:string,ino:number,base:number,end:number,modified:number}
export type RolloutChain={parts:RolloutPart[],missing:boolean}

// Keep only the last ancestry's paths. Recheck the files and the cutoffs on each lookup.
let ancestors=new Map<string,string>()
export async function rolloutChain(file:string,base?:HistoryBase):Promise<RolloutChain> {
  const parts:RolloutPart[]=[]
  const seen=new Set([file])
  let paths:Map<string,string>|undefined
  const found=new Map<string,string>()
  while(base){
    const hint=ancestors.get(base.thread_id)
    const previous=hint && hint.slice(0,hint.lastIndexOf('/sessions/'))===file.slice(0,file.lastIndexOf('/sessions/')) && rolloutFile(hint)
      ? hint : (paths??=await rolloutSources(file)).get(base.thread_id)
    if(!previous || seen.has(previous))break
    seen.add(previous)
    const source=rolloutFile(previous)
    if(!source)break
    const info=await stat(source)
    if(!source.endsWith('.zst') && info.size<base.end_byte_offset)break
    const header=await rolloutHeader(source).catch(()=>undefined)
    if(!header)break
    found.set(base.thread_id,previous)
    parts.unshift({path:previous,file:source,ino:info.ino,base:0,end:base.end_byte_offset,modified:info.mtimeMs})
    base=header.history_base
  }
  if(found.size)ancestors=found
  let offset=0
  for(const part of parts){part.base=offset;offset+=part.end}
  return {parts,missing:!!base}
}

// Scan line heads only. A single image line can span hundreds of read buffers.
export const pageBytes=8*1024*1024
const marker=/^\s*\{(?:\s*"(?:timestamp|ordinal)"\s*:\s*(?:"[^"]*"|\d+)\s*,)*\s*"type"\s*:\s*"event_msg"\s*,\s*"payload"\s*:\s*\{\s*"type"\s*:\s*"(task_started|thread_rolled_back|token_count)"/
// An installed phone trims its saved page to ten turns and adds the number
// dropped to the original cursor. Such a cursor lands inside the start row.
export async function phoneCursor(file:string,end:number){
  await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  const byte=Buffer.alloc(1)
  await fd.read(byte,0,1,end-1)
  if(byte[0]===10)return end
  for await(const {offset} of backwards(fd,end,1)){
    let drop=end-offset
    for await(const {line,position} of lines(file,offset,Infinity,false,true)){
      if(line && marker.exec(line.toString('latin1',0,512))?.[1]==='task_started' && !drop--)return position
    }
    break
  }
  return end
}

export async function windowStart(file:string,end:number,limit:number) {
  await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  let start=end,count=0,undo=0
  for await(const {line,offset} of backwards(fd,end,512)){
    if(count && !undo && end-offset>pageBytes)return start
    const head=line.toString('latin1')
    const type=marker.exec(head)?.[1]
    if(type==='thread_rolled_back')undo+=Number(/"num_turns"\s*:\s*(\d+)/.exec(head)?.[1] ?? 0)
    if(type!=='task_started')continue
    start=offset
    if(undo)undo--
    else if(++count===limit)return start
  }
  return 0
}

export async function previousTokens(file:string,end:number){
  await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  for await(const {line} of backwards(fd,end,2048)){
    const head=line.toString('latin1')
    if(marker.exec(head)?.[1]!=='token_count')continue
    const value=/"total_token_usage"\s*:\s*\{[^}]*"total_tokens"\s*:\s*(\d+)/.exec(head)
    if(value)return Number(value[1])
  }
}

// Offsets, including those in history_base and inline images, always address decoded bytes.
export async function* chunks(file:string,start=0,end=Infinity) {
  await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  const compressed=file.endsWith('.zst')
  let position=compressed?0:start
  const input=fd.createReadStream({autoClose:false,start:position,highWaterMark:256*1024})
  const stream=compressed?input.pipe(createZstdDecompress({chunkSize:256*1024})):input
  if(compressed)input.on('error',error=>stream.destroy(error))
  try {
    for await(const chunk of stream){
      const from=position
      position+=chunk.length
      if(position>start)yield chunk.subarray(Math.max(0,start-from),end-from) as Buffer
      if(position>=end)break
    }
    if(end!==Infinity && position<end)throw Error('incomplete-rollout')
  } finally {
    input.destroy()
  }
}

// Inspect only the top-level discriminator, before joining large discarded rows.
function unused(part:Buffer) {
  const type=/^\s*\{\s*(?:"timestamp"\s*:\s*"[^"]*"\s*,\s*)?(?:"ordinal"\s*:\s*\d+\s*,\s*)?"type"\s*:\s*"([^"]+)"/.exec(part.toString('latin1',0,160))?.[1]
  return type && type!=='session_meta' && type!=='response_item' && type!=='event_msg' && type!=='turn_context'
}

export async function* lines(file:string,start=0,end=Infinity,cut=false,codex=false) {
  let position=start, pending:Buffer[]=[], yielded=start, size=0, skip=false
  for await(const chunk of chunks(file,start,end)){
    let from=0
    while(from<chunk.length){
      const nl=chunk.indexOf(10,from)
      const part=chunk.subarray(from,nl<0?chunk.length:nl+1)
      if(!size && codex)skip=!!unused(part)
      size+=part.length
      if(nl<0){
        if(!skip)pending.push(part)
        break
      }
      const line=skip?undefined:pending.length?Buffer.concat([...pending,part]):part
      pending=[]
      yield {line,position,size}
      position+=size
      size=0
      from=nl+1
    }
    if(position-yielded>=1024*1024){await setImmediate();yielded=position}
  }
  if(size){
    if(cut)throw Error('incomplete-rollout')
    yield {line:skip?undefined:Buffer.concat(pending),position,size}
  }
}

export async function rolloutHeader(file:string) {
  for await(const {line} of lines(file)){
    let row
    try {row=JSON.parse(line!.toString())} catch {return}
    if(row.type==='session_meta')return row.payload
    break
  }
}
