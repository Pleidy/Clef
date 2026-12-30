import { ChecklistCard } from './checklist'
import { displayedRequest } from '../ports'
import { sections } from '@clef/desktop-ui/blocks'
import { Running, Dispatch } from './process'
import { AgentPage } from './subagents'
import { useFileViewer } from './file-viewer'
import { turnFile } from './turn-files'
import { RichText } from './prompt'
import './chat.css'
import { createPortal } from 'react-dom'
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { blockingDecision, type DecisionResult, type DesktopNotice, type MergePreview, type TurnChanges } from '@clef/contracts'
import { startupHint, type Route, type SessionRow, type TaskInfo, type TurnActivity, type WorkAction } from '../ports'
import type { TurnAction } from './diff'
import { t } from './language'
import { activityLabel, checkLabel, mergeLabel, decisionId, sessionStateLabel, type View } from './model'
import { Elapsed, Icon, Provider, Virtual, type ListItem } from './ui'
import { DecisionCard, Requests, Result } from './decision'
import { act as taskAction, Reply, type OpenTask } from './task'
import { perform } from './actions'
import { Handoff, tokens } from './turn-cards'
import { TurnContent, FailureActions } from './turn-content'
import { displayModel, draftFor, Ellipsis, StatusDot } from '@clef/desktop-ui'
import { childrenOf } from './child-model'
import { childSessions, ChildrenButton, useSessionAgents } from './children'
import type { Overview } from './model'
import { SessionPanel } from './panel'
import { useCompact, type Selection } from './shell'
import { Connection, Failure, LastSync, Loading, Unsent, useNetwork } from './states'
import type { FileLocation } from './files'
import './session.css'
import { PaneHeading, PaneModel, type PaneProgress } from './home/pane'

const TerminalPanel = lazy(() => import('./terminal-panel'))

const Merge = lazy(() => import('./merge'))
const Restore = lazy(() => import('./diff').then(m => ({ default: m.Restore })))

export function stallHint(row: SessionRow) {
  if (row.repeatedCommand) {
    const { times, command } = row.repeatedCommand
    return t('同一条命令执行了 ' + times + ' 次', 'Same command ran ' + times + ' times') + ' · ' + command
  }
  return t('执行端已连续 5 分钟没有返回事件', 'No provider events for 5 minutes')
}

function Timeline({ authorized, reading, onProgress, latest, onVisible, pendingChildren, onLink, interrupted, disconnected, browse, selection, view, visible, row, detail, open, inspect, target, onAgent, onFiles, running, waiting }: {
  latest?: {turnId:string; activity:TurnActivity}; onVisible(visible:boolean):void; onProgress?(progress: PaneProgress): void
  authorized: boolean; reading?: boolean; pendingChildren?: SessionRow[]; onLink(href: string): void; interrupted: boolean; disconnected: boolean; browse?(file: FileLocation): void
  running:boolean; waiting:boolean; selection?: Selection; target?: Route; onAgent(id: string): void; onFiles(files: TurnChanges['files']): void
  view: View; row: SessionRow; visible: boolean; detail?: TaskInfo; open: OpenTask; inspect?(action: TurnAction): void
}) {
  const compact = useCompact()
  const phases: Record<string, string> = {
    queued: row.workspaceOwner ? '' : t('已排队', 'Queued'),
    waiting: t('执行端正在等待回答', 'Waiting for your response'), responding: t('正在发送决定', 'Sending decision'),
    interrupted: t('执行中断 · 待核对', 'Interrupted · Review needed'), stopped: t('已中断', 'Interrupted'), unknown: sessionStateLabel({ state: 'unknown' })
  }
  const items: ListItem[] = []
  const step = (key: string, title: string, text?: string) => {
    items.push({ key, search: () => text ? [text] : [], height: text ? 94 : 46, content: <div className="step">
      <div className="flex">{title === phases.stopped || title === phases.interrupted ? <StatusDot state="stopped"/> :
        <Icon name={title === phases.unknown ? 'review' : text ? 'chat' : 'check'}/>}<strong>{title}</strong></div>
      {text && <RichText text={text} onLink={onLink}/>}
    </div> })
  }
  const from = view.earlier
  const focus = target?.turnId ?? row.turnId
  const outside = !!(target?.turnId || row.reused) && !view.turns.has(focus)
  useEffect(() => {
    if (from && visible && !disconnected && outside) void window.clef.moreHistory(row.session, focus)
  }, [from, visible, disconnected, outside, row.session, focus])
  if (from && !disconnected) items.push({ key: 'history/' + from, height: 38, content:
    <button className="link" onClick={() => void window.clef.moreHistory(row.session, from)}>
      {t('加载更早的对话', 'Load earlier messages')}</button> })
  const blocks = Map.groupBy([...view.blocks], ([, block]) => block.turnId)
  const pendingTurns = new Set([...view.requests.values()].filter(d=>d.prompt.kind !== 'worktree' &&
    (d.state.status === 'pending' || d.state.status === 'decided')).map(d=>d.turnId))
  const records = Map.groupBy([...view.requests.values()].filter(d => d.prompt.kind !== 'worktree' &&
    (d.state.status === 'delivered' || d.state.status === 'void')), d => d.turnId)
  const commands = Map.groupBy([...view.commands], ([, turn]) => turn)
  const history = detail && new Map(detail.info.turns.map(turn => [turn.turnId, turn]))
  const replies = new Set<string>()
  const dispatches = new Map<string, SessionRow[]>()
  if (selection?.master?.id === row.session) {
    const turns = [...view.turns.values()].filter(turn => turn.attemptId === row.attempt)
    for (const child of childrenOf(selection.master)) {
      const turn = turns.findLast(turn => (turn.startedAt ?? 0) <= (child.createdAt ?? 0)) ?? turns[0]
      if (!turn) continue
      const list = dispatches.get(turn.turnId) ?? []
      list.push(child)
      dispatches.set(turn.turnId, list)
    }
  }
  let first = true
  for (const turn of view.turns.values()) {
    if (history && !history.has(turn.turnId)) continue
    if (turn.turnId !== target?.turnId && turn.attemptId !== row.attempt) continue
    const id = turn.turnId
    const phase = turn.progress.at(-1)!
    const hint = turn.result && (phase === 'unknown' || phase === 'failed') ? startupHint(turn.result, t) : undefined
    const paused = interrupted && id === row.turnId && !hint
    const inHeading = phase === 'running' && (selection?.master || !inspect) || phase === 'waiting' && (!inspect || row.pending)
    const interruptedPhase = phase === 'stopped' || history?.get(id)?.status === 'interrupted'
    if (!interruptedPhase && !paused && !hint && phases[phase] && !inHeading) step(id + '/phase', phases[phase])
    const messages = (blocks.get(id) ?? []).map(([, block]) => block)
      .filter(b => b.kind !== 'reasoningSummary' || !b.blockId.startsWith('content:'))
    for (const block of messages) if (block.kind === 'text') replies.add(id + '/' + block.messageId)
    const outputs = new Map((commands.get(id) ?? []).map(([commandId]) => [commandId, view.outputs.get(commandId)] as const))
    const failed = phase === 'failed' || !!hint && turn.result !== 'review'
    const handoff = selection?.master && selection.master.id !== row.session && selection.run && (phase === 'completed' || phase === 'failed')
      ? (activity?: TurnActivity) => <Handoff onLink={onLink} master={selection.master!} run={selection.run!} navigate={selection.navigate}
          turn={turn} row={row} detail={detail} verification={activity?.verification}/> : undefined
    const entry = history?.get(id)
    const questions = [displayedRequest(entry?.input ?? '', row.title).text, ...entry?.steers?.map(m => m.prompt) ?? []].filter(Boolean)
    if (onProgress && id === row.turnId && !first) items.push({key:id + '/current', height:26,
      content:<div className="clear-line">{t('本轮对话','Current turn')}</div>})
    const children = dispatches.get(id)
    const dispatch = children && selection && <Dispatch rows={children} navigate={selection.navigate}/>
    const active = running && id===row.turnId
    items.push({ key: id, live: phase === 'running' || phase === 'waiting' || phase === 'responding', reply: messages.some(b => b.kind === 'text'), activity: authorized && !!detail, questions, search: () => sections(messages).map(m => m.text), height: 185, content: <TurnContent currentActivity={id===latest?.turnId ? latest.activity : undefined} targeted={target?.turnId === id} stepId={target?.turnId === id ? target.stepId : undefined} onLink={onLink} master={inspect && first && selection?.master?.id !== row.session ? selection?.master?.title : undefined}
      pending={pendingTurns.has(id)} records={records.get(id)} onProgress={id === row.turnId ? onProgress : undefined}
      handoff={handoff} compact={compact} open={open} inspect={inspect} row={row}
      turn={turn} agentId={target?.turnId === id ? target.agentId : undefined} messages={messages} outputs={outputs}
      detail={detail} visible={authorized} onAgent={onAgent} running={active} dispatch={dispatch} onFiles={id === row.turnId ? onFiles : undefined}/> })
    if (interruptedPhase && !paused && !hint) step(id + '/phase', phase === 'stopped' ? phases.stopped : phases.interrupted)
    first = false
    if (dispatch && !active) items.push({key:id+'/dispatch',height:90,content:dispatch})
    if (failed) {
      const current=id===row.turnId && !row.reused && row.origin!=='provider'
      items.push({ key: id + '/failure', height: current ? 110 : 34, content: <Failure current={current}
        text={turn.result ?? (id === row.turnId ? row.failure : undefined) ?? ''} turnId={id} browse={browse}>
          {inspect && detail && history?.has(id) && <FailureActions {...{ row, turn, detail, open }} navigate={selection?.navigate}/>}
        </Failure> })
    } else if (paused) {
      items.push({ key: id + '/interrupt', height: 34, content: <div className="flex turn-activity">
        <StatusDot state="stopped"/>{t('执行端连接已中断。联网后可继续此会话。', 'Provider connection interrupted. Resume when you’re online.')}
      </div> })
    } else if (!handoff && turn.result && turn.result !== phases[phase] && !messages.some(block => block.kind === 'text')) {
      step(id + '/summary', t('执行结果', 'Result'), hint ?? turn.result)
    }
    const plan = id===row.turnId && latest?.turnId===id && latest.activity.plan?.steps.length &&
      entry && ['running','waiting','responding'].includes(entry.status) ? latest.activity.plan : undefined
    if (!active && !plan && phase === 'running' && row.stalled && !disconnected) items.push({ key: id + '/activity', height: 34,
      content: <div className="flex turn-activity"><StatusDot state={row.stalled ? "waiting" : "running"}/>{activityLabel(row)}</div> })
    if (turn.checks === 'passed' && !handoff) step(id + '/checks', checkLabel(turn.checks))
    if (plan && !active) items.push({key:id+'/plan',height:230,content:<ChecklistCard plan={plan} onVisible={onVisible}/>})
  }
  if (waiting || running && !view.turns.has(row.turnId)) items.push({key:'running',height:32,
    content:<Running label={waiting ? t('等待子会话','Waiting for children') : undefined} start={running ? row.startedAt : undefined}/>})
  const requests = new Set<string>()
  for (const request of view.decisions(row.attempt)) if (blockingDecision(request, row.state)) requests.add(decisionId(request))
  for (const child of pendingChildren ?? []) for (const id of child.pendingKeys ?? []) requests.add(id)
  return <Virtual reading={reading} load={from && !disconnected ? () => {
    void window.clef.moreHistory(row.session, detail?.info.turns[0]?.turnId ?? from)
  } : undefined} className="timeline" arrivals={{ replies: [...replies], requests }} items={items} target={target} position={inspect ? view : view.pane} follow/>
}

function FileStats({ files, edit }: { files: NonNullable<MergePreview['files']>; edit?(path: string): void }) {
  const totals = files.reduce((acc, f) => [acc[0] + (f.additions ?? 0), acc[1] + (f.deletions ?? 0)], [0, 0])
  return <>
    <div className="flex stats">{files.length} {t('个文件', 'files')}<span className="stretch"/>
      <b className="completed">+{totals[0]}</b><b className="failed">−{totals[1]}</b></div>
    {files.map(f => <div className="flex file" key={f.path}><Icon name="file" size={14}/>
      {edit ? <button title={f.path} onClick={() => edit(f.path)}>{f.from && f.from + ' → '}{f.path}</button> :
        <span title={f.path}>{f.from && f.from + ' → '}{f.path}</span>}<span className="stretch"/>
      {f.possible && <small>{t('可能混入', 'Possibly unrelated')}</small>}
      {f.additions === null ? t('二进制', 'Binary') : <><small className="completed">+{f.additions}</small><small className="failed">−{f.deletions}</small></>}
    </div>)}
  </>
}

function Workspace({ row, view, detail, inspect, children, onLink }: {
  onLink(href: string): void
  children: ReactNode
  row: SessionRow; view: View; detail?: TaskInfo; inspect(action: TurnAction): void
}) {
  const href = (path: string) => turnFile(row.projectId, path, detail?.checkoutRoot).href
  const info = view.turns.get(row.turnId)
  const entry = detail?.info.turns.find(turn => turn.turnId === row.turnId)
  const [scope, setScope] = useState<'all'|'last'>('all')
  const changes = info?.changes
  const history = new Map<string, { path: string; turns: NonNullable<typeof info>[] }>()
  const ordered = detail?.info.turns.map(t => view.turns.get(t.turnId)).filter(t => !!t) ?? [...view.turns.values()]
  for (const turn of ordered) for (const f of turn.changes?.files ?? []) {
    const key = JSON.stringify([row.projectId, f.path])
    if (!history.has(key)) history.set(key, { path:f.path, turns:[] })
    history.get(key)!.turns.push(turn)
  }
  const [cleaning, setCleaning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const edit = localStorage.editor ? (path?: string) => {
    void perform({ kind: 'editor.open', sessionId: row.session, turnId: row.turnId, path, editor: localStorage.editor })
      .catch(() => setMessage(t('无法用默认编辑器打开', 'Cannot open in the default editor')))
  } : undefined
  async function cleanup() {
    setBusy(true)
    try {
      const result = await window.clef.sessionAction({ kind: 'cleanupWorktree', sessionId: row.session })
      if (result.state === 'completed') view.cleaned = true
      setMessage(result.state === 'completed' ? t('工作树已移除，分支已保留。', 'Worktree removed. Branch retained.') :
        result.reason === 'worktree-changed' ? t('工作树有变更，无法清理。', 'Worktree has changes and cannot be removed.') :
        result.reason ?? t('结果待核对', 'Result unknown'))
    } catch { setMessage(t('尚未收到引擎回执', 'No receipt from engine')) }
    finally { setBusy(false); setCleaning(false) }
  }
  return <aside className="inspector">
    <section className="session-changes">
      <div className="change-scope">
        <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>{t('本会话','Session')}</button>
        <button aria-pressed={scope === 'last'} onClick={() => setScope('last')}>{t('最新一轮','Latest turn')}</button>
      </div>
      {scope === 'all' ? <>
        <h3>{view.earlier ? t('已加载轮次涉及的文件','Files in loaded turns') : t('本会话涉及的文件','Files in this session')} · {history.size}</h3>
        {Array.from(history, ([key,{ path, turns }]) => <div className="past-change" key={key}>
          <b title={path} className="clip"><a className="link" href={href(path)}
            onClick={event => { event.preventDefault(); onLink(event.currentTarget.href) }}>{path}</a></b>
          {turns.map(turn => {
            const index = detail?.info.turns.findIndex(entry => entry.turnId === turn.turnId) ?? -1
            const restored = detail?.info.turns[index]?.restored
            return <button key={turn.turnId} className="link" onClick={() => inspect({ kind:'diff', turn, restored })}>
              {index >= 0 ? t('第 ' + (index+1) + ' 轮','Turn ' + (index+1)) : t('查看差异','View diff')}
              {turn.changes?.files.some(f => f.path === path && f.possible) && t(' · 可能混入', ' · Possibly unrelated')}
              {restored && t(' · 已撤销',' · Undone')}<Icon name="right" size={13}/></button>
          })}
        </div>)}
        {view.earlier && <p>{t('加载更早的对话可查看其他文件。','Load earlier messages to include older changes.')}</p>}
      </> : <>
        <h3>{t('最新一轮的变更','Changes in latest turn')}</h3>
        {changes && entry ? <FileStats files={changes.files} edit={path => onLink(href(path))}/> : <p>{t('暂无变更记录','No changes recorded')}</p>}
      </>}
    </section>
    <section><h3>{t('会话信息', 'Session info')}</h3>
      <dl>
        <dt>{t('执行端', 'Provider')}</dt><dd><Provider id={row.provider}/></dd>
        <dt>{t('模型', 'Model')}</dt><dd>{row.model ? displayModel(row.model) : '—'}</dd>
        {detail?.usage?.totals?.input != null && detail.usage.totals.output != null && <><dt>{t('累计用量','Total usage')}</dt><dd>{tokens(detail.usage.totals.input + detail.usage.totals.output)}</dd></>}
        <dt>{t('最新一轮用时', 'Latest turn')}</dt><dd><Elapsed row={{ ...row, providerEndedAt: info?.providerEndedAt ?? row.providerEndedAt }}/></dd>
        <dt>{t('运行', 'Run')}</dt><dd>{row.run}</dd>
      </dl>
    </section>
    <section>
      <h3 className="flex"><Icon name="folder"/>{t('工作区', 'Workspace')}
        {edit && <button className="link" onClick={() => edit()}>{t('用编辑器打开', 'Open in editor')}</button>}
      </h3>
      {row.projectRoot && <p>{row.projectRoot}</p>}
      <p>{row.projectId}</p>
      <dl><dt>{t('检查点', 'Checkpoint')}</dt>
        <dd>{info ? { pending: t('正在整理变更', 'Saving'), committed: t('已提交', 'Committed'), failed: t('提交失败', 'Failed'), none: t('无', 'None') }[info.checkpoint] : '—'}</dd>
        {changes && <><dt>{t('提交', 'Commit')}</dt><dd><code title={changes.commit}>{changes.commit.slice(0, 9)}</code></dd></>}
        {info && mergeLabel(info.merge) && <><dt>{t('状态', 'Status')}</dt><dd>{mergeLabel(info.merge)}</dd></>}
      </dl>
      {changes && entry && <>
        <small>{t('最新一轮', 'Latest turn')}</small>
        {entry.restored && <small>{t('已撤销', 'Undone')}</small>}
        {changes.files.length > 0 && <button className="link" onClick={() => inspect({ kind: 'diff', turn: info!, restored: entry.restored })}>
          {t('查看差异', 'View diff')} <Icon name="right" size={13}/></button>}
      </>}
      {children}
      {!view.cleaned && (info?.merge === 'discarded' || info?.merge === 'merged') && (cleaning ? <>
        <p>{t('移除工作树目录，保留分支和提交。', 'Remove the working directory and keep the branch and commits.')}</p>
        <div className="flex actions">
          <button disabled={busy} onClick={() => setCleaning(false)}>{t('取消', 'Cancel')}</button>
          <button disabled={busy} className="danger" onClick={cleanup}>{t('确认清理', 'Confirm removal')}</button>
        </div>
      </> : <button className="link" onClick={() => setCleaning(true)}>{t('清理工作树', 'Remove worktree')}</button>)}
      {message && <p role="status">{message}</p>}
    </section>
  </aside>
}

function ChildRequests({ rows, items, open }: { rows: SessionRow[]; items: DesktopNotice[]; open: OpenTask }) {
  return items.map(({ decision, delivery, title }) => {
    const child = rows.find(r => r.session === delivery.sessionId)
    if (!child || !decision || decision.prompt.kind==='worktree') return null
    return <div key={delivery.resultId}>
      <button className="link" onClick={() => open(child.run, child.session)}>{t('子任务', 'Child task')} · {title} →</button>
      <DecisionCard decision={decision} row={child}/>
    </div>
  })
}

export type SessionProps = {
  beside?: boolean; panel?(shown: boolean): void; indexes?: Overview
  disconnected?: boolean; terminal?(): void; file?: FileLocation; browse?(file?: FileLocation): void
  target?: Route; archived?: boolean; right?: boolean; selection?: Selection
  tool?(page: 'manage' | 'files' | 'git' | 'export'): void
  notices?: DesktopNotice[]; runningChildren?: number; pendingChildren?: SessionRow[]; sessions?: SessionRow[]
  view: View; row: SessionRow; visible: boolean; open: OpenTask; pane?: boolean
}

export function SessionPage({ beside, panel, indexes, right, disconnected = false, terminal, file, browse, selection, tool, view, row, visible, open, pane, target, archived, pendingChildren, runningChildren = 0, sessions, notices = [], detail, cached, error, reload }: SessionProps & {
  detail?: TaskInfo; cached?: boolean; error: string; reload(): void
}) {
  const master = selection?.master
  const authorized = visible && !cached && !disconnected
  const agents = useSessionAgents(row, detail, indexes, visible && !pane, authorized)
  const count = childSessions(master, agents).length
  const [focusChildren, focus] = useState(0)
  const [activeTab, tab] = useState('run')
  const viewer = useFileViewer(panel)
  const workspace = detail?.info.workspaceId ?? row.projectId
  useEffect(() => {
    if (file?.path) viewer.open(turnFile(workspace, file.path).href + (file.line ? '#L' + file.line : ''))
    else viewer.select(undefined)
  }, [file])
  function showChildren() {
    viewer.select(undefined)
    browse?.()
    focus(value => value + 1)
    panel?.(true)
  }
  const selected = !!right && activeTab === 'run' && !file && !viewer.active
  const [reviewing, review] = useState<Route>()
  useEffect(() => review(undefined), [target?.turnId])
  const stopped = sessions?.filter(child => !child.reused && child.session !== row.session && child.stoppedBy === row.session && child.state === 'stopped') ?? []
  function resume(child: SessionRow) {
    return taskAction({kind:'resume', sessionId:child.session, attemptId:child.attempt}).catch(e => setMessage(String(e)))
  }
  const [selectedAgent, selectAgent] = useState<string>()
  // Keep the live subscription when Virtual unmounts the latest turn.
  const [latest,setLatest]=useState<{turnId:string; activity:TurnActivity}>()
  const [planVisible,setPlanVisible]=useState(view.scroll === undefined)
  const entry=detail?.info.turns.find(t=>t.turnId===row.turnId)
  const live=!!entry && ['running','waiting','responding'].includes(entry.status)
  useEffect(()=>{
    if (live && authorized) return window.clef.turnActivity(row.turnId,true,activity=>setLatest({turnId:row.turnId,activity}))
  },[live,authorized,row.turnId])
  const currentActivity=live && latest?.turnId===row.turnId ? latest.activity : undefined
  const hiddenPlan = planVisible ? undefined : currentActivity?.plan
  const [summary, setSummary] = useState<PaneProgress>()
  const progress = summary?.turnId === row.turnId ? summary : undefined
  const [liveFiles, setFiles] = useState<TurnChanges['files']>()
  useEffect(() => { setFiles(undefined) }, [row.turnId])
  const online = useNetwork()
  const interrupted = !online && !disconnected && row.state === 'unknown' &&
    detail?.info.turns.find(turn => turn.turnId === row.turnId)?.status === 'interrupted'
  const synced = disconnected ? view.syncedAt : undefined
  const [action, inspect] = useState<TurnAction | { kind: WorkAction | 'conflict'; preview: MergePreview }>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [winner, setWinner] = useState<DecisionResult>()
  const items = view.decisions(row.attempt)
  const request = items.findLast(d => d.prompt.kind === 'worktree' && d.turnId === row.turnId)
  const ready = row.merge === 'ready' && request?.state.status === 'pending'
  const preview = request?.prompt.kind === 'worktree' ? request.prompt.preview : undefined
  const result = items.findLast(d => d.prompt.kind === 'worktree' && d.state.status !== 'pending')?.state
  const resolved = winner ?? (result && 'result' in result ? result.result : undefined)
  async function act(action: WorkAction, preview?: MergePreview) {
    setBusy(true)
    setMessage('')
    try {
      const reply = await window.clef.worktree(row.session, action, preview)
      if (reply.preview) inspect({ kind: action, preview: reply.preview })
      else if (reply.state === 'conflict' && preview) inspect({ kind: 'conflict', preview })
      else inspect(undefined)
      setWinner(reply.decided)
      if (reply.summary === 'stale-preview') setMessage(t('预览已失效，请重新预览。', 'Preview expired. Reopen to review.'))
      else if (!reply.preview) setMessage(mergeLabel(reply.state) ?? reply.summary ?? t('待核对', 'Review'))
    } catch { setMessage(t('待核对 · 尚未收到引擎回执', 'No receipt from engine')) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (target?.preview && ready && request.turnId === target.turnId) void act('merge')
  }, [target, ready, request?.turnId])
  if (action && ('preview' in action || action.kind === 'diff')) {
    return <section className="session"><Suspense><Merge key={action.kind} {...{ row, view, selection, notices, right, visible: authorized, action, act, busy, message }}
      close={() => inspect(undefined)} undo={() => 'turn' in action && inspect({ ...action, kind: 'undo' })}/></Suspense></section>
  }
  const decisions = items.filter(d => d.prompt.kind !== 'worktree' && (d.state.status === 'pending' || d.state.status === 'decided'))
  const childRequests = notices.filter(n => n.decision?.state.status === 'pending' && n.decision.prompt.kind!=='worktree' && pendingChildren?.some(r => r.session === n.delivery.sessionId))
  const pending = [...childRequests.map(n => n.decision!), ...decisions.filter(d => d.state.status === 'pending')]
  const pendingDecision = pane && !!pending.length
  const showProgress = !pane && !pending.length && !row.pending && row.state !== 'waiting'
  decisions.sort((a, b) => Number(b.state.status === 'pending') - Number(a.state.status === 'pending'))
  const usage = detail?.usage?.turns.find(u => u.turnId === row.turnId)
  if (target?.agentId?.startsWith('history/') && selection) return <AgentPage key={target.agentId}
    id={target.agentId.slice(8)} {...{row,master,visible}} right={!!right} navigate={selection.navigate}/>
  return <section data-status={row.state} className={'session' + (pane ? ' pane' : '')}>
    {pane && <PaneHeading {...{ row, selection, open, tool, progress, runningChildren }} plan={hiddenPlan} pending={pending[0]}/>}
    <div className="split">
      <div className="session-column">
      <section className="live">
        {!pane && !beside && document.getElementById('chat-actions') && createPortal(
          <div className="flex">
            <ChildrenButton count={count} selected={selected} show={() => selected ? panel?.(false) : showChildren()}/>
            {synced && <LastSync at={synced}/>}{archived && <small>{t('已归档', 'Archived')}</small>}
            <details><summary aria-label={t('会话操作', 'Session actions')}><Ellipsis size={17}/></summary>
              <div className="shell-pop">
                {master && <button onClick={() => selection?.navigate({ panel:'master', masterSessionId:master.id, runId:selection.run?.run, summary:true })}>{t('任务管理', 'Manage tasks')}</button>}
                {([['manage', t('会话管理', 'Manage')], ['files', t('项目文件', 'Files')],
                ['git', t('提交与 PR', 'Commit & PR')], ['export', t('导出', 'Export')]] as const).map(([page, label]) =>
                <button key={page} onClick={e => { e.currentTarget.closest('details')!.open = false; tool!(page) }}>{label}</button>)}</div>
            </details>
          </div>, document.getElementById('chat-actions')!)}
        {!pane && !beside && (disconnected || !online) && <Connection disconnected={disconnected} open={selection!.navigate}/>}
        {row.stalled && <div className="task-controls" role="status">
          <strong className="amber">{sessionStateLabel(row)}</strong>
          <span className="stall-hint" title={stallHint(row)}>{stallHint(row)}</span>
          <button onClick={() => review({panel:'session',sessionId:row.session,turnId:row.turnId})}>{t('看一下','Inspect')}</button>
          <button onClick={() => void taskAction({ kind: 'stop', target: { sessionId: row.session } }).catch(e => setMessage(String(e)))}>
            {t('停止', 'Stop')}</button>
        </div>}
        {!pane && !view.turns.size && !disconnected && !error ? <Loading selection={selection}/> :
        <Timeline authorized={authorized} latest={latest} onVisible={setPlanVisible} onProgress={pane ? setSummary : undefined} reading={!pane && !beside} pendingChildren={pendingChildren} onLink={pane || beside ? window.clef.openLink : viewer.open} interrupted={interrupted} disconnected={disconnected} browse={browse} selection={selection} onAgent={id=>{selectAgent(id);showChildren()}} onFiles={setFiles} running={showProgress && row.state==='running'} waiting={showProgress && row.state!=='running' && runningChildren>0} target={reviewing && reviewing.turnId === row.turnId ? reviewing : target} view={view} row={row} detail={detail} visible={visible} open={open} inspect={pane ? undefined : inspect}/>}
        {row.origin !== 'provider' && (childRequests.length > 0 || decisions.length > 0) && <Requests pending={pending}>
          {!!pendingChildren?.length && <ChildRequests rows={pendingChildren} items={childRequests} open={open}/>}
          {decisions.map(d => <DecisionCard key={decisionId(d)} decision={d} row={row} pane={pane}/>)}
        </Requests>}
        {(row.state === 'stopped' && row.stoppedBy || stopped.length > 0) && <div className="task-controls">
          {row.state === 'stopped' && row.stoppedBy && <button onClick={() => void resume(row)}>{t('继续','Continue')}</button>}
          {!!stopped.length && <button onClick={() => void Promise.all(stopped.map(resume))}>
            {t('继续全部 ' + stopped.length + ' 个子会话','Continue all ' + stopped.length + ' child sessions')}</button>}
        </div>}
        {message && <p role="status">{message}</p>}
        {error && !disconnected && <p role="alert">{error}</p>}
        {!pendingDecision && (row.origin === 'provider' ? <p className="handled">{t('原生代理 · 仅可查看', 'Native agent · Read only')}</p> :
          <Reply runningChildren={runningChildren} pane={pane} usage={usage} disconnected={disconnected} row={row} info={detail?.info} open={open} sessions={sessions}/>)}
        {pane && (pendingDecision || row.origin === 'provider') && <PaneModel provider={row.provider} model={row.model}/>}
        {!pane && disconnected && <Unsent session={row.session}/>}
      </section>
      {terminal && <Suspense fallback={<div className="ts-panel"/>}><TerminalPanel key={row.projectId} row={row} dismiss={terminal} disconnected={disconnected}/></Suspense>}
      </div>
      {right && selection && <SessionPanel viewer={viewer} checkoutRoot={detail?.checkoutRoot} agents={agents} agentId={selectedAgent ?? target?.agentId} focusChildren={focusChildren} tabChanged={tab}
        close={() => panel?.(false)} file={file} browse={browse} synced={synced} liveFiles={liveFiles} notices={notices} key={row.turnId} row={row} view={view} selection={selection} preview={target?.preview}>
        <Workspace onLink={viewer.open} row={row} view={view} detail={detail} inspect={inspect}>
          {row.origin !== 'provider' && ready && preview && !winner && <div className="ready">
            <div className="flex"><Icon name="branch"/>{preview.branch}</div>
            <div className="flex actions">
              <button className="primary" disabled={busy} onClick={() => act('merge')}>{t('预览合并', 'Preview merge')}</button>
              <button disabled={busy} onClick={() => act('discard')}>{t('放弃', 'Discard')}</button>
            </div>
          </div>}
          {request?.state.status === 'void' && request.state.reason === 'merged-externally' ?
            <p className="completed">{t('已通过其他方式合入', 'Merged externally')}</p> :
            resolved && <Result result={resolved}/>}
          {row.merge === 'conflict' && preview &&
            <button className="link failed" onClick={() => inspect({ kind: 'conflict', preview })}>
              {t('处理合并冲突', 'Resolve merge conflict')}
            </button>}
        </Workspace>
      </SessionPanel>}
    </div>
    {action && <Suspense><Restore key={action.kind} action={action} close={() => inspect(undefined)}
      restoredTurn={() => {
        const refill = action.kind === 'rewind' && action.prompt !== undefined
        if (refill) draftFor(row.session).edit({ prompt: action.prompt })
        inspect(undefined)
        reload()
        if (refill) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.live .du-entry textarea')?.focus())
      }}/></Suspense>}
  </section>
}
