import { summary as cleanSummary } from './language'
import { PanelResizer } from './layout'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowUpRight, Button, ChevronDown, ChevronRight, CircleX, FileCode, FileText, Folder, GitBranch,
  Input, Layers, MessageSquare, MessageSquareText, MessagesSquare, Search, SquareTerminal, StatusDot, Tabs, Terminal
} from '@clef/desktop-ui'
import type { SearchHit, SessionInfo } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { activityLabel, type Master, type Overview, type TreeRun, useSessionView } from './model'
import { dot, runName, sessionRoute } from './tree'
import { TaskStatus } from './dispatch-panel'
import { useSearch } from './files'
import { t } from './language'
import './work.css'
import './search.css'

type Props = {
  route: Route; title: string; model: Overview; projects: Map<string, string>; rows: SessionRow[]; visible: boolean; right: boolean
  navigate(route: Route): void; change(route: Route): void; preview(id?: string): void; inspect(row: SessionRow, hit: SearchHit): void
}
type Result = { row: SessionRow; hit: SearchHit; master?: Master; run?: TreeRun; project: string }
const category = { title: 'sessions', prompt: 'messages', reply: 'messages', tool: 'tools', file: 'files', path: 'files' }
const icons = { title: SquareTerminal, prompt: MessageSquareText, reply: MessagesSquare, tool: Terminal, file: FileText, path: FileText }
function folder(row: SessionRow) {
  const root = row.projectRoot ?? row.projectId
  return root.split('/').at(-2) === 'scratch' ? 'scratch' : root
}

function when(time?: number) {
  if (time == null) return
  const date = new Date(time)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString(document.documentElement.lang, { hour12: false, hour: '2-digit', minute: '2-digit' })
  today.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return t('昨天', 'Yesterday')
  today.setDate(today.getDate() - 6)
  if (date > today) return date.toLocaleDateString(document.documentElement.lang, { weekday: 'short' })
  return date.toLocaleDateString(document.documentElement.lang, { month: 'numeric', day: 'numeric' })
}
function mark(text: string, query: string) {
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  return i < 0 ? text : <>{text.slice(0, i)}<mark>{text.slice(i, i + query.length)}</mark>{text.slice(i + query.length)}</>
}
function Snippet({ hit }: { hit: SearchHit }) {
  return <>{hit.before}<mark>{hit.match}</mark>{hit.after}</>
}

function Preview({ result, model, open, inspect, navigate, preview }: Pick<Props, 'model' | 'inspect' | 'navigate' | 'preview'> & {
  result: Result; open(): void
}) {
  const { row, hit, master, run, project } = result
  const view = useSessionView(model, row.session)
  const [tab, select] = useState('preview')
  const [info, set] = useState<SessionInfo>()
  const [error, fail] = useState(false)
  useEffect(() => {
    if (tab !== 'preview') return
    let active = true
    preview(hit.sessionId)
    void window.clef.sessionInfo(hit.sessionId).then(value => { if (active) { set(value); fail(false) } }, () => { if (active) fail(true) })
    return () => { active = false; preview(undefined) }
  }, [hit.sessionId, tab, preview])
  const turn = info?.turns.find(t => t.turnId === hit.turnId)
  const data = view.turns.get(hit.turnId)
  const reply = turn?.outcome?.summary ?? data?.result ?? [...view.blocks.values()].filter(b => b.turnId === hit.turnId && b.kind === 'text').map(b => b.text).join('\n')
  return <aside className="right-panel search-preview">
    <PanelResizer side="right"/>
    <Tabs value={tab} onChange={select} items={[{ id: 'preview', label: t('消息预览', 'Message preview') }, { id: 'run', label: t('编排', 'Run') }]}/>
    <div className="panel-body">
      <section>
        {master && run ? <button className="preview-path" onClick={() => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })}>
          <Layers size={15}/><span className="clip">{master.title}</span><ChevronRight size={13}/>Run {run.number}</button> :
          <small>{t('独立会话', 'Standalone')}</small>}
        <h2><span className="clip">{mark(row.title, hit.match)}</span><TaskStatus row={row}/></h2>
        <div><SquareTerminal size={14}/>{[row.provider, row.model].filter(Boolean).join(' · ')}</div>
      </section>
      {tab === 'run' ? run && <section>
        <h3>{runName(run)} · {run.completed}/{run.total}</h3>
        {run.rows.map(item => <button key={item.session} className="sibling" aria-current={item === row} onClick={() => navigate(sessionRoute(item))}>
          <StatusDot state={dot(item)}/><span className="clip">{item.title}</span><small>{item.provider}</small>
        </button>)}
      </section> : <section>
        {error && <small role="alert">{t('无法读取会话详情', 'Unable to load session')}</small>}
        {(turn?.input || hit.source === 'prompt') && <>
          <div><Layers size={14}/>{master ? t('来自主会话', 'From master session') : t('提问', 'Prompt')}
            <time>{when(row.turnId === hit.turnId ? row.startedAt : undefined)}</time></div>
          <button className="preview-prompt" onClick={() => inspect(row, hit)}>
            {turn?.input ? mark(turn.input, hit.match) : <Snippet hit={hit}/>}
          </button>
        </>}
        {(reply || hit.source === 'reply') && <>
          <div><b><SquareTerminal size={15}/>{row.provider}</b><time>{when(data?.providerEndedAt)}</time></div>
          <p>{reply ? mark(reply, hit.match) : <Snippet hit={hit}/>}</p>
        </>}
        {(hit.path || hit.source === 'tool') && <button className="preview-match" onClick={() => inspect(row, hit)}><Snippet hit={hit}/></button>}
        {data?.changes?.files.map(file => <button key={file.path} className="preview-file" onClick={() => inspect(row, { ...hit, path: file.path })}>
          <ChevronRight size={13}/><FileCode size={14}/><span className="clip stretch">{file.path}</span>
          {file.additions != null && <span className="completed">+{file.additions}</span>}
          {file.deletions != null && <span className="failed">−{file.deletions}</span>}
        </button>)}
        <Button onClick={open}><ArrowUpRight size={14}/>{master ? t('在子会话中打开', 'Open in child session') : t('在会话中打开', 'Open in session')}</Button>
      </section>}
      <section>
        <small>{t('工作区', 'Workspace')}</small>
        <p><Folder size={15}/><span className="clip">{project}</span></p>
        {row.branch && <p><GitBranch size={15}/><span className="clip">{row.branch}</span></p>}
      </section>
    </div>
  </aside>
}

export default function GlobalSearch({ route, title, model, projects, rows, visible, right, change, preview, inspect, navigate }: Props) {
  const term = route.query ?? ''
  const [project, pick] = useState('')
  const [filter, select] = useState('all')
  const [offset, paginate] = useState(0)
  const [index, highlight] = useState(0)
  const selected = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState('')
  const { page, error } = useSearch(term, offset, visible, route.sessionId)
  const names = useMemo(() => {
    const map = new Map(projects)
    for (const row of rows) {
      const root = folder(row)
      if (!map.has(root)) map.set(root, root === 'scratch' ? t('临时工作区', 'Temporary workspace') : root.split('/').at(-1)!)
    }
    return map
  }, [projects, rows])
  const found = useMemo(() => {
    const { masters } = model.tree(rows)
    const results: Result[] = []
    for (const hit of page?.hits ?? []) {
      const row = rows.find(r => r.session === hit.sessionId && r.turnId === hit.turnId) ?? rows.findLast(r => r.session === hit.sessionId)
      if (!row || project && folder(row) !== project) continue
      // Engine titles can include serialized orchestration tags. Only show matches in the visible title.
      if (hit.source === 'title' && !row.title.toLowerCase().includes(hit.match.toLowerCase())) continue
      const master = masters.get(row.masterSessionId ?? '')
      const run = master?.runs.find(r => r.run === row.run)
      results.push({ row, hit, master, run, project: names.get(folder(row))! })
    }
    return results
  }, [model, page, rows, project, names])
  const tabs = [
    ['all', t('全部', 'All')], ['sessions', t('会话', 'Sessions')], ['messages', t('消息', 'Messages')],
    ['tools', t('工具', 'Tools')], ['files', t('文件', 'Files')]
  ].map(([id, label]) => ({ id, label, count: found.filter(r => id === 'all' || category[r.hit.source] === id).length }))
  const labels = { title: t('会话标题', 'Session title'), prompt: t('提问', 'Prompt'), reply: t('回答', 'Reply'),
    tool: t('工具', 'Tool'), file: t('文件', 'File'), path: t('文件', 'File') }
  const results = useMemo(() => {
    const hits = found.filter(r => filter === 'all' || category[r.hit.source] === filter)
    const groups = Map.groupBy(hits, r => JSON.stringify([r.master?.id, r.run?.run, folder(r.row)]))
    return [...groups.values()].sort((a, b) => Number(!!b[0].master) - Number(!!a[0].master)).flatMap(group =>
      group.map((result, i) => ({ ...result, heading: !i })))
  }, [found, filter])
  const current = results[index]
  useLayoutEffect(() => { selected.current?.scrollIntoView({ block: 'nearest' }) }, [index, term, offset, filter, project, !!current])
  useEffect(() => {
    if (!visible || !results.length) return
    const seen = new Set<number>()
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const i = Number((entry.target as HTMLElement).dataset.index)
        if (entry.intersectionRatio >= .5) seen.add(i)
        else seen.delete(i)
      }
      setRange(seen.size && seen.size < results.length ? (Math.min(...seen) + 1) + '–' + (Math.max(...seen) + 1) : '')
    }, { root: list.current, threshold: .5 })
    list.current!.querySelectorAll('[data-index]').forEach(el => observer.observe(el))
    return () => observer.disconnect()
  }, [results, visible])
  function open(result: Result) {
    if (result.hit.path) inspect(result.row, result.hit)
    else navigate({ ...sessionRoute(result.row), turnId: result.hit.turnId })
  }
  function search(query: string) {
    change({ ...route, query })
    highlight(0)
    paginate(0)
  }
  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || !results.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      highlight((index + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
    } else if (event.key === 'Enter' && current) {
      event.preventDefault()
      open(current)
    }
  }
  const standalone = t('独立会话', 'Standalone')
  return <>
    <main className="work-main global-search">
      <header><h1>{title}</h1>
        {route.sessionId ? <button className="cf-button" onClick={() => change({ panel: 'search', query: term })}>
          <span className="clip">{rows.find(r => r.session === route.sessionId)?.title}</span><CircleX size={14}/></button> :
          <label className="cf-button"><Folder size={16}/><span className="clip">{names.get(project) ?? t('所有项目', 'All projects')}</span><ChevronDown size={13}/>
            <select aria-label={t('项目', 'Project')} value={project} onChange={e => { pick(e.target.value); highlight(0) }}>
              <option value="">{t('所有项目', 'All projects')}</option>
              {[...names].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
            </select>
          </label>}
      </header>
      <Input leading={<Search size={16}/>} trailing={term && <button aria-label={t('清除', 'Clear')} onClick={() => search('')}><CircleX size={15}/></button>}
        autoFocus type="text" value={term} placeholder={t('搜索标题、消息、工具和路径', 'Search titles, messages, tools and paths')}
        onChange={e => search(e.target.value)} onKeyDown={keyDown}/>
      <Tabs items={tabs} value={filter} onChange={id => { select(id); highlight(0) }}/>
      <div className="search-groups" ref={list} onKeyDown={keyDown}>
        {term.trim() && !results.length && <p>{error || (page ? t('没有匹配项', 'No matches') : t('正在搜索…', 'Searching…'))}</p>}
        {results.map((result, i) => {
          const { row, hit, master, run } = result
          const Icon = icons[hit.source]
          return <div key={i}>
            {result.heading && <h3>{master && run ? <><Layers size={15}/><b className="clip">{master.title}</b>
              <ChevronRight size={12}/><span className="clip">{runName(run)}</span></> : <><MessageSquare size={15}/><b>{standalone}</b></>}
              <small className="clip">{result.project}</small>
            </h3>}
            <button ref={i === index ? selected : undefined} data-index={i} aria-current={i === index}
              onClick={() => right ? highlight(i) : open(result)} onDoubleClick={() => open(result)}>
              <Icon size={17}/><div><span><StatusDot state={dot(row)}/><b className="clip">{mark(row.title, hit.match)}</b>
                <small>·　{labels[hit.source]}</small><time>{when(row.turnId === hit.turnId ? row.updatedAt : undefined)}</time></span>
                <span className="clip" title={row.failure}>{hit.source === 'title' ? row.activity ? activityLabel(row) : row.failure && cleanSummary(row.failure) || [row.provider, row.model].filter(Boolean).join(' · ') :
                  hit.path || hit.source === 'tool' ? <code><Snippet hit={hit}/></code> : <Snippet hit={hit}/>}</span>
              </div>
            </button>
          </div>
        })}
      </div>
      <footer>
        {page && (range ? t('显示 ' + range + ' 条，共 ' + results.length + ' 条', range + ' of ' + results.length + ' results')
          : t('共 ' + results.length + ' 条结果', results.length + (results.length === 1 ? ' result' : ' results')))}
        {!!offset && <button onClick={() => { paginate(offset - 30); highlight(0) }}>{t('上一页', 'Previous')}</button>}
        {page?.more && <button onClick={() => { paginate(offset + 30); highlight(0) }}>{t('下一页', 'Next')}</button>}
        <span className="stretch"/><kbd>↑</kbd><kbd>↓</kbd>{t('选择', 'Select')}<i/><kbd>↵</kbd>{t('打开', 'Open')}
      </footer>
    </main>
    {right && (current ? <Preview key={current.row.session} result={current} model={model}
      open={() => open(current)} {...{ inspect, navigate, preview }}/> : <aside className="right-panel"><PanelResizer side="right"/></aside>)}
  </>
}
