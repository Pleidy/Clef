import { extensions } from '../extensions/renderer'
import { useExtensions } from './extension-state'
import type { Route } from '../ports'
import { Acknowledgement } from './Acknowledgement'
import { failureId } from '@clef/contracts'
import { useSyncExternalStore, type ReactNode } from 'react'
import {
  ArrowUpRight, Button, ChevronRight, CircleAlert, CloudOff, draftFor, FileCode, History,
  Layers, Plus, RefreshCw, SquareTerminal, Unplug, WifiOff,
} from '@clef/desktop-ui'
import type { FileLocation } from './files'
import type { Selection } from './shell'
import { t, summary as cleanSummary } from './language'
import './states.css'

export function Empty({ online, create }: { online?: boolean; create(): void }) {
  if (!online) return <main className="loading">
    {online === false ? <Connection disconnected/> : t('正在同步会话…', 'Syncing sessions…')}
  </main>
  return <main className="empty no-sessions">
    <div className="dispatch-example" aria-hidden>
      <span><Layers size={17}/>{t('主会话', 'Master session')}</span>
      <svg width="260" height="60" fill="none">
        <path d="M130 0v60M8 60V47q0-8 8-8h228q8 0 8 8v13" stroke="var(--clef-dim)" strokeWidth="1.25"/>
        <circle cx="130" cy="39" r="3.5" fill="var(--clef-accent)"/>
      </svg>
      <small>Run 01</small>
      {['codex', 'claude', 'agy'].map(id => <span key={id}><SquareTerminal size={15}/>{id}</span>)}
    </div>
    <h2>{t('还没有会话', 'No sessions yet')}</h2>
    <p>{t('新聊天，选择项目和执行端。', 'Create a task and choose a project and provider.')}<br/>
      {t('主会话会按 Run 管理你派发的子会话。', 'Your master session groups child sessions by Run.')}</p>
    <Button tone="primary" onClick={create}><Plus size={16}/>{t('新聊天', 'New chat')}<kbd>⌘ N</kbd></Button>
  </main>
}

export function Loading({ selection }: { selection?: Selection }) {
  return <div className="session-loading" role="status">
    <div className="session-skeleton" aria-hidden><i/><i/><i/></div>
    <h2>{t('正在加载会话记录…', 'Loading conversation…')}</h2>
    {selection?.master && <div className="flex"><Layers size={15}/>{selection.master.title}
      {selection.run && <><ChevronRight size={13}/> Run {selection.run.number}</>}</div>}
  </div>
}

function subscribeNetwork(change: () => void) {
  window.addEventListener('online', change)
  window.addEventListener('offline', change)
  return () => {
    window.removeEventListener('online', change)
    window.removeEventListener('offline', change)
  }
}

export function useNetwork() {
  return useSyncExternalStore(subscribeNetwork, () => navigator.onLine)
}

export function Connection({ disconnected, open }: { disconnected: boolean; open?(route:Route): void }) {
  const states=useExtensions()
  const entry=open&&extensions.find(e=>e.connectivity&&states[e.manifest.id]?.phase==='running')
  return <div role="status" className="connection-notice">
    {disconnected ? <Unplug size={18}/> : <WifiOff size={18}/>}
    <div className="stretch">
      <b>{disconnected ? t('本机引擎已断开', 'Local engine disconnected') : t('网络已离线', 'Network offline')}</b>
      <p>{!entry ? t('连接恢复后，会话将自动同步。', 'Sessions sync on reconnect.') :
        disconnected ? t('当前显示上次同步的记录。重新连接后可发送消息。', 'Showing the last sync. Reconnect to send messages.') :
        t('本机引擎仍在运行。网络恢复后，手机会继续同步。', 'The local engine is running. Mobile sync will resume when you’re online.')}</p>
    </div>
    {disconnected ? <Button onClick={window.clef.reconnect}><RefreshCw size={13}/>{t('重新连接', 'Reconnect')}</Button> :
      entry&&<Button onClick={()=>open!({panel:'settings',settingsPage:entry.manifest.id})}>{t(...entry.manifest.name)}<ArrowUpRight size={13}/></Button>}
  </div>
}

export function LastSync({ at, panel }: { at: number; panel?: boolean }) {
  const time = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return <small className="sync-time"><History size={13}/>
    {panel ? t('上次同步于 ', 'Last sync at ') + time : t(time + ' 的记录', 'As of ' + time)}</small>
}

export function Unsent({ session }: { session: string }) {
  const store = draftFor(session)
  const { draft } = useSyncExternalStore(store.subscribe, store.read)
  return (draft.prompt || draft.references.length || draft.attachments.length) ?
    <><CloudOff size={14}/>{t('草稿未发送', 'Draft not sent')}</> : null
}

export function Failure({ text, current, turnId, browse, children }: {
  children?: ReactNode
  text: string; current: boolean; turnId: string; browse?(file: FileLocation): void
}) {
  const source = /(?:^|[\s(])([\w./-]+\.\w+):(\d+)/m.exec(text)
  const body = <div className="execution-failure" role={current?'alert':undefined}>
    <CircleAlert size={17}/>
    <div><b>{t('执行失败', 'Execution failed')}</b>
      <p title={text}>{cleanSummary(source && browse && text.endsWith(source[0]) ? text.slice(0, source.index) : text)}</p>
      {source && browse && <button onClick={() => browse({ turnId, path: source[1], line: Number(source[2]) })}>
        <FileCode size={14}/>{source[1]}:{source[2]}<ArrowUpRight size={13}/>
      </button>}
      <div className="turn-menu">{children}{current && <Acknowledgement id={failureId(turnId)}/>}</div>
    </div>
  </div>
  return current ? body : <details><summary>{t('本轮执行记录','Turn details')}</summary>{body}</details>
}
