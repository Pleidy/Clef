import { expect, it } from 'vitest'
import { Decision } from '@clef/contracts'
import { claude, codex, createAcpParser } from '@clef/providers'
import { providerRequest } from './provider.ts'
import { decisionItem } from './wire.ts'

it('carries native approval step IDs into the projected decision without using request IDs for old data', () => {
  const turn = {sessionId:'s',turnId:'t',attemptId:'a'}
  const codexParser = codex.createParser(turn)
  const input = {command:'pwd'}
  const events = [
    ...codexParser({method:'item/commandExecution/requestApproval',id:1,params:{...input,itemId:'cmd'}}),
    ...claude.createParser(turn)({type:'control_request',request_id:'2',request:{subtype:'can_use_tool',tool_name:'Bash',input,tool_use_id:'bash'}}),
    ...createAcpParser(turn)({method:'session/request_permission',id:3,params:{sessionId:'s',toolCall:{toolCallId:'acp',title:'shell',rawInput:input}}}),
    ...codexParser({method:'item/commandExecution/requestApproval',id:4,params:input})
  ]
  expect(events.map(event => {
    if(event.type!=='decision.requested') throw Error(event.type)
    const request = providerRequest(event,'test','t')
    return Decision.parse(decisionItem({turnId:'t',request,requestedAt:1,status:'pending'})).stepId
  })).toEqual(['cmd','bash','acp',undefined])
})
