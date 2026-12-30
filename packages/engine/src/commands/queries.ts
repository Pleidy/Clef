import { displayedChecks, displayedVerification } from '../session-features/checks.ts'
import type { SessionData, TurnData } from '../session-features/state.ts'
import { buildNumber } from '@clef/product'
import { relative, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  SNAPSHOT_PAGE_SIZE, type AgentPage, type AgentQuery, type AgentViewEvent, type Cursor, type Subscription,
} from '@clef/contracts'
import { checkout, decisionId, project, type Delivery, type Event, type State, type Transition, type Turn } from '@clef/orchestrator'
import { localHost, readLabel } from '@clef/wire'
import type { Store } from '@clef/store'
import { isPending } from '../decisions/wire.ts'
import type { CommandServices } from './workspace.ts'
type Item = (ref: string) => string | undefined | Promise<string>

type Inbox = NonNullable<Subscription['inbox']>
type Query = AgentQuery['query']
type Page = Omit<AgentPage, 'type' | 'requestId'>
export type BatchTurn = Turn & { batchId?: string; maxParallel?: number }
export const batchTurns = (state: State, id: string) => Object.values(state.turns).filter((t: BatchTurn) => t.batchId === id)
export const busy = (turn: Turn) => turn.endedAt === undefined || turn.checkpoint === 'pending'
const status = (turn: Turn) => turn.outcome?.work ?? turn.status

export function queuedMessages(state: State, session: SessionData) {
  const turn = state.turns[state.attempts[session.attemptId].currentTurnId]
  return session.status === 'open' && turn.status !== 'interrupted' ? session.messages ?? [] : []
}

export function pending(state: State, target: Inbox['target']) {
  function matches(turn: BatchTurn) {
    if (!target) return true
    if ('turnId' in target) return turn.turnId === target.turnId
    if ('batchId' in target) return turn.batchId === target.batchId
    if ('sessionIds' in target) return target.sessionIds.includes(turn.sessionId)
    if ('attemptId' in target) return target.attemptId === turn.attemptId
    const { master_session_id } = readLabel(target.runId)
    if (master_session_id) return readLabel(state.sessions[turn.sessionId].name).master_session_id === master_session_id
    return state.tasks[state.attempts[turn.attemptId].taskId].runId === target.runId
  }
  let count = Object.values(state.turns).filter(turn => busy(turn) && matches(turn)).length
  for (const session of Object.values(state.sessions)) {
    const messages = queuedMessages(state, session)
    if (target && 'turnId' in target) count += messages.filter(m => m.messageId === target.turnId).length
    else if (messages.length && matches(state.turns[state.attempts[session.attemptId].currentTurnId])) count += messages.length
  }
  return count
}

export function deliverable(state: State, row: Delivery, target: Inbox['target']) {
  if (row.kind === 'question' && !isPending(state, state.decisions[decisionId(row.request)])) return false
  if (target && 'batchId' in target) return (state.turns[row.turnId] as BatchTurn).batchId === target.batchId
  return true
}

// A provider which died before producing a terminal event must also wake a blocked caller.
export function interrupted(next: Transition) {
  for (const event of next.events) {
    if (event.type !== 'turnChanged' || event.turn.status !== 'interrupted') continue
    const { sessionId, attemptId, turnId, interruptionReason } = event.turn
    const { name, parentSessionId } = next.state.sessions[sessionId]
    const { runId } = next.state.tasks[next.state.attempts[attemptId].taskId]
    const failure: Event = { type: 'delivered', operationId: event.operationId, at: event.at, delivery: {
      deliveryId: event.operationId, sessionId, attemptId, turnId, runId, name, at: event.at,
      recipientSessionId: parentSessionId ?? sessionId, kind: 'completion',
      outcome: { work: 'failed', checks: 'not-run', summary: interruptionReason! },
    } }
    next.events.push(failure)
    next.state = project(next.state, failure)
  }
}

async function fragment(state: State, query: Extract<Query, { kind: 'item' }>, item: Item): Promise<Page> {
  const { ref } = query
  const result = state.deliveries.find(d => d.deliveryId === ref)
  const text = await item(ref)
  if (text === undefined) return { state: 'rejected', summary: 'unknown-ref' }
  const bytes = Buffer.from(text)
  const limit = Math.min(query.limit ?? 512, 512)
  const tail = query.offset === undefined && result?.kind === 'completion' && result.outcome.work === 'failed'
  let offset = query.offset ?? (tail ? Math.max(bytes.length - limit, 0) : 0)
  const continuation = (i: number) => (bytes[i] & 0xc0) === 0x80
  if (tail) while (continuation(offset)) offset++
  let end = Math.min(bytes.length, offset + limit)
  while (end > offset && continuation(end)) end--
  if (continuation(offset) || (offset < bytes.length && end === offset)) {
    end = Math.min(bytes.length, offset + limit)
    return { item: { ref, offset, data: bytes.subarray(offset, end).toString('base64') }, more: end < bytes.length }
  }
  return { item: { ref, offset, text: bytes.subarray(offset, end).toString() }, more: end < bytes.length }
}

export function sessionRows(state: State, query: Extract<Query, { kind: 'sessions' }> = {kind:'sessions'}) {
  const { provider } = query
  const { title: runId, master_session_id } = readLabel(query.runId)
  const sessions = new Map<string, NonNullable<Page['sessions']>[number]>()
  for (const { attemptId, taskId, sessionId, currentTurnId, archived } of Object.values(state.attempts)) {
    if (archived) continue
    const session = state.sessions[sessionId]
    const run = state.tasks[taskId].runId
    if (runId && runId !== run) continue
    if (master_session_id && master_session_id !== readLabel(session.name).master_session_id) continue
    const route = session.execution!.routeId
    if (provider && route !== provider) continue
    const value = status(state.turns[currentTurnId])
    if (query.status && query.status !== value) continue
    sessions.set(sessionId, { session: sessionId, title: session.name, attempt: attemptId, run, provider: route, state: value })
  }
  return [...sessions.values()]
}

function list(state: State, query: Extract<Query, { kind: 'sessions' }>): Page {
  const sessions = sessionRows(state,query)
  const runId = readLabel(query.runId).title
  const offset = query.offset ?? 0
  const end = offset + Math.min(query.limit ?? SNAPSHOT_PAGE_SIZE, SNAPSHOT_PAGE_SIZE)
  return { run: runId, sessions: sessions.slice(offset, end), more: end < sessions.length }
}

const product = new URL(import.meta.url.endsWith('.ts') ? '../../../../package.json' : './package.json', import.meta.url)

async function latest(force: boolean) {
  const response = await fetch('https://api.github.com/repos/Pleidy/clef/releases', { cache: force ? 'no-cache' : 'default' })
  if (!response.ok) throw new Error('release-query-failed')
  const releases = await response.json() as { tag_name: string; draft: boolean }[]
  const tags = releases.flatMap(r => {
    const m = !r.draft && /^clef-r2-v(\d+\.\d+\.\d+)(?:[+-](?:build[.-]?)?(\d+))?$/.exec(r.tag_name)
    return m ? [{version:m[1],build:Number(m[2] ?? 0)}] : []
  })
  const newest = tags.sort((a,b)=>b.version.localeCompare(a.version,'en',{numeric:true}) || b.build-a.build)[0]
  return newest && (newest.version + (newest.build ? '+build.' + newest.build : ''))
}

// Only build the requested stream, advancing from its last committed journal position.
export function views(store: Store, services: CommandServices, epoch = 0) {
  function create(generation: number) {
    return { generation, seq: 0, items: [] as AgentViewEvent[], files: new Set<string>(),
      checkpoints: new Set<string>(), outcomes: new Set<string>() }
  }
  type Index = ReturnType<typeof create>
  const streams = new Map<string, Index>()
  function append(stream: string, index: Index, event: Event, state: State) {
    const { generation, items, files, checkpoints, outcomes } = index
    function push(fields: Omit<AgentViewEvent, 'cursor' | 'revision'>) {
      const cursor = { stream, host: localHost, generation, seq: items.length + 1 }
      items.push({ ...fields, revision: cursor.seq, cursor })
    }
    if (event.type === 'turnChanged') {
      const { turn } = event
      const { turnId } = turn
      push({ id: turnId, kind: 'state', state: status(turn) })
      if (turn.outcome && turn.checkpoint !== 'committed') {
        push({ id: 'check/' + turnId, kind: 'check', state: displayedChecks(state.turns[turnId] ?? turn) ?? turn.outcome.checks })
      }
      if (turn.outcome && !outcomes.has(turnId)) {
        outcomes.add(turnId)
        const failed = turn.outcome.work === 'failed'
        const ref = 'outcome/' + turnId
        push({ id: ref, ref, kind: failed ? 'error' : 'result', state: turn.outcome.work === 'succeeded' ? 'completion' : turn.outcome.work })
      }
      if (turn.checkpoint === 'committed' && turn.changes && !checkpoints.has(turnId)) {
        checkpoints.add(turnId)
        const root = checkout(state.tasks[state.attempts[turn.attemptId].taskId])
        const prefix = 'change/' + turnId + '/'
        if (!turn.changes.files.length) push({ id: prefix + 'empty', kind: 'file' })
        for (const [i, file] of turn.changes.files.entries()) {
          push({ id: prefix + i, kind: 'file', ...(file.possible && { state: 'possible' }),
            path: relative(turn.workspaceId, resolve(root, file.path)) })
        }
      }
    } else if (event.type === 'delivered') {
      const { deliveryId: ref, kind } = event.delivery
      const failed = kind === 'completion' && event.delivery.outcome.work === 'failed'
      push({ id: ref, kind: failed ? 'error' : 'result', ref, state: failed ? 'failed' : kind })
    } else if (event.type === 'attemptChanged') {
      const turnId = event.attempt.currentTurnId
      for (const [index, artifact] of event.attempt.artifacts.entries()) {
        if (artifact.kind !== 'file' || artifact.turnId !== turnId) continue
        const cwd = state.turns[turnId].workspaceId
        const path = relative(cwd, resolve(cwd, artifact.ref))
        const key = JSON.stringify([turnId, path])
        if (!path || files.has(key)) continue
        files.add(key)
        push({ id: 'file/' + turnId + '/' + index, kind: 'file', path })
      }
    }
  }

  async function read(query: Query, state: State, item: Item): Promise<Page> {
    if (query.kind === 'sessions') return list(state, query)
    if (query.kind === 'item') return fragment(state, query, item)
    if (query.kind === 'worktree') {
      const decision = state.decisions[decisionId(query.decision)]
      if (decision?.request.kind !== 'worktree') return { state: 'rejected', summary: 'unknown-request' }
      if (decision.status === 'void' && decision.reason === 'merged-externally') return { state: 'merged' }
      if (decision.status === 'void') return { state: 'rejected', summary: decision.reason }
      return { state: decision.status === 'delivered' ? state.turns[decision.turnId].merge : 'pending' }
    }
    if (query.kind === 'update') {
      const { version: currentVersion } = JSON.parse(readFileSync(product, 'utf8'))
      try {
        const latestVersion = await (services.checkUpdate ?? latest)(query.force ?? true)
        const [base, pre] = currentVersion.split('-')
        const [version, build] = latestVersion?.split(/[+-]build[.-]?/) ?? []
        const [target, next] = version?.split('-') ?? []
        const available = target && (target === base ? Number(build) > buildNumber || pre && (!next || next.localeCompare(pre, 'en', { numeric: true }) > 0)
          : target.localeCompare(base, 'en', { numeric: true }) > 0)
        return { currentVersion, latestVersion, state: !latestVersion ? 'unpublished' : available ? 'available' : 'current' }
      } catch {
        return { currentVersion, state: 'unknown' }
      }
    }
    if (query.batchId) {
      const { batchId, offset = 0 } = query
      const turns = batchTurns(state, batchId)
      if (!turns.length) return { state: 'rejected', summary: 'unknown-batch' }
      const run = state.tasks[state.attempts[turns[0].attemptId].taskId].runId
      const end = offset + SNAPSHOT_PAGE_SIZE
      return { batch: batchId, run, started: turns.slice(offset, end).map(t => t.attemptId), more: end < turns.length }
    }
    const { runId, attemptId, sessionId, cursor: after } = query
    const stream = attemptId ? 'attempt/' + attemptId : sessionId ? 'session/' + sessionId : runId ? 'run/' + runId : after?.stream ?? 'run/'
    const id = stream.slice(stream.indexOf('/') + 1)
    const attemptIds = stream.startsWith('attempt/') ? [id] : Object.values(state.attempts)
      .filter(a => stream.startsWith('session/') ? a.sessionId === id : state.tasks[a.taskId].runId === id)
      .map(a => a.attemptId)
    const ids = new Set(attemptIds)
    const hidden = new Set<string>()
    let revised = false
    for (const turn of Object.values(state.turns) as TurnData[]) {
      if (!ids.has(turn.attemptId)) continue
      if (turn.hidden) hidden.add(turn.turnId)
      if (turn.verification && displayedVerification(turn.verification) !== turn.verification) revised = true
    }
    // A phone can reconnect with a cursor past a corrected historical check.
    const generation = 1 + epoch + hidden.size + Number(revised)
    const cached = streams.get(stream)
    const index = cached?.generation === generation ? cached : create(generation)
    streams.set(stream, index)
    const { items } = index
    const rows = await store.events({ attemptIds, after: index.seq })
    // Completion follows turnChanged in the same commit. Forked turns have no delivery.
    for (const row of rows) {
      const event = row.payload as Event
      if (event.type === 'delivered' && event.delivery.kind === 'completion') index.outcomes.add(event.delivery.turnId)
    }
    for (const row of rows) {
      if (row.seq <= index.seq) continue
      const event = row.payload as Event
      const turn = event.type === 'turnChanged' ? event.turn.turnId : event.type === 'delivered' ? event.delivery.turnId :
        event.type === 'attemptChanged' ? event.attempt.currentTurnId : undefined
      if (!turn || !hidden.has(turn)) append(stream, index, event, state)
      index.seq = row.seq
    }
    const valid = after && after.host === localHost && after.stream === stream && after.generation === generation && after.seq <= items.length
    const start = valid ? after.seq : 0
    const events = items.slice(start, start + SNAPSHOT_PAGE_SIZE)
    const cursor: Cursor = { host: localHost, stream, generation, seq: start + events.length }
    const run = runId && !attemptId && !sessionId ? await store.projection('run/' + runId) : null
    const finished = run?.state as { status: string } | undefined
    return { state: finished?.status, events, cursor, snapshot: !!after && !valid, more: cursor.seq < items.length }
  }
  return {
    reset(value:number) { epoch = value; streams.clear() },
    async query({ query, requestId }: AgentQuery, state: State, item: Item): Promise<AgentPage> {
      return { type: 'agent.page', requestId, ...await read(query, state, item) }
    },
  }
}
