import { notedTurn } from '@clef/contracts'
import { useNoted } from '../list-sync'
import { useMemo, useState, type ReactNode } from 'react'
import {
  Button, ChevronDown, ChevronRight, Ellipsis, Layers, Link2, ListFilter, ListTree,
  LockKeyhole, Plus, SquareTerminal, Tabs, Tag, type DotState
} from '@clef/desktop-ui'
import type { SessionRow } from '../../ports'
import { t } from '../language'
import { activityLabel, checkLabel, type groups, type Master, mergeLabel, rowKey, status, type TreeRun } from '../model'
import { dot, MergeTag, runName, sessionRoute, Source } from '../tree'
import { Elapsed, Icon, type ListItem, Virtual } from '../ui'
import type { Flags } from '../workspace'
import { type Away, AwayCounts, awayRequests, ClockTime, type HomeData, Progress, State, time } from './parts'
import './home.css'

function updated(master: Master) {
  return Math.max(...master.runs.flatMap(run => run.rows.map(r => r.updatedAt ?? 0)))
}

function Summary({ away, notices, navigate }: Pick<HomeData, 'notices' | 'navigate'> & { away: Away }) {
  const noted = useNoted()
  away = {...away,items:away.items.filter(i=>i.kind!=='failed'||!notedTurn(i.turnId,noted))}
  const requests = awayRequests(away, notices, noted)
  if (!away.items.length && !requests.length) return null
  return <button className="away-bar" onClick={() => navigate({ panel: 'home', away: true })}>
    <span className="home-tile"><Icon name="review"/></span>
    <b>{t('离开期间', 'While you were away')}</b>
    <time>{time(away.from)} – {time(away.to)}</time>
    <span className="stretch"/><AwayCounts away={away} requests={requests.length} bar/>
    <i className="home-divider"/><span className="home-link">{t('查看摘要', 'View summary')}<ChevronRight size={13}/></span>
  </button>
}

export default function SessionList({ tree, runs, flags, projects, position, grouped, title, notices, navigate, manage, create, away, compact, children }: HomeData & {
  runs: ReturnType<typeof groups>; flags: Record<string, Flags>; projects: Map<string, string>; grouped: boolean
  position: { scroll: number; tab?: string; expanded: Map<string, boolean>; oldest?: boolean }
  title: string; create(): void; manage(row: SessionRow): void; away?: Away; compact: boolean; children?: ReactNode
}) {
  const [tab, setTab] = useState(position.tab)
  const [oldest, setOrder] = useState(position.oldest)
  const [expanded, setExpanded] = useState(position.expanded)
  const toggle = (key: string, open: boolean) => () => {
    position.expanded = new Map(expanded).set(key, !open)
    setExpanded(position.expanded)
  }
  const { masters, standalone } = tree
  const active = tab ?? (masters.size ? 'masters' : 'standalone')
  const lastActive = useMemo(() => new Intl.DateTimeFormat(document.documentElement.lang, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }), [document.documentElement.lang])
  const items: ListItem[] = []
  const bySession = Map.groupBy(notices, n => JSON.stringify([n.delivery.runId, n.delivery.sessionId]))

  function session(row: SessionRow, last: boolean, run?: TreeRun) {
    const key = rowKey(row)
    const root = row.projectRoot ?? row.projectId
    const project = projects.get(root) ?? (root.split('/').at(-2) === 'scratch' ? t('临时工作区', 'Temporary') : root.split('/').at(-1))
    const merge = mergeLabel(row.merge)
    const pending = bySession.get(key)?.find(i => i.decision)?.decision
    const unread = bySession.get(key)?.filter(i => !i.decision).length
    const checks = row.checks && checkLabel(row.checks)
    const deps = row.dependsOn
    const info = row.checks === 'failed' ? checks : row.merge === 'ready' ? <MergeTag/> :
      pending ? pending.prompt.kind === 'approval' ? t('等待命令审批', 'Command approval') : t('等待回答', 'Awaiting answer') :
      run && deps?.length && row.state === 'queued' ?
        t('前置完成 ', '') + run.rows.filter(r => r.taskId && deps.includes(r.taskId) && r.state === 'completed').length + '/' + deps.length + t('', ' prerequisites') :
      row.state === 'unknown' ? activityLabel(row) : row.failure || checks || merge || activityLabel(row)
    const details = [project, root, row.branch, row.model, activityLabel(row), checks, merge,
      row.updatedAt && lastActive.format(row.updatedAt)].filter(Boolean).join(' · ')
    items.push({ key, height: compact ? 40 : 48, content:
      <div className={'home-child row-wrap' + (run ? ' nested' : '') + (last ? ' last' : '')}>
        <button className="session-row" title={details} onClick={() => navigate(sessionRoute(row))}
          onContextMenu={e => { e.preventDefault(); manage(row) }}>
          <span className="home-name">
            <SquareTerminal size={14}/><b className="clip" title={row.title}>{row.title}</b>
            {!!row.agentCount && <small><ListTree size={13}/>{row.agentCount}<LockKeyhole size={12}/></small>}
            {row.reused && <Link2 size={13} aria-label={t('已复用', 'Reused')}/>}
            {flags[row.session]?.archived && <Tag>{t('已归档', 'Archived')}</Tag>}
            {!!unread && <Tag tone="unread">{unread}</Tag>}
          </span>
          <span className="clip"><Tag>{row.provider}</Tag></span>
          <span className={'clip' + (row.failure || row.checks === 'failed' || row.merge === 'conflict' ? ' failed' : '')}>{info}</span>
          <State state={status(row.state)}/><Elapsed row={row}/>
        </button>
        <button className="manage-row" aria-label={t('管理', 'Manage') + ' ' + row.title} onClick={() => manage(row)}><Ellipsis size={16}/></button>
      </div> })
  }

  function group(key: string, name: string, rows: SessionRow[], open: boolean, run?: TreeRun) {
    items.push({ key, height: compact ? 34 : 40, content:
      <div className={'home-run' + (run ? ' nested' : '')}>
        <button aria-label={name} aria-expanded={open} onClick={toggle(key, open)}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button>
        <button className="home-run-name" onClick={run ? () => navigate({ panel: 'master', masterSessionId: run.masterSessionId, runId: run.run }) : toggle(key, open)}>
          {run ? <><strong>Run {run.number}</strong>{run.title && <span className="clip">· {run.title}</span>}
            <span className="stretch"/><Progress run={run}/><span>{t('完成 ', '')}{run.completed}/{run.total}{t('', ' done')}</span></> :
            <><strong className="clip">{name}</strong><span className="stretch"/>{rows.length}</>}
        </button>
      </div> })
    if (open) rows.forEach((row, i) => session(row, i === rows.length - 1, run))
  }

  if (grouped) {
    for (const g of runs) group(g.run, g.title, g.rows, expanded.get(g.run) ?? true)
  } else if (active === 'masters') {
    const list = [...masters.values()].map(master => ({
      master, at: updated(master), pinned: flags[master.id]?.pinned || master.runs.some(run => run.rows.some(r => flags[r.session]?.pinned))
    })).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (a.at - b.at) * (oldest ? 1 : -1))
    for (const { master, at, pinned } of list) {
      const { id, title, source } = master
      const latest = master.runs[0]
      const key = 'master/' + id
      const open = expanded.get(key) ?? master === list[0].master
      const state = (['running', 'waiting', 'failed', 'stopped', 'queued', 'completed'] as DotState[]).find(s => latest.rows.some(r => dot(r) === s))!
      items.push({ key, height: compact ? 53 : 65, content:
        <div className="home-master" data-open={open}>
          <button aria-label={title} aria-expanded={open} onClick={toggle(key, open)}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button>
          <button className="home-master-name" onClick={() => navigate({ panel: 'master', masterSessionId: id })}
            onContextMenu={master.row && (e => { e.preventDefault(); manage(master.row!) })}>
            <span className="home-tile"><Layers size={16}/></span><b className="clip">{title}</b>
            {pinned && <Tag>{t('置顶', 'Pinned')}</Tag>}
            {source && <Tag><Source source={source}/></Tag>}
          </button>
          <span className="stretch"/>
          {!open && <span className="home-mini">Run {latest.number}<Progress run={latest}/><span>{latest.completed}/{latest.total}</span></span>}
          <State state={state} badge/><ClockTime at={at || undefined}/>
        </div> })
      if (!open) continue
      for (const run of master.runs) {
        const key = JSON.stringify(['run', id, run.run])
        group(key, runName(run), run.rows, expanded.get(key) ?? run === latest, run)
      }
      items.push({ key: 'end/' + id, height: 13, content: <div className="home-end"/> })
    }
  } else {
    const sorted = [...standalone].sort((a, b) => ((a.updatedAt ?? 0) - (b.updatedAt ?? 0)) * (oldest ? 1 : -1))
    const pinned = sorted.filter(r => flags[r.session]?.pinned)
    if (pinned.length) group('pinned', t('置顶', 'Pinned'), pinned, expanded.get('pinned') ?? true)
    for (const row of sorted) if (!flags[row.session]?.pinned) session(row, false)
  }

  return <main className="home-overview">
    <div className="home-title"><h1 className="clip">{title}</h1>
      <Button tone="primary" onClick={create}><Plus size={16}/>{t('新聊天', 'New chat')}</Button></div>
    {away && <Summary {...{ away, notices, navigate }}/>}
    {!grouped && (masters.size > 0 || standalone.length > 0) && <div className="home-tabs">
      <Tabs value={active} items={[
        { id: 'masters', label: t('主会话', 'Master sessions'), count: masters.size },
        { id: 'standalone', label: t('独立会话', 'Standalone'), count: standalone.length }
      ]} onChange={value => { position.scroll = 0; position.tab = value; setTab(value) }}/>
      <label><ListFilter size={14}/>
        <select aria-label={t('排序', 'Sort')} value={oldest ? 'oldest' : 'latest'} onChange={e => { position.oldest = e.target.value === 'oldest'; setOrder(position.oldest) }}>
          <option value="latest">{t('最近更新', 'Last updated')}</option>
          <option value="oldest">{t('最早更新', 'Oldest first')}</option>
        </select><ChevronDown size={13}/>
      </label>
    </div>}
    {items.length ? <Virtual key={active} items={items} className="run-list" position={position}/> : children}
  </main>
}
