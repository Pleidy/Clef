import { agentWait } from '@clef/product/process'
import type { MetricPhase, MetricSource } from './types'
import { eventTime } from './source-records'
import { createHash } from 'node:crypto'

// Keep only state transitions and a one-way turn key. Never persist message/tool bodies.
export type Activity={phase:MetricPhase|'done'|'silent'; at:number; start?:number; result?:'completed'|'failed'|'stopped'; source:MetricSource; turn?:string}
export const activitySource=(s:MetricSource)=>s==='codex'||s==='claude'||s==='desktop'||s==='agy'
export const activityLife=6*3600000
export function expires(a:Activity){
  // Explicit Codex turns survive long tools. Bound abandoned or inferred sessions after a crash.
  return a.at+(a.source==='codex'||a.phase==='waiting'?activityLife:a.phase==='tool'?3600000:600000)
}
function silent(call:any){
  const tool=call.function ?? call.invocation ?? call
  const args=tool.arguments ?? tool.input ?? tool.args ?? tool.action ?? tool
  const command=typeof args==='string'?args:args.cmd ?? args.command ?? args.CommandLine
  return agentWait(tool.name ?? tool.tool ?? 'shell',Array.isArray(command)?command.join(' '):command)
}
const asks=(name:unknown)=>typeof name==='string'&&/(^|[./])(request_user_input|AskUserQuestion|ExitPlanMode|ask_user|request_approval)$/i.test(name)
const end=new Set(['task_complete','task_completed','turn_complete','turn_completed','turn_aborted','task_aborted',
  'turn_cancelled','turn_canceled','turn_failed','task_failed','task_cancelled','task_canceled','turn_interrupted'])
const begin=new Set(['task_started','turn_started'])
const waiting=new Set(['request_user_input','request_permissions','approval_request','exec_approval_request',
  'apply_patch_approval_request','user_input_requested','permission_request','request_user_input_begin'])
const tool=new Set(['function_call','custom_tool_call','local_shell_call','exec_command_begin','mcp_tool_call_begin',
  'patch_apply_begin','web_search_begin','image_generation_begin'])
const resume=new Set(['function_call_output','custom_tool_call_output','exec_command_end','mcp_tool_call_end',
  'patch_apply_end','web_search_end','image_generation_end','user_input_response','approval_response','request_user_input_end'])
export function transition(previous:Activity|undefined,r:any,source:MetricSource):Activity|undefined{
  const at=eventTime(r.timestamp??r.created_at??r.createdAt)
  if(!at||at>Date.now()+60000||at<(previous?.at??0))return previous
  const next=(phase:Activity['phase'],turn=previous?.turn):Activity=>({
    phase,at,source,turn,start:previous?.phase==='done'?at:previous?.start,
  })
  const finish=(result:Activity['result'],turn?:string):Activity=>({...next('done',turn),result})
  if(source==='codex'){
    const p=r.payload
    if(!p||!['event_msg','response_item'].includes(r.type))return previous
    const kind=p.type
    const turn=typeof p.turn_id==='string'?createHash('sha256').update(p.turn_id).digest('hex').slice(0,24):undefined
    if(begin.has(kind))return {phase:'generating',at,start:at,source,turn}
    if(turn&&previous?.turn&&turn!==previous.turn)return previous
    if(end.has(kind))return finish(kind.endsWith('failed')?'failed':/complete/.test(kind)?'completed':'stopped',turn)
    // Delayed results/usage must not reopen a closed turn.
    if(previous?.phase==='done')return previous
    if(waiting.has(kind))return next('waiting')
    if(tool.has(kind))return next(silent(p)?'silent':asks(p.name)?'waiting':'tool')
    if(resume.has(kind))return next('generating')
    if(previous&&(kind==='token_count'||kind==='agent_message'||kind==='reasoning'))return next(previous.phase)
  }else if(source==='claude'||source==='desktop'){
    if(r.type==='system'&&['turn_duration','turn_complete','interrupted','turn_aborted'].includes(r.subtype))return finish(/interrupted|aborted/.test(r.subtype)?'stopped':'completed')
    if(r.type==='permission_request')return next('waiting')
    if(r.type==='call-started')return next(silent(r)?'silent':asks(r.name)?'waiting':'tool')
    if(r.type==='user'&&!r.isMeta)return {...next('generating'),start:r.message?.content?.[0]?.type==='tool_result'?previous?.start:at}
    if(r.type==='assistant'){
      const msg=r.message
      if(['end_turn','stop_sequence','max_tokens','refusal'].includes(msg?.stop_reason)||r.isApiErrorMessage)return finish(r.isApiErrorMessage?'failed':'completed')
      const calls=Array.isArray(msg?.content)?msg.content.filter((x:any)=>x?.type==='tool_use'):[]
      if(calls.length&&calls.every(silent))return next('silent')
      if(calls.some((x:any)=>asks(x.name)))return next('waiting')
      if(calls.length||msg?.stop_reason==='tool_use')return next('tool')
      if(msg&&'stop_reason' in msg)return next('generating')
    }
  }else if(source==='agy'){
    if(r.type==='USER_INPUT')return {...next('generating'),start:at}
    if(r.type==='ERROR_MESSAGE'||['CANCELLED','CANCELED','ABORTED'].includes(r.status))return finish(r.type==='ERROR_MESSAGE'?'failed':'stopped')
    if(['WAITING_FOR_USER','PENDING_APPROVAL','AWAITING_USER_INPUT'].includes(r.status))return next('waiting')
    if(r.type==='PLANNER_RESPONSE'){
      if(r.status==='ERROR')return finish('failed')
      if(Array.isArray(r.tool_calls)&&r.tool_calls.length)return next(r.tool_calls.every(silent)?'silent':r.tool_calls.some((c:any)=>asks(c?.name??c?.function?.name))?'waiting':'tool')
      if(r.status==='DONE'&&r.content)return finish('completed')
      if(r.status==='RUNNING')return next('generating')
    }
    if(r.type==='GENERIC'&&previous&&previous.phase!=='done'){
      if(r.status==='RUNNING')return previous.phase==='silent'?previous:next('tool')
      if(r.status==='DONE'||r.status==='ERROR')return next('generating')
    }
  }
  return previous
}
