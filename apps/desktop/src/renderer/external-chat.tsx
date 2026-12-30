import { recordedTurns, missingHistory, turnChecklist } from '@clef/provider-admin/turns'
import { FileViewer, useFileViewer } from './file-viewer'
import { PanelResizer } from './layout'
import { Changes, recordedOperation, recordedItems } from './recorded'
import { PaneHeader, PaneModel, PaneProgressLine } from './home/pane'
import { State } from './home/parts'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, Button, Ellipsis, GitBranch, LockKeyhole, RefreshCw, Tabs, X } from '@clef/desktop-ui'
import type { DesktopNotice, NativeHistorySession } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { childrenOf, chatRun, continuation } from './child-model'
import { ChildrenButton, RunChildren } from './children'
import { DecisionCard, Requests } from './decision'
import { dialogue, findHistory, ownershipText, sendExternal } from './external-history'
import { ExternalOverview } from './external-overview'
import { t, explanation } from './language'
import { turnFile, fileResolver } from './turn-files'
import { isLive, sessionStateLabel, type Master, type TreeRun } from './model'
import { useRunFiles } from './master-run'
import { sessionRoute } from './tree'
import { showDialog, Virtual, type ListItem } from './ui'
import './session.css'
import './external-chat.css'

const Files = lazy(() => import('./files').then(m => ({ default: m.Files })))
import { externalDrafts as drafts } from './list-sync'

type History = Awaited<ReturnType<typeof dialogue>>
type HistoryState =
  | { status: 'ready'; session: NativeHistorySession; history: History }
  | { status: 'loading' | 'offline'; session?: NativeHistorySession; history?: History }
  | { status: 'missing' | 'empty' | 'ambiguous' | 'error'; session?: never; history?: never }

export function historyFailure(error: unknown): HistoryState {
  const reason = error instanceof Error && error.message
  return { status: reason === 'empty' || reason === 'missing' || reason === 'ambiguous' ? reason : 'error' }
}

export function historyView(state: HistoryState, childCount: number, claude = false) {
  const { status, history } = state
  const missing = ['empty','missing','ambiguous','error'].includes(status)
  return {
    missing, overview: missing && childCount > 0,
    messages: status === 'loading' ? [] : history?.messages ?? [],
    live: status === 'ready' ? history.live : undefined,
    message: {
      loading: t('正在读取原会话…', 'Loading conversation…'),
      ready: '',
      empty: t('这个会话还没有对话。', 'This session has no messages yet.'),
      missing: claude ? t('这个对话的本机记录不在了。Claude 默认只保留约 30 天。', 'This local conversation is gone. Claude keeps conversations for about 30 days by default.') :
        t('没有找到这个主会话的本机记录。', 'No local record of this main session was found.'),
      ambiguous: t('无法唯一确定原会话的来源，已暂停输入。', 'The conversation source is ambiguous. Input is disabled.'),
      error: t('无法读取原会话或确认占用状态，已暂停输入。', 'Could not read the conversation or verify its writer. Input is disabled.'),
      offline: t('本机引擎已断开', 'Engine offline'),
    }[status],
  }
}

function PreviousTasks({ rows, navigate }: { rows: SessionRow[]; navigate(route: Route): void }) {
  const [expanded, expand] = useState(false)
  const [results, setResults] = useState(new Map<string,string>())
  const [copied, copy] = useState(false)
  const turns = JSON.stringify(rows.map(r => [r.session,r.turnId,r.state]))
  useEffect(() => {
    if (!expanded) return
    let active = true
    copy(false)
    void Promise.all(rows.map(async r => {
      const { info } = await window.clef.taskInfo(r.session)
      const task = info.turns.find(turn => turn.turnId === r.turnId)
      return [r.turnId, [task?.input,task?.outcome?.summary || r.failure].filter(Boolean).join('\n')] as const
    })).then(entries => { if (active) setResults(new Map(entries)) })
    return () => { active = false }
  },[expanded, turns])
  const summary = rows.map(r => [r.title + ' · ' + sessionStateLabel(r), results.get(r.turnId)].join('\n'))
  return <details className="previous-tasks" onToggle={e => expand(e.currentTarget.open)}>
    <summary>{t('之前派发的任务','Previous tasks')} · {rows.length}</summary>
    {expanded && <>
      <button disabled={rows.some(r => !results.has(r.turnId))} onClick={async () => {
        await navigator.clipboard.writeText(summary.join('\n\n'))
        copy(true)
      }}>{copied ? t('已复制','Copied') : t('复制摘要','Copy summary')}</button>
      {rows.map((r,i) => <button key={r.session} onClick={() => navigate(sessionRoute(r))}>{summary[i]}</button>)}
    </>}
  </details>
}

type Props = {
  pane?: { route: Route; position: {scroll?: number}; waiting: number }
  masters?: Map<string,Master>
  externalActivity(id: string, active: boolean): void
  master: Master; run?: TreeRun; records: SessionRow[]; notices: DesktopNotice[]
  visible: boolean; right: boolean; offline: boolean; navigate(route: Route): void; panel(show: boolean): void
}

export default function ExternalChat({ pane, masters, externalActivity, master, run, records, notices, visible, right, offline, navigate, panel }: Props) {
  const query = window.clef.providerAdmin
  const id = master.id
  const link = 'previousMaster.' + id
  const [previous, selectPrevious] = useState(localStorage.getItem(link) ?? '')
  const viewer = useFileViewer(panel, id)
  const [original,showOriginal]=useState(false)
  const rows = childrenOf(master)
  const [page, tab] = useState('run')
  const files = useRunFiles(rows, [], visible && right && page === 'changes')
  const [checking, check] = useState(false)
  const [reading, setHistoryState] = useState<HistoryState>({ status: 'loading' })
  const historyState: HistoryState = offline ? { ...reading, status: 'offline' } : reading
  const { session, history, status: state } = historyState
  const { messages, live, overview, missing, message } = historyView(historyState, rows.length, master.source === 'Claude Code' || id.startsWith('local_'))
  const fork=session?.driver==='agy' && history?.priorIds?.[0]===id ? history.priorIds[1] : undefined
  const fileId=fork ?? id
  const preview = useCallback((ref: string, full: boolean) => window.clef.previewExternalImage(fileId, ref, full), [fileId])
  const [details,setDetails]=useState<History['files']>()
  const [changeError,setChangeError]=useState(false)
  const showChanges=right && page==='changes' && session?.driver==='codex'
  useEffect(()=>{
    if(!showChanges)return
    let cancelled=false
    setDetails(undefined)
    setChangeError(false)
    void query({kind:'detail',driver:'codex',nativeId:id,fromEnd:true,limit:0}).then(result=>{
      if(cancelled)return
      if(result.kind==='detail')setDetails(result.files ?? [])
      else setChangeError(true)
    },()=>{if(!cancelled)setChangeError(true)})
    return ()=>{cancelled=true}
  },[id,showChanges,history?.revision])
  const changes = showChanges ? details : history?.files
  const checkingOwner=session?.driver==='codex' && session.writer==='unknown' && !session.ownership
  const recheck=useRef(false)
  function checkAgain(){recheck.current=true;refresh(n=>n+1)}
  const [failure, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [confirm, ask] = useState(false)
  const [sending, send] = useState(false)
  const [draft, edit] = useState(() => drafts.get(id) ?? '')
  const [claim, setClaim] = useState<{ sessionId: string; runId: string }>()
  const position = useRef({})
  const loaded = useRef<{ key: string; history: History; driver:NativeHistorySession['driver'] }>(undefined)
  const paging=useRef(false)
  async function earlierPage(all=false) {
    if (!session || paging.current) return
    paging.current=true
    try {
      do {
        const current=loaded.current
        if(!current?.history.base)break
        const next=await dialogue(session,query,current.history,undefined,current.history.base,original)
        if(current!==loaded.current)break
        current.history=next
        setHistoryState({status:'ready',session,history:next})
      } while(all)
    } catch { refresh(n=>n+1) }
    finally { paging.current=false }
  }
  // Recover the in-flight turn after navigating back from a child session.
  const active = records.find(r => continuation(r) && r.run.startsWith(chatRun(id)) && isLive(r))
  const own = active ?? (claim && records.find(r => r.session === claim.sessionId && r.run === claim.runId))
  const pending = own ? notices.flatMap(({ decision }) => decision?.state.status === 'pending' && decision.turnId === own.turnId &&
    decision.prompt.kind !== 'worktree' ? [decision] : []) : []
  const inUse = !!active || !!(claim && !own)
  const agy = session?.driver === 'agy'
  const canEnd = !agy && own && isLive(own)
  const upgrade = session?.driver === 'gemini' && session.loadSession === false && !history?.copyAt
  const held = session?.ownership?.holder && session.cwd !== 'unresolved'
  // Recheck ownership before sending, without blurring an editable draft.
  const locked = state !== 'ready' || session?.loadSession === false || agy || sending || !held && (!!session?.writer && !checkingOwner || inUse)
  const blocked = !visible || checking || checkingOwner || locked
  const origin = !pane && document.getElementById('chat-origin')
  const actions = !pane && document.getElementById('chat-actions')
  const folder = agy ? rows.find(r => r.projectRoot || r.projectId)
    : rows.find(r => (r.projectRoot || r.projectId) === session?.cwd)
  const workspace = agy && session?.cwd.includes('/brain/') ? folder?.projectRoot || folder?.projectId : session?.cwd === 'unresolved' ? undefined : session?.cwd
  const resolveFile = workspace ? fileResolver(workspace, workspace, changes ?? []) : undefined
  function show() { viewer.select(undefined); tab('run'); panel(true) }
  function update(text: string) {
    edit(text)
    if (text) drafts.set(id, text)
    else drafts.delete(id)
  }

  useLayoutEffect(() => {
    if (!visible || offline) return
    check(true)
    let cancelled = false
    let timer: number | undefined
    let reading=false, dirty=false
    function wake(){
      window.clearTimeout(timer)
      if(reading)dirty=true
      else void read()
    }
    const unsubscribe=window.clef.onExternal(frame=>{if(frame.changed.includes(id))wake()})
    // Panes share one window. Only a standalone chat owns its single native watcher.
    const unwatch=agy && !pane ?window.clef.watchExternal(fileId,wake):undefined
    async function read() {
      if(cancelled)return
      reading=true
      try {
        const fresh=recheck.current
        recheck.current=false
        const next = await findHistory(master, query,loaded.current?.driver,original,fresh)
        if (cancelled) return
        const key = JSON.stringify([next.driver, next.revision, next.updatedAt, next.writer, Date.now() - next.updatedAt <= 600000])
        const history = loaded.current?.key === key ? loaded.current.history : await dialogue(next, query, loaded.current?.history,()=>!cancelled,true,original)
        if (cancelled) return
        loaded.current = { key, history, driver:next.driver }
        setHistoryState({ status: 'ready', session: next, history })
        const running = !!history.live?.active
        if (!pane) externalActivity(id, running)
        timer = window.setTimeout(read, next.driver==='codex' && next.writer==='unknown' && !next.ownership ? 500 : running ? 1800 : 5000)
      } catch (error) {
        if (cancelled) return
        if(error instanceof Error && error.message==='history-changed'){dirty=true;return}
        if (!pane) externalActivity(id, false)
        ask(false)
        const failed=historyFailure(error)
        if(loaded.current && failed.status==='error')setHistoryState({status:'offline',history:loaded.current.history})
        else {loaded.current=undefined;setHistoryState(failed)}
        timer=window.setTimeout(read,2500)
      } finally {
        reading=false
        if (!cancelled) {
          check(false)
          if(dirty){dirty=false;window.clearTimeout(timer);timer=window.setTimeout(read,60)}
        }
      }
    }
    void read()
    return () => { cancelled = true; unsubscribe(); unwatch?.(); window.clearTimeout(timer) }
  }, [id, fileId, original, revision, visible, offline, agy, !!pane, inUse, active?.state, own?.state, externalActivity])

  async function submit(mode?: 'queue' | 'fork') {
    ask(false)
    if (!session || blocked || !draft.trim()) return
    send(true)
    fail('')
    try {
      const target = await sendExternal(master, session, draft, query, mode)
      if (mode) navigate({ panel: 'session', ...target })
      else setClaim(target)
      update('')
    } catch (error) {
      fail(error instanceof Error && error.message === 'codex-history-missing' ?
        t('缺少更早的会话记录，仅可查看','Earlier records are missing. This conversation is read-only.') :
        error instanceof Error && error.message === 'archive-read-only' ?
        t('归档来源仅可查看。', 'Archived sources are read-only.') :
        t('未能确认发送，草稿已保留。请重新检查占用状态和原会话。', 'Send not confirmed. Draft retained. Check the original session.'))
    } finally {
      send(false)
      loaded.current = undefined
      refresh(n => n + 1)
    }
  }
  async function end() {
    if (!own || !isLive(own) || sending) return
    send(true)
    try {
      const result = await window.clef.taskAction({ kind: 'stop', target: { sessionId: own.session } })
      if (result.status !== 'accepted') throw Error()
    } catch { fail(t('结束请求未确认，请重新检查。','Could not confirm stop. Check again.')) }
    finally { send(false); refresh(n => n + 1) }
  }

  const [planVisible,setPlanVisible]=useState(true)
  const base=history?.base ?? 0
  const turns=recordedTurns(messages,history?.clearedAt?.map(n=>n-base),live?.active,session?.driver,workspace,base,history?.positions)
  const last=turns.at(-1)
  const plan=last?.status==='running' ? turnChecklist.get(last) : undefined
  const operation = recordedOperation(live)
  const waiting = pane?.waiting ?? rows.filter(r => r.state === 'running').length
  const prior = new Set(agy ? [] : history?.priorIds)
  prior.delete(id)
  if (previous) prior.add(previous)
  if (history?.clearedAt?.length) prior.add(id)
  const earlier = records.filter(r => !r.reused && r.masterSessionId && prior.has(r.masterSessionId) && r.session !== r.masterSessionId)
  const others = [...masters?.values() ?? []].filter(m => !m.row && m.id !== id && m.runs.some(r => r.rows.length))
  const deliveryCache=useMemo(()=>new Map(),[id])
  const items: ListItem[] = recordedItems({ id, turns, codex:session?.driver==='codex', deliveryCache, revision:history?.revision ?? session?.updatedAt,
    running:!pane && !pending.length && live?.active ? {label:operation,start:live.startedAt ?? last?.startedAt} : undefined,
    waiting:!pane && !pending.length && !live?.active && waiting>0,
    onVisible:pane ? setPlanVisible : undefined, rows, navigate, open: pane ? window.clef.openLink : viewer.open, workspace, resolveFile, preview })
  if (!items.length && !missing) items.push({ key:'empty', height:80, content:<p className="external-empty">
    {message || t('暂无可显示的对话。','No messages yet.')}</p> })
  const driver = agy ? 'Antigravity' : session?.driver === 'gemini' ? 'Gemini CLI' : session?.driver === 'claude' ? 'Claude Code' : session?.driver === 'codex' ? 'Codex' : master.source || 'CLI'
  const unresolved = session?.cwd === 'unresolved'
  const label = offline ? t('引擎已断开','Offline') : state === 'loading' || checkingOwner ? t('检查中…','Checking…') : session?.loadSession === false || agy || unresolved ? t('仅查看','Read only') : inUse ? t('Clef 对话中','Active in Clef') :
    session?.writer ? t('占用中','In use') : session ? t('可继续','Available') : t('仅查看','Read only')
  const status = checkingOwner ? label : message || ownershipText(session?.ownership) || (upgrade ? t('当前版本仅支持查看', 'This version is read-only') : unresolved ? t('原工作目录未解析', 'Original folder unresolved') : inUse ? t('Clef 处理中', 'Clef is working') :
    agy || session?.writer ? driver + t(' 占用中', ' in use') : t('发送前需确认', 'Confirm before sending'))
  const placeholder = held && !locked ? t('输入要排队或发送到分叉会话的消息…', 'Enter a message…') : offline ? t('本机引擎已断开', 'Engine offline') : inUse ? t('Clef 正在处理中…', 'Clef is working…') :
    session?.driver==='codex' && session.loadSession===false && messages[0]?.text===missingHistory ?
      t('缺少更早的会话记录，仅可查看','Earlier records are missing. This conversation is read-only.') :
    upgrade || unresolved ? status : agy ? live?.active ? t('Antigravity 正在处理，当前会话已占用', 'Antigravity is working in this session') :
      t('Antigravity 占用中，请在 Antigravity 中继续对话', 'Session in use. Continue in Antigravity') :
    session?.writer ? driver + t(' 占用中，释放后即可继续对话', ' is using this session. Continue once released') :
    locked ? label : t('追加指令…','Message…')
  const awaiting = pane && waiting > 0 && !live?.active
  return <section className={'session external-chat' + (pane ? ' pane' : '')}>
    {pane && <PaneHeader title={master.title} open={() => navigate(pane.route)} state={<State state="running" badge/>}>
      <span className="home-path clip">{driver}</span>
    </PaneHeader>}
    {pane && <PaneProgressLine row={{state:'running', startedAt:live?.startedAt ?? last?.startedAt}}
      count={last?.operations} plan={planVisible || awaiting ? undefined : plan}
      action={awaiting ? t('等待子会话','Waiting for children') : operation || message || t('思考中','Thinking')}/>}
    {origin && createPortal(<span className="external-origin">{locked && <LockKeyhole size={12}/>}{driver} · {label}</span>, origin)}
    {actions && createPortal(<div className="flex">
      <ChildrenButton count={missing ? 0 : rows.length} selected={right && !viewer.active && page === 'run'} show={() => right && !viewer.active && page === 'run' ? panel(false) : show()}/>
      <details><summary aria-label={t('会话操作', 'Session actions')}><Ellipsis size={17}/></summary>
        <div className="shell-pop">
          {!!others.length && <label>{t('接续之前的主会话','Continue from a previous chat')}
            <select value={previous} onChange={e => {
              selectPrevious(e.target.value)
              if (e.target.value) localStorage.setItem(link,e.target.value)
              else localStorage.removeItem(link)
            }}><option value="">{t('自动识别','Automatic')}</option>
              {others.map(m => <option key={m.id} value={m.id}>{m.title} · {m.id.slice(-8)}</option>)}
            </select></label>}
          {run && <button onClick={() => navigate({ panel:'master', masterSessionId:id, runId:run.run, summary:true })}>
          {t('任务管理', 'Manage tasks')}</button>}</div></details>
    </div>, actions)}
    <div className="split">
      <div className="session-column"><section className="live">
        {missing && <div className="history-notice" role="alert">{message}
          <button disabled={checking} onClick={checkAgain}>{t('重新检查','Check again')}</button></div>}
        {history?.copyAt != null && <div className="history-notice">{t('原对话已被清理，这是 Clef 在 ', 'The original was removed. Clef saved this copy on ') +
          new Date(history.copyAt).toLocaleString(document.documentElement.lang) + t(' 存的副本','')}</div>}
        {(fork || original) && <button className="fork-origin" onClick={()=>{
          loaded.current=undefined
          setHistoryState({status:'loading'})
          showOriginal(!original)
        }}>{original ? t('原会话 · 返回分叉会话','Original · Return to fork') : t('分叉自原会话 · 打开原会话','Forked from original · Open original')}</button>}
        {!!earlier.length && <PreviousTasks rows={earlier} navigate={navigate}/>}
        {overview ? <ExternalOverview {...{ rows, notices, visible, navigate }}/> :
          <Virtual reading={!pane} before={base} earlier={()=>void earlierPage()} load={()=>void earlierPage(true)} className="timeline" arrivals={{replies:turns.map(turn => String(turn.number)),requests:new Set()}} items={items} position={pane?.position ?? position.current} follow/>}
        {own && pending.length > 0 && <Requests pending={pending}>
          {pending.map(decision => <DecisionCard key={decision.requestId} decision={decision} row={own}/>)}
        </Requests>}
        {(failure || own?.failure) && <small role="alert" title={own?.failure}>{failure || (own?.failure && explanation(own.failure))}</small>}
        {pane && session && <PaneModel provider={driver}/>}
        {!pane && !missing && <div className="external-entry" data-blocked={locked} aria-busy={checking || checkingOwner}>
          <textarea disabled={locked} rows={1} value={draft} aria-label={t('继续外部会话', 'Continue external conversation')}
            placeholder={placeholder} onChange={e => update(e.target.value)}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (draft.trim() && !blocked) {
                  if (held) void submit('queue')
                  else ask(true)
                }
              }
            }}/>
          <div className="flex"><GitBranch size={14}/><span className="stretch clip" title={workspace}>{workspace?.split('/').at(-1) || '—'}</span>
            {session?.writer ? <span className="clip" title={status}>{status}</span> : driver}
            {upgrade && <button onClick={() => navigate({ panel: 'settings', settingsPage: 'providers', settingsTarget: 'gemini' })}>
              {t('升级 Gemini CLI', 'Upgrade Gemini CLI')}</button>}
            {held && !locked && <>
              <button disabled={blocked || !draft.trim()} onClick={() => submit('queue')}>{t('排队', 'Queue')}</button>
              {session.ownership?.fork && <button disabled={blocked || !draft.trim()} onClick={() => submit('fork')}>{t('分叉成新会话', 'Fork session')}</button>}
            </>}
            {canEnd && <button disabled={sending} onClick={end}>{t('结束对话', 'End chat')}</button>}
            {(state === 'offline' || session?.writer || failure) &&
              <button disabled={checking || offline || sending} onClick={checkAgain}>
                <RefreshCw size={12}/>{t('重新检查', 'Check again')}</button>}
            {!held && <button className="external-send" aria-label={checkingOwner ? label : t('发送', 'Send')} disabled={blocked || !draft.trim()} onClick={() => ask(true)}>{checkingOwner ? <RefreshCw size={15}/> : <ArrowUp size={15}/>}</button>}
          </div>
        </div>}
        {confirm && !held && <dialog className="external-confirm" ref={showDialog} onCancel={() => ask(false)}>
          <h2>{t('在 Clef 中继续对话？', 'Continue in Clef?')}</h2>
          <p>{t('Clef 会先检查并锁定这个外部会话，再发送消息。对话期间请勿在原客户端同时操作。本次回复结束或停止后，Clef 会自动释放锁。',
            'Clef will check and lock this session before sending. Avoid using the original terminal until this reply finishes or is stopped and the lock is released.')}</p>
          <div className="flex"><span className="stretch"/><Button onClick={() => ask(false)}>{t('取消','Cancel')}</Button>
            <Button tone="primary" disabled={blocked} onClick={() => submit()}>{t('确认并发送','Confirm and send')}</Button></div>
        </dialog>}
      </section></div>
      {right && !missing && <aside className="right-panel">
        <PanelResizer side="right"/>
        <Tabs value={page} onChange={page => { viewer.select(undefined); tab(page) }} items={[{ id:'run', label:t('子会话','Child sessions'), count:rows.length },
          { id:'changes', label:t('变更','Changes') }, { id:'files', label:t('文件','Files') }]}/>
        <button className="panel-close" aria-label={t('关闭右栏','Close panel')} onClick={() => panel(false)}><X size={15}/></button>
        <FileViewer viewer={viewer}>
        {page === 'run' ? <div className="panel-body"><RunChildren {...{master, navigate}}/></div> :
          page === 'changes' ? <div className="panel-body">
            {showChanges && !details && <p>{changeError ? t('读取变更失败','Could not load changes') : t('正在读取变更…','Loading changes…')}</p>}
            {!!changes?.length && <section><h3>{t('主会话变更','Main session changes')}</h3><Changes open={viewer.open} workspace={workspace} files={changes}/></section>}
            {rows.map(row => files.get(row.turnId)?.length ? <section key={row.session}>
              <button className="panel-row" onClick={() => navigate(sessionRoute(row))}><b>{row.title}</b></button>
              {files.get(row.turnId)?.map(file => <button className="panel-row clip" key={file.path} onClick={() => viewer.open(turnFile(row.projectId, file.path).href)}>{file.path}</button>)}
            </section> : null)}
            {(!showChanges || details) && !changes?.length && ![...files.values()].some(entries => entries.length) && <p>{t('暂无可查看的变更','No changes available')}</p>}
          </div> : !folder ? <p className="panel-body">{t('此会话的工作区不可用。', 'Workspace unavailable for this conversation.')}</p> : <Suspense><Files openFile={viewer.open} row={folder} target={{sessionId:folder.session,turnId:folder.turnId}}/></Suspense>}
        </FileViewer>
      </aside>}
    </div>
  </section>
}
