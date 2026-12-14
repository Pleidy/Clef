import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, Button, Ellipsis, GitBranch, LockKeyhole, MessageBlocks, RefreshCw, Tabs, X } from '@clef/desktop-ui'
import type { DesktopNotice, NativeHistorySession } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { childrenOf, chatRun, continuation } from './child-model'
import { ChildrenButton, RunChildren } from './children'
import { DecisionCard } from './decision'
import { dialogue, findHistory, sendExternal, type Dialogue } from './external-history'
import { t } from './language'
import { isLive, type Master, type TreeRun } from './model'
import { useRunFiles } from './master-run'
import { sessionRoute } from './tree'
import { showDialog, Virtual, type ListItem } from './ui'
import './session.css'
import './external-chat.css'

const Files = lazy(() => import('./files').then(m => ({ default: m.Files })))
const query = window.clef.providerAdmin
import { externalDrafts as drafts } from './list-sync'

type Props = {
  master: Master; run: TreeRun; records: SessionRow[]; notices: DesktopNotice[]
  visible: boolean; right: boolean; offline: boolean; navigate(route: Route): void; panel(show: boolean): void
}

export default function ExternalChat({ master, run, records, notices, visible, right, offline, navigate, panel }: Props) {
  const id = master.id
  const rows = childrenOf(master)
  const [page, tab] = useState('run')
  const files = useRunFiles(rows, [], visible && right && page === 'changes')
  const [session, setSession] = useState<NativeHistorySession>()
  const [messages, setMessages] = useState<Dialogue>([])
  const [problem, report] = useState('')
  const [failure, fail] = useState('')
  const [checking, check] = useState(true)
  const [revision, refresh] = useState(0)
  const [confirm, ask] = useState(false)
  const [sending, send] = useState(false)
  const [draft, edit] = useState(() => drafts.get(id) ?? '')
  const [claim, setClaim] = useState<{ sessionId: string; runId: string }>()
  const position = useRef({})
  const loaded = useRef<string>(undefined)
  // Recover the in-flight turn after navigating back from a child session.
  const active = records.find(r => continuation(r) && r.run.startsWith(chatRun(id)) && isLive(r))
  const own = active ?? (claim && records.find(r => r.session === claim.sessionId && r.run === claim.runId))
  const inUse = !!active || !!(claim && !own)
  const agy = session?.driver === 'agy'
  const blocked = agy || offline || checking || !session || !!session.writer || sending || inUse
  const origin = document.getElementById('chat-origin')
  const actions = document.getElementById('chat-actions')
  const folder = agy ? rows.find(r => r.projectRoot || r.projectId)
    : rows.find(r => (r.projectRoot || r.projectId) === session?.cwd)
  const workspace = agy ? folder?.projectRoot || folder?.projectId : session?.cwd
  function show() { tab('run'); panel(true) }
  function update(text: string) {
    edit(text)
    if (text) drafts.set(id, text)
    else drafts.delete(id)
  }

  useEffect(() => {
    if (!visible || offline) return
    let cancelled = false
    let timer: number | undefined
    async function read() {
      try {
        const next = await findHistory(master, query)
        if (cancelled) return
        const key = JSON.stringify([next.driver, next.updatedAt])
        if (key !== loaded.current) {
          const history = await dialogue(next, query)
          if (cancelled) return
          setMessages(history)
          loaded.current = key
        }
        setSession(next)
        report('')
        timer = window.setTimeout(read, next.writer || inUse ? 5000 : 15000)
      } catch (error) {
        if (cancelled) return
        setSession(undefined)
        report(error instanceof Error && error.message === 'missing' ?
          t('未找到这个主会话的本机记录，仍可查看子会话。', 'No matching local history. Child sessions are available.') :
          t('无法确认原会话的来源或占用状态，已暂停输入。', 'Could not verify the source or writer. Input is disabled.'))
      } finally { if (!cancelled) check(false) }
    }
    check(true)
    void read()
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [id, revision, visible, offline, inUse, active?.state, own?.state])

  async function submit() {
    ask(false)
    if (!session || blocked || !draft.trim()) return
    send(true)
    fail('')
    try {
      setClaim(await sendExternal(master, session, draft, query))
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

  const items: ListItem[] = messages.map(({ role, text }, index) => {
    const key = String(index)
    return { key, height: role === 'user' ? 86 : 126, content: role === 'user' ? <div className="turn-input">{text}</div> :
      <div className="turn-response"><Suspense fallback={<p>{text}</p>}><MessageBlocks locale={document.documentElement.lang === 'en' ? 'en' : 'zh-CN'} blocks={[
        { sessionId: id, turnId: key, messageId: key, blockId: key, version: 1, mode: 'final', kind: 'text', text }
      ]}/></Suspense></div> }
  })
  if (!messages.length) items.push({ key:'empty', height:80, content:<p className="external-empty">{problem || (checking ?
    t('正在读取原会话…','Loading conversation…') : t('暂无可显示的对话。','No messages yet.'))}</p> })
  const driver = agy ? 'Antigravity' : session?.driver === 'claude' ? 'Claude Code' : session?.driver === 'codex' ? 'Codex' : master.source || 'CLI'
  const label = agy ? t('仅查看','Read only') : offline ? t('引擎已断开','Offline') : inUse ? t('Clef 对话中','Active in Clef') :
    session?.writer ? t('占用中','In use') : session ? t('可继续','Available') : t('仅查看','Read only')
  return <section className="session external-chat">
    {origin && createPortal(<span className="external-origin">{blocked && <LockKeyhole size={12}/>}{agy ? 'Antigravity' : master.source || 'CLI'} · {label}</span>, origin)}
    {actions && createPortal(<div className="flex">
      <ChildrenButton count={rows.length} selected={right && page === 'run'} show={() => right && page === 'run' ? panel(false) : show()}/>
      <details><summary aria-label={t('会话操作', 'Session actions')}><Ellipsis size={17}/></summary>
        <div className="shell-pop"><button onClick={() => navigate({ panel:'master', masterSessionId:id, runId:run.run, summary:true })}>
          {t('任务管理', 'Manage tasks')}</button></div></details>
    </div>, actions)}
    <div className="split">
      <div className="session-column"><section className="live">
        <Virtual className="timeline" items={items} position={position.current} follow/>
        {own && notices.map(({ decision, delivery }) => decision?.state.status === 'pending' && decision.turnId === own.turnId &&
          decision.prompt.kind !== 'worktree' && <DecisionCard key={delivery.resultId} decision={decision} row={own}/>)}
        {(failure || own?.failure) && <small role="alert">{failure || own?.failure}</small>}
        <div className="external-status flex" role="status">
          {blocked && <LockKeyhole size={13}/>}
          <span className="stretch">{offline ? t('本机引擎已断开', 'Engine offline') : problem || (agy ? t('仅查看，请在 Antigravity 中继续对话。','Read only. Continue in Antigravity.') : inUse ?
            t('Clef 正在处理，结束后将自动释放锁', 'Clef will release the lock when done') : session?.writer ?
            t('原客户端正在使用此会话','The original client is using this session') : checking ?
            t('正在检查占用状态…', 'Checking writer…') : t('外部主会话，发送前需确认', 'External session. Confirm before sending.'))}</span>
          {own && isLive(own) ? <button disabled={sending} onClick={end}>{t('结束对话', 'End chat')}</button> :
            <button disabled={checking || offline || sending} onClick={() => { loaded.current = undefined; refresh(n => n + 1) }}>
              <RefreshCw size={12}/>{t('重新检查', 'Check again')}</button>}
        </div>
        <div className="external-entry" data-blocked={blocked}>
          <textarea disabled={blocked} rows={2} value={draft} aria-label={t('继续外部会话', 'Continue external conversation')}
            placeholder={session?.writer ? t('原客户端释放锁后即可继续对话', 'Available after the original client releases the lock') :
              blocked ? label : t('追加指令…','Message…')} onChange={e => update(e.target.value)}
            onKeyDown={e => {
              if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (draft.trim() && !blocked) ask(true)
              }
            }}/>
          <div className="flex"><GitBranch size={14}/><span className="stretch clip" title={workspace}>{workspace?.split('/').at(-1) || '—'}</span>
            {driver}<button aria-label={t('发送', 'Send')} disabled={blocked || !draft.trim()} onClick={() => ask(true)}><ArrowUp size={17}/></button>
          </div>
        </div>
        {confirm && <dialog className="external-confirm" ref={showDialog} onCancel={() => ask(false)}>
          <h2>{t('在 Clef 中继续对话？', 'Continue in Clef?')}</h2>
          <p>{t('Clef 会先检查并锁定这个外部会话，再发送消息。对话期间请勿在原客户端同时操作。本次回复结束或停止后，Clef 会自动释放锁。',
            'Clef will check and lock this session before sending. Avoid using the original terminal until this reply finishes or is stopped and the lock is released.')}</p>
          <div className="flex"><span className="stretch"/><Button onClick={() => ask(false)}>{t('取消','Cancel')}</Button>
            <Button tone="primary" disabled={blocked} onClick={submit}>{t('确认并发送','Confirm and send')}</Button></div>
        </dialog>}
      </section></div>
      {right && <aside className="right-panel">
        <Tabs value={page} onChange={tab} items={[{ id:'run', label:t('子会话','Child sessions'), count:rows.length },
          { id:'changes', label:t('变更','Changes') }, { id:'files', label:t('文件','Files') }]}/>
        <button className="panel-close" aria-label={t('关闭右栏','Close panel')} onClick={() => panel(false)}><X size={15}/></button>
        {page === 'run' ? <div className="panel-body"><RunChildren {...{master, navigate}}/></div> :
          page === 'changes' ? <div className="panel-body">
            {rows.map(row => files.get(row.turnId)?.length ? <section key={row.session}>
              <button className="panel-row" onClick={() => navigate(sessionRoute(row))}><b>{row.title}</b></button>
              {files.get(row.turnId)?.map(file => <p className="clip" key={file.path}>{file.path}</p>)}
            </section> : null)}
            {![...files.values()].some(entries => entries.length) && <p>{t('暂无可查看的变更','No changes available')}</p>}
          </div> : !folder ? <p className="panel-body">{t('此会话的工作区不可用。', 'Workspace unavailable for this conversation.')}</p> : <Suspense><Files row={folder} target={{sessionId:folder.session,turnId:folder.turnId}}/></Suspense>}
      </aside>}
    </div>
  </section>
}
