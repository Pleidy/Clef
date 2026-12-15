import { Acknowledgement } from './Acknowledgement'
import { useNoted } from './list-sync'
import { attentionFor, reminderId } from '@clef/contracts'
import { useState } from 'react'
import {
  ArrowUpRight, ChevronRight, GitBranch, GitMerge, Layers, ListTree, LockKeyhole, PanelsTopLeft, ShieldCheck, StatusDot, Tabs, Tag
} from '@clef/desktop-ui'
import { noticeRoute, type SessionRow } from '../ports'
import { activityLabel, checkLabel, type Overview, rowKey, states, status } from './model'
import { stateLabel, t } from './language'
import { dot, sessionRoute } from './tree'
import { Elapsed, Icon } from './ui'
import { requestText } from './request'
import { type Away, ClockTime, decisions, type HomeData, Path, RunStatus } from './home/parts'
import './home/panel.css'

type LivePanes = {
  rows: SessionRow[]; shown: SessionRow[]; current?: SessionRow; move(index: number): void; agents: Overview['agents']
}

function LiveSessions({ live, tree, notices, navigate }: HomeData & { live: LivePanes }) {
  const { rows, current, shown, agents } = live
  const master = tree.masters.get(current?.masterSessionId ?? '')
  const run = master?.runs.find(r => r.run === current?.run)
  const children = current && agents.get(current.turnId)
  const noted = useNoted()
  const pending = decisions(notices, noted)
  const byRun = Map.groupBy(rows, r => r.masterSessionId && JSON.stringify([r.masterSessionId, r.run]))
  return <>
    <section className="away-counts">
      <span><StatusDot state="running"/>{rows.filter(r => dot(r) === 'running').length}{t(' 个运行中', ' running')}</span>
      <span><StatusDot state="waiting"/>{rows.filter(r => attentionFor(r, noted).phase === 'waiting').length}{t(' 个等待你', ' need you')}</span>
    </section>
    {[...byRun].map(([key, members]) => {
      const master = tree.masters.get(members[0].masterSessionId ?? '')
      const run = master?.runs.find(r => r.run === members[0].run)
      return <section key={key ?? 'standalone'}>
        {master && run ? <button className="panel-row" onClick={() => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })}>
          <Layers size={16}/><b className="clip">{master.title}</b><small>Run {run.number}</small>
        </button> : <h3 className="panel-row">{t('独立会话', 'Standalone')}</h3>}
        {members.map(row => {
          const request = pending.find(n => n.turnId === row.turnId)
          const index = shown.indexOf(row)
          return <button className="sibling" key={rowKey(row)} aria-current={index >= 0} onClick={() => live.move(rows.indexOf(row))}>
            <StatusDot state={dot(row)}/><span className="clip"><b>{row.title}</b>
              <small>{row.provider}　·　<Elapsed row={row}/></small>
            </span>
            {index >= 0 ? <small>{t('窗格 ', 'Pane ')}{index + 1}</small> : request ?
              <Tag tone="amber">{request.decision?.prompt.kind === 'approval' ? t('审批', 'Approval') : t('提问', 'Question')}</Tag> : <ChevronRight size={14}/>}
          </button>
        })}
      </section>
    })}
    {current && run && <section>
      <button className="panel-row" onClick={() => navigate({ panel: 'master', masterSessionId: run.masterSessionId, runId: run.run })}>
        <b>{t('窗格 ', 'Pane ')}{shown.indexOf(current) + 1}{t(' 的编排', ' orchestration')}</b><ArrowUpRight size={15}/>
      </button>
      <RunStatus run={run}/>
      {current.branch && <p className="home-line"><GitBranch size={14}/><span className="clip">{current.branch}</span></p>}
      {!!current.agentCount && <button className="home-line" onClick={() => navigate(sessionRoute(current))}>
        <ListTree size={14}/>{t('原生子代理', 'Native agents')}<Tag><LockKeyhole size={12}/>{t('只读', 'Read-only')}</Tag>
        <span className="stretch"/>{children ? [...children.values()].filter(a => a.state === 'completed').length + t(' 个完成', ' done') : current.agentCount}
      </button>}
    </section>}
  </>
}

export default function HomePanel(props: HomeData & { live?: LivePanes; away?: Away }) {
  const { tree, notices, navigate, live, away } = props
  const [page, set] = useState('pending')
  const noted = useNoted()
  const pending = decisions(notices, noted).sort((a, b) => b.decision!.requestedAt - a.decision!.requestedAt)
  const merges = notices.filter(n => n.decision?.prompt.kind === 'worktree' && !noted.includes(reminderId(n.decision)))
  const needs = pending.length + merges.length
  const activity = page === 'activity'
  const rows = [...tree.masters.values()].flatMap(m => [...(m.row ? [m.row] : []), ...m.runs.flatMap(r => r.rows)]).concat(tree.standalone)
  const byTurn = new Map(rows.map(r => [r.turnId, r]))
  const updates = new Map(notices.filter(n => !n.decision).map(n => [n.turnId, n]))
  const mobile = new Set(away?.items.filter(i => i.kind === 'answered' && i.handledBy === 'phone').map(i => i.turnId))
  const recent = rows.filter(row => row.updatedAt && !row.reused && (updates.has(row.turnId) || row.checks || row.activity || row.failure || row.state === 'completed'))
    .sort((a, b) => b.updatedAt! - a.updatedAt!)
  return <aside className="right-panel home-side">
    <Tabs value={page} onChange={set} items={[
      { id: 'pending', label: live ? t('实时会话', 'Live sessions') : t('需要你', 'Needs you'), count: live ? live.rows.length : needs },
      { id: 'activity', label: t('动态', 'Activity') }
    ]}/>
    <div className="panel-body">
      {!activity && (live ? <LiveSessions {...props} live={live}/> : <>
        <section>
          <div className="panel-row"><b>{t('等你决定', 'Decisions')}</b>
            <button className="home-link" onClick={() => navigate({ panel: 'inbox' })}>{t('收件箱', 'Inbox')}<ChevronRight size={14}/></button>
          </div>
          {!needs && <small>{t('暂无待处理事项', 'No pending decisions')}</small>}
          {pending.map(({ delivery, decision, title, turnId }) => {
            const approval = decision!.prompt.kind === 'approval'
            return <div key={delivery.resultId}><button className="home-notice" onClick={() => navigate({ panel: 'inbox', resultId: delivery.resultId })}>
              <span className="home-line">{approval ? <ShieldCheck size={16}/> : <Icon name="waiting"/>}
                <b className="clip">{title}</b><span className="stretch"/>
                <Tag tone="amber">{approval ? t('审批', 'Approval') : decision!.prompt.kind === 'form' ? t('表单', 'Form') : t('提问', 'Question')}</Tag>
              </span>
              <span className="home-line"><Path tree={tree} row={byTurn.get(turnId)}/><span className="stretch"/><ClockTime at={decision!.requestedAt}/></span>
              <span className="clip">{requestText(decision!)}</span>
            </button><Acknowledgement id={reminderId(decision!)}/></div>
          })}
        </section>
        {!!merges.length && <section>
          <div className="panel-row"><b>{t('待合并', 'Pending merge')}</b><Tag tone="count">{merges.length}</Tag><GitMerge size={15}/></div>
          {merges.map(item => {
            const { prompt } = item.decision!
            if (prompt.kind !== 'worktree') return null
            const files = prompt.preview.files
            return <div key={item.delivery.resultId}><button className="home-notice" onClick={() => navigate(noticeRoute(item))}>
              <span className="home-line"><StatusDot state="completed"/><b className="clip">{item.title}</b><span className="stretch"/><ChevronRight size={13}/></span>
              <Path tree={tree} row={byTurn.get(item.turnId)}/>
              <span className="home-line"><GitBranch size={14}/><span className="clip">{prompt.preview.branch}</span><span className="stretch"/>
                {files && <><span className="completed">+{files.reduce((sum, f) => sum + (f.additions ?? 0), 0)}</span>
                  <span className="failed">−{files.reduce((sum, f) => sum + (f.deletions ?? 0), 0)}</span></>}
              </span>
            </button><Acknowledgement id={reminderId(item.decision!)}/></div>
          })}
        </section>}
      </>)}
      {(activity || !live) && <section>
        <div className="panel-row"><b>{t('最近动态', 'Recent activity')}</b><Icon name="review"/></div>
        {!recent.length && <small>{t('暂无新动态', 'No new activity')}</small>}
        {(activity ? recent : recent.slice(0, 4)).map(row => {
          const item = updates.get(row.turnId)
          const state = status(row.state)
          const detail = row.state === 'unknown' ? activityLabel(row) : item?.delivery.summary || (row.checks ? checkLabel(row.checks) : row.activity || row.failure ? activityLabel(row) : stateLabel(state, states[state]))
          const icon = row.state === 'failed' || row.checks === 'failed' ? 'failed' : row.checks === 'passed' || row.state === 'completed' ? 'completed' : 'running'
          return <button className="home-activity" key={rowKey(row)} onClick={() => navigate(item ? noticeRoute(item) : sessionRoute(row))}>
            <span className={icon}><Icon name={icon}/></span>
            <span className="clip"><b>{row.title}</b><small className="clip">{detail}{mobile.has(row.turnId) && t(' · 手机已回答', ' · Answered on mobile')}</small></span>
            <ClockTime at={row.updatedAt}/>
          </button>
        })}
      </section>}
      {!live && <section>
        <button className="panel-row" onClick={() => navigate({ panel: 'live' })}>
          <PanelsTopLeft size={15}/><b>{t('全局实时', 'Live view')}</b><span className="home-link">{t('查看窗格', 'View panes')}<ChevronRight size={13}/></span>
        </button>
        <small>{rows.filter(r => status(r.state) === 'running').length}{t(' 个运行中 · ', ' running · ')}{needs}{t(' 个等待你', ' need you')}</small>
      </section>}
    </div>
  </aside>
}
