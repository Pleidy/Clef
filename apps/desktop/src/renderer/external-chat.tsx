import { FileViewer, useFileViewer } from './file-viewer'
import { PanelResizer } from './layout'
import { parseSystemNotification } from '@clef/contracts'
import { UserPrompt } from './prompt'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, CircleCheck, CircleX, Info, Button, DiffViewer, ExternalLink, useVisibleClock, Ellipsis, GitBranch, LockKeyhole, MessageBlocks, RefreshCw, Tabs, X } from '@clef/desktop-ui'
import type { DesktopNotice, ExternalFileChange, ExternalLive, ExternalMessageMeta, ExternalStep, NativeHistorySession } from '@clef/contracts'
import { startupHint, type Route, type SessionRow } from '../ports'
import { childrenOf, chatRun, continuation, duration } from './child-model'
import { ChildrenButton, RunChildren } from './children'
import { DecisionCard } from './decision'
import { dialogue, findHistory, ownershipText, sendExternal } from './external-history'
import { ExternalOverview } from './external-overview'
import { t } from './language'
import { fileUrl, turnFile, fileResolver } from './turn-files'
import { isLive, retryLabel, type Master, type TreeRun } from './model'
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
  | { status: 'missing' | 'ambiguous' | 'error'; session?: never; history?: never }

export function historyFailure(error: unknown): HistoryState {
  const reason = error instanceof Error && error.message
  return { status: reason === 'missing' || reason === 'ambiguous' ? reason : 'error' }
}

export function historyView(state: HistoryState, childCount: number) {
  const { status, history } = state
  return {
    overview: status === 'missing' && childCount > 0,
    messages: status === 'loading' ? [] : history?.messages ?? [],
    live: status === 'ready' ? history.live : undefined,
    message: {
      loading: t('正在读取原会话…', 'Loading conversation…'),
      ready: '',
      missing: t('未找到这个主会话的本机记录。', 'No matching local history.'),
      ambiguous: t('无法唯一确定原会话的来源，已暂停输入。', 'The conversation source is ambiguous. Input is disabled.'),
      error: t('无法读取原会话或确认占用状态，已暂停输入。', 'Could not read the conversation or verify its writer. Input is disabled.'),
      offline: t('本机引擎已断开', 'Engine offline'),
    }[status],
  }
}

type Props = {
  externalActivity(id: string, active: boolean): void
  master: Master; run: TreeRun; records: SessionRow[]; notices: DesktopNotice[]
  visible: boolean; right: boolean; offline: boolean; navigate(route: Route): void; panel(show: boolean): void
}

export default function ExternalChat({ externalActivity, master, run, records, notices, visible, right, offline, navigate, panel }: Props) {
  const query = window.clef.providerAdmin
  const id = master.id
  const viewer = useFileViewer(panel, id)
  const preview = useCallback((ref: string, original: boolean) => window.clef.previewExternalImage(id, ref, original), [id])
  const rows = childrenOf(master)
  const [page, tab] = useState('run')
  const files = useRunFiles(rows, [], visible && right && page === 'changes')
  const [checking, check] = useState(false)
  const [reading, setHistoryState] = useState<HistoryState>({ status: 'loading' })
  const historyState: HistoryState = offline ? { ...reading, status: 'offline' } : reading
  const { session, history, status: state } = historyState
  const { messages, live, overview, message } = historyView(historyState, rows.length)
  const changes = history?.files
  const [failure, fail] = useState('')
  const [revision, refresh] = useState(0)
  const [confirm, ask] = useState(false)
  const [sending, send] = useState(false)
  const [draft, edit] = useState(() => drafts.get(id) ?? '')
  const [claim, setClaim] = useState<{ sessionId: string; runId: string }>()
  const position = useRef({})
  const loaded = useRef<{ key: string; history: History }>(undefined)
  // Recover the in-flight turn after navigating back from a child session.
  const active = records.find(r => continuation(r) && r.run.startsWith(chatRun(id)) && isLive(r))
  const own = active ?? (claim && records.find(r => r.session === claim.sessionId && r.run === claim.runId))
  const inUse = !!active || !!(claim && !own)
  const agy = session?.driver === 'agy'
  const canEnd = !agy && own && isLive(own)
  const upgrade = session?.loadSession === false
  const held = session?.ownership?.holder && session.cwd !== 'unresolved'
  // Recheck ownership before sending, without blurring an editable draft.
  const locked = state !== 'ready' || upgrade || agy || sending || !held && (!!session?.writer || inUse)
  const blocked = !visible || checking || locked
  const origin = document.getElementById('chat-origin')
  const actions = document.getElementById('chat-actions')
  const folder = agy ? rows.find(r => r.projectRoot || r.projectId)
    : rows.find(r => (r.projectRoot || r.projectId) === session?.cwd)
  const workspace = agy ? folder?.projectRoot || folder?.projectId : session?.cwd === 'unresolved' ? undefined : session?.cwd
  const resolveFile = workspace && changes ? fileResolver(workspace, workspace, changes) : undefined
  function show() { viewer.select(undefined); tab('run'); panel(true) }
  function update(text: string) {
    edit(text)
    if (text) drafts.set(id, text)
    else drafts.delete(id)
  }

  useEffect(() => {
    if (!agy || !visible || offline) return
    return window.clef.watchExternal(id, () => { loaded.current = undefined; refresh(n => n + 1) })
  }, [agy, id, visible, offline])

  useLayoutEffect(() => {
    if (!visible || offline) return
    check(true)
    let cancelled = false
    let timer: number | undefined
    async function read() {
      try {
        const next = await findHistory(master, query)
        if (cancelled) return
        const key = JSON.stringify([next.driver, next.updatedAt, next.driver === 'agy' && Date.now() - next.updatedAt <= 600000])
        const history = loaded.current?.key === key ? loaded.current.history : await dialogue(next, query)
        if (cancelled) return
        loaded.current = { key, history }
        setHistoryState({ status: 'ready', session: next, history })
        const running = !!history.live?.active
        externalActivity(id, running)
        timer = window.setTimeout(read, running ? 2000 : 10000)
      } catch (error) {
        if (cancelled) return
        externalActivity(id, false)
        loaded.current = undefined
        ask(false)
        setHistoryState(historyFailure(error))
      } finally {
        if (!cancelled) check(false)
      }
    }
    void read()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [id, revision, visible, offline, inUse, active?.state, own?.state, externalActivity])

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
      fail(error instanceof Error && error.message === 'archive-read-only' ?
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

  const items: ListItem[] = messages.map(({ role, text, meta }, index) => {
    const key = String(index)
    if (role === 'user') {
      const note = parseSystemNotification(text)
      if (note) return { key, height: 32, content: <SystemNote open={viewer.open} {...note}/> }
      return { key, height: 86, content: <UserPrompt text={text} onLink={viewer.open} resolveFile={resolveFile} preview={preview}
        attachments={meta?.images?.map(img => ({ id: img.file, name: img.name, image: true }))}/> }
    }
    return { key, height: 126, content:
      <div className="turn-response">{meta && <Execution meta={meta}/>}<Suspense fallback={<p>{text}</p>}><MessageBlocks onLink={viewer.open} resolveFile={resolveFile} locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'} blocks={[
        { sessionId: id, turnId: key, messageId: key, blockId: key, version: 1, mode: 'final', kind: 'text', text }
      ]}/></Suspense>{!!meta?.files?.length && <Changes open={viewer.open} workspace={workspace} files={meta.files}/>}</div> }
  })
  const retry = retryLabel(own?.activity)
  if (live?.active || retry) items.push({ key: 'progress', height: 120, content: live?.active
    ? <Progress live={live} retry={retry}/> : <p>{t('处理中', 'Working')} · {retry}</p> })
  if (!items.length) items.push({ key:'empty', height:80, content:<p className="external-empty">
    {message || t('暂无可显示的对话。','No messages yet.')}</p> })
  const driver = agy ? 'Antigravity' : session?.driver === 'gemini' ? 'Gemini CLI' : session?.driver === 'claude' ? 'Claude Code' : session?.driver === 'codex' ? 'Codex' : master.source || 'CLI'
  const unresolved = session?.cwd === 'unresolved'
  const label = offline ? t('引擎已断开','Offline') : state === 'loading' ? t('检查中…','Checking…') : upgrade || agy || unresolved ? t('仅查看','Read only') : inUse ? t('Clef 对话中','Active in Clef') :
    session?.writer ? t('占用中','In use') : session ? t('可继续','Available') : t('仅查看','Read only')
  const status = message || ownershipText(session?.ownership) || (upgrade ? t('当前版本仅支持查看', 'This version is read-only') : unresolved ? t('原工作目录未解析', 'Original folder unresolved') : inUse ? t('Clef 处理中', 'Clef is working') :
    agy || session?.writer ? driver + t(' 占用中', ' in use') : t('发送前需确认', 'Confirm before sending'))
  const placeholder = held && !locked ? t('输入要排队或发送到分叉会话的消息…', 'Enter a message…') : offline ? t('本机引擎已断开', 'Engine offline') : inUse ? t('Clef 正在处理中…', 'Clef is working…') :
    upgrade || unresolved ? status : agy ? live?.active ? t('Antigravity 正在处理，当前会话已占用', 'Antigravity is working in this session') :
      t('Antigravity 占用中，请在 Antigravity 中继续对话', 'Session in use. Continue in Antigravity') :
    session?.writer ? driver + t(' 占用中，释放后即可继续对话', ' is using this session. Continue once released') :
    locked ? label : t('追加指令…','Message…')
  return <section className="session external-chat">
    {origin && createPortal(<span className="external-origin">{locked && <LockKeyhole size={12}/>}{driver} · {label}</span>, origin)}
    {actions && createPortal(<div className="flex">
      <ChildrenButton count={rows.length} selected={right && !viewer.active && page === 'run'} show={() => right && !viewer.active && page === 'run' ? panel(false) : show()}/>
      <details><summary aria-label={t('会话操作', 'Session actions')}><Ellipsis size={17}/></summary>
        <div className="shell-pop"><button onClick={() => navigate({ panel:'master', masterSessionId:id, runId:run.run, summary:true })}>
          {t('任务管理', 'Manage tasks')}</button></div></details>
    </div>, actions)}
    <div className="split">
      <div className="session-column"><section className="live">
        {overview ? <ExternalOverview {...{ rows, notices, visible, navigate }}/> :
          <Virtual className="timeline" items={items} position={position.current} follow/>}
        {own && notices.map(({ decision, delivery }) => decision?.state.status === 'pending' && decision.turnId === own.turnId &&
          decision.prompt.kind !== 'worktree' && <DecisionCard key={delivery.resultId} decision={decision} row={own}/>)}
        {(failure || own?.failure) && <small role="alert">{failure || (own?.failure && (startupHint(own.failure, t) ?? own.failure))}</small>}
        <div className="external-status flex" role="status">
          {(locked || held) && <LockKeyhole size={13}/>}
          <span className="stretch">{status}</span>
          {upgrade && <button onClick={() => navigate({ panel: 'settings', settingsPage: 'providers' })}>
            {t('升级 Gemini CLI', 'Upgrade Gemini CLI')}</button>}
          {held && !locked && <>
            <button disabled={blocked || !draft.trim()} onClick={() => submit('queue')}>{t('排队', 'Queue')}</button>
            {session.ownership?.fork && <button disabled={blocked || !draft.trim()} onClick={() => submit('fork')}>{t('分叉成新会话', 'Fork session')}</button>}
          </>}
          {canEnd && <button disabled={sending} onClick={end}>{t('结束对话', 'End chat')}</button>}
          {(state !== 'ready' || !canEnd) &&
            <button disabled={checking || state === 'loading' || offline || sending} onClick={() => { loaded.current = undefined; refresh(n => n + 1) }}>
              <RefreshCw size={12}/>{t('重新检查', 'Check again')}</button>}
        </div>
        {!overview && <div className="external-entry" data-blocked={locked} aria-busy={checking}>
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
            {driver}{!held && <button aria-label={t('发送', 'Send')} disabled={blocked || !draft.trim()} onClick={() => ask(true)}><ArrowUp size={15}/></button>}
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
      {right && <aside className="right-panel">
        <PanelResizer side="right"/>
        <Tabs value={page} onChange={page => { viewer.select(undefined); tab(page) }} items={[{ id:'run', label:t('子会话','Child sessions'), count:rows.length },
          { id:'changes', label:t('变更','Changes') }, { id:'files', label:t('文件','Files') }]}/>
        <button className="panel-close" aria-label={t('关闭右栏','Close panel')} onClick={() => panel(false)}><X size={15}/></button>
        <FileViewer viewer={viewer}>
        {page === 'run' ? <div className="panel-body"><RunChildren {...{master, navigate}}/></div> :
          page === 'changes' ? <div className="panel-body">
            {!!changes?.length && <section><h3>{t('主会话变更','Main session changes')}</h3><Changes open={viewer.open} workspace={workspace} files={changes}/></section>}
            {rows.map(row => files.get(row.turnId)?.length ? <section key={row.session}>
              <button className="panel-row" onClick={() => navigate(sessionRoute(row))}><b>{row.title}</b></button>
              {files.get(row.turnId)?.map(file => <button className="panel-row clip" key={file.path} onClick={() => viewer.open(turnFile(row.projectId, file.path).href)}>{file.path}</button>)}
            </section> : null)}
            {!changes?.length && ![...files.values()].some(entries => entries.length) && <p>{t('暂无可查看的变更','No changes available')}</p>}
          </div> : !folder ? <p className="panel-body">{t('此会话的工作区不可用。', 'Workspace unavailable for this conversation.')}</p> : <Suspense><Files openFile={viewer.open} row={folder} target={{sessionId:folder.session,turnId:folder.turnId}}/></Suspense>}
        </FileViewer>
      </aside>}
    </div>
  </section>
}

function Steps({ steps, live }: { steps: ExternalStep[]; live?: boolean }) {
  return <div className="ext-steps">
    {steps.map(({ title, status }, i) => <div className="ext-line" key={i}>
      {live && status === 'in_progress' ? <i className="rail-spinner"/> :
        <b data-status={status}>{{ done: '✓', failed: '×', skipped: '–', pending: '○', in_progress: '○' }[status]}</b>}
      {title}
    </div>)}
  </div>
}

function Execution({ meta }: { meta: ExternalMessageMeta }) {
  const { steps, tools, thinking, durationMs } = meta
  const parts: string[] = []
  if (durationMs != null) {
    const elapsed = durationMs >= 60000 ? Math.floor(durationMs / 60000) + 'm' : Math.floor(durationMs / 1000) + 's'
    parts.push(t('已处理 ', 'Worked for ') + elapsed)
  }
  if (tools && tools.length >= 2) parts.push(tools.length + t(' 项操作', ' actions'))
  if (steps?.some(s => s.status === 'done' || s.status === 'failed')) parts.push(steps.filter(s => s.status === 'done').length + '/' + steps.length + t(' 步骤', ' steps'))
  if (!thinking && !tools?.length && !steps?.length)
    return parts.length ? <div className="ext-execution">{parts[0]}</div> : null
  return <details className="ext-execution">
    <summary>{parts.join(' · ') || t('思考过程', 'Thinking')}</summary>
    <div className="ext-card">
      {thinking && <p>{thinking}</p>}
      {!!tools?.length && <div>{tools.map((tool, i) => <div key={i} className="ext-line" title={tool.name}>
        <b data-status={tool.status}>{{ running: '–', done: '✓', failed: '×' }[tool.status]}</b>
        <span className="stretch">{tool.summary}</span>{tool.durationMs != null && <time>{duration(tool.durationMs)}</time>}
      </div>)}</div>}
      {!!steps?.length && <Steps steps={steps}/>}
    </div>
  </details>
}

function Changes({ files, open, workspace }: { files: ExternalFileChange[]; open(href: string): void; workspace?: string }) {
  const counts = (list: ExternalFileChange[]) => <>
    <b data-status="done">+{list.reduce((n, f) => n + f.additions, 0)}</b>
    <b data-status="failed">−{list.reduce((n, f) => n + f.deletions, 0)}</b>
  </>
  return <details className="ext-card ext-changes">
    <summary>{files.length} {t('个文件变更', 'files changed')} {counts(files)}
      <span className="ext-view">{t('查看', 'Review')}</span><span className="ext-hide">{t('收起', 'Collapse')}</span>
    </summary>
    {files.map(file => <details key={file.path}>
      <summary title={file.path}>
        {workspace || file.path.startsWith('/') ?
          <button className="clip stretch" onClick={() => open(turnFile(workspace ?? '/', file.path).href)}>
            {file.path.split('/').at(-1)} <ExternalLink size={14}/>
          </button> : <span className="clip stretch">{file.path}</span>}
        {counts([file])}

      </summary>
      {file.patch && <Suspense><DiffViewer locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'} files={[file]} patch={file.patch}/></Suspense>}
    </details>)}
  </details>
}

function Progress({ live, retry }: { live: ExternalLive; retry?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const now = useVisibleClock(ref, true)
  const focus = live.focus || live.tools?.findLast(tool => tool.status === 'running')?.summary
  return <div ref={ref} className="ext-card ext-progress">
    {!!live.steps?.length && <>
      {live.steps.some(s => s.status === 'done' || s.status === 'failed') &&
        <p>{live.steps.filter(s => s.status === 'done').length}/{live.steps.length} {t('步骤', 'steps')}</p>}
      <Steps steps={live.steps} live/>
    </>}
    {focus && <p>{focus}</p>}
    <div className="ext-line"><i className="rail-spinner"/>
      {live.phase === 'thinking' ? t('思考中', 'Thinking') : t('处理中', 'Working')}
      {retry && <span>{retry}</span>}
      {live.startedAt != null && <time>{duration(now - live.startedAt)}</time>}
      {!!live.backgroundTasks && t(live.backgroundTasks + ' 个后台任务运行中', live.backgroundTasks + ' background tasks')}
    </div>
  </div>
}

function SystemNote({ kind, status, summary, outputFile, raw, open }: NonNullable<ReturnType<typeof parseSystemNotification>> & { open(href: string): void }) {
  const Icon = status === 'completed' ? CircleCheck : status === 'failed' ? CircleX : Info
  const label = status === 'completed' ? t('已完成', 'Completed') : status === 'failed' ? t('失败', 'Failed') :
    status ?? (kind === 'task' ? t('任务通知', 'Task notification') : t('代理通知', 'Agent notification'))
  return <details className="ext-system-note">
    <summary><Icon size={14}/>{label}<span className="clip">{summary}</span></summary>
    {outputFile?.startsWith('/') ? <button className="link" onClick={() => open(fileUrl(outputFile))}>{outputFile}</button> : outputFile}
    <pre>{raw}</pre>
  </details>
}
