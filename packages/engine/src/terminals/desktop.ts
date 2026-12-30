import type { DesktopActivity, DesktopNotice, QuickNotice, ShellMessage, ShellRequest, TerminalEvent } from '@clef/contracts'
import { readLabel, type WireSession } from '@clef/wire'
import type { openLedger } from '../ledger.ts'
import { decisionItem, resultOf } from '../decisions/wire.ts'
import { decisionId } from '@clef/orchestrator'

type Ledger = Awaited<ReturnType<typeof openLedger>>

// Only a local desktop Hello can create this extension. A peer watches at most
// one byte stream, independently of its inbox and the global counts.
export function desktopPeer(ledger: Ledger, session: WireSession, extensions?: ReturnType<typeof import('../extensions/control.ts').engineExtensions>) {
  let closed = false
  let pool: Awaited<ReturnType<Ledger['terminals']>>
  let stopFeed:(()=>void)|undefined
  let consumerId: string
  const send = (message: ShellMessage) => { if (!closed) session.send(message) }
  const push = (event: TerminalEvent) => send({ type: 'desktop.terminal', event })
  const preferences = (value:import('@clef/contracts').ListPatch) => send({type:'desktop.preferences',value})
  const settings = () => send({type:'desktop.settings'})
  let last: string | undefined
  let previous: Pick<ReturnType<Ledger['desktopState']>, 'deliveries' | 'decisions' | 'turns' | 'sessions'> | undefined
  const output = ledger.desktop.output
  const quickChanged = () => {
    previous = undefined
    update()
  }
  async function refresh() {
    const { deliveries, decisions, turns, sessions } = ledger.desktopState()
    if (previous?.deliveries === deliveries && previous.decisions === decisions && previous.turns === turns && previous.sessions === sessions) return
    previous = { deliveries, decisions, turns, sessions }
    const values = await ledger.unread({ consumerId })
    const state = ledger.desktopState()
    const visible = values.filter(d => {
      const record = ledger.deliveryBySeq.get(d.seq)
      return record && state.sessions[record.sessionId] && !(state.turns[record.turnId] as import('../session-features/state.ts').TurnData)?.hidden
    })
    const quickReplies: QuickNotice[] = []
    for (const { messageId: _messageId, ...q } of output.activeQuick()) {
      const turn = state.turns[q.turnId] as import('../session-features/state.ts').TurnData
      const owner = state.sessions[q.sessionId]
      const attempt = state.attempts[q.attemptId]
      if (!turn || turn.hidden || turn.endedAt != null || !['running', 'waiting', 'responding'].includes(turn.status) ||
          owner?.status !== 'open' || attempt?.currentTurnId !== q.turnId) continue
      const task = state.tasks[attempt.taskId]
      quickReplies.push({ ...q, runId: task.runId, title: readLabel(owner.name).title!,
        project: task.worktree?.project ?? task.workspaceId })
    }
    const cursor = JSON.stringify([visible.map(value => [value.seq, value.sessionId && sessions[value.sessionId]?.name]), quickReplies])
    if (last === cursor) return
    last = cursor
    const items = visible.map((delivery): DesktopNotice => {
      const { payload } = delivery
      const key = 'decision' in payload ? payload.decision : undefined
      const attempt = state.attempts['attemptId' in payload ? payload.attemptId : payload.decision.attemptId]
      const task = state.tasks[attempt.taskId]
      return { delivery, turnId: ledger.deliveryBySeq.get(delivery.seq)!.turnId, title: readLabel(state.sessions[attempt.sessionId].name).title!,
        project: task.worktree?.project ?? task.workspaceId,
        decision: key && decisionItem(state.decisions[decisionId(key)]) }
    })
    send({ type: 'desktop.notices', items, quickReplies })
  }
  async function readActivity(requestId: string, away?: { from: number; to: number }) {
    const unread = away ? undefined : new Set((await ledger.unread({ consumerId })).map(d => d.seq))
    const { deliveries, sessions, decisions, turns } = ledger.desktopState()
    const items: DesktopActivity[] = []
    for (let i = deliveries.length - 1; i >= 0; i--) {
      const entry = deliveries[i]
      const { sessionId, turnId, attemptId, at } = entry
      if (!sessions[sessionId] || !turns[turnId] || (turns[turnId] as import('../session-features/state.ts').TurnData).hidden) continue
      if (entry.kind === 'question') {
        if (!away) continue
        const decision = decisions[decisionId(entry.request)]
        if (decision.status !== 'delivered' || !decision.resolution) continue
        const { handledBy, choice, decidedAt } = resultOf(decision.resolution)
        if (decidedAt < away.from || decidedAt > away.to) continue
        const kind = choice.kind === 'reply' || choice.kind === 'form' ? 'answered' :
          choice.kind === 'approve' ? 'approved' : choice.kind === 'merge' && turns[turnId].merge === 'merged' ? 'merged' : undefined
        if (kind) items.push({ sessionId, turnId, attemptId, at: decidedAt, title: readLabel(sessions[sessionId].name).title!, kind, handledBy })
        continue
      }
      if (unread?.has(ledger.sequences.get(entry.deliveryId)!) || (away && (entry.kind !== 'completion' || at < away.from || at > away.to ||
        entry.deliveryId === 'stop/' + turnId))) continue
      items.push({ sessionId, turnId, attemptId, at, title: readLabel(sessions[sessionId].name).title!,
        kind: entry.kind === 'escalation' ? 'escalation' : entry.outcome.work === 'failed' ? 'failed' : 'completed' })
    }
    if (away) items.sort((a, b) => b.at - a.at)
    send({ type: 'desktop.activity', requestId, items })
  }
  const update = () => { void ledger.serial(refresh).catch(() => session.close()) }
  void session.closed.then(() => {
    closed = true
    stopFeed?.()
    extensions?.unsubscribe(send)
    ledger.listeners.delete(update)
    output.quickListeners.delete(quickChanged)
    ledger.prefs.listeners.delete(preferences)
    ledger.settingsListeners.delete(settings)
    pool?.detach(push)
  })

  let tail = Promise.resolve()
  return ({ action, requestId, project }: ShellRequest) => {
    if (action.kind === 'readActivity') return readActivity(requestId, action.away)
    if (action.kind === 'storage') {
      const job = ledger.files.storage(action.reclaim)
      ledger.track(job)
      void job.then(usage => send({ type: 'desktop.storage', requestId, usage }), () => session.close())
      return
    }
    if (action.kind === 'notices') {
      extensions?.subscribe(send)
      stopFeed??=ledger.admin.feed.subscribe(send)
      consumerId = action.consumerId
      ledger.prefs.listeners.add(preferences)
      ledger.settingsListeners.add(settings)
      preferences(ledger.prefs.read())
      ledger.listeners.add(update)
      output.quickListeners.add(quickChanged)
      update()
      return
    }
    // A shell closing or waiting for a PTY must never hold the engine writer.
    tail = tail.then(async () => {
      if (closed) return
      pool = await ledger.terminals(action.kind === 'open')
      if (!pool && action.kind !== 'list' && action.kind !== 'close') throw new Error('Host disconnected')
      const tabs = pool ? await pool.execute(action, push, project) : []
      if (closed) pool?.detach(push)
      send({ type: 'desktop.reply', requestId, tabs })
    }).catch(() => send({ type: 'desktop.reply', requestId, failed: true }))
  }
}
