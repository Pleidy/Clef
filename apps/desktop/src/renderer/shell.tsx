import { PanelResizer, usePanelWidths } from './layout'
import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react'
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Inbox, Layers, LayoutGrid, PanelLeft,
  PanelRight, PanelsTopLeft, Search, Settings, SquarePen, SquareTerminal, StatusDot, Workflow
} from '@clef/desktop-ui'
import type { DesktopNotice } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { sessionStateLabel, type Master, type Overview, type TreeRun } from './model'
import { childrenOf } from './child-model'
import { dot, mainRoute, MergeTag, newRunNumber, sessionRoute } from './tree'
import { SessionTree, type ListActions } from './session-tree'
import { t } from './language'
import { Brand } from './ui'
import './shell.css'
import './session-list.css'

const SettingsLocation = lazy(() => import('./settings').then(m => ({ default: m.SettingsLocation })))
const WelcomeTree = lazy(() => import('./welcome').then(m => ({ default: m.WelcomeTree })))

export function useCompact() {
  const [media] = useState(() => matchMedia('(max-width: 1080px)'))
  const [compact, set] = useState(media.matches)
  useEffect(() => {
    const change = () => set(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [media])
  return compact
}

export type Selection = {
  master?: Master; run?: TreeRun; navigate(route: Route): void
}

export function Shell({ activeExternalIds, children, route, current, master, run, title, navigate, back, forward, collapsed, collapse,
  right, toggleRight, files, browsing, terminal, create, manage, remove, model, projects, tree, visible, notices, needs, showArchived, setShowArchived, flags, change, sync }: Selection & ListActions & {
  children: ReactNode; route: Route; current?: SessionRow; title: string; back?: () => void; forward?: () => void
  collapsed: boolean; collapse(): void; right: boolean; toggleRight?: () => void; files?: () => void; browsing: boolean; terminal: boolean
  projects: Map<string, string>; create(): void; sync?: () => void
  model: Overview; tree: ReturnType<Overview['tree']>; visible: boolean; notices: DesktopNotice[]; needs: number
}) {
  const shell = usePanelWidths(collapsed)
  const siblings = childrenOf(master)
  const [hover, setHover] = useState(false)
  const [keyboard, setKeyboard] = useState(false)
  const sidebar = <button className="shell-icon" aria-label={t('切换侧边栏', 'Toggle sidebar')} onClick={collapse}><PanelLeft/></button>
  const overview = route.panel === 'home' || route.panel === 'live'
  const inbox = route.panel === 'inbox'
  const creating = route.panel === 'new'
  const searching = route.panel === 'search'
  const workflows = route.panel === 'workflows'
  const PageIcon = workflows ? Workflow : creating ? SquarePen : searching ? Search : inbox ? Inbox : route.panel === 'live' ? PanelsTopLeft :
    overview ? LayoutGrid : route.panel === 'terminal' || current ? SquareTerminal : Settings
  const settings = !overview && !workflows && !inbox && !creating && !searching && !current && !master && route.panel !== 'terminal'
  return <div ref={shell} className={'app-shell' + (collapsed ? ' folded' : '') + (right ? ' with-panel' : '')}>
    <aside className="rail" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      onPointerDown={() => setKeyboard(false)} onKeyDown={() => setKeyboard(true)}
      onFocus={e => { if (e.target.matches(':focus-visible')) setKeyboard(true) }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setKeyboard(false) }}>
      <PanelResizer side="left"/>
      <div className="rail-top"><button className="brand" onClick={() => navigate({ panel: 'home' })}><Brand/>Clef</button>{sidebar}</div>
      <nav className="rail-nav">
        <button className="new-task" aria-current={creating} onClick={create}><SquarePen/>{t('新聊天', 'New chat')}<kbd>⌘ N</kbd></button>
        <button aria-current={workflows} onClick={() => navigate({ panel: 'workflows' })}><Workflow/>{t('工作流', 'Workflows')}</button>
        <button aria-current={overview} onClick={() => navigate({ panel: 'home' })}><LayoutGrid/>{t('总览', 'Overview')}</button>
      </nav>
      {route.panel === 'welcome' ? <Suspense><WelcomeTree visible={visible}/></Suspense> :
        <SessionTree hold={hover || keyboard} {...{ activeExternalIds, projects, tree, current, route, visible, notices, navigate, manage, remove, flags, change, showArchived, setShowArchived }}/>}
      {sync && <button className="side-row failed" onClick={sync}>{t('重试同步手机目录', 'Retry phone sync')}</button>}
      <footer>
        <StatusDot state={model.online === false ? 'waiting' : model.online ? 'completed' : 'stopped'}/>
        {model.online === undefined ? t('正在连接引擎', 'Connecting') : model.online ? t('本机引擎已连接', 'Local engine connected') : t('本机引擎已断开', 'Engine disconnected')}
        <button className="shell-icon" aria-label={t('设置', 'Settings')} aria-pressed={settings && route.panel !== 'welcome'}
          onClick={() => navigate({ panel: 'settings' })}><Settings/></button>
      </footer>
    </aside>
    <header className="top">
      {collapsed && sidebar}
      <div className="history">
        <button className="shell-icon" disabled={!back} onClick={back} aria-label={t('后退', 'Back')}><ArrowLeft/></button>
        <button className="shell-icon" disabled={!forward} onClick={forward} aria-label={t('前进', 'Forward')}><ArrowRight/></button>
        <i/>
      </div>
      <nav className="crumbs" aria-label={t('当前位置', 'Location')}>
        {settings ? <Suspense><SettingsLocation route={route} open={navigate}/></Suspense> : master && current?.session === master.id ? <><Layers size={16}/><b className="clip">{master.title}</b></> :
          master && route.panel === 'master' ? <>
          <SquareTerminal size={16}/>
          <details>
            <summary><b className="clip">{master.title}</b><ChevronDown size={13}/></summary>
            <div className="shell-pop">{Array.from(tree.masters.values(), item =>
              <button key={item.id} className="clip" onClick={e => {
                e.currentTarget.closest('details')!.open = false
                navigate(mainRoute(item))
              }}>{item.title}</button>)}</div>
          </details>
        </> : master ? <>
          <Layers size={16}/><button className="clip" onClick={() => navigate(mainRoute(master))}>{master.title}</button>
          {creating && run && <><ChevronRight size={13}/><button onClick={() => navigate({ panel: 'master', masterSessionId: master.id, runId: run.run })}>Run {run.number}</button></>}
          {creating && !run && <><ChevronRight size={13}/>Run {newRunNumber(master)}</>}
          {(current || creating) && <ChevronRight size={13}/>}
        </> : <PageIcon size={16}/>}
        {creating || searching ? <b className="clip">{title}</b> : current && run && current.session !== master?.id ? <>
          <button className="switch-child" popoverTarget="siblings"><b className="clip">{current.title}</b><ChevronDown size={13}/></button>
          <div id="siblings" popover="auto" key={current.session}>
            <small>{siblings.length}{t(' 个子会话', ' child sessions')}</small>
            {siblings.map(row => <button className="sibling" key={row.session} aria-current={row.session === current.session}
              popoverTarget="siblings" popoverTargetAction="hide" onClick={() => navigate(sessionRoute(row))}>
              <StatusDot state={dot(row)}/>
              <span className="clip"><b>{row.title}</b><small className="clip">{[row.provider, row.model].filter(Boolean).join('  ·  ')}</small></span>
              {row.session === current.session ? <Check size={15}/> : row.merge === 'ready' ? <MergeTag/> :
                row.state === 'waiting' ? <small className="amber">{t('等待你', 'Needs you')}</small> :
                <small>{sessionStateLabel(row)}</small>}
            </button>)}
          </div>
        </> : route.away ? <>
          <button onClick={() => navigate({ panel: 'home' })}>{t('总览', 'Overview')}</button><ChevronRight size={13}/><b>{title}</b>
        </> : !master && !settings && <b className="clip">{title}</b>}
      </nav>
      <div id="chat-origin"/>
      <span className="stretch"/>
      <div id="chat-actions"/>
      <div id="live-pages"/>
      <nav className="home-segment top-tabs" aria-label={t('视图', 'Views')}>
        <button aria-pressed={route.panel === 'home' && !route.away} onClick={() => navigate({ panel: 'home' })}>{t('工作台', 'Workbench')}</button>
        <button aria-pressed={route.panel === 'live'} onClick={() => navigate({ panel: 'live' })}>{t('实时会话', 'Live sessions')}</button>
        <button className="top-needs" aria-pressed={inbox} onClick={() => navigate({ panel: 'inbox' })}>
          {t('待办', 'Inbox')}{needs > 0 && <b data-needs>{needs}</b>}
        </button>
        <button className="terminal-toggle" aria-pressed={terminal || route.panel === 'terminal'}
          onClick={() => route.panel === 'terminal' && back ? back() : navigate({ panel: 'terminal' })}>{t('终端', 'Terminal')}</button>
        <button disabled={!files} aria-pressed={browsing} onClick={files}>{t('文件', 'Files')}</button>
      </nav>
      <i/>
      <button className="shell-icon" aria-label={t('切换右栏', 'Toggle right panel')} disabled={!toggleRight} aria-pressed={!!toggleRight && right} onClick={toggleRight}><PanelRight/></button>
    </header>
    <div className="shell-page">{children}</div>
  </div>
}
