import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Command, Decision as WireDecision, DecisionResult, Hello } from '@clef/contracts'
import { type Action, type Actor, type Decision, type Resolution, type State } from '@clef/orchestrator'

export function actor(client: Hello['client'], phoneId?: string): Actor {
  return { name: phoneId ?? client, source: phoneId || client === 'mobile' ? 'phone' : client === 'mcp' ? 'main' : 'mac' }
}

export function decisionAction(body: Command['body'], by: Actor): Action | undefined {
  if (body.kind === 'answer') {
    const { answer } = body
    return { type: 'decide', key: body.decision, by,
      response: answer.kind === 'reply' ? { kind: 'answer', text: answer.text } : answer }
  }
  if (body.kind === 'merge' || body.kind === 'discard') {
    return { type: 'decide', key: body.decision, by, response: { kind: body.kind, preview: body.preview } }
  }
}

export function resultOf({ by, at, response }: Resolution): DecisionResult {
  const choice = response.kind === 'answer' ? { kind: 'reply' as const, text: response.text }
    : response.kind === 'approve' ? { ...response, scope: response.scope ?? 'once' } : response
  const handledBy = by.source === 'phone' ? 'phone' : by.name === 'mcp' || by.name === 'cli' ? by.name : 'desktop'
  return { actorId: by.name, handledBy, decidedAt: at, choice }
}

export function isPending(state: State, decision: Decision) {
  if (decision.status !== 'pending' || (state.turns[decision.turnId] as import('../session-features/state.ts').TurnData)?.hidden) return false
  if (decision.request.kind !== 'worktree') return true
  const attempt = state.attempts[decision.request.attemptId]
  const session = state.sessions[attempt.sessionId]
  const { worktree } = state.tasks[attempt.taskId]
  return session.attemptId === attempt.attemptId && session.status === 'open' &&
    attempt.currentTurnId === decision.turnId && !!worktree && existsSync(join(worktree.path, '.git'))
}

export function decisionItem(decision: Decision): WireDecision {
  const { request, turnId, requestedAt, deliveredAt, resolution, status, reason } = decision
  const { requestId, attemptId, revision, expiresAt } = request
  const result = resolution && resultOf(resolution)
  return {
    requestId, attemptId, revision, turnId, requestedAt, expiresAt, ...(request.stepId && { stepId: request.stepId }),
    prompt: request.detail!, risk: request.kind === 'worktree' || request.kind === 'approval' ? 'high' : 'normal', impact: request.prompt,
    state: status === 'pending' ? { status } : status === 'void' ? { status, reason: reason!, result }
      : status === 'delivered' ? { status, result: result!, deliveredAt: deliveredAt! } : { status, result: result! },
  }
}

export function decisionSession(state: State, action: Action) {
  if ('sessionId' in action) return action.sessionId
  if ('key' in action) return state.attempts[action.key.attemptId]?.sessionId ?? ''
  return ''
}
