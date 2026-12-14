import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react'
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, FolderOpen, Inbox, Layers, LayoutGrid, ListFilter, PanelLeft,
  PanelRight, PanelsTopLeft, Search, Settings, SquarePen, SquareTerminal, StatusDot, Tag
} from '@clef/desktop-ui'
import type { DesktopNotice } from '@clef/contracts'
import type { Route, SessionRow } from '../ports'
import { states, status, type Master, type Overview, type TreeRun } from './model'
import { childrenOf } from './child-model'
import { dot, mainRoute, MergeTag, newRunNumber, sessionRoute } from './tree'
import { SessionTree, type ListActions } from './session-tree'
import { stateLabel, t } from './language'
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

export function Shell({ children, route, current, master, run, title, navigate, back, forward, collapsed, collapse,
  right, toggleRight, files, browsing, terminal, create, search, manage, remove, model, projects, tree, visible, notices, needs, filters, flags, change, sync }: Selection & ListActions & {
  children: ReactNode; route: Route; current?: SessionRow; title: string; back?: () => void; forward?: () => void
  collapsed: boolean; collapse(): void; right: boolean; toggleRight(): void; files?: () => void; browsing: boolean; terminal: boolean
  projects: Map<string, string>; create(): void; search(): void; filters: ReactNode; sync?: () => void
  model: Overview; tree: ReturnType<Overview['tree']>; visible: boolean; notices: DesktopNotice[]; needs: number
}) {
  const siblings = childrenOf(master)
  const sidebar = <button className="shell-icon" aria-label={t('切换侧边栏', 'Toggle sidebar')} onClick={collapse}><PanelLeft/></button>
  const nav = [
    [LayoutGrid, 'home', t('总览', 'Overview')], [PanelsTopLeft, 'live', t('全局实时', 'Live view')], [Inbox, 'inbox', t('需要你', 'Needs you')]
  ] as const
  const creating = route.panel === 'new'
  const searching = route.panel === 'search'
  const PageIcon = creating ? SquarePen : searching ? Search : nav.find(([, id]) => id === route.panel)?.[0] ?? (route.panel === 'terminal' || current ? SquareTerminal : Settings)
  const settings = !creating && !searching && !current && !master && !nav.some(([, id]) => route.panel === id) && route.panel !== 'terminal'
  return <div className={'app-shell' + (collapsed ? ' folded' : '') + (right ? ' with-panel' : '')}>
    <aside className="rail">
      <div className="rail-top"><button className="brand" onClick={() => navigate({ panel: 'home' })}><Brand/>Clef</button>{sidebar}</div>
      <nav className="rail-nav">
        <button className="new-task" aria-current={creating} onClick={create}><SquarePen/>{t('新聊天', 'New chat')}<kbd>⌘ N</kbd></button>
        <button aria-current={searching} onClick={search}><Search/>{t('搜索', 'Search')}<kbd>⌘ K</kbd></button>
        {nav.map(([Icon, panel, label]) =>
          <button key={panel} aria-current={route.panel === panel} onClick={() => navigate({ panel })}>
            <Icon/>{label}{panel === 'inbox' && !!needs && <Tag tone="amber">{needs}</Tag>}
          </button>)}
      </nav>
      {route.panel === 'welcome' ? <Suspense><WelcomeTree visible={visible}/></Suspense> :
        <SessionTree {...{ projects, tree, current, route, visible, notices, navigate, manage, remove, flags, change }}/>}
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
                <small>{stateLabel(status(row.state), states[status(row.state)])}</small>}
            </button>)}
          </div>
        </> : route.away ? <>
          <button onClick={() => navigate({ panel: 'home' })}>{t('总览', 'Overview')}</button><ChevronRight size={13}/><b>{title}</b>
        </> : !master && !settings && <b className="clip">{title}</b>}
      </nav>
      <div id="chat-origin"/>
      <span className="stretch"/>
      {route.panel === 'home' && <>
        <button className="shell-icon overview-filter" aria-label={t('筛选会话','Filter sessions')} title={t('筛选会话','Filter sessions')}
          popoverTarget="overview-filters"><ListFilter size={17}/></button>
        <div className="tree-filters" id="overview-filters" popover="auto" onClick={e => {
          if ((e.target as HTMLElement).closest('button')) e.currentTarget.hidePopover()
        }}>{filters}</div>
      </>}
      <div id="chat-actions"/>
      <button className="shell-icon terminal-toggle" aria-label={t('终端', 'Terminal')} aria-pressed={terminal || route.panel === 'terminal'}
        onClick={() => route.panel === 'terminal' && back ? back() : navigate({ panel: 'terminal' })}><SquareTerminal/></button>
      <button className="shell-icon" aria-label={t('项目文件', 'Files')} disabled={!files} aria-pressed={browsing} onClick={files}><FolderOpen/></button>
      <i/>
      <button className="shell-icon" aria-label={t('切换右栏', 'Toggle right panel')} aria-pressed={right} onClick={toggleRight}><PanelRight/></button>
    </header>
    <div className="shell-page">{children}</div>
  </div>
}
