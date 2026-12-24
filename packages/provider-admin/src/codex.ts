import { existsSync } from 'node:fs'
import { constants, open, readdir } from 'node:fs/promises'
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

export async function missingBase(file:string,base:HistoryBase) {
  const paths=await rolloutSources(file)
  const seen=new Set([file])
  while(base){
    const previous=paths.get(base.thread_id)
    if(!previous || seen.has(previous))return true
    seen.add(previous)
    const path=rolloutFile(previous)
    if(!path)return true
    const header=await rolloutHeader(path).catch(()=>undefined)
    if(!header)return true
    base=header.history_base
  }
  return false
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
  const type=/^\s*\{\s*(?:"timestamp"\s*:\s*"[^"]*"\s*,\s*)?"type"\s*:\s*"([^"]+)"/.exec(part.toString('latin1',0,160))?.[1]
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
