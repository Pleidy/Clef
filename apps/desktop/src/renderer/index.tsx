import { attentionFor } from '@clef/contracts'
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { forgetDraft } from '@clef/desktop-ui'
import { queuedChats, externalDrafts, forgetChats, organize, useListSync, useNoted } from './list-sync'
import { preloadModels, refreshModels } from './model-catalog'
import type { DesktopNotice, ServiceStatus } from '@clef/contracts'
import type { Counts, DesktopApi, Route, TaskInfo } from '../ports'
import { groups, isLive, matches, Overview, rowKey, states, status } from './model'
import { Icon } from './ui'
import type { SessionProps } from './session'
import type { Flags, Tool } from './workspace'
import { t, stateLabel } from './language'
import './style.css'
import { descendants, sessionRoute } from './tree'
import { external } from './child-model'
import { Shell, useCompact } from './shell'
import './panel.css'
import SessionList from './home/overview'
import { decisions, type Away } from './home/parts'
import { Empty, Loading } from './states'
import type { FileLocation } from './files'

declare const __PRODUCT_NAME__: string

declare global { interface Window { clef: DesktopApi } }

const ExternalChat = lazy(() => import('./external-chat'))
const Live = lazy(() => import('./home/live'))
const Inbox = lazy(() => import('./home/inbox'))
const AwaySummary = lazy(() => import('./home/away'))
const HomePanel = lazy(() => import('./home-panel'))
const Workspace = lazy(() => import('./workspace'))
document.documentElement.style.colorScheme = localStorage.theme || 'light dark'
document.documentElement.lang = localStorage.language || 'zh-CN'
const Settings = lazy(() => import('./settings'))
const NewTask = lazy(() => import('./dispatch'))
const Palette = lazy(() => import('./commands'))
const GlobalSearch = lazy(() => import('./search'))
const loadSession = () => import('./session')
const api = window.clef
const Tray = lazy(() => import('./onboarding').then(m => ({ default: m.TrayMenu })))
const filters = [
  ['grid', '全部会话'], ['running', states.running], ['waiting', states.waiting],
  ['review', '待核对'], ['completed', '已完成'], ['failed', states.failed], ['box', '已归档']
] as const

function Session(props: SessionProps) {
  const { row, visible, pane } = props
  const [page, setPage] = useState<typeof import('./session')>()
  useEffect(() => { void loadSession().then(setPage) }, [])
  const [refresh, reload] = useState(0)
  const [detail, set] = useState<TaskInfo>()
  const [error, fail] = useState('')
  const update = pane ? row.state : row
  useEffect(() => {
    if (!visible || props.disconnected || row.origin === 'provider') return
    let active = true
    void api.taskInfo(row.session).then(data => {
      if (active) { set(data); fail('') }
    }, () => { if (active) fail(t('无法读取会话详情，请检查引擎连接。', 'Cannot read session. Check the engine connection.')) })
    return () => { active = false }
  }, [update, row.turnId, visible, refresh, props.disconnected])
  if (!page) return pane ? null : <Loading selection={props.selection}/>
  return <page.SessionPage {...props} detail={detail} error={error} reload={() => reload(n => n + 1)}/>
}

function showPage(node: HTMLDialogElement | null) {
  if (!node) return
  node.setAttribute('closedby', 'closerequest')
  node.show()
  return () => node.close()
}

function App() {
  const [reading] = useState(() => JSON.parse(localStorage.reading ?? '{}'))
  const position = useRef({ scroll: reading.scroll ?? 0, tab: reading.tab, expanded: new Map<string, boolean>(reading.expanded) })
  const livePosition = useRef({ left: reading.left ?? 0, manualUntil: 0 })
  const [preferences, setPreferences] = useState<Route>()
  const [history, changeHistory] = useState<{ entries: Route[]; index: number }>(() => {
    const [runId, sessionId] = JSON.parse(reading.key ?? '[]')
    const route = reading.route ?? (sessionId ? { panel: 'session', runId, sessionId } : { panel: reading.live ? 'live' : 'home' })
    return { entries: [route], index: 0 }
  })
  const route = history.entries[history.index]
  // Like Session, commit the loaded page without waiting for a Suspense retry.
  const [MasterPage, setMasterPage] = useState<typeof import('./master').default>()
  useEffect(() => {
    if (route.panel === 'master' && !MasterPage) void import('./master').then(page => setMasterPage(() => page.default))
  }, [route.panel, MasterPage])
  const live = route.panel === 'live'
  const inbox = route.panel === 'inbox'
  const creating = route.panel === 'new'
  const searching = route.panel === 'search'
  const settings = ['home', 'live', 'master', 'session', 'inbox', 'new', 'search'].includes(route.panel) ? undefined : route
  const compact = useCompact()
  const [panel, setPanel] = useState<boolean>()
  const [terminal, setTerminal] = useState(false)
  const [file, setFile] = useState<FileLocation>()
  function browse(file?: FileLocation) {
    setFile(file)
    if (file) setPanel(!compact || !file.path)
  }
  function resetPanels() {
    setPanel(undefined)
    setFile(undefined)
    setTerminal(false)
  }
  const [notices, setNotices] = useState<DesktopNotice[]>([])
  const [away, setAway] = useState<Away>()
  const [awayError, setAwayError] = useState(false)
  const [inspected, inspect] = useState<string>()
  const [projects, setProjects] = useState(new Map<string, string>())
  const [model] = useState(() => {
    const model = new Overview()
    if (reading.session) model.view(reading.session).scroll = reading.offset
    return model
  })
  const [, setRevision] = useState(0)
  const [counts, setCounts] = useState<Counts>({ running: 0, needsYou: 0 })
  const [service, setService] = useState<ServiceStatus>()
  const lastSelected = useRef<string | null>(null)
  const subscriptions = useRef<string[] | string | null>(null)
  const [previewSession, setPreviewSession] = useState<string>()
  const [collapsed, collapse] = useState(false)
  const [palette, setPalette] = useState(false)
  const [tool, setTool] = useState<Tool>()
  const [flags, setFlags] = useState<Record<string, Flags>>(() => JSON.parse(localStorage.sessionFlags ?? '{}'))
  const [settingsVersion,bumpSettings] = useState(0)
  useEffect(()=>api.onSettingsChanged(()=>{
    refreshModels()
    bumpSettings(v=>v+1)
    window.dispatchEvent(new Event('clef:settings-closed'))
  }),[])
  const [syncError, setSyncError] = useState(false)
  const [filter, setFilter] = useState<string>('grid')
  const [group, setGroup] = useState('run')
  const [provider, setProvider] = useState('')
  const [search, setSearch] = useState('')
  const [runId, setRunId] = useState<string>()
  const [visible, setVisible] = useState(!document.hidden)
  function show(tool?: Tool) {
    if (tool?.page === 'search') navigate({ panel: 'search', query: tool.query, sessionId: tool.searchSession })
    else setTool(tool)
  }
  function updatePage(next: Route) {
    changeHistory(({ entries, index }) => ({ entries: entries.with(index, next), index }))
  }
  function navigate(route: Route) {
    show(undefined)
    setPalette(false)
    if (['settings','phone','updates'].includes(route.panel)) return setPreferences(route)
    setPreferences(undefined)
    if (route.panel === 'terminal' && current) return setTerminal(open => !open)
    resetPanels()
    changeHistory(({ entries, index }) => ({
      entries: [...entries.slice(0, index + 1), route], index: index + 1
    }))
  }
  function move(by: number) {
    resetPanels()
    changeHistory(({ entries, index }) => ({ entries, index: index + by }))
  }
  useEffect(() => {
    if (!visible) return
    const service = api.onService(setService)
    const counts = api.onCounts(setCounts)
    const notices = api.onNotices(setNotices)
    void api.notices().then(setNotices)
    return () => { counts(); service(); notices() }
  }, [visible])
  const showAway = (route.panel === 'home' || inbox) && visible
  useEffect(() => {
    if (!showAway) return
    const refresh = () => void api.awayActivity().then(data => {
      setAway(data)
      setAwayError(false)
    }, () => setAwayError(true))
    refresh()
    return api.onReturn(refresh)
  }, [showAway])
  const onPanel = useEffectEvent(navigate)
  useLayoutEffect(() => {
    const panels = api.onPanel(route => onPanel(route))
    let frame = 0
    const sessions = api.onSessions(event => {
      if (model.apply(event) === 'gap' && event.kind === 'block') void api.showSession(subscriptions.current, event.session)
      if (event.kind === 'projection' && event.session === null && event.reset) return setRevision(r => r + 1)
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setRevision(r => r + 1) })
    })
    function changed() { setVisible(!document.hidden) }
    document.addEventListener('visibilitychange', changed)
    return () => {
      panels()
      sessions()
      document.removeEventListener('visibilitychange', changed)
      cancelAnimationFrame(frame)
    }
  }, [model])
  useEffect(() => {
    if (!model.online || route.panel === 'tray') return
    let active = true
    const idle = requestIdleCallback(() => {
      void api.taskSetup([]).then(setup => { if (active) preloadModels(setup.routes) }, () => {})
    }, { timeout: 1000 })
    return () => { active = false; cancelIdleCallback(idle) }
  }, [model.online, route.panel === 'tray'])
  const noted = useNoted()
  const records = model.list()
  const hasSessions = records.length > 0
  useEffect(() => {
    if (!visible || !hasSessions) return
    const idle = requestIdleCallback(() => { void loadSession() })
    return () => cancelIdleCallback(idle)
  }, [hasSessions, visible])
  const projectPaths = useMemo(() => JSON.stringify([...new Set(records.map(r => r.projectId))].sort()), [records])
  useEffect(() => {
    if (visible && model.online && !settings) syncProjects()
  }, [model.online, projectPaths, settings, visible])
  function syncProjects() {
    void api.projects().then(list => {
      setProjects(new Map(list.map(p => [p.projectId, p.name])))
      setSyncError(false)
    }, () => setSyncError(true))
  }
  const inherited = useMemo(() => {
    const ids = new Set(records.map(row => row.session))
    return new Set(records.filter(r => r.masterSessionId && !ids.has(r.masterSessionId) &&
      flags[r.masterSessionId]?.archived).map(r => r.session))
  }, [records, flags])
  function rowFlags(id: string) {
    return inherited.has(id) ? { ...flags[id], archived: true } : flags[id]
  }
  const rows = useMemo(() => records.filter(r => {
    const f = rowFlags(r.session)
    if (filter === 'waiting') return attentionFor(r, noted).phase === 'waiting'
    return filter === 'box' ? f?.archived : !f?.archived
  }), [records, flags, filter, inherited, noted])
  const all = useMemo(() => {
    const pinned = rows.filter(r => flags[r.session]?.pinned)
    const rest = rows.filter(r => !flags[r.session]?.pinned)
    if (group !== 'run') rest.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    const list = groups(rest, group === 'project' ? r => r.projectRoot ?? r.projectId :
      group === 'time' ? r => r.updatedAt ? new Date(r.updatedAt).toLocaleDateString(document.documentElement.lang) : '—' : undefined)
    if (group === 'project') for (const g of list) g.title = projects.get(g.run) ?? g.run
    if (pinned.length) list.unshift({ run: '', title: t('置顶', 'Pinned'), rows: pinned.map(row => ({ ...row, depth: 0 })) })
    return list
  }, [rows, flags, group, projects])
  function change(id: string, value: Flags) {
    const next = { ...flags, [id]: { ...value } }
    // An external master has no standalone overview row. Restoring one of
    // its entries in the archive should also restore the parent in both lists.
    if (value.archived === false) {
      const parent = records.find(r => r.session === id)?.masterSessionId
      if (parent && flags[parent]?.archived && !records.some(r => r.session === parent))
        next[parent] = { ...flags[parent], archived: false }
    }
    const changes: NonNullable<import('@clef/contracts').ListPatch['chats']> = {}
    for (const [key, fields] of Object.entries(next)) {
      if (fields === flags[key]) continue
      for (const f of ['name','pinned','archived','folder'] as const) {
        if (fields[f] !== undefined && fields[f] !== flags[key]?.[f]) changes[key] = { ...changes[key], [f]: fields[f] ?? false }
      }
    }
    if (Object.keys(changes).length) organize({ chats: changes })
    localStorage.sessionFlags = JSON.stringify(next)
    setFlags(next)
    show(undefined)
    if (flags[id]?.archived !== value.archived) home()
    setRunId(undefined)
  }
  function forget(ids:Set<string>) {
    forgetChats(ids)
    for (const id of ids) { forgetDraft(id); forgetDraft('external/'+id) }
    const next:Record<string,Flags> = JSON.parse(localStorage.sessionFlags||'{}')
    for (const id of ids) delete next[id]
    localStorage.sessionFlags = JSON.stringify(next)
    setFlags(next)
    if (tool?.row && ids.has(tool.row.session)) show(undefined)
    if (route.sessionId && ids.has(route.sessionId) || route.masterSessionId && ids.has(route.masterSessionId)) home()
  }
  const reconcile = useEffectEvent(()=>{
    const valid = new Set(records.flatMap(r=>r.masterSessionId?[r.session,r.masterSessionId]:[r.session]))
    const stored = Object.keys(localStorage).filter(k=>k.startsWith('desktop-ui.draft.')).map(k=>k.slice(17))
    const missing = new Set([...Object.keys(flags),...queuedChats(),...externalDrafts.keys(),...stored.filter(id=>!id.startsWith('new/')),
      ...[route.sessionId,route.masterSessionId].filter((id):id is string=>!!id)].filter(id=>!valid.has(id)))
    if (missing.size) forget(missing)
  })
  useEffect(()=>{ if (model.ready && route.panel!=='tray') reconcile() },[records])
  useListSync(!!model.online && model.ready && route.panel !== 'tray', setFlags)
  async function remove(id:string,external:boolean) {
    const ids = new Set([id])
    let size
    do {
      size = ids.size
      for (const row of records) if (ids.has(row.parentSessionId??'') || ids.has(row.masterSessionId??'')) ids.add(row.session)
    } while (size!==ids.size)
    const tree = records.some(r=>ids.has(r.session) && r.branch)
    if (!window.confirm(t('永久删除此聊天及关联子会话？正在执行的任务将停止，无法撤销。项目源码和外部原生历史保留。',
      'Permanently delete this chat and its children? Active tasks will stop. Project sources and external history are kept.') +
      (tree?t(' 将清理干净的独立工作树，保留有改动的工作树。',' Clean worktrees will be removed. Modified ones will remain.') : ''))) return
    try {
      const reply = await api.deleteSession(id,external)
      if (reply.status==='accepted') forget(ids)
      else window.alert(reply.status==='rejected' && reply.reason==='has-dependents' ?
        t('仍有其他任务依赖此会话。','Other tasks depend on this chat.') : t('删除失败','Delete failed'))
    } catch { window.alert(t('删除未确认，请检查连接。','Deletion unconfirmed. Check the connection.')) }
  }
  const target = route.panel === 'session' ? route : undefined
  const current = target && records.findLast(row => row.session === target.sessionId &&
    (!target.runId || row.run === target.runId || (!reading.route && route === history.entries[0] && target.runId === row.masterSessionId)) && (!target.attemptId || row.attempt === target.attemptId))
  const tree = useMemo(() => model.tree(records.filter(row => {
    const f = flags[row.session]
    return !f?.archived || attentionFor(row,noted).phase==='waiting' || row.session === current?.session
  })), [model, records, flags, current?.session, noted])
  const selectedMaster = tree.masters.get(route.masterSessionId ?? current?.masterSessionId ?? current?.session ?? '')
  const master = selectedMaster && !selectedMaster.row && flags[selectedMaster.id]?.name ?
    { ...selectedMaster, title: flags[selectedMaster.id].name! } : selectedMaster
  const run = master?.runs.find(r => r.run === (route.runId ?? current?.run)) ?? (creating ? undefined : master?.runs[0])
  useEffect(() => setPanel(undefined), [compact])
  const right = panel ?? (!compact && (current ? !!master || !!current.agentCount || !!target?.agentId || !!target?.preview || !!current.pending || ['ready','conflict'].includes(current.merge)
    : !creating && (hasSessions || searching || !!settings)))
  const narrowPanel = compact && right && !!(current || master)
  const key = current && rowKey(current)
  useEffect(() => {
    if (key) lastSelected.current = key
    function remember() {
      if (route.panel === 'tray') return
      localStorage.reading = JSON.stringify({ route: settings ? undefined : { ...route, preview: undefined }, key, session: current?.session, offset: current && model.view(current.session).scroll,
        scroll: position.current.scroll, tab: position.current.tab, expanded: [...position.current.expanded], live, left: livePosition.current.left })
    }
    window.addEventListener('pagehide', remember)
    return () => window.removeEventListener('pagehide', remember)
  }, [key, live, model, route])
  const managed = tool?.row && records.find(row => rowKey(row) === rowKey(tool.row!))
  const query = search.toLowerCase().trim()
  const runs = useMemo(() => {
    if (filter === 'grid' && !provider && !query && runId === undefined) return all
    return all.filter(g => runId === undefined || g.run === runId).map(g => ({
      ...g, rows: g.rows.filter(r => (!provider || r.provider === provider) && (filter === 'box' || filter === 'waiting' || matches(r, filter)) &&
        [g.title, r.title, r.provider, r.model, r.projectId, r.branch, projects.get(r.projectRoot ?? r.projectId)].some(s => s?.toLowerCase().includes(query)))
    })).filter(g => g.rows.length)
  }, [all, filter, provider, query, runId, projects])
  const grouped = group !== 'run' || runs !== all
  const filteredTree = useMemo(() => grouped || rows.length === records.length
    ? tree : model.tree(rows), [grouped, tree, rows, records, model])
  const panes = useMemo(() => {
    const rows = runs.flatMap(g => g.rows.filter(r => runs === all
      ? status(r.state) === 'running' || r.state === 'waiting' : isLive(r)))
    const groups = [...Map.groupBy(rows, r => r.masterSessionId).values()]
    return [...groups.map(g => g[0]), ...groups.flatMap(g => g.slice(1))]
  }, [runs, all])
  const board = !settings && !current && live && panes.length > 0
  const active = visible && !settings ? ((inbox || route.away) && right ? inspected : searching && right ? previewSession : current?.session) ?? null : null
  useEffect(() => {
    if (!board) {
      subscriptions.current = active
      void api.showSession(active)
    }
  }, [active, board])
  function openTask(run: string, session: string) {
    navigate({ panel: 'session', sessionId: session, runId: run })
  }
  function home() { navigate({ panel: 'home' }) }
  const last = current ?? master?.row ?? run?.rows[0] ?? rows.find(row => rowKey(row) === lastSelected.current) ?? panes[0] ?? runs[0]?.rows[0]
  const title = creating ? t('新聊天', 'New chat') : searching ? (route.sessionId ? t('搜索当前会话', 'Search this session') : t('全局搜索', 'Global search')) :
    route.away ? t('离开期间', 'While you were away') : route.panel === 'inbox' ? t('需要你', 'Needs you') : route.panel === 'terminal' ? t('终端', 'Terminal') :
    settings ? t('设置', 'Settings') : current?.title ?? master?.title ?? (live ? t('全局实时', 'Live view') : t('总览', 'Overview'))
  const labelOf = (key: string, zh: string) => stateLabel(key, t(zh, ({ grid: 'All sessions', box: 'Archived' } as Record<string, string>)[key] ?? zh))
  const homeData = { records, tree, notices, navigate }
  const heading = runId !== undefined ? all.find(g => g.run === runId)?.title ?? title :
    filter === 'grid' ? live ? title : t('会话总览', 'Session overview') : labelOf(filter, filters.find(f => f[0] === filter)![1])
  function create() {
    navigate({ panel: 'new' })
  }
  const shortcuts = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('dialog:modal') || e.altKey) return
    const key = e.key.toLowerCase()
    if (key === 'f' && e.shiftKey && (e.metaKey || e.ctrlKey)) show({ page: 'search' })
    else if (e.metaKey && !e.shiftKey) {
      if (key === '/') setPalette(true)
      else if (key === 'k') show({ page: 'search' })
      else if (key === 'n') create()
      else if (key === 'f') show({ page: 'search', searchSession: current?.session })
      else if (key === 'b' || key === '\\') collapse(v => !v)
      else if (key === ',') navigate({ panel: 'settings' })
      else return
    } else return
    e.preventDefault()
  })
  useEffect(() => {
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [])
  useEffect(() => { document.title = title + ' · ' + __PRODUCT_NAME__ }, [title])
  if (route.panel === 'tray') return <Suspense><Tray counts={counts} online={model.online}/></Suspense>
  return <>
    {preferences && <Suspense><Settings key={settingsVersion} route={preferences} open={navigate} close={() => { setPreferences(undefined); syncProjects(); window.dispatchEvent(new Event('clef:settings-closed')) }}
      records={records} masters={tree.masters} last={last} notices={notices} visible={visible} previous={route}
      online={model.online} counts={counts} service={service} languageChanged={() => setRevision(r => r + 1)}/></Suspense>}
    {palette && <Suspense><Palette {...{ master, run, current, rows, last, navigate, create }} needs={counts.needsYou}
      collapse={() => collapse(v => !v)} close={() => setPalette(false)}/></Suspense>}
    {tool && <Suspense><Workspace remove={remove} key={tool.row?.session} tool={managed ? { ...tool, row: managed } : tool} rows={records}
      flags={rowFlags(tool.row?.session ?? '') ?? {}} change={f => change(tool.row!.session, f)}
      close={() => show(undefined)} openTask={openTask}/></Suspense>}
    <Shell remove={remove} {...{ model, projects, tree, current, route, master, run, navigate, title, collapsed: collapsed || narrowPanel, right, notices, visible, flags, change }}
      needs={decisions(notices, noted, true).length} sync={syncError ? syncProjects : undefined}
      back={history.index ? () => move(-1) : undefined} forward={history.index < history.entries.length - 1 ? () => move(1) : undefined}
      collapse={() => { if (narrowPanel) { setPanel(false); collapse(false) } else collapse(v => !v) }} toggleRight={() => { if (right && !file?.path) setFile(undefined); setPanel(!right) }}
      create={() => create()} search={() => show({ page: 'search', query: search })}
      terminal={terminal} browsing={!!file}
      files={current ? () => {
        if (compact && file) setPanel(false)
        browse(file ? undefined : {})
      } : last && (() => show({ page: 'files', row: last }))} manage={row => show({ page: 'manage', row })}
      filters={<>
          <select aria-label={t('执行端筛选', 'Filter by provider')} value={provider} onChange={e => setProvider(e.target.value)}>
            <option value="">{t('全部执行端', 'All providers')}</option>
            {[...new Set(records.map(r => r.provider))].map(id => <option key={id}>{id}</option>)}
          </select>
          <label className="search"><Icon name="search"/><input type="search" placeholder={t('搜索会话或工作区', 'Filter sessions or folders')} value={search}
            onChange={e => setSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') show({ page: 'search', query: search }) }}/></label>
            {filters.map(([key, label]) => <button key={key} className="side-row" aria-current={runId === undefined && filter === key}
              onClick={() => { home(); setFilter(key); setRunId(undefined); setSearch('') }}>
              <Icon name={key} size={17}/>{labelOf(key, label)}<small>{key === 'waiting' ? records.filter(r=>attentionFor(r,noted).phase==='waiting').length : records.filter(r => {
                const f = rowFlags(r.session)
                return key === 'box' ? f?.archived : !f?.archived && matches(r, key)
              }).length}</small>
            </button>)}
            <hr/>
            <select className="side-row" aria-label={t('分组方式', 'Group by')} value={group}
              onChange={e => { setGroup(e.target.value); setRunId(undefined) }}>
              <option value="run">{t('运行分组', 'Runs')}</option>
              <option value="time">{t('时间', 'Date')}</option>
              <option value="project">{t('项目', 'Project')}</option>
            </select>
            {all.map(g => <button key={g.run} className="side-row" aria-current={runId === g.run} title={g.title}
              onClick={() => { home(); setRunId(g.run); if (filter !== 'box') setFilter('grid') }}>
              <Icon name="layers"/><span className="clip">{g.title}</span><small>{g.rows.length}</small>
            </button>)}
      </>}>
      {creating || searching ? <dialog className="work-page" ref={showPage} aria-label={title} onCancel={e => {
        e.preventDefault()
        if (history.index) move(-1)
        else home()
      }}><Suspense>
        {creating ? <NewTask key={route.projectId} initialProject={route.projectId} example={route.query} clearExample={() => updatePage({...route,query:undefined})} sessions={rows} visible={visible} open={openTask}/> :
          <GlobalSearch key={route.sessionId} {...{ route, title, model, projects, right, visible, navigate }} rows={records} change={updatePage}
            preview={setPreviewSession} inspect={(row, hit) => {
              if (!hit.path) return show({ page: 'manage', row, hit })
              navigate({ ...sessionRoute(row), turnId: hit.turnId })
              browse({ path: hit.path, line: hit.line, turnId: hit.turnId })
            }}/>}
      </Suspense></dialog> :
      inbox ? <Suspense><Inbox key={route.resultId} {...homeData} {...{ route, model, right, visible, inspect, away, awayError }}/></Suspense> :
      route.away ? <Suspense><AwaySummary {...homeData} {...{ right, visible, inspect, model, away, awayError }}/></Suspense> :
      settings ? <div className="settings-wrap"><Suspense><Settings key={settingsVersion} route={settings} open={navigate}
        records={records} masters={tree.masters} last={last} notices={notices} visible={visible}
        previous={history.entries.slice(0, history.index).findLast(r => r.panel === 'master' || r.panel === 'session')}
        online={model.online} counts={counts} service={service} languageChanged={() => setRevision(r => r + 1)}/></Suspense></div> :
      route.panel === 'master' && master && run && external(master) && !route.summary ?
        <Suspense><ExternalChat key={master.id} {...{ master, run, navigate, visible, right, notices, records }} panel={setPanel} offline={model.online === false}/></Suspense> :
      route.panel === 'master' && master && run ? MasterPage && <MasterPage key={JSON.stringify([master.id, run.run])}
        {...{ master, run, navigate, notices, right, visible }} showPanel={() => setPanel(true)} open={openTask}
        create={create}/> :
      current ? <Session key={key} panel={setPanel} indexes={model.agents} sessions={rows} target={target} archived={flags[current.session]?.archived} open={openTask} row={current}
        selection={{ master, run, navigate }} notices={notices} right={right} disconnected={model.online === false}
        terminal={terminal ? () => setTerminal(false) : undefined} file={file} browse={browse}
        tool={page => page === 'files' ? browse({}) : show({ page, row: current })}
        pendingChildren={descendants(tree, current.session).filter(r => r.pending && attentionFor(r, noted).phase === 'waiting')}
        view={model.view(current.session)} visible={visible}/> :
      board ? <Suspense><Live {...homeData} title={heading} model={model} rows={panes} right={right} position={livePosition.current}
        visible={visible} subscriptions={subscriptions} render={row =>
          <Session row={row} view={model.view(row.session)} visible={visible} pane open={openTask}
            selection={{ master: tree.masters.get(row.masterSessionId ?? ''), navigate }}
            tool={page => show({ page, row })}/>}/></Suspense> :
      live && model.online ? <main className="home-board"><h1>{heading}</h1><div className="loading">{t('当前没有实时会话', 'No live sessions')}</div></main> :
      !hasSessions && model.online ? <Suspense><NewTask sessions={rows} visible={visible} open={openTask}/></Suspense> :
      !hasSessions ? <Empty online={model.online} create={() => create()}/> :
      <SessionList {...homeData} tree={filteredTree} runs={runs} {...{ grouped, flags, projects, compact, away }} title={heading}
        create={() => create()} position={position.current} manage={row => show({ page: 'manage', row })}>
        <div className="loading">{t('没有匹配的会话', 'No matching sessions')}</div>
      </SessionList>}
      {hasSessions && !creating && !searching && !settings && !current && !master && !inbox && !route.away && !board && right && <Suspense><HomePanel {...homeData} away={away}/></Suspense>}
    </Shell>
  </>
}

const root = createRoot(document.getElementById('root')!)
root.render(<App/>)
