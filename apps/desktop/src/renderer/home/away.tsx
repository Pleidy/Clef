import { summary as cleanSummary } from '../language'
import { PanelResizer } from '../layout'
import { useNoted } from '../list-sync'
import { notedTurn, reminderId } from '@clef/contracts'
import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight, Button, ChevronRight, Clock, CommandCard, GitBranch, Inbox, Layers,
  Smartphone, SquareTerminal, StatusDot, Tabs, Tag
} from '@clef/desktop-ui'
import type { DesktopActivity } from '@clef/contracts'
import { requestText, noticeRoute, type Route, type SessionRow } from '../../ports'
import { useActivity } from './activity'
import { type Overview, useSessionView } from '../model'
import { t } from '../language'
import { MergeTag, runName, Source } from '../tree'
import { type Away, AwayCounts, awayRequests, ClockTime, type HomeData, Path, RunStatus, State, time } from './parts'
import './away.css'

function Failure({ event, row, tree, navigate, summary, visible, model, inspect }: Pick<HomeData, 'tree' | 'navigate'> & {
  event: DesktopActivity; row?: SessionRow; summary?: string; visible: boolean; model: Overview; inspect(session?: string): void
}) {
  const view = useSessionView(model, event.sessionId)
  const [page, setPage] = useState('details')
  const activity = useActivity(event.sessionId, event.turnId, visible && page === 'details')
  const failed = activity?.steps.findLast(s => s.kind === 'tool' && s.status === 'failed')
  const output = failed && view.outputs.get(JSON.stringify([event.turnId, failed.id]))
  const text = useMemo(() => {
    if (!output) return failed?.output
    const decoder = new TextDecoder()
    return output.chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
  }, [output, output?.offset, failed])
  useEffect(() => {
    if (page !== 'details') return
    inspect(event.sessionId)
    return () => inspect()
  }, [event.sessionId, inspect, page])
  const master = tree.masters.get(row?.masterSessionId ?? '')
  const run = master?.runs.find(r => r.run === row?.run)
  const { sessionId, attemptId, turnId } = event
  const parent = () => navigate({ panel: 'master', masterSessionId: master!.id, runId: run!.run })
  return <aside className="right-panel away-details">
    <PanelResizer side="right"/>
    <Tabs value={page} onChange={setPage} items={[
      { id: 'details', label: t('失败详情', 'Failure details') }, { id: 'run', label: t('编排', 'Run') }
    ]}/>
    <div className="panel-body">
      <section>
        <div className="panel-row"><b className="clip">{event.title}</b><State state="failed" badge/></div>
        <Path tree={tree} row={row}/>
        {row && <small><SquareTerminal size={14}/>{[row.provider, row.model].filter(Boolean).join(' · ')}</small>}
        {row?.branch && <small><GitBranch size={14}/>{row.branch}</small>}
      </section>
      {page === 'details' && failed && <section>
        <div className="panel-row"><b>{t('命令输出', 'Command output')}</b><ClockTime at={event.at}/></div>
        <CommandCard title={failed.title} open meta={<span className="failed">×</span>}>{text}</CommandCard>
        <div className="panel-row"><span className="failed">{failed.error}</span>
          {failed.startedAt != null && failed.endedAt != null && <small>{((failed.endedAt - failed.startedAt) / 1000).toFixed(1)} s</small>}
        </div>
      </section>}
      <section>
        {page === 'details' && summary && <><h3>{t('影响范围', 'Impact')}</h3><p>{cleanSummary(summary)}</p></>}
        {run && <RunStatus run={run}/>}
        {page === 'run' && (run ? run.rows.map(r => <button className="sibling" key={r.session}
          onClick={() => navigate({ panel: 'session', runId: r.run, sessionId: r.session })}>
          <span className="clip">{r.title}</span><ChevronRight size={14}/>
        </button>) : t('独立会话', 'Standalone'))}
      </section>
      <section>
        <Button onClick={() => navigate({ panel: 'session', sessionId, attemptId, turnId })}>{t('打开子会话', 'Open child session')}<ArrowUpRight size={14}/></Button>
        {master && run && <button className="home-link" onClick={parent}>{t('返回主会话', 'Go to master session')}<Layers size={14}/></button>}
      </section>
    </div>
  </aside>
}

function handled(event: DesktopActivity) {
  const sources = { desktop: t('桌面', 'Desktop'), phone: t('手机', 'Phone'), cli: 'CLI', mcp: 'MCP' }
  const labels = {
    completed: t('已完成', 'Completed'), failed: t('失败', 'Failed'), escalation: t('需要关注', 'Needs attention'),
    answered: t('已回答', 'Answered'), approved: t('已批准', 'Approved'), merged: t('已合并', 'Merged')
  }
  if (event.handledBy === 'phone' && event.kind === 'answered') return t('已在手机上回答', 'Answered on mobile')
  return (event.handledBy ? sources[event.handledBy] + ' · ' : '') + labels[event.kind]
}

export default function AwaySummary({ away, needs, notices, tree, records, navigate, visible, right, awayError, inspect, model }: HomeData & {
  away?: Away; visible: boolean; right: boolean; awayError: boolean; inspect(session?: string): void; model: Overview
}) {
  const [selected, select] = useState<string>()
  const noted = useNoted()
  if (!away || awayError) return <main className="loading">{awayError ? t('无法读取离开期间的动态。', 'Could not load activity while away.') : t('暂无新动态', 'No new activity')}</main>
  const requests = awayRequests(away, needs)
  const items = away.items.filter(e=>e.kind!=='failed'||!notedTurn(e.turnId,noted))
  const failures = items.filter(event => event.kind === 'failed')
  const failure = failures.find(event => event.turnId === selected) ?? failures[0]
  const rows = new Map(records.map(r => [r.attempt, r]))
  const updates = new Map(notices.filter(n => !n.decision).map(n => [n.turnId, n.delivery.summary]))
  const merges = new Map(notices.filter(n => n.decision?.prompt.kind === 'worktree' && !noted.includes(reminderId(n.decision))).map(n => [n.turnId, n]))
  const events = [...Map.groupBy(items, item => item.turnId).values()].map(items => {
    const event = items.find(i => i.kind === 'failed' || i.kind === 'completed') ?? items[0]
    return { event, items, row: rows.get(event.attemptId), request: undefined,
      text: updates.get(event.turnId) ?? (event.kind === 'failed' && rows.get(event.attemptId)?.failure || handled(event)) }
  })
  const pending = requests.map(request => {
    const { attemptId, requestedAt: at, turnId } = request.decision!
    const event = { turnId, attemptId, at, sessionId: request.delivery.sessionId, title: request.title, kind: 'request' as const }
    return { request, event, items: [], row: rows.get(attemptId), text: request.delivery.summary.startsWith('{') || request.delivery.summary.startsWith('[')
      ? requestText(request.decision!) : request.delivery.summary }
  })
  const groups = Map.groupBy([...events, ...pending].sort((a, b) => b.event.at - a.event.at || Number(!!b.request) - Number(!!a.request)), ({ row }) => row?.masterSessionId && JSON.stringify([row.masterSessionId, row.run]))
  const minutes = Math.round((away.to - away.from) / 60000)
  const day = new Date(away.from)
  return <>
    <main className="home-page home-away"><div>
      <div className="home-title"><h1>{t('离开期间', 'While you were away')}</h1>
        <Button tone="primary" onClick={() => navigate({ panel: 'inbox' })}><Inbox size={15}/>{t('需要你', 'Needs you')} · {needs.count}</Button>
      </div>
      <div className="home-line away-period"><Clock size={14}/>
        {day.toDateString() === new Date().toDateString() ? t('今天 ', 'Today ') : day.toLocaleDateString(document.documentElement.lang) + ' '}
        {time(away.from)} – {time(away.to)}<i className="home-divider"/>{t('共 ', '')}{minutes}{t(' 分钟', ' minutes')}
      </div>
      <AwayCounts away={{...away,items}} requests={requests.length}/>
      {!groups.size && <p>{t('暂无新动态', 'No new activity')}</p>}
      {[...groups].map(([key, entries]) => {
        const { row } = entries[0]
        const master = tree.masters.get(row?.masterSessionId ?? '')
        const run = master?.runs.find(r => r.run === row?.run)
        return <section key={key ?? 'standalone'}>
          <div className="home-line away-head">
            <span className="home-tile"><Layers size={16}/></span><h2 className="clip">{master?.title ?? row?.masterSessionId ?? t('独立会话', 'Standalone')}</h2>
            {master?.source && <Tag><Source source={master.source}/></Tag>}
            <span className="stretch"/>
            {run && <button className="home-line" onClick={() => navigate({ panel: 'master', masterSessionId: run.masterSessionId, runId: run.run })}>
              <span className="clip">{runName(run)}</span><ArrowUpRight size={14}/>
            </button>}
          </div>
          {entries.map(({ event, items, request, text }) => {
            const { turnId, title, kind, at, sessionId, attemptId } = event
            const merge = merges.get(turnId)
            const failed = kind === 'failed'
            const open: Route = request ? { panel: 'inbox', resultId: request.delivery.resultId } :
              merge ? noticeRoute(merge) : { panel: 'session', sessionId, attemptId, turnId }
            return <button key={request?.delivery.resultId ?? turnId} className="away-item" aria-current={right && failure === event}
              onClick={() => failed && right ? select(turnId) : navigate(open)}>
              <ClockTime at={at}/><StatusDot state={request ? 'waiting' : failed ? 'failed' : 'completed'}/>
              <span className="clip">
                <span className="home-line"><b className="clip">{title}</b>{failed && <span className="failed">{t('失败', 'Failed')}</span>}
                  {items.filter(i => i.handledBy).map(i => <Tag key={i.at}>{i.handledBy === 'phone' && <Smartphone size={12}/>}{handled(i)}</Tag>)}
                </span>
                <span className="clip" title={text}>{text && cleanSummary(text)}</span>
              </span>
              {merge ? <MergeTag/> : <span className="home-link">
                {request ? request.decision?.prompt.kind === 'approval' ? t('查看审批', 'Review request') : t('去回答', 'Answer') :
                  failed ? t('查看详情', 'Details') : ''}<ChevronRight size={13}/>
              </span>}
            </button>
          })}
        </section>
      })}
    </div></main>
    {right && failure && <Failure key={failure.turnId} event={failure} inspect={inspect} model={model} row={rows.get(failure.attemptId)} {...{ tree, navigate, visible }}
      summary={updates.get(failure.turnId) ?? rows.get(failure.attemptId)?.failure}/>}
  </>
}
