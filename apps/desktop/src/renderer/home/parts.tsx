import { getNoted } from '../list-sync'
import { Acknowledgement } from '../Acknowledgement'
import { QuickReply } from '../quick-reply'
import { quickKey, quickRoute } from '../../ports'
import { attentionFor, reminderId } from '@clef/contracts'
import { Check, ChevronRight, Layers, StatusDot, type DotState } from '@clef/desktop-ui'
import type { DesktopNotice, QuickNotice, TurnChanges } from '@clef/contracts'
import type { DesktopApi, Route, SessionRow } from '../../ports'
import { stateCount, states, type Overview, type TreeRun } from '../model'
import { stateLabel, t } from '../language'
import { dot, runName, sessionRoute } from '../tree'

export type HomeData = {
  tree: ReturnType<Overview['tree']>
  records: SessionRow[]
  notices: DesktopNotice[]
  needs: ReturnType<typeof collectNeeds>
  navigate(route: Route): void
}

export type Away = NonNullable<Awaited<ReturnType<DesktopApi['awayActivity']>>>

export function decisions(notices: DesktopNotice[], noted = getNoted(), includeMerges = false) {
  return notices.filter(n => n.decision && !noted.includes(reminderId(n.decision)) && (includeMerges || n.decision.prompt.kind !== 'worktree'))
}

// rows already excludes archived sessions, including inherited archive flags.
export function collectNeeds(notices: DesktopNotice[], rows: SessionRow[], quickNotices: QuickNotice[], noted: string[]) {
  const pending = decisions(notices, noted).sort((a, b) => b.decision!.requestedAt - a.decision!.requestedAt)
  const merges = notices.filter(n => n.decision?.prompt.kind === 'worktree' && !noted.includes(reminderId(n.decision)))
  const conflicts = rows.flatMap(row => {
    if (row.reused || row.merge !== 'conflict') return []
    const { key } = attentionFor(row, noted)
    return key && !noted.includes(key) ? [{ row, key }] : []
  })
  const quickReplies = quickNotices.filter(q => !noted.includes(quickKey(q.id)))
  const alerts = notices.filter(n => !n.decision && n.delivery.payload.kind !== 'completed')
  const pendingCount = pending.length + merges.length + conflicts.length + quickReplies.length
  return { pending, merges, conflicts, quickReplies, alerts, pendingCount, count: pendingCount + alerts.length }
}

export function AttentionRows({ needs, navigate, mergeOnly }: Pick<HomeData, 'needs' | 'navigate'> & { mergeOnly?: boolean }) {
  return <>
    {!mergeOnly && needs.quickReplies.map(q => <div className="work-row" key={quickKey(q.id)}>
      <div className="work-body">
        <div className="home-line">
          <span className="home-state pill">{t('快捷询问', 'Quick question')}</span>
          <button className="work-name clip" onClick={() => navigate(quickRoute(q))}>{q.title}</button>
          <ClockTime at={q.at}/>
        </div>
        <div className="work-summary">{q.heading && <strong>{q.heading} · </strong>}{q.body}</div>
        <QuickReply question={{ options: q.options }} body={q.body} row={{ session: q.sessionId, attempt: q.attemptId }} enabled live/>
      </div>
      <Acknowledgement id={quickKey(q.id)}/>
    </div>)}
    {needs.conflicts.map(({ row, key }) => <div className="work-row" key={key}>
      <button className="work-body home-line" onClick={() => navigate({ ...sessionRoute(row), turnId: row.turnId })}>
        <span className="home-state pill">{t('合并冲突', 'Merge conflict')}</span>
        <b className="work-name clip">{row.title}</b>
      </button>
      <Acknowledgement id={key}/>
    </div>)}
  </>
}

export function awayRequests(away: Away, notices: DesktopNotice[], noted = getNoted()) {
  return decisions(notices, noted).filter(({ decision }) => decision!.requestedAt >= away.from && decision!.requestedAt <= away.to)
}

export function time(at: number) {
  const date = new Date(at)
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

export function ClockTime({ at }: { at?: number }) {
  return at !== undefined && <time title={new Date(at).toLocaleString(globalThis.document?.documentElement.lang)}>{time(at)}</time>
}

export function Path({ tree, row }: { tree: HomeData['tree']; row?: SessionRow }) {
  const master = tree.masters.get(row?.masterSessionId ?? '')
  const run = master?.runs.find(r => r.run === row?.run)
  return <span className="home-path"><Layers size={14}/><span className="clip">{master?.title ?? row?.masterSessionId ?? t('独立会话', 'Standalone')}</span>
    {run && <><ChevronRight size={12}/>Run {run.number}</>}</span>
}

export function State({ state, badge }: { state: DotState; badge?: boolean }) {
  return <span className={'home-state ' + state + (badge ? ' pill' : '')}>
    <StatusDot state={state}/>{stateLabel(state, states[state])}
  </span>
}

const order: DotState[] = ['completed', 'running', 'waiting', 'failed', 'stopped', 'queued']

export function Progress({ run }: { run: TreeRun }) {
  const states = run.rows.map(dot).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return <span className="run-progress">{states.map((state, i) => <StatusDot key={i} state={state}/>)}</span>
}

export function RunStatus({ run }: { run: TreeRun }) {
  const states = run.rows.map(dot)
  return <div className="home-progress">
    <div className="panel-row"><span className="clip">{runName(run)}</span><small>{t('完成 ', '')}{run.completed}/{run.total}{t('', ' done')}</small></div>
    <Progress run={run}/>
    <small>{order.filter(state => state !== 'completed' && states.includes(state))
      .map(state => states.filter(s => s === state).length + stateCount(state)).join('　·　')}</small>
  </div>
}

export function AwayCounts({ away, requests, bar }: { away: Away; requests: number; bar?: boolean }) {
  const counts = [
    ['completed', bar ? t(' 个已完成', ' completed') : t('已完成', 'Done'), away.items.filter(i => i.kind === 'completed').length],
    ['failed', bar ? t(' 个失败', ' failed') : t('失败', 'Failed'), away.items.filter(i => i.kind === 'failed').length],
    ['waiting', bar ? t(' 个等待你', ' need you') : t('等待你', 'Needs you'), requests]
  ] as const
  return <span className="away-counts">{counts.map(([state, label, count]) =>
    <span key={state}><StatusDot state={state}/>{bar ? count + label : <>{label}<b>{count}</b></>}</span>)}</span>
}

export function providerName(provider: string) {
  return provider === 'agy' ? 'Antigravity' : provider === 'claude' ? 'Claude Code' : provider === 'codex' ? 'Codex' : provider
}

export function DiffCount({ files }: { files: TurnChanges['files'] }) {
  return <span className="home-diff">+{files.reduce((n, f) => n + (f.additions ?? 0), 0)}
    <span>−{files.reduce((n, f) => n + (f.deletions ?? 0), 0)}</span></span>
}

export function StopTask({ row }: { row: SessionRow }) {
  return <button className="home-key stop-task" aria-label={t('停止任务', 'Stop task')}
    onClick={() => window.clef.taskAction({ kind: 'stop', target: { sessionId: row.session } })}><i/></button>
}

export function Wave() {
  return <span className="home-stamp wave"><i/><i/><i/></span>
}

export function HomeEmpty({ live, create, navigate }: Pick<HomeData, 'navigate'> & { live?: boolean; create(): void }) {
  return <div className="home-calm">
    <div className="home-orbit">{live ? <Wave/> : <span className="home-stamp"><Check size={25}/></span>}</div>
    <h2>{live ? t('当前没有实时运行的会话', 'No live sessions') : t('所有待办已清空', 'All caught up')}</h2>
    <p>{live ? t('运行中和等待你处理的会话会显示在这里。', 'Running sessions and requests will appear here.') :
      t('当前没有待确认操作或运行中的任务', 'No pending decisions or running tasks')}</p>
    <div className="home-line">
      <button className="home-key" onClick={create}>{t('新建聊天', 'New chat')} <kbd>⌘N</kbd></button>
      <button onClick={() => navigate({ panel: live ? 'home' : 'live' })}>{live ? t('返回工作台', 'Back to workbench') : t('查看实时会话', 'View live sessions')}</button>
    </div>
  </div>
}
