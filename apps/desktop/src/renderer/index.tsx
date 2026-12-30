import './csp'
import { alertModal, confirmModal, ConfirmDialogHost } from './confirm-dialog'
import { canLeaveProfile } from './profile-guard'
import { Alongside } from './alongside'
import { reviewNotes } from './review-notes'
import { Boundary } from './boundary'
import { attentionFor } from '@clef/contracts'
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { X, forgetDraft } from '@clef/desktop-ui'
import { queuedChats, externalDrafts, forgetChats, organize, useListSync, useNoted } from './list-sync'
import { preloadModels, refreshModels } from './model-catalog'
import type { DesktopNotice, QuickNotice, ServiceStatus } from '@clef/contracts'
import type { Counts, DesktopApi, Route } from '../ports'
import { Overview, rowKey, sessionDetail, status, useSessionView } from './model'
import type { SessionProps } from './session'
import type { Flags, Tool } from './workspace'
import { t } from './language'
import './style.css'
import { descendants, liveSessions, sessionRoute } from './tree'
import { external } from './child-model'
import { pruneReplies } from './reply-drafts'
import { Shell, useCompact } from './shell'
import './panel.css'
import Workbench from './home/overview'
import { collectNeeds } from '../needs'
import type { Away } from './home/parts'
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
const IntegrationPrompt = lazy(() => import('./integration-updates'))
const Workflows = lazy(() => import('./workflows'))
const NewTask = lazy(() => import('./dispatch'))
const Palette = lazy(() => import('./commands'))
const GlobalSearch = lazy(() => import('./search'))
const loadSession = () => import('./session')
const api = window.clef
const Tray = lazy(() => import('./onboarding').then(m => ({ default: m.TrayMenu })))
function Session({ model, ...props }: Omit<SessionProps, 'view'> & { model: Overview }) {
  const { row, visible, pane } = props
  const view = useSessionView(model, row.session)
  const [page, setPage] = useState<typeof import('./session')>()
  useEffect(() => { void loadSession().then(setPage) }, [])
  const [refresh, reload] = useState(0)
  const [{ detail, authorized }, set] = useState(() => sessionDetail(row.session))
  const [error, fail] = useState('')
  useEffect(() => {
    if (!visible || props.disconnected || row.origin === 'provider') {
      set(last => last.authorized ? { ...last, authorized: false } : last)
      return
    }
    let active = true
    void api.taskInfo(row.session).then(data => {
      if (active) { set(sessionDetail(row.session, data)); fail('') }
    }, () => { if (active) fail(t('无法读取会话详情，请检查引擎连接。', 'Cannot read session. Check the engine connection.')) })
    return () => { active = false }
  }, [row.session, row.turnId, row.state, row.merge, row.checkpoint, row.pending, view.taskRevision,
    visible, refresh, props.disconnected])
  if (!page) return pane ? null : <Loading selection={props.selection}/>
  return <page.SessionPage {...props} view={view} cached={!authorized} detail={detail} error={error} reload={() => reload(n => n + 1)}/>
}

function showPage(node: HTMLDialogElement | null) {
  if (!node) return
  node.setAttribute('closedby', 'closerequest')
  node.show()
  return () => node.close()
}

function App() {
  const [reading] = useState(() => JSON.parse(localStorage.reading ?? '{}'))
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
  const workflows = route.panel === 'workflows'
  const searching = route.panel === 'search'
  const settings = ['home', 'live', 'master', 'session', 'inbox', 'new', 'search', 'workflows'].includes(route.panel) ? undefined : route
  const compact = useCompact()
  const [beside, setBeside] = useState<string>()
  const [panel, setPanel] = useState<boolean>()
  const [terminal, setTerminal] = useState(false)
  const [file, setFile] = useState<FileLocation>()
  function browse(file?: FileLocation) {
    setFile(file)
    if (file) setPanel(true)
  }
  function resetPanels() {
    setBeside(undefined)
    setPanel(undefined)
    setFile(undefined)
    setTerminal(false)
  }
  const [quickNotices, setQuickNotices] = useState<QuickNotice[]>([])
  const [notices, setNotices] = useState<DesktopNotice[]>([])
  useEffect(() => pruneReplies(notices), [notices])
  const [away, setAway] = useState<Away>()
  const [awayError, setAwayError] = useState(false)
  const [inspected, inspect] = useState<string>()
  const [projects, setProjects] = useState(new Map<string, string>())
  const [model] = useState(() => {
    const model = new Overview()
    if (reading.session) model.view(reading.session).scroll = reading.offset
    return model
  })
  useSyncExternalStore(model.subscribeList, model.listSnapshot)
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
  const [showArchived, setShowArchived] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const [activeExternalIds, setActiveExternalIds] = useState(new Set<string>())
  const externalActivity = useCallback((id: string, active: boolean) => {
    setActiveExternalIds(previous => {
      if (previous.has(id) === active) return previous
      const next = new Set(previous)
      if (active) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const [externalRows,setExternalRows]=useState<import('../ports').ExternalFeed['rows']>([])
  useLayoutEffect(()=>api.onExternal(({rows})=>{
    setExternalRows(rows)
    setActiveExternalIds(new Set(rows.filter(row=>row.running).map(row=>row.session)))
  }),[])
  function show(tool?: Tool) {
    if (tool?.page === 'search') navigate({ panel: 'search', query: tool.query, sessionId: tool.searchSession })
    else setTool(tool)
  }
  function updatePage(next: Route) {
    changeHistory(({ entries, index }) => ({ entries: entries.with(index, next), index }))
  }
  async function navigate(route: Route) {
    if (!await canLeaveProfile()) return
    show(undefined)
    setPalette(false)
    if (['settings','updates'].includes(route.panel)) return setPreferences(route)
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
    const quick = api.onQuickNotices(setQuickNotices)
    void api.quickNotices().then(setQuickNotices)
    void api.notices().then(setNotices)
    return () => { counts(); service(); notices(); quick() }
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
    const sessions = api.onSessions(event => {
      if (model.apply(event) === 'gap' && event.kind === 'block') void api.showSession(subscriptions.current, event.session)
    })
    function changed() { setVisible(!document.hidden) }
    document.addEventListener('visibilitychange', changed)
    return () => {
      panels()
      sessions()
      document.removeEventListener('visibilitychange', changed)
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
  const rows = useMemo(() => records.filter(r => !rowFlags(r.session)?.archived), [records, flags, inherited])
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
    if (route.externalTitle && route.masterSessionId) valid.add(route.masterSessionId)
    const stored = Object.keys(localStorage).filter(k=>k.startsWith('desktop-ui.draft.')).map(k=>k.slice(17))
    const missing = new Set([...Object.keys(flags),...queuedChats(),...externalDrafts.keys(),...reviewNotes.keys(),...stored.filter(id=>!id.startsWith('new/')),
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
    if (!await confirmModal({
      title: t('永久删除此聊天及关联子会话？', 'Permanently delete this chat and its children?'),
      message: t('正在执行的任务将停止，无法撤销。项目源码和外部原生历史保留。',
        'Active tasks will stop. This cannot be undone. Project sources and external history are kept.') +
        (tree ? t(' 将清理干净的独立工作树，保留有改动的工作树。', ' Clean worktrees will be removed. Modified ones will remain.') : ''),
      confirmLabel: t('永久删除', 'Delete permanently'), tone: 'danger',
    })) return
    try {
      const reply = await api.deleteSession(id,external)
      if (reply.status==='accepted') forget(ids)
      else await alertModal({
        title: t('删除失败', 'Delete failed'),
        message: reply.status==='rejected' && reply.reason==='has-dependents' ?
          t('仍有其他任务依赖此会话。', 'Other tasks depend on this chat.') : undefined,
      })
    } catch { await alertModal({ title: t('删除未确认，请检查连接。', 'Deletion unconfirmed. Check the connection.') }) }
  }
  const target = route.panel === 'session' ? route : undefined
  const current = target && records.findLast(row => row.session === target.sessionId &&
    (!target.runId || row.run === target.runId || (!reading.route && route === history.entries[0] && target.runId === row.masterSessionId)) && (!target.attemptId || row.attempt === target.attemptId))
  useEffect(() => {
    if (!current || !visible) return
    for (const item of notices) {
      if (!item.decision && item.delivery.sessionId === current.session) void api.markRead(item.delivery.resultId)
    }
  }, [current?.session, notices, visible])
  const tree = useMemo(() => {
    const result=model.tree(records.filter(row => {
    const f = flags[row.session]
    return showArchived || !f?.archived || attentionFor(row,noted).phase==='waiting' || row.session === current?.session
    }))
    for(const row of externalRows){
      const master=result.masters.get(row.session)
      if(master && !master.row && row.title)master.title=flags[row.session]?.name || row.title
    }
    return result
  }, [model, records, flags, current?.session, noted, showArchived, externalRows])
  const children = current ? descendants(tree, current.session) : []
  const selectedMaster: import('./model').Master | undefined = tree.masters.get(route.masterSessionId ?? current?.masterSessionId ?? current?.session ?? '') ??
    (route.externalTitle && route.masterSessionId ? { id:route.masterSessionId, title:externalRows.find(r=>r.session===route.masterSessionId)?.title || route.externalTitle, runs:[] } : undefined)
  const master = selectedMaster && !selectedMaster.row && flags[selectedMaster.id]?.name ?
    { ...selectedMaster, title: flags[selectedMaster.id].name! } : selectedMaster
  const run = master?.runs.find(r => r.run === (route.runId ?? current?.run)) ?? (creating ? undefined : master?.runs[0])
  useEffect(() => setPanel(undefined), [compact])
  const child = beside ? records.find(r => r.session === beside) : undefined
  useEffect(() => { if (compact && child) navigate(sessionRoute(child)) }, [compact, child])
  const right = !child && !live && !workflows && (panel ?? (!compact && (current ? !!master || !!current.agentCount || !!target?.agentId || !!target?.preview || !!current.pending || ['ready','conflict'].includes(current.merge)
    : !creating)))
  const narrowPanel = compact && right && !!(current || master)
  const key = current && rowKey(current)
  useEffect(() => {
    if (key) lastSelected.current = key
    function remember() {
      if (route.panel === 'tray') return
      localStorage.reading = JSON.stringify({ route: settings ? undefined : { ...route, preview: undefined }, key, session: current?.session, offset: current && model.view(current.session).scroll,
        live, left: livePosition.current.left })
    }
    window.addEventListener('pagehide', remember)
    return () => window.removeEventListener('pagehide', remember)
  }, [key, live, model, route])
  const managed = tool?.row && records.find(row => rowKey(row) === rowKey(tool.row!))
  const panes = useMemo(() => liveSessions(model.tree(rows), rows, flags, externalRows, activeExternalIds),
    [model, rows, flags, externalRows, activeExternalIds])
  // Occlusion is not navigation. showSession(null) also releases the main
  // process's turn roots, which active activity readers depend on.
  const active = !settings ? ((inbox || route.away) && right ? inspected : searching && right ? previewSession : current?.session) ?? null : null
  useEffect(() => {
    if (!live) {
      subscriptions.current = child ? [...active ? [active] : [], child.session] : active
      void api.showSession(subscriptions.current)
    }
  }, [active, live, child?.session])
  function openTask(run: string, session: string) {
    navigate({ panel: 'session', sessionId: session, runId: run })
  }
  function home() { navigate({ panel: 'home' }) }
  const last = current ?? master?.row ?? run?.rows[0] ?? rows.find(row => rowKey(row) === lastSelected.current) ?? panes.find(p => p.row)?.row ?? rows[0]
  const title = workflows ? t('工作流', 'Workflows') : creating ? t('新聊天', 'New chat') : searching ? (route.sessionId ? t('搜索当前会话', 'Search this session') : t('全局搜索', 'Global search')) :
    route.away ? t('离开期间', 'While you were away') : route.panel === 'inbox' ? t('需要你', 'Needs you') : route.panel === 'terminal' ? t('终端', 'Terminal') :
    settings ? t('设置', 'Settings') : current?.title ?? master?.title ?? t('总览', 'Overview')
  const needs = useMemo(() => collectNeeds(notices, quickNotices, noted), [notices, quickNotices, noted])
  const homeData = { records, tree, notices, navigate, needs }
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
    <Suspense><IntegrationPrompt ready={visible && !!model.online && model.ready && !settings && !preferences && !palette && !tool}/></Suspense>
    {preferences && <Suspense><Settings key={settingsVersion} route={preferences} open={navigate} close={() => { setPreferences(undefined); syncProjects(); window.dispatchEvent(new Event('clef:settings-closed')) }}
      records={records} masters={tree.masters} visible={visible}
      online={model.online} service={service} languageChanged={() => setRevision(r => r + 1)}/></Suspense>}
    {palette && <Suspense><Palette {...{ master, run, current, rows, last, navigate, create }} needs={needs.count}
      collapse={() => collapse(v => !v)} close={() => setPalette(false)}/></Suspense>}
    {tool && <Suspense><Workspace remove={remove} key={tool.row?.session} tool={managed ? { ...tool, row: managed } : tool} rows={records}
      flags={rowFlags(tool.row?.session ?? '') ?? {}} change={f => change(tool.row!.session, f)}
      close={() => show(undefined)} openTask={openTask}/></Suspense>}
    <Shell externalRows={externalRows} activeExternalIds={activeExternalIds} remove={remove} {...{ model, projects, tree, current, route, master, run, navigate, title, collapsed: collapsed || narrowPanel, right, notices, visible, flags, change, showArchived, setShowArchived }}
      needs={needs.count} sync={syncError ? syncProjects : undefined}
      back={history.index ? () => move(-1) : undefined} forward={history.index < history.entries.length - 1 ? () => move(1) : undefined}
      collapse={() => { if (narrowPanel) { setPanel(false); collapse(false) } else collapse(v => !v) }} toggleRight={live || workflows ? undefined : () => { if (right) setFile(undefined); setPanel(!right) }}
      create={create}
      terminal={terminal} browsing={!!file}
      files={current ? () => {
        if (compact && file) setPanel(false)
        browse(file ? undefined : {})
      } : last && (() => show({ page: 'files', row: last }))} manage={row => show({ page: 'manage', row })}>
      <Boundary key={history.index} home={home}>
      <Alongside.Provider value={!compact && (current || route.panel === 'master') ? row => setBeside(row.session) : undefined}>
      {creating || searching ? <dialog className="work-page" ref={showPage} aria-label={title} onCancel={e => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (history.index) move(-1)
        else home()
      }}><Suspense>
        {creating ? <NewTask key={route.projectId} initialProject={route.projectId} worker={route.worker} example={route.query} clearExample={() => updatePage({...route,query:undefined,worker:undefined})} sessions={rows} visible={visible} open={openTask}/> :
          <GlobalSearch key={route.sessionId} {...{ route, title, model, projects, right, visible, navigate }} rows={records} change={updatePage}
            preview={setPreviewSession} inspect={async (row, hit) => {
              if (!hit.path) return show({ page: 'manage', row, hit })
              await navigate({ ...sessionRoute(row), turnId: hit.turnId })
              browse({ path: hit.path, line: hit.line, turnId: hit.turnId })
            }}/>}
      </Suspense></dialog> :
      workflows ? <Suspense><Workflows/></Suspense> :
      inbox ? <Suspense><Inbox key={history.index} {...homeData} {...{ route, model, right, visible, inspect, away, awayError }}/></Suspense> :
      route.away ? <Suspense><AwaySummary {...homeData} {...{ right, visible, inspect, model, away, awayError }}/></Suspense> :
      settings ? <div className="settings-wrap"><Suspense><Settings key={settingsVersion} route={settings} open={navigate}
        records={records} masters={tree.masters} visible={visible}
        online={model.online} service={service} languageChanged={() => setRevision(r => r + 1)}/></Suspense></div> :
      route.panel === 'master' && master && external(master) && !route.summary ?
        <Suspense><ExternalChat masters={tree.masters} externalActivity={externalActivity} key={master.id} {...{ master, run, navigate, visible, right, notices, records }} panel={setPanel} offline={model.online === false}/></Suspense> :
      route.panel === 'master' && master && run ? MasterPage && <MasterPage key={JSON.stringify([master.id, run.run])}
        {...{ master, run, navigate, notices, right, visible }} showPanel={() => setPanel(true)} open={openTask}
        create={create}/> :
      current ? <Session key={key} panel={setPanel} indexes={model} sessions={rows} target={target} archived={flags[current.session]?.archived} open={openTask} row={current}
        selection={{ master, run, navigate }} notices={notices} right={right} disconnected={model.online === false}
        terminal={terminal ? () => setTerminal(false) : undefined} file={file} browse={browse}
        tool={page => page === 'files' ? browse({}) : show({ page, row: current })}
        runningChildren={children.filter(r => status(r.state) === 'running').length}
        pendingChildren={children.filter(r => r.pending && r.state !== 'unknown' && r.state !== 'stopped' && attentionFor(r, noted).phase === 'waiting')}
        model={model} visible/> :
      live ? <Suspense><Live navigate={navigate} create={create} rows={panes} position={livePosition.current}
        subscriptions={subscriptions} render={({row, master, route, waiting}, inViewport) =>
          row ? <Session row={row} model={model} key={row.session} visible={inViewport} pane open={openTask} disconnected={model.online === false}
            selection={{ master: master ?? tree.masters.get(row.masterSessionId ?? ''), navigate }} runningChildren={waiting}
            tool={page => show({ page, row })}/> :
          <ExternalChat master={master!} pane={{route, waiting, position:model.view(master!.id).pane}} externalActivity={externalActivity}
            {...{records, notices, navigate}} visible={inViewport} offline={model.online === false} right={false} panel={setPanel}/>}/></Suspense> :
      !hasSessions && !model.online ? <Empty online={model.online} create={create}/> :
      <Workbench running={panes} {...{ needs, projects, navigate, away, create }} manage={row => show({ page: 'manage', row })}/>}
      {route.panel === 'home' && !route.away && right && <Suspense><HomePanel {...homeData} records={rows} visible={visible} online={model.online}/></Suspense>}
      </Alongside.Provider>
      {child && <aside className="beside-session">
        <header className="flex"><button className="clip stretch" onClick={() => navigate(sessionRoute(child))}>{child.title}</button>
          <button aria-label={t('关闭子会话视图','Close side view')} onClick={() => setBeside(undefined)}><X size={16}/></button>
        </header>
        <Session key={child.session} beside row={child} model={model} visible={visible}
          sessions={rows} notices={notices} open={openTask} disconnected={model.online === false}/>
      </aside>}
      </Boundary>
    </Shell>
  </>
}

const root = createRoot(document.getElementById('root')!)
root.render(<><Boundary><App/></Boundary><ConfirmDialogHost/></>)
