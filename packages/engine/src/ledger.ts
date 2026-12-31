import { displayedChecks, restoreChecks } from './session-features/checks.ts'
import { checkLabel, checkReason } from '@clef/product'
import { agyMasters, claudeMasters, nativeRoot } from '@clef/provider-admin'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { AsyncLocalStorage } from 'node:async_hooks'
import { clean, continuation, deletion, targets, without } from './delete.ts'
import { preferences } from './preferences.ts'
import { settings } from './provider-env/settings.ts'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { NativeAgent, AgentQuery, Command, Delivery, Receipt, ReceiptError, Subscription } from '@clef/contracts'
import {
  decisionId, digest, initialState, transition, type Action, type Command as InternalCommand,
  type Delivery as DeliveryRecord, type Event, type State, type Transition,
} from '@clef/orchestrator'
import type { ProviderKeys } from '@clef/providers'
import { checkpointMaxAge } from '@clef/workspace'
import { openStore, type Commit } from '@clef/store'
import { localHost, readLabel, systemClock } from '@clef/wire'
import { localReply } from './local-replies.ts'
import { projections } from './projections/index.ts'
import { scratch } from './projects/index.ts'
import { afterProvider, turnVerification, projectionKey, replay, type TurnData, type SessionData } from './session-features/state.ts'
import { featureJobs } from './session-features/jobs.ts'
import { planFeatures } from './session-features/index.ts'
import { effects } from './effects.ts'
import { fileService, linkAttachments } from './files/index.ts'
import { actor, decisionItem, decisionSession, isPending } from './decisions/wire.ts'
import { changeItem } from './checkpoints/index.ts'
import { agentId, batchExecutor, planCommand } from './commands/index.ts'
import { current, recordThread, type ProviderAction } from './commands/provider.ts'
import { batchTurns, deliverable, interrupted, pending, views } from './commands/queries.ts'
import { gitWorkspace, type CommandServices } from './commands/workspace.ts'
import { recoveryStatus } from './lifecycle/recovery.ts'
import { providerAdmin, type Takeover } from './provider-admin/index.ts'

type Inbox = NonNullable<Subscription['inbox']>

const zh = (text: string) => text
function report(turn: TurnData) {
  const text = turn.outcome?.summary ?? turn.interruptionReason
  const result = turnVerification(turn)
  if (!result) return text
  const rows = result.evidence.map(e => '- ' + e.command + ' · ' + checkLabel(e.result, zh) +
    (e.durationMs ? ' · ' + e.durationMs + ' ms' : ''))
  return [text, '\n验证证据', checkReason(result.reason, zh), ...rows].filter(Boolean).join('\n')
}

function delivery(record: DeliveryRecord, seq: number, turn?: TurnData): Delivery {
  const { runId, attemptId, deliveryId: resultId } = record
  const base = { resultId, runId, seq, ref: resultId, sessionId: record.sessionId }
  if (record.kind === 'completion') {
    const { summary, work } = record.outcome
    const checks = turn && displayedChecks(turn) || record.outcome.checks
    return { ...base, summary, impact: turn && checkReason(turnVerification(turn)?.reason, zh), payload: { attemptId, kind: work === 'succeeded' ? 'completed' : 'failed',
      checks: checks === 'not-run' ? 'notRun' : checks } }
  }
  const name = readLabel(record.name).title || undefined
  if (record.kind === 'question') {
    const { requestId, revision, prompt, detail, kind } = record.request
    const question = detail?.kind === 'question' ? detail : undefined
    return { ...base, name, risk: kind === 'approval' || kind === 'worktree' ? 'high' : 'normal',
      options: question?.options, summary: question?.text ?? prompt,
      payload: { kind: 'question', decision: { attemptId, requestId, revision } } }
  }
  return { ...base, summary: record.message, name, payload: { kind: 'escalation', attemptId } }
}

function matches(record: DeliveryRecord, target: Inbox['target']) {
  if (!target || 'batchId' in target) return true
  if ('runId' in target) {
    const { master_session_id } = readLabel(target.runId)
    return master_session_id ? readLabel(record.name).master_session_id === master_session_id : record.runId === target.runId
  }
  if ('turnId' in target) return record.turnId === target.turnId
  if ('attemptId' in target) return record.attemptId === target.attemptId
  return target.sessionIds.includes(record.sessionId)
}

function actionFor(directory: string, state: State, body: Command['body']): Action | undefined {
  if (body.kind === 'dispatch') {
    const { routeId, permissionMode } = body.execution
    const attemptId = agentId('a')
    const parent = body.parentAttemptId && state.attempts[body.parentAttemptId]
    if (body.parentAttemptId && !parent) return
    return {
      type: 'dispatch', runId: body.runId, taskId: body.taskId,
      sessionId: body.sessionId ?? agentId('s'), attemptId, turnId: randomUUID(),
      workspaceId: body.projectId ? resolve(body.projectId) : scratch(directory, attemptId), name: routeId, execution: body.execution,
      input: body.prompt, includeUpstream: body.includeUpstream, dependsOn: body.dependsOn, access: permissionMode === 'read-only' ? 'read-only' : 'full',
      ...(parent && { parentSessionId: parent.sessionId }),
    }
  }
  if (body.kind === 'stop') {
    const { target } = body
    if ('runId' in target) return { type: 'stopRun', runId: target.runId }
    const sessionId = 'sessionId' in target ? target.sessionId : state.attempts[target.attemptId]?.sessionId
    if (sessionId) return { type: 'stop', sessionId }
  }
}

function changes(cmd: InternalCommand, next: Transition, sessionId: string): Commit {
  const { state, events, effects } = next
  const session = state.sessions[sessionId]
  const attempt = session && state.attempts[session.attemptId]
  const runId = attempt ? state.tasks[attempt.taskId].runId : cmd.type === 'stopRun' ? cmd.runId : ''
  const accepted = next.receipt.status === 'accepted'
  return {
    operationId: cmd.operationId, target: sessionId, content: cmd,
    events: events.map(event => ({
      runId, sessionId, parentId: session?.parentSessionId ?? readLabel(session?.name).master_session_id ?? null, type: event.type, payload: event,
    })),
    projections: events.map(event => ({ key: projectionKey(event), state: event })),
    outbox: effects.map(effect => ({ id: effect.effectId, payload: effect })),
    claimEffectId: accepted && cmd.type === 'sent' ? cmd.effectId : undefined,
    confirmEffectId: accepted && cmd.type === 'confirmed' ? cmd.effectId : undefined,
    voidEffectIds: events.flatMap(e => e.type === 'effectChanged' && e.effect.status === 'void' ? [e.effect.effectId] : []),
  }
}

export function preflightStatus(directory: string) {
  const path = resolve(directory, 'clef.sqlite')
  if (!existsSync(path)) return { tasks: 0, attention: [] }
  using db = new DatabaseSync(path, { readOnly: true })
  const row = db.prepare("SELECT count(*) AS tasks FROM projections WHERE key GLOB 'task/*' AND seq IS NOT NULL").get()!
  return { tasks: Number(row.tasks), attention: [] }
}

export async function openLedger(directory: string, keys?: ProviderKeys, services: CommandServices = {}) {
  const workspace = services.workspace ?? gitWorkspace(directory)
  const store = await openStore(directory, services.clock)
  let state = initialState()
  const prefs = preferences(store,directory,()=>state)
  const settingsListeners = new Set<()=>void>()
  const projectRemoved = new Set<(path:string)=>void>()
  const deliveryBySeq = new Map<number,DeliveryRecord>()
  const deliveryIndex = await store.deliveryIndex()
  const sequences = new Map(deliveryIndex.rows)
  state.maxDeliverySeq = deliveryIndex.seq
  // Read-only queries have no side effects to replay. Keep paged replies in memory,
  // bounded by both size and count, independent of durable command receipts.
  const snapshots = new Map<string, string>()
  let snapshotBytes = 0
  let epoch = Number((await store.projection('meta/viewEpoch'))?.state ?? 0)
  const view = views(store, services, epoch)
  const aliases = new Map<string,string>()
  const desktop = projections(store, directory, () => state, services.clock, aliases)
  async function groupMasters(snapshot:State) {
    const ids = new Set<string>()
    for (const session of Object.values(snapshot.sessions)) {
      const {master_session_id:id,master_source:source} = readLabel(session.name)
      if (id && !session.parentSessionId && !snapshot.sessions[id] &&
          (!source || ['Claude Code','MCP','CLI'].includes(source))) ids.add(id)
    }
    const home=process.env.HOME ?? homedir()
    const grouped = await claudeMasters(nativeRoot('claude',home),ids)
    const roots=['antigravity','antigravity-cli'].map(name=>resolve(home,'.gemini',name,'brain'))
    for(const [id,master] of await agyMasters(roots))grouped.set(id,master)
    aliases.clear()
    for (const [id,master] of grouped) aliases.set(id,master)
  }
  const now = services.clock?.now.bind(services.clock) ?? Date.now
  const recovery = await store.recovery()
  // Hydrate each entity once. Command retries still use the durable receipt table.
  for (const event of recovery.projections as Event[]) {
    switch (event.type) {
      case 'taskAdded': {
        const { runId, taskId } = event.task
        state.tasks[taskId] = event.task
        state.runs[runId] ??= { runId, taskIds: [] }
        state.runs[runId].taskIds.push(taskId)
        break
      }
      case 'attemptChanged':
        state.attempts[event.attempt.attemptId] = event.attempt
        state.tasks[event.attempt.taskId].currentAttemptId = event.attempt.attemptId
        break
      case 'sessionChanged': state.sessions[event.session.sessionId] = event.session; break
      case 'turnChanged':
        state.turns[event.turn.turnId] = event.turn
        if (event.turn.status === 'queued') state.queue.push(event.turn.turnId)
        break
      case 'decisionChanged': state.decisions[decisionId(event.decision.request)] = event.decision; break
      case 'effectChanged': state.effects[event.effect.effectId] = event.effect; break
      case 'delivered': state.deliveries.push(event.delivery); break
    }
  }
  for (const event of recovery.tail as Event[]) state = replay(state, event)
  for (const row of state.deliveries) {
    const seq = sequences.get(row.deliveryId) ?? ++state.maxDeliverySeq!
    sequences.set(row.deliveryId, seq)
    deliveryBySeq.set(seq, row)
  }
  const jobs = new Set<Promise<unknown>>()
  const listeners = new Set<() => void>()
  function deliveries(next: Transition) {
    return next.events.flatMap(event=>event.type==='delivered'?[event.delivery]:[]).map((row,i)=>
      ({ id: row.deliveryId, inbox: row.runId, payload: delivery(row, state.maxDeliverySeq! + i + 1, next.state.turns[row.turnId]) }))
  }
  let tail = Promise.resolve()
  let closing = false
  let draining = false
  // A delete temporarily relinquishes this writer lease while its providers
  // settle. Their final callbacks can then enter the same FIFO.
  const writers = new AsyncLocalStorage<{ release: () => void }>()
  async function acquire() {
    const previous = tail
    const lease = Promise.withResolvers<void>()
    tail = lease.promise
    await previous
    return lease.resolve
  }
  async function serial<T>(fn: () => Promise<T>) {
    const lease = { release: await acquire() }
    try { return await writers.run(lease,fn) } finally { lease.release() }
  }
  const deletingSessions = new Set<string>()
  const ownedJobs = new Map<Promise<unknown>,string>()
  const cancelled = new Map<string,ReturnType<typeof Promise.withResolvers<void>>>()


  const scoped = (id: string, by: ReturnType<typeof actor>) =>
    by.source === 'mac' && by.name === 'cli' ? 'local/' + id : JSON.stringify([by.source, by.name, id])
  const files = fileService(directory, store, () => state, scoped, now, deletingSessions, track, evict, services.gitCheckpointCleanup)
  await clean(directory,store,state,prefs,files.removed,services.gitCheckpointCleanup)
  await groupMasters(state)
  await restoreChecks(directory, Object.values(state.turns))
  desktop.restore(state, recovery.nativeAgents as NativeAgent[])

  function evict(shadow: string | undefined, ids: string[]) {
    return serial(async () => {
      const operationId = randomUUID(), at = now()
      const turns = { ...state.turns }
      const events = []
      for (const id of ids) {
        const previous: TurnData = turns[id]
        if (!previous || (previous.shadow && resolve(previous.shadow)) !== shadow) continue
        const checkpointError = previous.endedAt! < at - checkpointMaxAge ? '检查点超过 7 天，已清理' : '检查点已按容量策略清理'
        const turn: TurnData = { ...previous, checkpoint: 'failed', checkpointError }
        delete turn.base
        delete turn.baseOversized
        delete turn.changes
        turns[id] = turn
        const session = state.sessions[turn.sessionId]
        const runId = state.tasks[state.attempts[turn.attemptId].taskId].runId
        const payload = { type: 'turnChanged' as const, turn, operationId, at }
        events.push({ sessionId: turn.sessionId, parentId: session.parentSessionId ?? null, runId, type: payload.type, payload })
      }
      if (!events.length) return
      await store.commit({ operationId, ephemeral: true, target: 'checkpoints', content: ids, events,
        projections: events.map(({ payload }) => ({ key: projectionKey(payload), state: payload })) }, 'control')
      state = { ...state, turns }
      for (const { payload } of events) {
        const updatedAt = desktop.sessionSummary(payload.turn.sessionId)?.updatedAt
        desktop.append({ ...payload, at: updatedAt ?? payload.turn.endedAt! }, state)
      }
      for (const listener of listeners) listener()
    })
  }

  const submit = async (action: ProviderAction) => {
    if (action.type === 'finish') {
      // A queueSendNow claim may still be committing. Wait outside the writer.
      const barrier = await serial(async () => ({job:features.wait('steer/' + action.turnId)}))
      await barrier.job
    }
    const accepted = await submitProvider(action)
    if (accepted && action.type === 'confirmed' && action.changes) {
      const turn: TurnData = state.turns[action.changes.turnId]
      if (turn) files.captured(turn)
    }
    return accepted
  }
  const submitProvider = (action: ProviderAction, expected?: State['decisions'][string]) => serial(async () => {
    // Git runs outside the writer. A newer preview or a user decision takes precedence.
    if (expected && (closing || draining || state.decisions[decisionId(expected.request)] !== expected ||
        !isPending(state, expected))) return false

    const cmd = { ...action, operationId: agentId('o') }
    const sessionId = 'effectId' in action ? state.effects[action.effectId]?.sessionId :
      'attemptId' in action ? state.attempts[action.attemptId]?.sessionId : decisionSession(state, action)
    if (!sessionId || !state.sessions[sessionId] || !current(state,action)) return false
    if (deletingSessions.has(sessionId) && !('effectId' in action && state.effects[action.effectId]?.intent.kind === 'stop')) return false
    if (cmd.type === 'nativeReleased' && (closing || draining || !state.turns[cmd.turnId]?.waitForNative ||
        await held(state.sessions[sessionId]))) return false
    // A parked transport predates the other client's changes. Reopen the native thread.
    if (cmd.type === 'nativeReleased') await executor.idle.stop(sessionId, false)
    // Recheck at the outbox claim: a client may have opened the thread while the workspace was busy.
    if (cmd.type === 'sent' && state.effects[cmd.effectId]?.intent.kind === 'start' && await held(state.sessions[sessionId])) {
      cmd.waitForNative = true
    }
    if (cmd.type === 'finish' && cmd.completed === false) cmd.quotaPause = admin.quotaPause(cmd.turnId)
    const cmdTime = now()
    const next = transition(state, cmd, cmdTime)
    recordThread(next, action)
    afterProvider(next, action, cmdTime)
    admin.journal(next)
    interrupted(next)
    await store.commit({ ...changes(cmd, next, sessionId), deliveries: deliveries(next) }, 'control')
    apply(next)
    return next.receipt.status === 'accepted'
  })
  const admin = providerAdmin(directory, () => state, serial, (request, target) => command(request, actor('desktop'), target), keys, now, desktop.sessionSummary, desktop.agyAgents)
  const held = async (session: SessionData) => !!(await admin.sessionOwnership(session))?.holder
  const executor = effects(directory, submit, () => state, workspace, desktop, admin, services.clock, track)

  const execute = batchExecutor(executor.run)
  const applying = new Map<string, Promise<unknown>>()
  function track(job: Promise<unknown>, sessionId?:string) {
    if (sessionId) ownedJobs.set(job,sessionId)
    jobs.add(job)
    const done = () => { jobs.delete(job); ownedJobs.delete(job) }
    void job.then(done,done)
  }
  const features = featureJobs(store, () => state, now, serial, apply, track,deletingSessions)
  let cancelResume: (() => void) | undefined
  function scheduleResume() {
    cancelResume?.()
    if (closing || draining) return
    const due = Object.values(state.sessions).filter(s => s.quotaPause?.auto && s.quotaPause.resetsAt)
      .sort((a,b) => a.quotaPause!.resetsAt! - b.quotaPause!.resetsAt!)[0]
    if (!due) return
    const { sessionId } = due
    cancelResume = (services.clock ?? systemClock).schedule(Math.max(0, due.quotaPause!.resetsAt! - now()), () => {
      track(serial(async () => {
        const pause = state.sessions[sessionId]?.quotaPause
        if (pause?.auto && pause.resetsAt! <= now()) await command({type:'command', operationId:randomUUID(),
          body:{kind:'quotaQueue', sessionId, action:'resume'}}, actor('desktop'))
      }))
    })
  }
  let cancelCheck: (() => void) | undefined
  function checkWaiters() {
    if (closing || draining || cancelCheck || !state.queue.some(id => state.turns[id].waitForNative)) return
    cancelCheck = (services.clock ?? systemClock).schedule(1000, () => {
      const waiting = state.queue.map(id => state.turns[id]).filter(t => t.waitForNative)
      track(Promise.all(waiting.map(({ turnId, attemptId }) =>
        submitProvider({ type: 'nativeReleased', turnId, attemptId }))).finally(() => {
        cancelCheck = undefined
        checkWaiters()
      }))
    })
  }
  let cancelMerges: (() => void) | undefined
  const pendingMerge = (d: State['decisions'][string]) => d.request.kind === 'worktree' && isPending(state, d)
  function checkMerges(delay = 30000) {
    const contains = workspace.containsPreview
    if (!contains || closing || draining || cancelMerges || !Object.values(state.decisions).some(pendingMerge)) return
    const reconcile = async () => {
      for (const decision of Object.values(state.decisions)) {
        if (closing || draining) return
        const { turnId, request } = decision
        if (request.detail?.kind !== 'worktree' || state.decisions[decisionId(request)] !== decision ||
            !pendingMerge(decision) || request.detail.preview.artifactId !== turnId) continue
        const { attemptId } = request
        const tree = state.tasks[state.attempts[attemptId].taskId].worktree
        if (tree && await contains(tree, request.detail.preview)) {
          await submitProvider({ type: 'merged', turnId, attemptId }, decision)
        }
      }
    }
    cancelMerges = (services.clock ?? systemClock).schedule(delay, () => {
      track(reconcile().finally(() => {
        cancelMerges = undefined
        checkMerges()
      }))
    })
  }
  async function pruneReceipts() {
    const { more } = await store.pruneInternalReceipts()
    if (closing) return
    if (more) pruneTimer = setTimeout(() => track(pruneReceipts()), 200).unref()
    else await store.checkpoint()
  }
  await executor.recover(track)
  const cancelMaintenance = (services.clock ?? systemClock).schedule(3000, () => track(files.maintain()))
  let pruneTimer = setTimeout(() => track(pruneReceipts()), 200).unref()
  checkMerges(0)
  scheduleResume()
  checkWaiters()

  function apply(next: Transition) {
    let seq = state.maxDeliverySeq!
    for (const event of next.events) {
      if (event.type!=='delivered') continue
      const row = event.delivery
      sequences.set(row.deliveryId,++seq)
      deliveryBySeq.set(seq,row)
    }
    const previous = state
    state = next.state
    admin.copies.changed(previous, next)
    state.maxDeliverySeq = seq
    for (const event of next.events) desktop.append(event, state)
    executor.idle.refresh()
    if (next.events.some(e => e.type === 'sessionChanged')) scheduleResume()
    checkWaiters()
    if (next.events.some(e => e.type === 'decisionChanged' && e.decision.request.kind === 'worktree')) checkMerges()
    for (const listener of listeners) listener()
    if (closing) return
    for (const effect of next.effects) {
      if (!('sessionId' in effect)) continue
      const sid = effect.sessionId
      if (!cancelled.has(sid)) cancelled.set(sid,Promise.withResolvers<void>())
      const cancel = cancelled.get(sid)!
      const job = features.before(effect).then(() => {
        if (deletingSessions.has(sid) && effect.intent.kind !== 'stop') return
        return execute(effect, state.sessions[sid], state.turns[effect.turnId],cancel.promise)
      })
      track(job,sid)
      if (effect.intent.kind === 'respond' && 'preview' in effect.intent.response) {
        const key = decisionId(effect.intent.key)
        applying.set(key, job)
        const clear = () => applying.delete(key)
        void job.then(clear, clear)
      }
    }
  }

  async function unread({ consumerId, target, since }: Inbox, after = 0) {
    const run = target && 'runId' in target ? readLabel(target.runId).title : undefined
    const rows = await store.unread(consumerId, run, after)
    const items = rows.filter(({ seq }) => {
      const record = deliveryBySeq.get(seq)
      return record && !deletingSessions.has(record.sessionId) && deliverable(state, record, target) && matches(record, target) && record.at >= (since ?? 0)
    })
    // Do not advance the subscription cursor past an unresolved checkpoint.
    const result: Delivery[] = []
    for (const { seq } of items) {
      const record = deliveryBySeq.get(seq)!
      const turn: TurnData = state.turns[record.turnId]
      if (record.kind === 'completion' && record.outcome.checks === 'not-run' &&
        turn.checkpoint === 'pending' && !turn.verification?.reason) break
      result.push(delivery(record, seq, turn))
    }
    return result
  }

  const lookup = async (id: string, by = actor('cli')) => {
    const key = scoped(id, by)
    await files.pending.get(key)
    return (await store.receipt(key))?.wire
  }

  function touches(body:Command['body']):boolean {
    if (body.kind==='batch') return body.tasks.some(t=>touches({...t,kind:'dispatch',runId:body.runId,taskId:t.taskId??''}))
    const attempts = ['attemptId' in body && body.attemptId, 'decision' in body && body.decision.attemptId,
      'parentAttemptId' in body && body.parentAttemptId, 'dependencyAttemptId' in body && body.dependencyAttemptId]
    if (attempts.some(id=>id && deletingSessions.has(state.attempts[id]?.sessionId))) return true
    if ('sessionId' in body && body.sessionId && deletingSessions.has(body.sessionId)) return true
    if (body.kind==='dispatch') return deletingSessions.has(readLabel(body.label).master_session_id ?? '') ||
      deletingSessions.has(state.attempts[state.tasks[body.taskId]?.currentAttemptId]?.sessionId) ||
      deletingSessions.has(continuation(body.runId) ?? '') || !!body.dependsOn?.some(id=>
        deletingSessions.has(state.attempts[state.tasks[id]?.currentAttemptId]?.sessionId))
    return false
  }

  async function command({ operationId, body }: Command, by = actor('cli'), native?: Takeover, internal=false, version?: number): Promise<Receipt | ReceiptError> {
    const hash = digest(body)
    const prior = await lookup(operationId, by)
    if (prior) return hash === prior.digest ? prior : { type: 'receipt.error', operationId, code: 'conflict' }
    const recordedAt = now()
    const id = scoped(operationId, by)
    let commit: Commit = { operationId: id, target: body.kind, content: body, events: [] }
    let result: Receipt['result']
    let next: Transition | undefined
    let start: (() => void) | undefined
    if (body.kind === 'deleteSession' && deletingSessions.size) {
      // A concurrent retry must not occupy the original operation's receipt.
      return {type:'receipt',operationId,recordedAt,digest:hash,result:{status:'rejected',reason:'session-deleting'}}
    }
    if (body.kind === 'deleteSession') {
      const ids = targets(state,body.sessionId,body.external,aliases)
      if (!ids.size) result = {status:'rejected',reason:'unknown-session'}
      else if (!deletion(state,ids,directory,body.sessionId)) result = {status:'rejected',reason:'has-dependents'}
      else {
        const lease = writers.getStore()
        if (!lease) return serial(()=>command({type:'command',operationId,body},by))
        const root = body.sessionId
        deletingSessions.add(root)
        for (const sid of ids) { deletingSessions.add(sid); cancelled.get(sid)?.resolve() }
        try {
          for (const sid of ids) {
            const s = state.sessions[sid]
            const t = state.turns[state.attempts[s.attemptId].currentTurnId]
            if (s.status === 'open' && t.endedAt === undefined)
              await command({type:'command',operationId:randomUUID(),body:{kind:'stop',target:{sessionId:sid}}},actor('desktop'),undefined,true)
          }
          lease.release()
          try {
            await Promise.all([...ids].map(sid=>executor.idle.stop(sid,false)))
            for (;;) {
              const pending = [...ownedJobs].filter(([,sid])=>ids.has(sid)).map(([job])=>job)
              if (!pending.length) break
              await Promise.allSettled(pending)
            }
          } finally { lease.release = await acquire() }
          const purge = deletion(state,ids,directory,root,services.gitCheckpointCleanup)
          if (!purge) throw Error('has-dependents')
          const wire:Receipt = {type:'receipt',operationId,digest:hash,recordedAt,result:{status:'accepted'}}
          try {
            await files.pause()
            epoch = Math.max(epoch+1,Date.now())
            const receipt = await store.commit({...commit,wire,purge,projections:[{key:'meta/viewEpoch',state:epoch}]},'control')
            state = without(state,purge,receipt.removedOperations ?? [])
            for (const id of purge.deliveries) { deliveryBySeq.delete(sequences.get(id)!); sequences.delete(id) }
            for (const sid of ids) cancelled.delete(sid)
            snapshots.clear()
            snapshotBytes = 0
            view.reset(epoch)
            desktop.reset(state,purge)
            for (const listener of listeners) listener()
            await admin.copies.drain()
            await clean(directory,store,state,prefs,files.removed,services.gitCheckpointCleanup)
          } finally { files.resume() }
          return wire
        } finally { deletingSessions.clear() }
      }
    } else if (!internal && deletingSessions.size && touches(body)) {
      result = {status:'rejected',reason:'session-deleting'}
    } else if (body.kind === 'take' || body.kind === 'peek') {
      const items = await unread(body)
      const first = items[0] ?? null
      if (first && body.kind === 'take') commit.acknowledge = { consumerId: body.consumerId, resultId: first.resultId }
      result = { status: 'inbox', delivery: first, mode: body.kind,
        pending: items.length - (commit.acknowledge ? 1 : 0) }
    } else if (body.kind === 'acknowledge') {
      const { cursor, consumerId, resultId } = body
      if (cursor.host === localHost && cursor.generation === 1 && deliveryBySeq.get(cursor.seq)?.deliveryId === resultId) {
        commit.acknowledge = { consumerId, resultId }
        result = { status: 'accepted' }
      } else result = { status: 'rejected', reason: 'invalid-delivery' }
    } else if (body.kind === 'subscribe' || body.kind === 'unsubscribe') {
      return { type: 'receipt', operationId, recordedAt, digest: hash,
        result: { status: 'accepted', subscriptionId: body.subscriptionId } }
    } else if (!admin.enabled(body)) {
      result = { status: 'rejected', reason: 'provider-disabled' }
    } else if (draining && ['dispatch', 'batch', 'continue', 'resume', 'retry','sessionCommand','queueSendNow','fork','isolate'].includes(body.kind)) {
      result = { status: 'rejected', reason: 'engine-updating' }
    } else {
      const plan = await planFeatures(directory, state, store, workspace, executor.native, features, body, by, id, recordedAt,
        command => planCommand(state, store, workspace, command, by, id, recordedAt, changes, actionFor.bind(null, directory), settings(directory),
          async (sessionId, nativeId) => executor.idle.has(sessionId) ? undefined : admin.checkGemini(sessionId, nativeId),
          held, !!native?.ownership?.holder && !native.fork))
      start = plan.start
      result = plan.result
      next = plan.next
      if (!next && !start && result.status === 'accepted' && result.ref && plan.projections?.length === 1 &&
        ['projectList', 'sessionInfo', 'mergePlan'].includes(body.kind)) {
        const data = plan.projections[0].state
        const value = JSON.stringify(body.kind === 'sessionInfo' ? localReply('SessionInfo', data, version) : data)
        const ref = 'feature/read-' + digest(value)
        if (!snapshots.has(ref)) {
          snapshots.set(ref, value)
          snapshotBytes += Buffer.byteLength(value)
        }
        while (snapshots.size > 1 && (snapshots.size > 32 || snapshotBytes > 8 * 1024 * 1024)) {
          const first = snapshots.keys().next().value!
          snapshotBytes -= Buffer.byteLength(snapshots.get(first)!)
          snapshots.delete(first)
        }
        return { type: 'receipt', operationId, recordedAt, digest: hash, result: { ...result, ref } }
      }
      if (next) admin.journal(next, native)
      if (next?.events.some(e=>e.type==='sessionChanged' && !state.sessions[e.session.sessionId] && readLabel(e.session.name).master_session_id))
        await groupMasters(next.state)
      if (plan.commit) commit = { ...plan.commit, content: body }
      if (next) commit.deliveries = deliveries(next)
      if (plan.projections) commit.projections = [...commit.projections ?? [], ...plan.projections]
      if (result.status === 'accepted' && result.runId && result.state !== 'completed' && body.kind !== 'finishRun') {
        commit.projections!.push({ key: 'run/' + result.runId, state: { status: 'active' } })
      }
    }
    // Retain ownership even for responses with no entity IDs (e.g. alreadyDecided).
    if (commit.target===body.kind) {
      const aid = 'decision' in body ? body.decision.attemptId : 'attemptId' in body ? body.attemptId : undefined
      const owner = 'sessionId' in body && body.sessionId || (aid && state.attempts[aid]?.sessionId) ||
        (body.kind==='acknowledge' && deliveryBySeq.get(body.cursor.seq)?.sessionId)
      if (owner && Object.hasOwn(state.sessions,owner)) commit.target = owner
    }
    linkAttachments(commit, body, result)
    const wire: Receipt = { type: 'receipt', operationId, recordedAt, digest: hash, result }
    await store.commit({ ...commit, wire }, 'control')
    if (result.status==='accepted') {
      if (body.kind==='nameSession') prefs.clearName(body.sessionId)
      if (body.kind==='projectRemove') {
        const config = settings(directory)
        if (config.project===body.projectId) {
          delete config.project
          admin.saveSettings(config)
          for (const notify of settingsListeners) notify()
        }
        for (const notify of projectRemoved) notify(body.projectId)
      }
    }
    start?.()
    if (next) apply(next)
    return wire
  }

  function item(ref: string, version?: number) {
    if (ref.startsWith('execution/')) {
      const session = state.sessions[ref.slice('execution/'.length)]
      return JSON.stringify(session?.execution ?? null)
    }
    if (ref.startsWith('report/') || ref.startsWith('outcome/')) {
      const turn = state.turns[ref.slice(ref.indexOf('/') + 1)]
      return turn && report(turn)
    }
    if (ref.startsWith('session/')) {
      const session = state.sessions[ref.slice(8)]
      if (!session) return
      const turn = state.turns[state.attempts[session.attemptId].currentTurnId]
      return report(turn)
    }
    if (ref.startsWith('batch/')) {
      const turns = batchTurns(state, ref.slice(6))
      if (!turns.length) return
      return turns.map(t => `[${t.sessionId}] ${readLabel(state.sessions[t.sessionId].name).title}\n${report(t) ?? t.status}`).join('\n\n')
    }
    if (ref.startsWith('feature/read-')) return snapshots.get(ref)
    if (ref.startsWith('feature/')) return features.read(ref)
    const row = state.deliveries.find(d => d.deliveryId === ref)
    if (row?.kind === 'question') {
      const decision = decisionItem(state.decisions[decisionId(row.request)])
      return JSON.stringify(localReply('Decision', decision, version))
    }
    if (row?.kind === 'completion') return report(state.turns[row.turnId]) ?? row.outcome.summary
    return row ? delivery(row, 1).summary : changeItem(state, ref)
  }

  return {
    store, jobs: features, prefs, aliases, settingsListeners, projectRemoved, deliveryBySeq, sequences, serial, command, lookup, listeners, unread, item, desktop, admin, files, track,
    async attachmentRefs(turnId: string) {
      const ref = await store.projection('attachments/' + turnId)
      return Array.isArray(ref?.state) ? ref.state.filter((v): v is string => typeof v === 'string') : []
    },
    canSteer: (turnId: string) => !!executor.native.steer(turnId),
    watchSession: executor.idle.watch, terminals: executor.terminals, desktopState: () => state,
    async query(request: AgentQuery, version?: number) {
      // A query can await Git outside the writer queue. The original receipt stays immutable.
      if (request.query.kind === 'worktree') await applying.get(decisionId(request.query.decision))
      return view.query(request, state, ref => item(ref, version))
    },
    pending: (inbox: Inbox) => pending(state, inbox.target),
    status: () => recoveryStatus(state),
    async drain() {
      await serial(async () => { draining = true })
      while (jobs.size) await Promise.allSettled(jobs)
    },
    counts() {
      return {
        running: Object.values(state.turns).filter(t => ['starting', 'running', 'responding'].includes(t.status)).length,
        needsYou: Object.values(state.decisions).filter(d => isPending(state, d) && !prefs.read().noted?.includes(decisionId(d.request))).length,
      }
    },
    view(stream: string, after: number) {
      const id = stream.slice(stream.indexOf('/') + 1)
      const target = stream.startsWith('run/') ? { runId: id } :
        stream.startsWith('attempt/') ? { attemptId: id } : { sessionIds: [id] }
      return [...deliveryBySeq].flatMap(([seq,row]) => seq > after && matches(row, target) ? [delivery(row, seq, state.turns[row.turnId])] : [])
    },
    async close() {
      closing = true
      clearTimeout(pruneTimer)
      cancelMaintenance()
      cancelCheck?.()
      cancelMerges?.()
      cancelResume?.()
      await tail
      await executor.close(draining)
      await admin.close()
      while (jobs.size) await Promise.allSettled(jobs)
      await tail
      await files.close()
      desktop.close()
      await store.close()
    },
  }
}
