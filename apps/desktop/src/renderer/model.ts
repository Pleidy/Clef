import { useSyncExternalStore } from 'react'
import type { NativeAgent, OrchestrationRun, Decision, MessageBlock, SessionTurn } from '@clef/contracts'
import { checkLabel as label, handoffStatus } from '../ports'
import type { TaskInfo } from '../ports'
import { continuation } from './child-model'
import { stateLabel, summary, t } from './language'
import { CommandOutput, blockId, mergeBlock, type SessionEvent, type SessionRow } from '../ports'

export const states = {
  running: '进行中', waiting: '等待你', completed: '已完成', failed: '失败',
  queued: '排队中', stopped: '已中断'
}
export type Status = keyof typeof states
export function status(value: SessionRow['state'] | 'succeeded' | 'interrupted'): Status {
  switch (value) {
    case 'succeeded': case 'completed': return 'completed'
    case 'starting': case 'running': case 'responding': return 'running'
    case 'waiting': case 'queued': case 'failed': case 'stopped': return value
    // Interrupted turns need the user's review, unlike an explicit stop.
    case 'unknown': case 'interrupted': return 'waiting'
  }
}

export function stateCount(state: Status) {
  const label = stateLabel(state, states[state])
  return t(' 个' + label, ' ' + label.toLowerCase())
}

export function sessionStateLabel(row: Pick<SessionRow, 'state' | 'stalled' | 'activity' | 'agentCount'>): string {
  if (row.stalled) return t('可能在原地打转', 'May be stuck in a loop')
  if (row.activity === 'waitingForAgents' || row.agentCount && row.state === 'running' && row.activity) return activityLabel(row)
  if (row.state === 'unknown') return t('结果待核对', 'Result needs review')
  if (row.state === 'starting') return t('启动中', 'Starting')
  if (row.state === 'responding') return t('正在发送决定', 'Sending decision')
  const phase = status(row.state)
  return stateLabel(phase, states[phase])
}

export function quotaRecovery(resetsAt: number, now: number) {
  const date = new Date(resetsAt)
  const today = date.toDateString() === new Date(now).toDateString()
  const time = date.toLocaleString(t('zh-CN','en'), {
    month: today ? undefined : 'short', day: today ? undefined : 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  return t(time + ' 恢复', 'Resets at ' + time)
}

export type SessionTiming = Pick<SessionRow, 'startedAt' | 'providerEndedAt' | 'state'>

export function timing(row: SessionTiming) {
  return row.startedAt !== undefined && row.providerEndedAt === undefined &&
    (status(row.state) === 'running' || row.state === 'waiting')
}

export function elapsed(row: SessionTiming, now: number) {
  const end = timing(row) ? now : row.providerEndedAt
  if (row.startedAt === undefined || end === undefined || end < row.startedAt) return '—'
  const ms = end - row.startedAt
  if (ms < 1000) return row.providerEndedAt === undefined ? '<1 s' : ms + ' ms'
  const seconds = Math.floor(ms / 1000)
  const two = (v: number) => String(v).padStart(2, '0')
  return (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60)
}

export function checkLabel(value: Parameters<typeof label>[0], outcome = false) { return label(value === 'failed' && !outcome ? 'check-failed' : value, t) }

export function turnStatus(row: SessionRow, detail?: TaskInfo, turn?: SessionTurn, reason?: string) {
  const id = turn?.turnId ?? row.turnId
  const outcome = detail?.info.turns.find(item => item.turnId === id)?.outcome
  const changed = !!reason || !!turn?.changes?.files.length || !!detail?.info.artifacts.some(a => a.turnId === id && (a.kind === 'file' || a.kind === 'verification'))
  return handoffStatus(outcome?.work ?? turn?.progress.at(-1) ?? row.state,
    turn?.checks ?? outcome?.checks ?? row.checks, turn?.result ?? outcome?.summary ?? '', changed)
}

export function mergeLabel(value: string) {
  return ({
    ready: t('待合并', 'Awaiting merge'), merged: t('已合并', 'Merged'), discarded: t('已放弃', 'Discarded'),
    conflict: t('存在冲突 · 现场已保留', 'Conflict · worktree retained'), pending: t('等待工作区释放', 'Waiting for workspace')
  } as Record<string, string>)[value]
}

export function retryLabel(activity?: string) {
  if (!activity?.startsWith('正在重试')) return
  const reasons: Record<string, string> = {
    登录失效: 'Sign-in expired', 组织未授权: 'Organization access denied', 账号已暂停: 'Account on hold',
    额度不足: 'Insufficient credits', 请求受限: 'Rate limited', 服务繁忙: 'Service busy', 请求无效: 'Invalid request',
    模型不可用: 'Model unavailable', 服务器错误: 'Server error', 输出达到上限: 'Output limit reached',
    云服务凭据无效: 'Invalid cloud credentials', 未知错误: 'Unknown error',
  }
  return t(activity, activity.replace('正在重试', 'Retrying').replace(/· (.+)（(.+)）$/, (text, reason, status) =>
    !reasons[reason] ? text : '· ' + reasons[reason] + ' (' + (status === '无响应' ? 'No response' : status) + ')'))
}

export function activityLabel(row: Pick<SessionRow, 'state' | 'activity' | 'agentCount' | 'stalled'> & Partial<SessionRow>) {
  const retry = retryLabel(row.activity)
  if (retry) return retry
  if (row.activity === 'waitingForAgents') return row.agentCount == null ? t('等待子代理', 'Waiting for subagents')
    : t('等待子代理 · ' + row.agentCount + ' 个', 'Waiting for subagents · ' + row.agentCount)
  if (row.stalled && !row.activity) return t('等待执行端响应', 'Waiting for provider response')
  const steps: Record<string, string> = {
    run_command: t('执行命令', 'Executing command'), write_file: t('修改文件', 'Editing files'),
    read_file: t('读取文件', 'Reading files'), search_web: t('搜索网页', 'Searching the web'), manage_task: t('管理任务', 'Managing tasks'),
    mcpToolCall: t('正在调用工具', 'Using a tool'), dynamicToolCall: t('正在调用工具', 'Using a tool'),
    collabAgentToolCall: t('正在协作', 'Collaborating'), webSearchCall: t('搜索网页','Searching the web'),
    commandExecution: t('执行命令', 'Executing command'), fileChange: t('修改文件', 'Editing files'),
    reasoning: t('思考中', 'Reasoning'), agentMessage: t('生成回复', 'Writing reply'),
    webSearch: t('搜索网页', 'Searching the web'), plan: t('更新计划', 'Updating plan'),
    queued: t('等待执行', 'Queued'), starting: t('正在启动', 'Starting'), running: t('正在执行', 'In progress'),
    waiting: t('等待回答', 'Awaiting response'), responding: t('正在发送决定', 'Sending decision'),
    stopped: stateLabel('stopped', states.stopped)
  }
  if (row.checkpoint === 'pending') return t('正在整理变更', 'Saving changes')
  if (row.checkpoint === 'failed') return t('检查点失败', 'Checkpoint failed')
  if (row.state === 'unknown') return sessionStateLabel(row)
  if (row.activity) return steps[row.activity] ?? steps[row.state] ?? stateLabel(status(row.state), states[status(row.state)])
  if (row.state === 'failed') return row.failure && summary(row.failure) || t('执行失败', 'Execution failed')
  return steps[row.state] || mergeLabel(row.merge ?? '') || '—'
}

export function isLive(row: SessionRow) {
  return !!row.pending || ['queued', 'starting', 'running', 'waiting', 'responding'].includes(row.state)
}

export function pending(row: SessionRow) {
  return row.merge === 'ready' && row.state !== 'waiting' ? 0 : row.pending
}

export function matches(row: SessionRow, filter: string) {
  if (filter === 'review') return row.state === 'unknown'
  return filter === 'waiting' ? pending(row) > 0 : filter === 'grid' || status(row.state) === filter
}

export type Nested = SessionRow & { depth: number }
export function groups(rows: SessionRow[], by = (r: SessionRow) => r.run) {
  return [...Map.groupBy(rows, by)].map(([run, sessions]) => {
    const ids = new Set(sessions.map(s => s.session))
    const children = Map.groupBy(sessions, r => r.parentSessionId && ids.has(r.parentSessionId) ? r.parentSessionId : null)
    const nested: Nested[] = []
    function add(parent: string | null, depth: number) {
      for (const row of children.get(parent) ?? []) {
        nested.push({ ...row, depth })
        add(row.session, depth + 1)
      }
    }
    add(null, 0)
    return { run, title: run, rows: nested }
  })
}

export function decisionId(d: Decision) {
  return JSON.stringify([d.attemptId, d.requestId, d.revision])
}

export function rowKey(row: SessionRow) {
  return JSON.stringify([row.run, row.session])
}

const tasks = new Map<string, TaskInfo>()

// Only a fresh taskInfo response registers the turn roots for this visit.
export function sessionDetail(id: string, fresh?: TaskInfo) {
  const detail = fresh ?? tasks.get(id)
  if (detail) {
    tasks.delete(id)
    tasks.set(id, detail)
    if (tasks.size > 30) tasks.delete(tasks.keys().next().value!)
  }
  return { detail, authorized: !!fresh }
}

class Channel {
  private listeners = new Set<() => void>()
  private pending = false
  private revision = 0

  snapshot = () => this.revision
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  change() {
    this.revision++
    if (!this.listeners.size || this.pending) return
    const notify = () => {
      this.pending = false
      for (const listener of this.listeners) listener()
    }
    if (typeof requestAnimationFrame === 'function') {
      this.pending = true
      requestAnimationFrame(notify)
    } else notify()
  }
}

export class View {
  readonly changes = new Channel()
  taskRevision = 0
  earlier?: string
  syncedAt?: number
  turns = new Map<string, SessionTurn>()
  commands = new Map<string, string>()
  blocks = new Map<string, MessageBlock>()
  outputs = new Map<string, CommandOutput>()
  requests = new Map<string, Decision>()
  cleaned = false
  scroll?: number
  pane: { scroll?: number } = {}

  decisions(attempt: string) {
    return [...this.requests.values()].filter(d => d.attemptId === attempt)
  }

  block(update: MessageBlock) {
    const id = blockId(update)
    const prior = this.blocks.get(id)
    const next = mergeBlock(prior, update)
    if (!next) return false
    if (next === prior) return
    this.blocks.set(id, next)
    return true
  }
}

export type TreeRun = OrchestrationRun & { number: string; rows: SessionRow[] }
export type Master = { id: string; title: string; source?: OrchestrationRun['source']; runs: TreeRun[]; row?: SessionRow }

// Cached views survive navigation. Background sessions receive no detail frames.
export class Overview {
  readonly runs = new Map<string, OrchestrationRun>()
  readonly agents = new Map<string, Map<string, NativeAgent>>()

  tree(rows: SessionRow[]) {
    const byId = new Map(rows.map(row => [row.session, row]))
    const groups = Map.groupBy(rows, row => JSON.stringify([row.masterSessionId, row.run]))
    const masters = new Map<string, Master>()
    const numbers = new Map<string, number>()
    for (const [key, run] of this.runs) {
      if (groups.get(key)?.some(continuation)) continue
      const number = (numbers.get(run.masterSessionId) ?? 0) + 1
      numbers.set(run.masterSessionId, number)
      const members = groups.get(key)
      if (!members) continue
      const id = run.masterSessionId
      const row = byId.get(id)
      const master: Master = masters.get(id) ?? { id, row, title: row?.title ?? run.masterTitle ?? run.title ?? ((run.source ?? 'CLI') + ' · ' + id.slice(0, 8)), runs: [] }
      if (!master.source || master.source === 'MCP' || master.source === 'CLI') master.source = run.source ?? master.source
      master.runs.push({ ...run, number: String(number).padStart(2, '0'), rows: members })
      masters.set(id, master)
    }
    for (const master of masters.values()) master.runs.reverse()
    const standalone = rows.filter(row => (continuation(row) || !row.masterSessionId && !masters.has(row.session)) && !row.reused)
    // Overview snapshots retain insertion order. A continuation replaces the
    // current turn (including startedAt), but doesn't move its original key.
    const creation = new Map<string, number>()
    rows.forEach((row, index) => {
      for (const id of [row.session, row.masterSessionId]) if (id && (!creation.has(id) || row.createdAt && row.createdAt < creation.get(id)!)) creation.set(id, row.createdAt ?? index)
    })
    return { masters, standalone, creation }
  }

  private listChanges = new Channel()
  private agentChanges = new Map<string, Channel>()
  subscribeList = this.listChanges.subscribe
  listSnapshot = this.listChanges.snapshot

  subscribeSession(id: string) { return this.view(id).changes.subscribe }
  sessionSnapshot(id: string) { return this.view(id).changes.snapshot() }

  private agentChannel(id: string) {
    if (!this.agentChanges.has(id)) this.agentChanges.set(id, new Channel())
    return this.agentChanges.get(id)!
  }

  subscribeAgents(id: string) { return this.agentChannel(id).subscribe }
  agentSnapshot(id: string) { return this.agentChannel(id).snapshot() }

  private rows = new Map<string, SessionRow>()
  private records?: SessionRow[]
  private views = new Map<string, View>()
  online?: boolean
  ready = false

  view(id: string) {
    if (!this.views.has(id)) this.views.set(id, new View())
    return this.views.get(id)!
  }

  list() {
    return this.records ??= [...this.rows.values()]
  }

  apply(event: SessionEvent) {
    if (event.kind === 'offline' || event.kind === 'online') {
      const online = event.kind === 'online'
      if (this.online === online) return
      this.online = online
      this.listChanges.change()
      return
    }
    if (event.kind === 'projection' && !event.session) {
      const wasOnline = this.online
      this.online = true
      if (event.agentTurn) {
        const agents = this.agents.get(event.agentTurn) ?? new Map<string, NativeAgent>()
        let changed = event.reset && agents.size > 0
        if (event.reset) agents.clear()
        for (const { item } of event.items) if (item.kind === 'nativeAgent') {
          agents.set(item.value.agentId, item.value)
          changed = true
        }
        this.agents.set(event.agentTurn, agents)
        if (changed) this.agentChannel(event.agentTurn).change()
        if (!wasOnline) this.listChanges.change()
        return
      }
      if (!event.reset && !event.items.some(({item}) => item.kind === 'sessionSummary' || item.kind === 'orchestrationRun')) {
        if (!wasOnline) this.listChanges.change()
        return
      }
      if (event.reset) {
        this.ready = true
        this.rows.clear()
        this.runs.clear()
      }
      for (const { item } of event.items) {
        if (item.kind === 'orchestrationRun') this.runs.set(JSON.stringify([item.value.masterSessionId, item.value.run]), item.value)
        if (item.kind === 'sessionSummary') {
          const row = item.value
          const provider = row.provider.replace(/--svc-[0-9a-f]{12}$/, '')
          const key = rowKey(row)
          // Queue edits republish the summary without advancing its activity timestamp.
          const view = this.views.get(row.session)
          if (view && this.rows.get(key)?.updatedAt === row.updatedAt) view.taskRevision++
          this.rows.set(key, provider === row.provider ? row : {
            ...row, provider, bindingRoute:row.provider,
            title:row.title.endsWith(' · ' + row.provider) ? row.title.slice(0,-row.provider.length) + provider : row.title,
          })
        }
      }
      if (event.reset) {
        const ids = new Set([...this.rows.values()].map(r=>r.session))
        for (const id of this.views.keys()) if (!ids.has(id)) this.views.delete(id)
      }
      this.records = undefined
      this.listChanges.change()
      return
    }
    const view = this.view(event.session!)
    view.syncedAt = Date.now()
    if (event.kind === 'block') {
      const changed = view.block(event.block)
      if (changed === false) return 'gap'
      if (!changed) return
    }
    if (event.kind === 'output') {
      const { commandId } = event.chunk
      const output = view.outputs.get(commandId) ?? new CommandOutput()
      const offset = output.offset
      output.append(event.chunk)
      if (offset === output.offset && view.outputs.has(commandId)) return
      view.outputs.set(commandId, output)
    }
    if (event.kind === 'projection') {
      let changed = event.reset
      if (event.reset) {
        view.earlier = event.earlier
        view.turns.clear()
        view.commands.clear()
        view.requests.clear()
        view.blocks.clear()
      }
      for (const { item } of event.items) {
        if (item.kind === 'sessionTurn') {
          view.turns.set(item.value.turnId, item.value)
          view.taskRevision++
          changed = true
        }
        if (item.kind === 'artifact') {
          changed = true
          if (item.value.kind === 'output' && item.value.turnId) view.commands.set(item.value.ref, item.value.turnId)
        }
        if (item.kind === 'block' && view.block(item.value)) changed = true
        if (item.kind === 'decision') {
          view.requests.set(decisionId(item.value), item.value)
          changed = true
        }
      }
      if (!changed) return
    }
    view.changes.change()
  }
}

const idle = () => () => {}

export function useSessionView(model: Overview, id: string): View
export function useSessionView(model: Overview, id?: string): View | undefined
export function useSessionView(model: Overview, id?: string) {
  useSyncExternalStore(id ? model.subscribeSession(id) : idle, () => id ? model.sessionSnapshot(id) : 0)
  return id ? model.view(id) : undefined
}
