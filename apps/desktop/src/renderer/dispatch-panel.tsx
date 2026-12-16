import { PanelResizer } from './layout'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight, ChevronRight, CornerUpLeft, FileText, Folder, GitBranch, Input, Layers, Search,
  SquareTerminal, StatusDot, Tabs, Workflow
} from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import type { Selection } from './shell'
import { dot, newRunNumber, runName } from './tree'
import { stateLabel, t } from './language'
import { states, status } from './model'

type Job = {
  id: string; number: number; title: string; target: string; execution: { model?: string }; isolation?: string; dependsOn: string[]
}
export function TaskStatus({ row }: { row: SessionRow }) {
  const state = status(row.state)
  const label = state === 'waiting' ? t('等待你', 'Needs you') : state === 'completed' ? t('已完成', 'Done') : stateLabel(state, states[state])
  return <span className={'task-status ' + state}><StatusDot state={dot(row)}/>{label}</span>
}

function ProjectFiles({ project, reference, visible }: { project: string; reference(path: string): void; visible: boolean }) {
  const [query, setQuery] = useState('')
  const [paths, setPaths] = useState<string[]>([])
  const [error, fail] = useState(false)
  useEffect(() => {
    if (!visible || !project) return
    let active = true
    void window.clef.taskFiles(project, query).then(items => {
      if (active) { setPaths(items); fail(false) }
    }, () => { if (active) fail(true) })
    return () => { active = false }
  }, [query, project, visible])
  if (!project) return <section>{t('请先选择工作区', 'Choose a workspace')}</section>
  return <section>
    <Input leading={<Search size={15}/>} value={query} onChange={e => setQuery(e.target.value)} placeholder={t('引用项目文件', 'Reference project file')}/>
    {error && <small role="alert">{t('读取失败', 'Unable to read files')}</small>}
    {paths.map(path => <button key={path} className="panel-row" onClick={() => reference(path)}>
      <FileText size={15}/><span className="clip" title={path}>{path}</span>
    </button>)}
  </section>
}

export function DispatchPanel({ master, run, navigate, project, projectName, runTitle, batch, tasks, task, rows, visible, isolation, reference }:
  Selection & { project: string; projectName: string; runTitle: string; batch?: boolean; tasks: Job[]; task: Job
    rows: SessionRow[]; visible: boolean; isolation: string; reference(path: string): void }) {
  const [tab, set] = useState('run')
  const number = master && 'Run ' + (run?.number ?? newRunNumber(master))
  const destination = run ? runName(run) : [number, runTitle].filter(Boolean).join(' · ')
  const order = ['completed', 'running', 'waiting', 'failed', 'stopped', 'queued']
  const counts = rows.map(dot).sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const prior = tasks.filter(item => task.dependsOn.includes(item.id))
  const dependencies = rows.filter(row => task.dependsOn.includes(row.taskId!))
  const ready = tasks.filter(item => !item.dependsOn.length).length
  const parallel = prior.length > 1 && !dependencies.length && prior.every(item => !item.dependsOn.length)
  const separate = tasks.every(item => item.isolation === 'worktree')
  return <aside className="right-panel dispatch-panel">
    <PanelResizer side="right"/>
    <Tabs value={tab} onChange={set} items={[{ id: 'run', label: t('编排', 'Run') }, { id: 'files', label: t('文件', 'Files') }]}/>
    <div className="panel-body">
      {tab === 'files' ? <ProjectFiles {...{ project, reference, visible }}/> : <>
        <section>
          {master ? <>
            <small>{t('主会话', 'Master')}</small>
            <button className="panel-master" onClick={() => navigate({ panel: 'master', masterSessionId: master.id, runId: run?.run })}>
              <Layers size={30}/><b className="clip">{master.title}</b><ArrowUpRight size={15}/>
            </button>
            <div className="panel-row"><strong className="clip">{destination}</strong>
              <small>{run ? t('完成 ', '') + run.completed + '/' + run.total + t('', ' done') : t('新建', 'New')}</small></div>
          </> : <b>{t('独立会话', 'Standalone session')}</b>}
          {run ? <>
            <div className="run-progress">{counts.map((state, i) => <StatusDot key={i} state={state}/>)}</div>
            <small>{(['running', 'waiting', 'queued'] as const).filter(s => counts.includes(s)).map((s, i) =>
              <span key={s}>{i > 0 && ' · '}<span className={s === 'waiting' ? 'amber' : ''}>{counts.filter(state => state === s).length}
                {s === 'running' ? t(' 个运行中', ' running') : s === 'waiting' ? t(' 个等待你', ' needs you') : t(' 个排队中', ' queued')}</span></span>)}</small>
          </> : batch && <small>{tasks.length}{t(' 个子会话 · ', ' child sessions · ')}{ready}{t(' 个可立即开始', ' ready to start')}</small>}
        </section>
        <section>
          <div className="panel-row"><b>{t('执行顺序', 'Execution order')}</b><Workflow size={15}/></div>
          {!!task.dependsOn.length && <div className="task-flow">
            {dependencies.map(row => <div key={row.taskId}><b className="clip">{row.title}</b><TaskStatus row={row}/></div>)}
            {prior.map(item => <div key={item.id}><span className="task-number">{item.number}</span>
              <b className="clip">{item.title}</b><small>{item.target}</small></div>)}
          </div>}
          <div className="task-result">
            <b>{batch ? <span className="task-number">{task.number}</span> : <SquareTerminal size={14}/>}<span className="clip">{task.title}</span></b>
            <small className="clip">{[task.target, task.execution.model].filter(Boolean).join(' · ')}</small>
          </div>
          {!!task.dependsOn.length && <p>{parallel
            ? t('前置任务并行，全部完成后再' + task.title + '。', 'Sessions ' + prior.map(p => p.number).join(' and ') + ' run in parallel. Session ' + task.number + ' starts after they finish.')
            : t('依赖完成后，开始' + task.title + '。', task.title + ' starts when all selected sessions finish.')}</p>}
        </section>
        <section>
          <h3>{t('工作区', 'Workspace')}</h3>
          <div><Folder size={15}/><span className="clip" title={project}>{projectName}</span></div>
          {project && <div><GitBranch size={15}/>{batch && separate ? t('每个子会话使用独立工作树', 'One worktree per child session') : isolation}</div>}
        </section>
        {master && <section><h3>{t('结果回传', 'Results')}</h3>
          <div><CornerUpLeft size={15}/><span className="clip">{master.title}</span><ChevronRight size={12}/>{number}</div>
        </section>}
      </>}
    </div>
  </aside>
}
