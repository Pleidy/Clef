import type { PhoneActivity } from '@clef/contracts'

export type Step = PhoneActivity['steps'][number]
type Input = { command?:string, cmd?:string, path?:string, file_path?:string, filePath?:string, Path?:string,
  pattern?:string, query?:string, TargetFile?:string, old_string?:string, new_string?:string }
type Item = {
  tool?:string, arguments?:Input, action?:{query?:string}, path?:string, command?:string, durationMs?:number, startedAtMs?:number, completedAtMs?:number,
  aggregatedOutput?:string, result?:unknown, exitCode?:number, error?:unknown, changes?:{path:string,diff?:string}[]
}

export function clip(text: string, bytes: number) {
  const data = Buffer.from(text.slice(0,bytes+1))
  if (data.length <= bytes) return data.toString()
  while ((data[bytes] & 192) === 128) bytes--
  return data.toString('utf8',0,bytes)
}

function output(value: unknown, cut?:()=>void): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    if (value.length>6) cut?.()
    return value.slice(-6).map(v=>{
      const text=output(v,cut)
      if (text.length>2048) cut?.()
      return text.slice(-2048)
    }).join('\n')
  }
  if (!value || typeof value !== 'object') return ''
  const v = value as {text?:unknown,content?:unknown,output?:unknown,message?:unknown}
  return output(v.text ?? v.content ?? v.output ?? v.message,cut)
}

export function operationDetails(item:Item,elapsed?:number,cut?:()=>void) {
  const args = item.arguments
  const changes = Array.isArray(item.changes) ? item.changes : []
  const command = [item.command,args?.command,args?.cmd].find(v=>typeof v==='string' && v)
  const detail = [args?.query,args?.pattern,args?.file_path,args?.filePath,args?.path,args?.Path,args?.TargetFile,
    item.action?.query,item.path].find(v=>typeof v==='string' && v) ??
    changes.slice(0,12).flatMap(c=>typeof c?.path==='string'?[c.path]:[]).join('、')
  const raw = output(item.aggregatedOutput ?? item.result,cut)
  const tail = raw.slice(-2048).trimEnd().split('\n').slice(-6).join('\n')
  if (cut && raw.trimEnd() !== tail) cut()
  const error = output(item.error) || (item.exitCode ? '退出码 ' + item.exitCode : '')
  const data:Partial<Step> = {}
  if (typeof item.tool==='string' && item.tool) data.tool = clip(item.tool,128)
  if (command) data.command = clip(command,800)
  else if (detail) data.detail = clip(detail,800)
  const ms=item.durationMs ?? (typeof item.completedAtMs==='number' && typeof item.startedAtMs==='number'
    ? item.completedAtMs-item.startedAtMs : elapsed)
  if (typeof ms==='number' && Number.isSafeInteger(Math.round(ms))) data.durationMs=Math.max(0,Math.round(ms))
  if (error) data.error = clip(error,256)
  if (tail) data.output = tail
  for (const change of changes) if (typeof change?.diff==='string') {
    data.additions = (data.additions ?? 0) + (change.diff.match(/^\+(?!\+\+ )/gm)?.length ?? 0)
    data.deletions = (data.deletions ?? 0) + (change.diff.match(/^-(?!-- )/gm)?.length ?? 0)
  }
  if (typeof args?.old_string==='string' && typeof args.new_string==='string') {
    data.additions = args.new_string ? args.new_string.trimEnd().split('\n').length : 0
    data.deletions = args.old_string ? args.old_string.trimEnd().split('\n').length : 0
  }
  return data
}

export function boundedStep(step:Step) {
  const size = () => Buffer.byteLength(JSON.stringify(step))
  step.id = clip(step.id,160)
  if (step.detail) step.detail = clip(step.detail,800)
  for (const key of ['output','detail','command','error','tool'] as const) {
    while (step[key] && size() > 2048) {
      const value = step[key]!
      const n = Math.max(0,value.length - Math.ceil((size()-2048)/3))
      if (!n) delete step[key]
      else step[key] = key === 'output' ? value.slice(-n) : value.slice(0,n)
    }
  }
  return step
}
