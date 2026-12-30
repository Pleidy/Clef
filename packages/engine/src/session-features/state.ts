import { displayedVerification } from './checks.ts'
import type { Verification } from '@clef/product'
import { randomUUID } from 'node:crypto'
import type { Execution, FeatureProgress } from '@clef/contracts'
import { decisionId, project, transition, type Change, type Event, type State, type Transition, type Turn } from '@clef/orchestrator'
import type { Commit } from '@clef/store'
import type { NativeSession, ProviderAction } from '../commands/provider.ts'

export type Message = { messageId: string; prompt: string; execution?: Execution }
export type SessionData = NativeSession & {
  messages?: Message[]
  contextStart?: string
  commands?: string[]
  nativeHistory?: true | { nativeId: string; path: string }
  forkAt?: string
  forkNative?: true
  forkedFrom?: { sessionId: string; turnId: string }
  projectId?: string
}
// Apply a queued choice only when its turn actually owns the session. Provider
// thread ids, history cursors and slash commands belong to a single route.
export function forTurn(session: SessionData, { execution, messageId }: Message): SessionData {
  if (!execution) return session
  if (execution.routeId === session.execution?.routeId) return { ...session, execution }
  const next = { ...session, execution, contextStart: messageId, quotaPause: undefined }
  delete next.providerSessionId
  delete next.commands
  delete next.nativeHistory
  delete next.forkAt
  delete next.forkNative
  return next
}

export function providerHistory(state: State, session: SessionData) {
  const turns = history(state, session.sessionId)
  if (!session.contextStart) return turns
  const index = turns.findIndex(turn => turn.turnId === session.contextStart)
  return index < 0 ? [] : turns.slice(index)
}

export type Published = Pick<FeatureProgress, 'pushed' | 'prUrl'> & {
  hash: string; branch: string; push: boolean; pr: boolean
}
export type TurnData = Turn & {
  verification?: Verification
  shadow?: string
  baseOversized?: string[]
  nativeId?: string
  hidden?: boolean
  restored?: boolean
  published?: Published
  steers?: Message[]
}

export function turnVerification(turn: TurnData): Verification | undefined {
  if (turn.outcome?.checks === 'not-run' && turn.changes?.files.length && !turn.verification?.reason) {
    return { checks: 'not-run', reason: 'untracked', evidence: turn.verification?.evidence ?? [] }
  }
  return displayedVerification(turn.verification)
}

export const sessionChange = (session: SessionData): Change => ({ type: 'sessionChanged', session })
export const turnChange = (turn: TurnData): Change => ({ type: 'turnChanged', turn })

export function context(state: State, id: string) {
  const session: SessionData = state.sessions[id]
  const attempt = state.attempts[session.attemptId]
  const turn: TurnData = state.turns[attempt.currentTurnId]
  return { session, attempt, turn, task: state.tasks[attempt.taskId] }
}

export const history = (state: State, id: string): TurnData[] =>
  Object.values(state.turns).filter((t: TurnData) => t.sessionId === id && !t.hidden)

// A workspace move changes an existing task. Keep its original run position,
// just as a queued message edit keeps its original scheduling position.
export function replay(state: State, event: Event): State {
  if (event.type === 'taskAdded' && state.tasks[event.task.taskId]) {
    return { ...state, tasks: { ...state.tasks, [event.task.taskId]: event.task } }
  }
  if (event.type === 'turnChanged' && event.turn.status === 'queued' && state.turns[event.turn.turnId]?.status === 'queued') {
    return { ...state, turns: { ...state.turns, [event.turn.turnId]: event.turn } }
  }
  return project(state, event)
}

export function projectionKey(event: Event) {
  switch (event.type) {
    case 'taskAdded': return 'task/' + event.task.taskId
    case 'sessionChanged': return 'session/' + event.session.sessionId
    case 'attemptChanged': return 'attempt/' + event.attempt.attemptId
    case 'turnChanged': return 'turn/' + event.turn.turnId
    case 'effectChanged': return 'effect/' + event.effect.effectId
    case 'decisionChanged': return 'decision/' + decisionId(event.decision.request)
    case 'delivered': return 'delivery/' + event.delivery.deliveryId
    case 'operationRecorded': return 'operation/' + event.operationId
  }
}

export function voidReviews(state: State, turns: string[], reason: string): Change[] {
  const changes: Change[] = []
  const applying = new Set(Object.values(state.effects).filter(e => e.intent.kind === 'respond' &&
    'preview' in e.intent.response && (e.status === 'sent' || e.status === 'pending-reconciliation')).map(e => e.turnId))
  for (const decision of Object.values(state.decisions)) {
    if (turns.includes(decision.turnId) && !applying.has(decision.turnId) && decision.request.kind === 'worktree' &&
        (decision.status === 'pending' || decision.status === 'decided')) {
      changes.push({ type: 'decisionChanged', decision: { ...decision, status: 'void', reason } })
    }
  }
  for (const effect of Object.values(state.effects)) {
    if (turns.includes(effect.turnId) && effect.status === 'unclaimed' &&
        effect.intent.kind === 'respond' && 'preview' in effect.intent.response) {
      changes.push({ type: 'effectChanged', effect: { ...effect, status: 'void', reason } })
    }
  }
  return changes
}

export function journal(state: State, operationId: string, at: number, sessionId: string, changes: Change[]) {
  const events: Event[] = changes.map(change => ({ ...change, operationId, at }))
  const next: Transition = { state: events.reduce(replay, state), events,
    effects: events.flatMap(e => e.type === 'effectChanged' && e.effect.status === 'unclaimed' ? [e.effect] : []),
    receipt: { operationId, at, status: 'accepted' } }
  const session = next.state.sessions[sessionId]
  const runId = session ? context(next.state, sessionId).task.runId : ''
  const commit: Commit = {
    operationId, target: sessionId, content: changes,
    events: events.map(event => ({ sessionId, runId, parentId: session?.parentSessionId ?? null,
      type: event.type, payload: event })),
    projections: events.map(event => ({ key: projectionKey(event), state: event })),
    voidEffectIds: events.flatMap(e => e.type === 'effectChanged' && e.effect.status === 'void' ? [e.effect.effectId] : []),
    outbox: next.effects.map(effect => ({ id: effect.effectId, payload: effect })),
  }
  return { next, commit }
}

export type NativeEvidence = { verification?: Verification; nativeId?: string; commands?: string[]; shadow?: string; baseOversized?: string[] }

// Fold the first queued message into the same commit that releases the previous turn.
// Never release a queue for a stopped session, an approval or an interrupted turn.
export function afterProvider(next: Transition, action: ProviderAction & NativeEvidence, at: number) {
  if (next.receipt.status !== 'accepted') return
  const { events } = next
  let { state } = next
  if (action.type === 'confirmed' && action.providerSessionId) {
    for (const e of events) {
      if (e.type === 'sessionChanged') {
        const session: SessionData = e.session
        session.commands = action.commands
        delete session.forkAt
        delete session.forkNative
      }
      if (e.type === 'turnChanged' && e.turn.turnId === state.effects[action.effectId].turnId && action.shadow) {
        const turn: TurnData = e.turn
        turn.shadow = action.shadow
        if (action.baseOversized?.length) turn.baseOversized = action.baseOversized
      }
    }
  }
  if (action.type === 'finish' && action.commands) {
    const session: SessionData = state.sessions[state.attempts[action.attemptId].sessionId]
    if (JSON.stringify(session.commands) !== JSON.stringify(action.commands)) {
      const event = { ...sessionChange({ ...session, commands: action.commands }), at, operationId: next.receipt.operationId }
      events.push(event)
      state = next.state = project(state, event)
    }
  }
  if (action.type === 'finish' && (action.nativeId || action.verification)) {
    for (const e of events) {
      if (e.type !== 'turnChanged' || e.turn.turnId !== action.turnId) continue
      const turn: TurnData = e.turn
      if (action.nativeId) turn.nativeId = action.nativeId
      if (action.verification) turn.verification = action.verification
    }
  }
  if (action.type === 'filesWritten') return
  const completed = events.find(e => e.type === 'turnChanged' && e.turn.status === 'ended' &&
    e.turn.checkpoint !== 'pending')
  if (completed?.type !== 'turnChanged') return
  advanceQueue(next, completed.turn, at)
}

export function advanceQueue(next: Transition, turn: Turn, at: number) {
  const { state, events } = next
  const { sessionId, attemptId, turnId } = turn
  const { session, attempt } = context(state, sessionId)
  if (session.quotaPause || turn.status !== 'ended' || turn.checkpoint === 'pending') return
  if (session.status !== 'open' || attempt.currentTurnId !== turnId || !session.messages?.length) return
  const [message, ...messages] = session.messages
  const edit: Event = { type: 'sessionChanged', session: { ...forTurn(session, message), messages } as SessionData,
    at, operationId: next.receipt.operationId }
  const more = transition(project(state, edit), { type: 'nextTurn', operationId: randomUUID(), attemptId,
    previousTurnId: turnId, turnId: message.messageId, input: message.prompt }, at)
  next.state = more.state
  events.push(edit, ...more.events)
  next.effects.push(...more.effects)
}
