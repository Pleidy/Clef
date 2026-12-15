import { getNoted } from '../list-sync'
import { reminderId } from '@clef/contracts'
import { ChevronRight, Layers, StatusDot, type DotState } from '@clef/desktop-ui'
import type { DesktopNotice } from '@clef/contracts'
import type { DesktopApi, Route, SessionRow } from '../../ports'
import { stateCount, states, type Overview, type TreeRun } from '../model'
import { stateLabel, t } from '../language'
import { dot, runName } from '../tree'

export type HomeData = {
  tree: ReturnType<Overview['tree']>
  records: SessionRow[]
  notices: DesktopNotice[]
  navigate(route: Route): void
}

export type Away = NonNullable<Awaited<ReturnType<DesktopApi['awayActivity']>>>

export function decisions(notices: DesktopNotice[], noted = getNoted(), includeMerges = false) {
  return notices.filter(n => n.decision && !noted.includes(reminderId(n.decision)) && (includeMerges || n.decision.prompt.kind !== 'worktree'))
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
