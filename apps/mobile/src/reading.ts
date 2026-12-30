import { recordedTurns } from '../../../packages/provider-admin/src/turns.ts'
import { marked, type Token, type Tokens } from 'marked'
import type { AgentViewEvent, PhoneExternal, ExternalTurn } from '@clef/contracts'

export type ReadingPosition = { anchor?:string, inset?:number, offset?: number, last?: string }

// File entries can arrive after other rows, or on the next page. Deduplicate
// only within a turn, so editing the same file again stays visible.
export function groupFiles(rows: Pick<AgentViewEvent, 'kind' | 'id' | 'path'>[]) {
  const groups = new Map<string, Set<string>>()
  const committed = new Set<string>()
  let turn = ''
  for (const row of rows) {
    if (row.kind === 'state') turn = row.id
    if (row.kind !== 'file') continue
    const match = /^(change|file)\/(.+)\/[^/]+$/.exec(row.id)
    const id = match?.[2] ?? turn
    if (match?.[1] === 'change') {
      if (!committed.has(id)) groups.delete(id)
      committed.add(id)
    } else if (committed.has(id)) continue
    if (!row.path) continue
    const group = groups.get(id) ?? new Set<string>()
    group.add(row.path)
    groups.set(id, group)
  }
  return groups
}

export function diffBlocks(diff:string) {
  const blocks:{kind?:'add'|'remove'|'selection',text:string}[]=[]
  for(const line of diff.trimEnd().split('\n')) {
    const kind=line.startsWith('+')?'add':line.startsWith('-')?'remove':line.startsWith('@@')?'selection':undefined
    const last=blocks.at(-1)
    if(last && last.kind===kind)last.text+='\n'+(line || ' ')
    else blocks.push({kind,text:line || ' '})
  }
  return blocks
}

export function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60)
  return [hours && hours + ' 小时', minutes && minutes + ' 分', (!minutes && !hours || seconds % 60) && seconds % 60 + ' 秒']
    .filter(Boolean).join(' ')
}

export function parseMessage(text: string): Token[] {
  // Preserve the original text when the lexer encounters pathological nesting.
  try { return marked.lexer(text, { gfm: true }) }
  catch { return [{ type: 'text', raw: text, text }] }
}

export function tableWidths(table: Tokens.Table, available: number) {
  const desired = table.header.map((cell, i) => {
    const size = (text: string) => Array.from(text).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)
    const chars = table.rows.reduce((n, row) => Math.max(n, size(row[i].text)), size(cell.text))
    return Math.min(248, Math.max(72, chars * 7 + 26))
  })
  const total = desired.reduce((a, b) => a + b, 0)
  // Fit small tables without compressing prose columns into vertical text.
  const target = Math.max(available, desired.reduce((n, w) => n + Math.min(w, 144), 0))
  const adjustable = desired.reduce((n, w) => n + Math.max(0, w - 144), 0)
  return desired.map(w => total <= target ? w + (target - total) / desired.length :
    w - (total - target) * Math.max(0, w - 144) / adjustable)
}

// Stopping an in-flight turn emits a synthetic failed completion. Its
// delivery identifier is distinct from real replies containing "stopped".
export function stopReceipt(row: Pick<AgentViewEvent, 'id' | 'kind'> & { text?: string }) {
  return row.kind === 'error' && row.id.startsWith('stop/') &&
    (!row.text || ['stopped', 'archived'].includes(row.text.trim()))
}

export type TurnPage = {turns?:ExternalTurn[],next?:number|null,revision?:string}

export function historyTurns(page:Pick<PhoneExternal,'turns'|'messages'|'live'|'next'>) {
  if (page.turns) return page.turns
  const start=page.next ?? 0
  const {messages,live}=page
  return recordedTurns(messages,undefined,live?.active).map((source,i,all)=>{
    const turn={...source,number:source.number+start}
    for(let j=source.number;j<(all[i+1]?.number ?? messages.length);j++){
      const m=messages[j]
      if(m.fileCount)turn.omittedFiles+=m.fileCount-(m.meta?.files?.length ?? 0)
    }
    turn.fileCount+=turn.omittedFiles
    if(live?.active && i===all.length-1){
      turn.process=source.process.slice()
      if(!turn.process.some(p=>p.kind==='tool' && p.tool.status==='running')){
        for(const tool of live.tools ?? [])if(tool.status==='running'){
          turn.process.push({kind:'tool',tool})
          turn.operations++
        }
      }
      if(live.steps?.length && !turn.process.some(p=>p.kind==='steps'))turn.process.push({kind:'steps',steps:live.steps})
      if(live.thinking && !turn.process.some(p=>p.kind==='thinking' && p.text===live.thinking))
        turn.process.push({kind:'thinking',text:live.thinking})
      turn.processCount=turn.process.length
    }
    return turn
  })
}

export function prependProcess(turn:ExternalTurn,earlier:ExternalTurn['process'],next?:number|null):ExternalTurn {
  return {...turn,process:[...earlier,...turn.process],omittedProcess:next ?? 0,
    omittedOperations:turn.omittedOperations-earlier.filter(p=>p.kind==='tool').length}
}

export function refreshTurns<T extends TurnPage>(last:T|undefined,page:T):T {
  if(!last?.turns || !page.turns?.length)return page
  const start=last.turns.findIndex(t=>t.number===page.turns![0].number)
  const prefix=page.next && start>0 ? last.turns.slice(0,start) : []
  const turns=page.turns.map((t,i)=>{
    const old=last.turns![start+i]
    // Counts alone cannot distinguish a pending tool from a late result or changed images.
    if(old?.status==='completed' && t.status==='completed' && JSON.stringify(old)===JSON.stringify(t))return old
    if(old?.user!==t.user || old?.startedAt!==t.startedAt)return t
    if(old?.number!==t.number || !t.omittedProcess || old.omittedProcess>=t.omittedProcess || old.processCount<t.omittedProcess)return t
    const earlier=old.process.slice(0,t.omittedProcess-old.omittedProcess)
    return prependProcess(t,earlier,old.omittedProcess)
  })
  return {...page,turns:[...prefix,...turns],next:prefix.length?last.next:page.next}
}

export function externalStatus(page: PhoneExternal | undefined, online: boolean, control: boolean,
  processing: boolean, stopping: boolean, error: string, connection = '连接中断', connecting = false) {
  const view = '仅可查看'
  if (!online) return {icon:connecting ? 'clock' as const : 'wifi.slash' as const, label:connection, action:'connect', title:'查看连接'}
  if (error) return {icon:'exclamationmark.circle' as const, label:'读取失败', reason:error, action:'retry', title:'重试'}
  if (stopping) return {icon:'stop.circle' as const, label:'正在停止', reason:'请稍候'}
  if (processing || page?.state==='running') return {icon:'waveform' as const, label:'Clef 处理中', action:'stop', title:'停止'}
  if (!page) return {icon:'clock' as const, label:'正在读取', reason:'正在载入会话记录'}
  if (page.driver==='agy') return {icon:'eye' as const, label:view, reason:'Antigravity 会话不支持续发'}
  if (page.error) return {icon:'eye' as const, label:view, reason:page.error.includes('缺少更早') ? '缺少更早的记录，无法续发' : page.error}
  if (!control) return {icon:'eye' as const, label:view, reason:'这台手机没有发送权限'}
  if (page.state==='busy') return {icon:'desktopcomputer' as const, label:'正在电脑上使用', reason:'仅可查看，电脑空闲后可续发'}
  if (page.state!=='available' || !page.ticket) return {icon:'eye' as const, label:view, reason:'没有发送凭证'}
  return {canSend:true, icon:'checkmark.circle' as const, label:'可以继续发送', reason:'发送前需确认'}
}

// The recent-history cursor counts messages before this page, not a page number.
// Only retain the previous prefix if the overlap proves this was an append.
export function mergeLatest(last:PhoneExternal|undefined,page:PhoneExternal):PhoneExternal {
  if (!last) return page
  if (page.unchanged) return {...page,...('fork' in last && {fork:last.fork}),...(page.state==='readonly' && last.error && {error:last.error}),fileCount:page.fileCount??last.fileCount,copyAt:page.copyAt??last.copyAt,messages:last.messages,turns:last.turns,next:last.next,live:page.live ?? last.live,files:page.files ?? last.files}
  if (page.turns) return refreshTurns(last,page)
  if (!page.revision || !last.revision || !page.next) return page
  const start=page.next-(last.next??0)
  if(start<0 || start>=last.messages.length || start+page.messages.length<last.messages.length)return page
  const overlap=last.messages.length-start
  for(let i=0;i<overlap;i++){
    const cached=last.messages[start+i], fresh=page.messages[i]
    if(cached.role!==fresh.role || cached.text!==fresh.text) return page
  }
  return {...page,next:last.next,messages:last.messages.slice(0,start).concat(page.messages)}
}

export function messageLink(href: string) {
  const session = /^clef:\/\/session\/([\w-]+)(?:\?turn=([\w-]+))?$/.exec(href)
  if (session) return { session: session[1], turn: session[2] }
  if (/^file:\/\//i.test(href)) {
    const file = href.split(/[?#]/)[0].split('/').at(-1)!
    try { return { file: decodeURIComponent(file) } } catch { return { file } }
  }
}

export function promptText(text: string) {
  return text.replace(/^([ \t]*)#{1,6} /gm, '$1').replace(/\*\*([^*\n]+)\*\*/g, '$1')
}

export function fileTarget(href:string) {
  if (/^[a-z]+:/i.test(href) && !/^file:\/\//i.test(href) && !/:\d+$/.test(href)) return
  const match=/(?:#L|:|\?line=)(\d+)(?:[:,-].*)?$/i.exec(href)
  let path=href.replace(/^file:\/\//i,'').replace(/(?:#L|:|\?line=)\d+(?:[:,-].*)?$/i,'').split(/[?#]/)[0]
  try { path=decodeURIComponent(path) } catch { return }
  if (!path || !path.includes('/') && !/\.\w+$/.test(path)) return
  return {path,line:match?Number(match[1]):undefined}
}

export const inlinePath = /(?:^|(?<=[\s（(“「，：、]))(?:\.{0,2}\/)?(?:[\p{L}\d_.-]+\/)*[\p{L}\d_.-]+\.[a-zA-Z][\w-]*(?:(?::|#L)\d+)?/gu
export function picturePaths(text:string) {
  return [...text.matchAll(/!\[[^\]]*\]\(([^)\n]+)\)/g)].flatMap(m=>{
    const target=fileTarget(m[1].split(/\s+["']/)[0])
    return target?[target.path]:[]
  })
}

export function messageParts(text:string) {
  const parts:string[]=[]
  let start=0, fence=''
  for(const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*|\n\n+/gm)){
    if(match[1]){
      if(!fence)fence=match[1]
      else if(match[1].startsWith(fence))fence=''
    }else if(!fence && match.index-start>=1200 && !/^(?:\s+|[-*+] |\d+\. )/.test(text.slice(match.index+match[0].length,match.index+match[0].length+12))){
      const end=match.index+match[0].length
      parts.push(text.slice(start,end))
      start=end
    }
  }
  if(start<text.length)parts.push(text.slice(start))
  return parts
}

type Asset = import('@clef/contracts').PhoneActivity['assets'][number]
export const isImage = (asset: Asset) => /\.(png|jpe?g|webp|heic|gif)$/i.test(asset.name)

export function matchesPath(asset:Asset,path:string) {
  const relative = path.replace(/^\.\//,'')
  return asset.path ? asset.path===relative || asset.path.endsWith('/'+relative) || relative.endsWith('/'+asset.path)
    : relative.split('/').at(-1)===asset.name
}

export function turnAssets(source:Asset[],body:string,role:'input'|'result') {
  const links = role==='result' && source.length ? [...body.matchAll(/\]\(([^)\n]+)\)/g)].map(m=>fileTarget(m[1].split(/\s+["']/)[0])?.path) : []
  const mentions = role==='result' && source.some(a=>a.purpose==='result') ? [
    ...body.match(inlinePath)??[],...Array.from(body.matchAll(/`([^`\n]+)`/g),m=>m[1])
  ].map(path=>fileTarget(path)?.path) : []
  return source.map((asset,index)=>({asset,index})).filter(({asset})=>{
    if(asset.input || role==='input')return asset.input && role==='input'
    if(asset.purpose==='process'||links.some(path=>path && matchesPath(asset,path)))return false
    if(asset.purpose==='result')return !mentions.some(path=>path && matchesPath(asset,path))
    return !isImage(asset) || !source.some(a=>a.input && a.name===asset.name)
  })
}
