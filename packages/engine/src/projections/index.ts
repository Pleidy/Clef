import { displayedChecks } from '../session-features/checks.ts'
import { continuation, parentOf, nativeParents } from '../delete.ts'
import { readLabel, systemClock, type Clock } from '@clef/wire'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { NativeAgent, OrchestrationRun, SessionSummary, SessionTurn, Subscription, WireFrame } from '@clef/contracts'
import { blockKey, decisionId, type Event, type State, type Turn } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { decisionItem, isPending } from '../decisions/wire.ts'
import { ProviderOutput, type StoredItem } from './provider.ts'
import { ProjectionStream } from './stream.ts'

function phase(turn: Turn): SessionSummary['state'] {
  if (turn.outcome) return turn.outcome.work === 'succeeded' ? 'completed' : turn.outcome.work
  switch (turn.status) {
    case 'interrupted': case 'ended': return 'unknown'
    case 'archived': return 'stopped'
    default: return turn.status
  }
}

export function displayTopic(input: string) {
  const line = input.split('\n').map(v => v.trim()).find(v => v &&
    !/^(?:附件 · |用户已在 Clef 中指定|Clef handles this delegation|\/|~\/|@\/|[A-Za-z]:\\|https?:|data:|[#>{[]|\x60{3}|(?:debug|info|error|warn)\b|[a-z\d+/=]{80,}|call_|[0-9a-f]{8}-)/i.test(v))
  return line && Array.from(line.replace(/\s+/g,' ')).slice(0,48).join('')
}

const MAX_CACHED_SESSIONS = 16
const silenceMs = 5 * 60_000

export function recentAgentLog(logs: Iterable<string | undefined>, now: number, home = process.env.HOME ?? homedir()) {
  const root = join(home, '.gemini') + sep
  for (const uri of logs) {
    if (!uri) continue
    try {
      const path = resolve(uri.startsWith('file:') ? fileURLToPath(uri) : uri)
      if (!path.startsWith(root)) continue
      const file = realpathSync(path)
      if (!file.startsWith(root)) continue
      const info = statSync(file)
      if (info.isFile() && now - info.mtimeMs < silenceMs) return true
    } catch { /* An inaccessible log is not evidence of activity. */ }
  }
  return false
}

export function projections(store: Store, directory: string, read: () => State, clock: Clock = systemClock, aliases = new Map<string,string>()) {
  let overview = new ProjectionStream()
  const overviewWatchers = new Set<()=>void>()
  const sessions = new Map<string, ProjectionStream>()
  const pending = new Map<string, Set<string>>()
  const agents = new Map<string, ProjectionStream>()
  const latest = new Map<string, string>()
  const topics = new Map<string, string>()
  // Only running turns have a timer. A null entry means the warning is visible.
  const silence = new Map<string, (() => void) | null>()
  function resetSilence(turnId: string) {
    const cancel = silence.get(turnId)
    cancel?.()
    silence.set(turnId, clock.schedule(silenceMs, () => {
      const logs = output.agentLogs.get(turnId)
      if (logs && !output.activeStep(turnId) && recentAgentLog(logs.values(), clock.now())) return resetSilence(turnId)
      silence.set(turnId, null)
      const state = read()
      summarize(state, state.turns[turnId], undefined)
    }))
    if (cancel === null) {
      const state = read()
      summarize(state, state.turns[turnId], clock.now())
    }
  }
  function remember(turn: Turn) {
    if (topics.has(turn.sessionId)) return
    const topic = displayTopic(turn.input)
    if (topic) topics.set(turn.sessionId, topic)
  }
  const firstRun = new Map<string, string>()
  const tasks = new Map<string, boolean>()
  let parentSource:State['sessions'] | undefined
  let parents = new Map<string,string>()

  function agentStream(turn: string) {
    if (!agents.has(turn)) agents.set(turn, new ProjectionStream())
    return agents.get(turn)!
  }

  function publishAgent(value: NativeAgent, turn = read().turns[value.turnId]) {
    if (value.state === 'running' && turn?.endedAt !== undefined) {
      value = { ...value, state: value.agentId.startsWith('agy:') ? 'stopped' : turn.outcome ? turn.outcome.work === 'succeeded' ? 'completed' : 'failed' : 'stopped' }
    }
    if (value.agentId.startsWith('call_') && value.title === value.agentId) return
    const stream = agentStream(value.turnId)
    stream.publish(value.agentId, { kind: 'nativeAgent', value })
  }

  function publish(stream: ProjectionStream, item: StoredItem) {
    const key = item.kind === 'block' ? blockKey(item.value) : item.value.artifactId
    stream.publish(item.kind + '/' + key, item)
  }

  const output = new ProviderOutput(directory, store, id => sessions.get(id), async (sessionId, item) => {
    const state = read()
    const { attemptId } = state.turns[item.value.turnId!]
    const { runId } = state.tasks[state.attempts[attemptId].taskId]
    await store.commit({
      ephemeral: true, operationId: 'projection/' + randomUUID(), target: sessionId, content: item,
      events: [{ runId, parentId: state.sessions[sessionId].parentSessionId ?? null,
        sessionId, type: 'desktopOutput', payload: item }],
    })
    const stream = sessions.get(sessionId)
    if (stream) publish(stream, item)
  }, (turnId, step) => {
    const state = read()
    const turn = state.turns[turnId]
    summarize(state, turn, Date.now(), { step })
  }, async (turnId, { id: agentId, title, status }) => {
    const prior = agents.get(turnId)?.current.get(agentId)?.item
    const value: NativeAgent = { turnId, agentId, title: title || (prior?.kind === 'nativeAgent' ? prior.value.title : agentId),
      state: status === 'started' ? 'running' : status }
    await store.commit({ ephemeral: true, operationId: 'agent/' + randomUUID(), target: turnId, events: [], content: value,
      projections: [{ key: 'nativeAgent/' + JSON.stringify([turnId, agentId]), state: value }] })
    publishAgent(value)
    if (!prior) {
      const state = read()
      summarize(state, state.turns[turnId], Date.now())
    }
  })

  // Resolving a request can void its decision without changing the checkpoint's merge field.
  function mergeState(turn: Turn) {
    if (turn.merge !== 'ready') return turn.merge
    for (const key of pending.get(turn.attemptId) ?? []) {
      const decision = read().decisions[key]
      if (decision.turnId === turn.turnId && decision.request.kind === 'worktree') return 'ready'
    }
    return 'unavailable'
  }

  const created = new Map<string, number>()
  function summarize(state: State, turn: Turn, updatedAt: number | undefined, tool?: { step?: string }) {
    const { sessionId, attemptId, turnId, startedAt, endedAt, workspaceId, checkpoint } = turn
    if (startedAt) created.set(sessionId,Math.min(startedAt,created.get(sessionId) ?? Infinity))
    const { name, parentSessionId, execution, access } = state.sessions[sessionId]
    const attempt = state.attempts[attemptId]
    if (!execution || attempt.archived || attempt.currentTurnId !== turnId) return
    const { worktree, taskId, dependsOn, runId: run, runTitle, currentAttemptId } = state.tasks[attempt.taskId]
    const label = readLabel(name)
    remember(turn)
    const automatic = !label.named && (!label.title || label.title === execution.routeId)
    const project = workspaceId.includes('/scratch/') ? '临时会话' : workspaceId.split('/').at(-1)
    const date = () => new Date(turn.startedAt ?? updatedAt ?? 0).toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' })
    const title = automatic ? (topics.get(sessionId) || project + ' · ' + date()) + ' · ' + execution.routeId : label.title!
    if (label.master_session_id && parentSource!==state.sessions) {
      parents = nativeParents(state)
      parentSource = state.sessions
    }
    const masterSessionId = continuation(run) ? undefined : parentOf(state.sessions[sessionId],run,parents,aliases) || undefined
    const current = state.sessions[sessionId].attemptId === attemptId
    const key = JSON.stringify([run, sessionId])
    if (!firstRun.has(sessionId)) firstRun.set(sessionId, run)
    if (current && latest.get(sessionId) !== key) {
      const oldKey = latest.get(sessionId)
      const old = oldKey ? overview.current.get(oldKey)?.item : undefined
      if (oldKey && old?.kind === 'sessionSummary') {
        const { merge } = old.value
        overview.publish(oldKey, { kind: 'sessionSummary', value: { ...old.value, reused: true,
          pending: 0, pendingKeys: undefined, merge: merge === 'ready' ? 'unavailable' : merge } })
      }
      latest.set(sessionId, key)
    }
    const prior = overview.current.get(key)?.item
    const last = prior?.kind === 'sessionSummary' && prior.value.turnId === turnId ? prior.value : undefined
    // A rename, idle warning or a later merge decision must not reorder a chat.
    // Checkpoint completion is still part of the original task.
    if (last?.providerEndedAt !== undefined && endedAt === last.providerEndedAt && checkpoint === last.checkpoint)
      updatedAt = last.updatedAt
    updatedAt ??= last?.updatedAt ?? endedAt ?? startedAt
    const active = output.activeStep(turnId)
    const activity = active ? active.command ? 'commandExecution' : active.tool ?? active.type : output.agentLogs.has(turnId) ? 'waitingForAgents'
      : tool ? tool.step : last?.activity
    const watching = turn.status === 'running' && activity !== 'waitingForAgents' &&
      !Object.values(state.sessions).some(s => s.parentSessionId === sessionId &&
        state.turns[state.attempts[s.attemptId].currentTurnId].endedAt == null)
    const repeatedCommand = watching ? output.repeatedCommand(turnId) : undefined
    const holder = turn.status === 'queued' && turn.workspaceOwnerTurnId && state.turns[turn.workspaceOwnerTurnId]
    const owner = holder && sessionSummary(holder.sessionId)
    const failure = turn.interruptionReason || (turn.outcome?.work === 'failed' ? turn.outcome.summary : undefined)
    const value: SessionSummary = {
      createdAt:created.get(sessionId), stoppedBy: turn.stoppedBy, quotaPause: state.sessions[sessionId].quotaPause,
      permissionMode: access === 'read-only' ? 'read-only' : execution.permissionMode,
      masterSessionId, taskId, dependsOn: dependsOn.filter(dep => !turn.skippedDependencies?.includes(dep)), reused: current ? undefined : true, agentCount: agents.get(turnId)?.current.size,
      run, session: sessionId, attempt: attemptId, turnId, title,
      repeatedCommand, stalled: watching && (repeatedCommand || !active?.command && silence.get(turnId) === null) ? true : undefined,
      workspaceOwner: owner ? { session: owner.session, run: owner.run, title: owner.title, provider: owner.provider,
        state: owner.state, stalled: owner.stalled, startedAt: owner.startedAt } : undefined,
      provider: execution.routeId, model: execution.model || undefined, effort: execution.effort || undefined, parentSessionId,
      origin: masterSessionId ? 'delegated' : 'main', projectId: workspaceId,
      projectRoot: worktree?.project, branch: worktree?.branch, checks: displayedChecks(turn), updatedAt,
      activity: turn.status === 'running' ? activity || label.workflow_stage : undefined,
      failure: failure?.slice(0, 240) || undefined,
      state: phase(turn), startedAt, providerEndedAt: endedAt, checkpoint, merge: mergeState(turn),
      pending: pending.get(attemptId)?.size ?? 0,
      pendingKeys: pending.get(attemptId)?.size ? [...pending.get(attemptId)!] : undefined,
    }
    if (masterSessionId && currentAttemptId === attemptId) {
      const group = JSON.stringify(['run', masterSessionId, run])
      const item = overview.current.get(group)?.item
      const priorRun = item?.kind === 'orchestrationRun' ? item.value : undefined
      const done = value.state === 'completed'
      const previous = tasks.get(taskId)
      if (previous !== done) {
        tasks.set(taskId, done)
        const summary: OrchestrationRun = {
          masterSessionId, masterTitle: priorRun?.masterTitle ?? label.master_title, run, title: priorRun?.title ?? (runTitle?.trim() || undefined) ?? (firstRun.get(sessionId) === run ? label.run_title : undefined),
          source: priorRun?.source ?? (state.sessions[masterSessionId] ? 'Clef' : label.master_source),
          total: (priorRun?.total ?? 0) + Number(previous === undefined),
          completed: (priorRun?.completed ?? 0) + Number(done) - Number(!!previous),
        }
        overview.publish(group, { kind: 'orchestrationRun', value: summary })
      }
    }
    overview.publish(key, { kind: 'sessionSummary', value })
    if (turn.status !== 'queued' && (!last || last.state !== value.state || last.stalled !== value.stalled || last.title !== title)) {
      for (const id of state.queue) {
        const queued = state.turns[id]
        if (queued.workspaceOwnerTurnId === turnId) summarize(state, queued, sessionSummary(queued.sessionId)?.updatedAt)
      }
    }
  }

  function restore(state: State, nativeAgents: NativeAgent[] = []) {
    for (const turn of Object.values(state.turns)) remember(turn)
    for (const value of nativeAgents) publishAgent(value, state.turns[value.turnId])
    for (const [key, decision] of Object.entries(state.decisions)) {
      if (!isPending(state, decision)) continue
      const { attemptId } = decision.request
      const open = pending.get(attemptId) ?? new Set<string>()
      open.add(key)
      pending.set(attemptId, open)
    }
    for (const attempt of Object.values(state.attempts)) {
      const turn = state.turns[attempt.currentTurnId]
      summarize(state, turn, turn.endedAt ?? turn.startedAt)
    }
  }

  function publishTurn(stream: ProjectionStream, turn: Turn) {
    const { sessionId, turnId, attemptId, outcome, changes, checkpoint } = turn
    const key = 'turn/' + turnId
    const old = stream.current.get(key)?.item
    const steps = old?.kind === 'sessionTurn' ? old.value.progress : []
    const status = phase(turn)
    const value: SessionTurn = {
      sessionId, turnId, attemptId, checkpoint, fileConflicts: turn.fileConflicts, checkpointError: turn.checkpointError, merge: mergeState(turn), changes, startedAt: turn.startedAt, providerEndedAt: turn.endedAt,
      progress: steps.at(-1) === status ? steps : [...steps, status],
      checks: displayedChecks(turn), result: outcome?.summary ?? turn.interruptionReason,
    }
    stream.publish(key, { kind: 'sessionTurn', value })
  }

  function append(event: Event, state: State) {
    if (event.type === 'attemptChanged' && event.attempt.archived) {
      reset(state)
    } else if (event.type === 'sessionChanged') {
      const attempt = state.attempts[event.session.attemptId]
      const turn = attempt && state.turns[attempt.currentTurnId]
      if (turn) summarize(state, turn, undefined)
    } else if (event.type === 'decisionChanged') {
      const { decision } = event
      const turn = state.turns[decision.turnId]
      const key = decisionId(decision.request)
      const open = pending.get(turn.attemptId) ?? new Set<string>()
      if (isPending(state, decision)) open.add(key)
      else open.delete(key)
      pending.set(turn.attemptId, open)
      const stream = sessions.get(turn.sessionId)
      stream?.publish('decision/' + key, { kind: 'decision', value: decisionItem(decision) })
      if (stream && decision.request.kind === 'worktree') publishTurn(stream, turn)
      summarize(state, turn, event.at)
    } else if (event.type === 'turnChanged') {
      const { turnId, status } = event.turn
      if (status === 'running') {
        if (!silence.has(turnId)) resetSilence(turnId)
      } else {
        silence.get(turnId)?.()
        silence.delete(turnId)
      }
      if (event.turn.endedAt !== undefined) {
        for (const { item } of agents.get(event.turn.turnId)?.current.values() ?? []) {
          if (item.kind === 'nativeAgent' && item.value.state === 'running') publishAgent(item.value, event.turn)
        }
      }
      const stream = sessions.get(event.turn.sessionId)
      if (stream) publishTurn(stream, event.turn)
      summarize(state, event.turn, event.at)
    }
  }

  function evictSessions() {
    if (sessions.size <= MAX_CACHED_SESSIONS) return
    const state = read()
    for (const [id, stream] of sessions) {
      if (stream.active) continue
      const session = state.sessions[id]
      if (session && state.turns[state.attempts[session.attemptId].currentTurnId].endedAt == null) continue
      if (!output.partial(id)[Symbol.iterator]().next().done) continue
      sessions.delete(id)
      if (sessions.size <= MAX_CACHED_SESSIONS) break
    }
  }

  function touch(id: string, stream: ProjectionStream) {
    sessions.delete(id)
    sessions.set(id, stream)
    evictSessions()
  }

  async function watch(request: Subscription, send: (frame: WireFrame) => void) {
    const stream = request.cursor.stream
    if (stream === 'overview') {
      let channel = overview.watch(request,send)
      const restart = () => {
        channel.close()
        channel = overview.watch(request,send)
      }
      overviewWatchers.add(restart)
      return {
        live: (frame:Parameters<typeof channel.live>[0])=>channel.live(frame),
        next: (page:import('@clef/contracts').SnapshotNext)=>channel.next(page),
        close: ()=>{ overviewWatchers.delete(restart); channel.close() },
      }
    }
    if (stream.startsWith('agents/')) {
      const turn = stream.slice('agents/'.length)
      return agentStream(turn).watch(request, send)
    }
    const id = stream.slice('session/'.length)
    let detail = sessions.get(id)
    if (!detail) {
      const state = read()
      // The restored state already holds the final revision of each turn.
      detail = new ProjectionStream()
      for (const turn of Object.values(state.turns)) {
        if (turn.sessionId === id) publishTurn(detail, turn)
      }
      for (const [key, decision] of Object.entries(state.decisions)) {
        if (state.turns[decision.turnId].sessionId !== id) continue
        detail.publish('decision/' + key, { kind: 'decision', value: decisionItem(decision) })
      }
      for (const row of await store.events({ sessionId: id, type: 'desktopOutput' })) publish(detail, row.payload as StoredItem)
      detail = sessions.get(id) ?? detail
    }
    const channel = detail
    const subscription = channel.watch(request, send)
    touch(id, channel)
    for (const block of output.partial(id)) subscription.live({ type: 'block', block })
    return {
      ...subscription,
      close() {
        subscription.close()
        if (sessions.get(id) === channel) touch(id, channel)
      },
    }
  }

  function owns(sessionId: string, commandId: string) {
    return sessions.get(sessionId)?.current.has('artifact/' + commandId)
  }
  function sessionSummary(session: string) {
    const key = latest.get(session)
    const item = key && overview.current.get(key)?.item
    return item && item.kind === 'sessionSummary' ? item.value : undefined
  }
  function reset(state:State, p?:import('@clef/store').Purge) {
    overview = new ProjectionStream()
    parentSource = undefined
    parents.clear()
    for (const map of [pending,latest,topics,firstRun,tasks,created]) map.clear()
    if (p) {
      for (const id of p.sessions) sessions.delete(id)
      for (const id of p.turns) {
        agents.delete(id)
        silence.get(id)?.()
        silence.delete(id)
      }
      output.forget(p.sessions,p.turns)
    }
    restore(state)
    for (const restart of overviewWatchers) restart()
  }
  return { reset, output, append, restore, watch, owns, sessionSummary,
    agyAgents(turnId: string) {
      return [...agents.get(turnId)?.current.values() ?? []].flatMap(({ item }) =>
        item.kind === 'nativeAgent' && item.value.agentId.startsWith('agy:') ?
          [{ nativeId: item.value.agentId.slice(4), role: item.value.title }] : [])
    },
    received(turnId: string) { if (silence.has(turnId)) resetSilence(turnId) },
    close() { for (const cancel of silence.values()) cancel?.() },
  }
}
