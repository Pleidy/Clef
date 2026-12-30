import { attentionFor, blockingDecision, reminderId, type PhoneSummary } from '@clef/contracts'
import type { Session } from './tasks'

type Request = PhoneSummary['decisions'][number]
type Blocker = {row:Session, key:string, text:string}

// The same open items drive the badge, session list and in-app banners.
// Keep diagnostic history and optional reviews available in the conversation.
export function phoneNeeds(summary:PhoneSummary, noted:readonly string[] = [], readOnly=false) {
  const requests:Request[]=[]
  const blocked:Blocker[]=[]
  const sessions=new Set<string>()
  const result={requests,blocked,sessions}
  if(readOnly)return result
  const byId=new Map(summary.sessions.map(row=>[row.session,row]))
  const seen=new Set(noted)
  const decisions=new Set<string>()
  for(const item of summary.decisions) {
    const {sessionId,decision}=item
    const row=byId.get(sessionId)
    decisions.add(sessionId)
    if(!row || row.closed || row.external || row.state==='archived' ||
        !blockingDecision(decision,row.state) || seen.has(reminderId(decision)))continue
    requests.push(item)
    sessions.add(sessionId)
  }
  const dependencies=new Set(summary.sessions.flatMap(row=>row.state==='queued' && !row.closed ? (row.dependencies ?? []).map(id=>JSON.stringify([row.run,id])) : []))
  for(const row of summary.sessions) {
    if(row.closed || row.external || row.state==='archived' || sessions.has(row.session))continue
    const {key,phase}=attentionFor(row,noted)
    if(!key || (phase!=='waiting' && phase!=='failed'))continue
    const failed=phase==='failed' || row.state==='interrupted' || row.state==='unknown'
    // Failed background work only blocks the parent when another task depends on it.
    if(failed && row.parentSessionId && !row.continuation && !(row.taskId && dependencies.has(JSON.stringify([row.run,row.taskId]))))continue
    if(!failed && (decisions.has(row.session) || row.state!=='waiting'))continue
    const text=phase==='failed'?'任务失败':row.state==='interrupted'?'任务已中断':row.state==='unknown'?'需要核对结果':'等待答复'
    blocked.push({row,key,text})
    sessions.add(row.session)
  }
  return result
}
