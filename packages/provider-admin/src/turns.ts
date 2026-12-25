import { bookkeeping } from '@clef/product/process'
import { type Checklist } from './checklist.ts'
export { bookkeeping }
export { planSteps, type Checklist } from './checklist.ts'
import { parseSystemNotification, type AdminResult, type ExternalFileChange, type ExternalTurn, type ExternalImage } from '@clef/contracts'

export const turnChecklist = new WeakMap<ExternalTurn,Checklist>()
export const toolImages=new WeakMap<object,ExternalImage[]>()
export const missingHistory='更早的记录已不在这台电脑上'

type Detail = Extract<AdminResult, {kind:'detail'}>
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
const cache = new WeakMap<Detail['messages'][number],{messages:Detail['messages'],turn:ExternalTurn}>()

export function recordedTurns(messages:Detail['messages'], clearedAt?:number[], live = false, driver?:Detail['session']['driver']) {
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
    const running=live && end===messages.length
    const prior=cache.get(first)
    if (!running && prior && prior.turn.number===start && prior.turn.cleared===cuts.has(start) &&
        prior.messages.length===end-start && prior.messages.every((m,i)=>m===messages[start+i])) {
      turns.push(prior.turn)
      continue
    }
    const files = new Map<string,ExternalFileChange>()
    let final = -1
    let plan: Checklist | undefined
    const turn:ExternalTurn={number:start, cleared:cuts.has(start), startedAt:first.at, status:'completed', process:[], operations:0,
      files:[], fileCount:0, processCount:0, omittedOperations:0, omittedFiles:0, omittedProcess:0}
    for (let index=from;index<end;index++) {
      const m=messages[index]
      const note = !m.human && parseSystemNotification(m.text)
      const user = m.role === 'user' && !note
      const {meta} = m
      if (m.state) turn.status = m.state
      if (m.error) turn.error = m.error
      if (m.endedAt != null || m.at != null) turn.endedAt = m.endedAt ?? m.at
      if (meta?.durationMs != null) turn.durationMs = (turn.durationMs ?? 0) + meta.durationMs
      if (m.steer) turn.process.push({kind:'steer',text:m.text,images:meta?.images})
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
        if (driver==='claude' && !user && meta?.images) toolImages.set(tool,meta.images.filter(i=>i.name.startsWith(slot+'.')))
        turn.process.push({kind:'tool',tool,exitCode:m.exitCodes?.[slot],output:m.outputs?.[slot],outputLength:m.outputLengths?.[slot]})
        turn.operations++
      }
      if (meta?.steps) plan={steps:meta.steps,...m.plan}
      for (const question of m.questions ?? []) turn.process.push({kind:'question',question})
      for (const file of meta?.files ?? []) mergeChange(files,file)
      if (!textFirst && !user && !note && m.text && !m.questions && !m.error) {
        final = (m.commentary ?? meta?.tools?.length) ? -1 : turn.process.length
        turn.process.push({kind:'commentary',text:m.text})
      }
    }
    if (running && turn.status === 'completed') { turn.status = 'running'; delete turn.endedAt }
    if (turn.status==='failed' || turn.status==='stopped') final=turn.process.findLastIndex(p=>p.kind==='commentary')
    if (final >= 0 && turn.status !== 'running') {
      const item = turn.process.splice(final,1)[0]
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
      if (!running) cache.set(first,{messages:messages.slice(start,end),turn})
      turns.push(turn)
    }
  }
  return turns
}

export function missingStart(turn:ExternalTurn) {
  const last=turn.process.at(-1)
  return last?.kind==='notification' && last.text===missingHistory
}
