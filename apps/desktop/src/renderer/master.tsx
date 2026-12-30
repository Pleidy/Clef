import { attentionFor } from '@clef/contracts'
import { useNoted } from './list-sync'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight, ChevronDown, ChevronRight, CircleCheck, Clock, Ellipsis, GitMerge,
  Inbox, Layers, Link2, StatusDot, Tabs, Tag,
} from '@clef/desktop-ui'
import type { DesktopNotice, UsageReport } from '@clef/contracts'
import type { SessionRow } from '../ports'
import { admin } from './actions'
import { t, summary as cleanSummary } from './language'
import { stateCount, type Master, type TreeRun } from './model'
import { Elapsed, Icon } from './ui'
import { mainRoute, runName, sessionRoute } from './tree'
import { external, childNoted, childState } from './child-model'
import { act, Reply, type OpenTask } from './task'
import type { Selection } from './shell'
import { dependencies, project, runNeeds, runUsage, stateName, useInfo, useRunFiles } from './master-run'
import { Dependencies } from './master-graph'
import { MasterPanel, Results } from './master-panel'
import './master.css'

type Props = Selection & {
  create(batch: boolean): void; master: Master; run: TreeRun; notices: DesktopNotice[]; visible: boolean; right: boolean; showPanel(): void; open: OpenTask
}

function Input({ row, run, open, visible }: { row: SessionRow } & Pick<Props, 'run' | 'open' | 'visible'>) {
  const { detail, error } = useInfo(row, visible)
  const usage = detail?.usage?.turns.find(item => item.turnId === row.turnId)
  return <footer className="master-input">
    {error && <p role="alert">{error}</p>}
    <Reply summaryPage row={row} info={detail?.info} open={open} sessions={run.rows} usage={usage}
      placeholder={t('向主会话追加指令，@ 引用子会话或文件…', 'Message the master session, @ to reference a child session or file…')}/>
  </footer>
}

function History({ master, run, change, visible }: Pick<Props, 'master' | 'run' | 'visible'> & { change(id: string): void }) {
  const older = master.runs.slice(master.runs.indexOf(run) + 1)
  const [closed, setClosed] = useState(new Set<string>())
  const ids = JSON.stringify(older.map(item => item.run))
  useEffect(() => {
    if (!visible || !older.length) return
    let active = true
    void Promise.all(older.map(async item => await window.clef.runClosed(item.run) ? item.run : undefined))
      .then(values => { if (active) setClosed(new Set(values.filter(value => value !== undefined))) }, () => {})
    return () => { active = false }
  }, [ids, visible])
  if (!older.length) return null
  return <section className="master-history">
    <h3>{t('历史 Run', 'Previous runs')}</h3>
    {older.map(item => <button key={item.run} className="m-line" onClick={() => change(item.run)}>
      <ChevronRight size={13}/><span className="stretch clip"><b>{runName(item)}</b>
        {item.rows.filter(r => r.reused).map(row => {
          const newer = master.runs.slice(0, master.runs.indexOf(item)).findLast(r => r.rows.some(s => s.session === row.session))
          return newer && <small className="m-line" key={row.session}><Link2 size={14}/>
            <span className="clip">{t('Run ' + newer.number + ' 复用了此处的「' + row.title + '」子会话。',
              'Run ' + newer.number + ' reused the ' + row.title + ' session.')}</span></small>
        })}
      </span>
      <small>{item.completed}/{item.total}</small>
      {closed.has(item.run) && <Tag>{t('已结束', 'Closed')}</Tag>}
    </button>)}
  </section>
}

const order = ['completed', 'running', 'waiting', 'failed', 'stopped'] as const
export default function MasterPage({ master, run, notices, navigate, open, right, showPanel, visible }: Props) {
  const [graph, setGraph] = useState(false)
  const [selection, select] = useState<string>()
  const [page, setPage] = useState('run')
  const [busy, setBusy] = useState(false)
  const [message, report] = useState('')
  const [turns, setTurns] = useState<UsageReport['turns']>([])
  const { rows, completed, total } = run
  const usageKey = JSON.stringify(rows.map(r => [r.turnId, r.state]))
  useEffect(() => {
    if (!visible) return
    let active = true
    void admin({ kind: 'usage', runId: run.run }, 'usage').then(value => {
      if (active) setTurns(value.turns)
    }, () => { if (active) report(t('无法读取 Run 用量', 'Could not read Run usage')) })
    return () => { active = false }
  }, [run.run, usageKey, visible])
  const usage = runUsage(run, turns)
  const noted = useNoted()
  const { requests, merges } = runNeeds(run, notices, noted)
  const files = useRunFiles(rows, merges, visible)
  const needs = requests.length
  const nodes = dependencies(rows)
  const selected = nodes.find(n => n.row.session === selection) ??
    nodes.find(n => n.before.length && n.row.state === 'queued') ?? nodes.find(n => n.before.length) ?? nodes[0]
  const results = rows.filter(row => row.state === 'completed' || row.state === 'failed')
    .sort((a, b) => (b.providerEndedAt ?? 0) - (a.providerEndedAt ?? 0))
  const counts = Map.groupBy(rows, childState)
  const attention = rows.filter(row => {
    if (row.reused || childNoted(row, noted)) return false
    if (['failed','stopped','unknown'].includes(row.state)) {
      return nodes.some(n => n.row.state === 'queued' && n.before.includes(row))
    }
    return attentionFor(row, noted).phase === 'waiting'
  })
  const waiting = counts.get('waiting')?.filter(r => !childNoted(r,noted)).length ?? 0
  const running = counts.get('running')?.length ?? 0
  const state = (['running', 'waiting', 'failed', 'stopped', 'completed'] as const).find(key => counts.has(key))!
  const started = rows.filter(row => row.startedAt !== undefined)
  const start = started.length ? Math.min(...started.map(r => r.startedAt!)) : undefined
  const live = counts.has('running') || rows.some(row => row.state === 'waiting')
  const end = !live && started.length ? Math.max(...started.map(r => r.providerEndedAt ?? r.startedAt!)) : undefined
  const source = run.source === 'Mobile' ? t('手机', 'Mobile') : run.source
  const root = master.row ?? rows[0]
  const projectId = root.projectRoot ?? root.projectId
  const change = (runId: string) => navigate({ panel: 'master', masterSessionId: master.id, runId, summary: true })
  const inspect = (id: string) => { setPage(id); showPanel() }

  async function command(kind: 'stop' | 'finishRun') {
    setBusy(true)
    report('')
    try {
      if (kind === 'stop') {
        await act({ kind, target: { runId: run.run } })
        report(t('已请求停止此 Run', 'Stop requested for this Run'))
      } else {
        const result = await act({ kind, runId: run.run })
        report(result.state === 'pending' ? t('尚有 ' + result.pending + ' 项未结束', result.pending + ' still pending') :
          t('Run 已结案', 'Run closed'))
      }
    } catch (error) { report(String(error)) }
    finally { setBusy(false) }
  }
  const finish = <button disabled={busy} onClick={() => command('finishRun')}><CircleCheck size={15}/>{t('结案 Run', 'Close Run')}</button>
  const stop = <button className="failed" disabled={busy || !live} onClick={() => command('stop')}><i/>{t('全部停止', 'Stop all')}</button>
  return <>
    <main className="master-page">
      <div className="master-scroll"><div className="master-body">
        <div className="m-line master-heading">
          <h1 className="clip">{t('本批进展','Progress')}</h1>
          <span className={'m-state ' + state}><StatusDot state={state}/>{stateName(state)}</span>
          <span className="stretch"/>
          {external(master) && <button className="m-line" onClick={() => navigate(mainRoute(master))}>{t('返回主对话', 'Open main chat')}<ChevronRight size={14}/></button>}
        </div>
        <div className="m-line master-meta">
          {master.row ? <button className="m-line" title={t('打开主会话', 'Open master')} onClick={() => navigate(sessionRoute(master.row!))}>
            <Layers size={14}/>{t('Clef 内建主会话', 'Clef master session')}</button> :
            <b className="m-line"><ArrowUpRight size={14}/>{t('外部主会话', 'External master')}{source && ' · ' + source}</b>}
          <i/><Icon name="folder" size={14}/><span className="clip" title={projectId}>{project(root)}</span>
          {start !== undefined && <><i/><Clock size={13}/><Elapsed row={{ ...root, startedAt: start, providerEndedAt: end, state }}/></>}
        </div>
        <div className="m-line master-run">
          <label className="m-line"><select aria-label="Run" value={run.run} onChange={e => change(e.target.value)}>
            {master.runs.map(item => <option key={item.run} value={item.run}>{runName(item)}</option>)}
          </select><ChevronDown size={14}/></label>
          <span className="stretch"/>
          {!!needs && <button className="m-line" onClick={() => inspect('run')}><Inbox size={14}/>
            {t('待你处理', 'Needs you')}<Tag tone="amber">{needs}</Tag></button>}
          <span>{t('完成 ', '')}{completed}/{total}{t('', ' done')}</span><b>{Math.round(100 * completed / total)}%</b>
        </div>
        <div className="run-progress" role="progressbar" aria-valuenow={completed} aria-valuemin={0} aria-valuemax={total} aria-label={runName(run)}>
          {order.map(key => counts.get(key)?.map(row => <StatusDot key={row.session} state={key} label={row.title + ' · ' + stateName(key)}/>))}
        </div>
        <div className="m-line master-counts">
          {order.filter(key => key === 'running' || counts.has(key)).map(key =>
            <span key={key} className={key === 'waiting' || key === 'failed' ? key : ''}>{key === 'waiting' ? waiting : counts.get(key)?.length ?? 0}{stateCount(key)}</span>)}
          <span className="stretch"/>{usage.total}
        </div>
        <div className="m-line master-actions">
          <Tabs value={graph ? 'graph' : 'list'} items={[
            { id: 'list', label: t('概括', 'Summary') }, { id: 'graph', label: t('依赖图', 'Dependencies') }
          ]} onChange={id => { setGraph(id === 'graph'); setPage('run') }}/>
          <span className="stretch"/>

          {!right && <button className="show-children" onClick={() => inspect('run')}>{t('子会话','Child sessions')} · {rows.length}</button>}
          <button disabled={!merges.length} aria-pressed={right && page === 'changes'} onClick={() => inspect('changes')}>
            <GitMerge size={15}/>{t('全部合并', 'Merge all')}</button>
          {finish}<i/>{stop}
          <details><summary aria-label={t('更多操作', 'More actions')}><Ellipsis size={17}/></summary>
            <div className="shell-pop" onClick={e => { e.currentTarget.closest('details')!.open = false }}>{finish}{stop}</div>
          </details>
        </div>
        {message && <div role="status">{message}</div>}
        {graph ? <Dependencies nodes={nodes} selected={selected.row} open={row => navigate(sessionRoute(row))}
          select={row => { select(row.session); inspect('run') }}/> :
          <section className="run-brief">
            <h2>{t('已完成 ' + completed + ' 项，共 ' + total + ' 项', completed + ' of ' + total + ' completed')}</h2>
            <p>{running ? t('还有 ' + running + ' 项正在执行。', running + ' still running.') :
              requests.length ? t('请在子会话中处理待办事项。','Review pending requests in the child sessions.') :
              merges.length ? t('有 ' + merges.length + ' 项变更可在「变更」中审阅。', merges.length + ' changes available for review in Changes.') :
              completed === total ? t('本批任务均已完成。','All tasks in this batch are complete.') :
              t('当前批次没有正在执行的任务。','Nothing is running in this batch.')}</p>
            {!!needs && <button className="brief-action" onClick={() => inspect('run')}>{t('查看待处理事项','Review pending items')} · {needs}<ChevronRight size={14}/></button>}
            {!!attention.length && <><h3>{t('需要关注','Needs attention')} · {attention.length}</h3>
              {attention.map(row => <button key={row.turnId} className="brief-issue" onClick={() => navigate(sessionRoute(row))}>
                <StatusDot state={childState(row)}/><span>{row.title}<small title={row.failure}>{row.failure && cleanSummary(row.failure) || stateName(childState(row))}</small></span>
                <ChevronRight size={14}/>
              </button>)}</>}
            {master.row && <button className="brief-action" onClick={() => navigate(sessionRoute(master.row!))}>{t('返回主对话','Open main chat')}<ChevronRight size={14}/></button>}
            {!!results.length && <details><summary>{t('回传结果','Results')} · {results.length}</summary>
              <Results {...{ results, source, navigate, visible, notices }}/></details>}
            {!results.length && <p>{t('尚无回传结果','No results yet')}</p>}
            {master.runs.indexOf(run) < master.runs.length-1 && <details><summary>{t('历史批次','Previous runs')}</summary><History {...{ master, run, change, visible }}/></details>}
          </section>}
      </div></div>
      {master.row && <Input row={master.row} {...{ run, open, visible }}/>}
    </main>
    {right && <MasterPanel {...{ page, setPage, master, source, start, root, run, usage, files, requests, merges, visible, navigate, notices }}
      latest={results[0]} selected={graph ? selected : undefined}/>}
  </>
}
