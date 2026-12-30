import { bookkeeping } from '@clef/product/process'
import { type Checklist } from './checklist.ts'
export { bookkeeping }
export { planSteps, type Checklist } from './checklist.ts'
import { isHiddenUserEnvelope, parseSystemNotification, type AdminResult, type ExternalFileChange, type ExternalTurn, type ExternalImage } from '@clef/contracts'

export const turnChecklist = new WeakMap<ExternalTurn,Checklist>()
export const terminalRuns=new WeakSet<object>()
export const claudeUpdates=new WeakSet<object>()
export const toolImages=new WeakMap<object,ExternalImage[]>()
export const missingHistory='更早的记录已不在这台电脑上'

type Detail = Extract<AdminResult, {kind:'detail'}>
export function visibleMessage(m:Detail['messages'][number]) {
  if(m.role==='tool' || m.role==='user' && !m.human && isHiddenUserEnvelope(m.text))return false
  return !!(m.text.trim() || m.meta?.tools?.length || m.meta?.steps || m.meta?.thinking ||
    m.questions?.length || m.followUp || m.deliveries?.length || m.meta?.files?.length || m.role==='user' && m.meta?.images?.length)
}

// Keep the operation in the transcript, but don't count a helper outside the
// workspace as a project edit. Applies to native histories and archived copies.
export function projectChange(path:string, workspace?:string) {
  if (/^\/(?:private\/)?(?:tmp|var\/folders)\/.*\/scratchpad\//.test(path)) return false
  if (!workspace?.startsWith('/')) return true
  const base=workspace.replace(/\/+$/, '')+'/'
  if (path.startsWith('/') && !path.startsWith(base)) return false
  const parts=(path.startsWith('/') ? path.slice(base.length) : path).split('/')
  let depth=0
  for (const part of parts) {
    if (!part || part==='.') continue
    if (part==='..') {
      if (!depth) return false
      depth--
    } else depth++
  }
  return true
}

export function archivedFiles(summary:string) {
  // Earlier copies kept only the successful tool's JSON file list.
  try {
    const files=JSON.parse(summary)
    if (Array.isArray(files) && files.length && files.every(p=>typeof p==='string' && p.trim())) return files as string[]
  } catch { /* An unrecognized summary stays in the process log. */ }
}
export function mergeChange(files: Map<string,ExternalFileChange>, file:ExternalFileChange) {
  const prev = files.get(file.path)
  if (!prev) files.set(file.path, {...file})
  else {
    prev.additions += file.additions
    prev.deletions += file.deletions
    if (file.patch) prev.patch = (prev.patch ?? '') + file.patch
  }
}

// Desktop history retains the original message objects up to replaceFrom.
const cache = new WeakMap<Detail['messages'][number],{messages:Detail['messages'],turn:ExternalTurn,workspace?:string,driver?:string}>()

export function recordedTurns(messages:Detail['messages'], clearedAt?:number[], live = false, driver?:Detail['session']['driver'],workspace?:string,base=0,positions?:number[]) {
  const turns:ExternalTurn[] = []
  const cuts = new Set(clearedAt)
  for (let start=0,end=0; start<messages.length; start=end) {
    const missing=start===0 && messages[0].commentary && messages[0].text===missingHistory
    const from=missing ? start+1 : start
    const first=messages[from] ?? messages[start]
    for (end=from+1;end<messages.length;end++) {
      const m=messages[end]
      if (cuts.has(end) || m.role==='user' && !m.steer && (m.human || !parseSystemNotification(m.text))) break
    }
    const number=positions?.[from] ?? base+start
    const running=live && end===messages.length
    const prior=cache.get(first)
    if (!running && prior && prior.workspace===workspace && prior.driver===driver && prior.turn.number===number && prior.turn.cleared===cuts.has(start) &&
        prior.messages.length===end-start && prior.messages.every((m,i)=>m===messages[start+i])) {
      turns.push(prior.turn)
      continue
    }
    const files = new Map<string,ExternalFileChange>()
    let final = -1
    let measuredUntil=-Infinity
    let plan: Checklist | undefined
    const turn:ExternalTurn={number, cleared:cuts.has(start), startedAt:first.at, status:'completed', process:[], operations:0,
      files:[], fileCount:0, processCount:0, omittedOperations:0, omittedFiles:0, omittedProcess:0}
    for (let index=from;index<end;index++) {
      const m=messages[index]
      const note = !m.human && parseSystemNotification(m.text)
      const user = m.role === 'user' && !note
      const {meta} = m
      if (m.state) turn.status = m.state
      if (m.error) turn.error = m.error
      if (m.endedAt != null || m.at != null) turn.endedAt = m.endedAt ?? m.at
      if (meta?.durationMs != null) {
        // Claude can finish several times from the same user prompt. Count
        // overlapping elapsed intervals once, preserving disjoint work.
        const stop=m.endedAt ?? m.at
        let elapsed=meta.durationMs
        if (driver==='claude' && stop!=null) {
          elapsed=Math.max(0,Math.min(elapsed,stop-measuredUntil))
          measuredUntil=Math.max(measuredUntil,stop)
        }
        turn.durationMs=(turn.durationMs ?? 0)+elapsed
      }
      if (m.followUp) turn.followUp=m.followUp
      if (m.steer) turn.process.push({kind:'steer',text:m.text,images:meta?.images})
      else if (user && !m.text && meta?.tools?.[0]?.name==='Bash') terminalRuns.add(meta.tools[0])
      else if (user) {
        turn.user = m.text
        turn.images = meta?.images
      }
      if (note) turn.process.push({kind:'notification',text:[note.summary,note.result].filter(Boolean).join('\n') || m.text,outputFile:note.outputFile})
      if (meta?.thinking) turn.process.push({kind:'thinking', text:meta.thinking})
      const textFirst = driver==='claude' && m.commentary && meta?.tools?.length
      if (textFirst) {
        final = -1
        turn.process.push({kind:'commentary',text:m.text})
      }
      for (const [slot,tool] of (meta?.tools ?? []).entries()) {
        if (bookkeeping(tool.name)) continue
        if (tool.name==='SendUserFile' && tool.status==='done') {
          const delivery=m.deliveries?.find(d=>d.slot===slot)
          const files=delivery?.files ?? archivedFiles(tool.summary)
          if (files?.length) (turn.deliveries ??= []).push({index:turn.process.length,
            files,caption:delivery?.caption,display:delivery?.display})
        }
        if (driver==='claude' && !user && meta?.images) toolImages.set(tool,meta.images.filter(i=>i.name.startsWith(slot+'.')))
        turn.process.push({kind:'tool',tool,exitCode:m.exitCodes?.[slot],output:m.outputs?.[slot],outputLength:m.outputLengths?.[slot]})
        turn.operations++
      }
      if (meta?.steps) plan={steps:meta.steps,...m.plan}
      for (const question of m.questions ?? []) turn.process.push({kind:'question',question})
      for (const file of meta?.files ?? []) if (projectChange(file.path,driver==='agy' ? undefined : workspace)) mergeChange(files,file)
      if (!textFirst && !user && !note && m.text && !m.questions && !m.error) {
        final = (m.commentary ?? meta?.tools?.length) ? -1 : turn.process.length
        const body={kind:'commentary' as const,text:m.text}
        if (driver==='claude' && m.commentary) claudeUpdates.add(body)
        turn.process.push(body)
      }
    }
    if (running && turn.status === 'completed') { turn.status = 'running'; delete turn.endedAt }
    if (turn.status==='failed' || turn.status==='stopped') final=turn.process.findLastIndex(p=>p.kind==='commentary' && !claudeUpdates.has(p))
    if (final >= 0 && turn.status !== 'running') {
      const item = turn.process.splice(final,1)[0]
      for (const delivery of turn.deliveries ?? []) if (delivery.index>final) delivery.index--
      if ('text' in item) turn.answer = item.text
    }
    if (!running) for (const item of turn.process) {
      if (item.kind === 'tool' && item.tool.status === 'running') item.tool = {...item.tool,status:'stopped'}
    }
    if (plan?.steps.length) {
      turnChecklist.set(turn,plan)
      turn.process.push({kind:'steps',steps:plan.steps})
    }
    turn.files = [...files.values()]
    turn.fileCount = files.size
    if (missing) turn.process.push({kind:'notification',text:missingHistory})
    turn.processCount = turn.process.length
    if (turn.user !== undefined || turn.answer || turn.error || turn.files.length || turn.process.some(p=>p.kind!=='thinking')) {
      if (!running) cache.set(first,{messages:messages.slice(start,end),turn,driver,workspace})
      turns.push(turn)
    }
  }
  return turns
}

export function missingStart(turn:ExternalTurn) {
  const last=turn.process.at(-1)
  return last?.kind==='notification' && last.text===missingHistory
}
