import { extensions } from '../extensions/renderer'
import { useExtensions } from './extension-state'
import { ExtensionCards } from './extension-slots'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { Counts, Driver, ProviderHealth, ProviderInspection } from '@clef/contracts'
import { type Preferences, type Route } from '../ports'
import { admin, exitHint } from './actions'
import { t } from './language'
import {
  ArrowRight, Button, ChevronRight, FolderOpen,
  RefreshCw, Settings, SquareTerminal, StatusDot, Tag,
} from '@clef/desktop-ui'
import type { List } from './models'
import { DispatchExample } from './welcome'
import { Brand } from './ui'
import './onboarding.css'

declare const __PRODUCT_NAME__: string
const api = window.clef
const TerminalPanel = lazy(() => import('./terminal-panel'))

export function TrayMenu({ counts, online }: { counts: Counts; online?: boolean }) {
  useEffect(() => {
    void api.showTree(true)
    const content=document.querySelector('.sh-tray-inner')
    if(!content)return
    const resize=new ResizeObserver(()=>{
      void api.popup({action:'resize',height:Math.ceil(content.getBoundingClientRect().height)+28})
    })
    resize.observe(content)
    return ()=>resize.disconnect()
  }, [])
  const states=useExtensions()
  const entry=extensions.find(e=>e.useTray)
  const cards=<ExtensionCards/>
  const tray=entry?.useTray?.(states[entry.manifest.id]?.phase==='running',cards)
  const running=tray?.running??counts.running
  const Header=extensions.find(e=>e.TrayHeader&&states[e.manifest.id]?.phase==='running')?.TrayHeader
  return <div className="sh-tray"><div className="sh-tray-inner">
    <header><div className="brand"><Brand/>{__PRODUCT_NAME__}</div>
      <small><StatusDot state={online ? 'completed' : 'waiting'}/>
        {online === undefined ? t('正在连接引擎', 'Connecting') : online ? t('本机引擎已连接', 'Local engine connected') : t('本机引擎已断开', 'Local engine disconnected')}</small>
    </header>
    {Header&&<Header/>}
    {tray?.top??cards}
    <div className="sh-metrics">
      <button onClick={() => api.showPanel('home')}><StatusDot state="running"/><b>{running}</b>{t('进行中', 'Running')}</button>
      <button onClick={() => api.showPanel('inbox')}><StatusDot state="waiting"/><b>{counts.needsYou}</b>{t('需要你', 'Needs you')}</button>
    </div>
    {tray?.bottom}
    <footer>
      <button onClick={() => void api.popup({action:'settings'})}><Settings/>{t('设置', 'Settings')}</button>
    </footer>
  </div></div>
}

const inspections: Partial<Record<Driver, ProviderInspection | null>> = {}

export function useProviders(active: boolean) {
  const [list, setList] = useState<List>()
  const [health, set] = useState({...inspections})
  function record(driver: Driver, result: ProviderInspection | null) {
    inspections[driver] = result
    set({...inspections})
  }
  const [error, fail] = useState(false)
  async function detect() {
    fail(false)
    try {
      const next = await admin({ kind: 'list' }, 'list')
      setList(next)
      for (const { driver } of next.providers) {
        void admin({ kind: 'inspect', driver }, 'inspection').then(
          inspected, () => record(driver, null))
      }
    } catch { fail(true) }
  }
  useEffect(() => {
    if (active) void detect()
    else setList(undefined)
  }, [active])
  function inspected(info: ProviderInspection) { record(info.driver, info) }
  return { list, setList, health, error, detect, inspected }
}

export function providerStatus(info?: ProviderInspection | null, proxy?: boolean, credential?: boolean) {
  if (info === undefined) return t('检测中…', 'Checking…')
  if (!info) return t('检测失败', 'Check failed')
  if (!info.installed) return t('未安装', 'Not installed')
  if (info.reason==='exit-required') return t('未设置允许地区或 IP，暂不可用','Allow a region or IP first')
  if (info.reason==='exit-blocked') return t('当前出口不在允许范围','Exit outside allowed range')
  if (info.reason==='exit-unavailable') return t('无法确认当前出口','Could not verify exit')
  if (!info.runnable) return t('无法运行', 'Cannot run')
  if (proxy) return t('已安装', 'Installed')
  if (info.driver === 'agy' && info.authorized === null) return t('已安装 · 认证待验证', 'Installed · Sign-in unverified')
  if (info.authorized) return t('已登录', 'Signed in')
  return configured(info, credential) ? t('已配置', 'Configured') : t('未配置', 'Not configured')
}

function configured(info: ProviderInspection, credential?: boolean) {
  return info.runnable && (info.authorized || (credential || info.environmentConfigured) &&
    !(info.driver === 'gemini' && info.authorized === false))
}

export function ProviderState({ info, credential }: { info?: ProviderInspection | null; credential: boolean }) {
  const state = info && configured(info, credential) ? 'completed' : info?.installed ? 'waiting' : 'queued'
  return <span className={'pref-status ' + state}>
    <StatusDot state={state}/>{providerStatus(info, false, credential)}
  </span>
}

export function ProviderDiagnostic({ info }: { info?: ProviderInspection | null }) {
  if (!info?.reason && !info?.repairCommand) return null
  const exit = info.reason && exitHint(info.reason)
  return <span className={exit?'provider-diagnostic warning':'provider-diagnostic'}>
    {exit ?? info.reason}
    {info.repairCommand && <code>{info.repairCommand}</code>}
  </span>
}

function Providers({ configure }: { configure(id: string): void }) {
  const { list, health, detect, error } = useProviders(true)
  const available = list?.providers.filter(({ driver, enabled, hasCredential }) => {
    const info = health[driver]
    return enabled && info && configured(info, hasCredential)
  })
  const first = available?.[0] ?? list?.providers[0]
  return <>
    <div className="pref-head"><h2>{t('本机执行端', 'Local providers')}</h2>
      {available && <small>{available.length}{t(' 个可用', ' available')}</small>}
      <Button onClick={detect}><RefreshCw size={14}/>{t('重新检测', 'Refresh')}</Button>
    </div>
    {error ? <p role="alert">{t('无法连接引擎，请在维护中检查本机引擎。', 'Engine unavailable. Check the local engine in Maintenance.')}</p> :
      <div className="welcome-providers">
        {list?.providers.map(({ driver, enabled, hasCredential }) => <button key={driver} className="pref-row"
          data-first={driver === first?.driver} onClick={() => configure(driver)}>
          <SquareTerminal size={16}/><b>{driver}</b><small>{health[driver]?.version}</small>
          <span className="stretch"/><ProviderState info={health[driver]} credential={hasCredential}/>
          {!enabled && health[driver]?.authorized && <small>{t('已停用', 'Disabled')}</small>}
          <span className="all-providers">{t('全部执行端', 'All providers')}</span><ChevronRight size={13}/>
          <ProviderDiagnostic info={health[driver]}/>
        </button>)}
        {list?.routes.map(({ routeId, hasCredential }) => <button key={routeId} className="pref-row" onClick={() => configure(routeId)}>
          <SquareTerminal size={16}/><b className="stretch clip">{routeId}</b>{hasCredential ? t('已配置密钥', 'Key configured') : t('未配置密钥', 'No key')}
          <ChevronRight size={13}/>
        </button>)}
      </div>}
  </>
}

function Project({ project, select }: { project?: string; select: () => void }) {
  const [message, setMessage] = useState('')
  async function register(driver: ProviderHealth['driver']) {
    try {
      setMessage(await api.registerMcp(driver) ? t('已写入项目配置，重新打开执行端后生效。', 'Project configuration saved. Restart the provider to apply it.') : t('同名配置已存在，保留原条目。', 'An entry with this name already exists. Kept the original.'))
    } catch { setMessage(t('注册失败，请检查项目配置和写入权限。', 'Check the project configuration and write permissions.')) }
  }
  return <section className="cf-card pref-rows welcome-project">
    <div className="pref-row">
      <span className="pref-icon tinted"><FolderOpen size={17}/></span>
      <div className="stretch"><strong>{project ? project.split('/').at(-1) : t('项目目录', 'Project folder')}</strong>
        {project ? <code>{project}</code> : <p>{t('新终端默认在此打开。', 'New terminals open here.')}</p>}</div>
      <Button onClick={select}>{project ? t('更改目录', 'Change folder') : t('选择项目', 'Choose project')}</Button>
    </div>
    {project && <div className="pref-row">
      <div className="stretch"><strong className="pref-row">{t('注册 MCP', 'Register MCP')}<Tag>{t('可选', 'Optional')}</Tag></strong>
        <p>{t('只写入本项目的 .codex/config.toml 或 .mcp.json。', 'Only writes to .codex/config.toml or .mcp.json in this project.')}</p></div>
      <Button onClick={() => register('codex')}>Codex</Button>
      <Button onClick={() => register('claude')}>Claude</Button>
    </div>}
    {message && <p role="status">{message}</p>}
  </section>
}

function Welcome({ configure }: { configure(id: string): void }) {
  const [prefs, set] = useState<Preferences>()
  const [error, warn] = useState('')
  useEffect(() => { void api.preferences().then(set, () => warn(t('无法读取本机设置。', 'Could not read local settings.'))) }, [])
  if (!prefs) return <p>{error || t('正在读取设置…', 'Loading settings…')}</p>
  const { project } = prefs
  const select = async () => {
    try {
      const chosen = await api.selectProject()
      if (chosen) set({ ...prefs, project: chosen })
    } catch { warn(t('无法选择项目，请检查引擎连接。', 'Could not select the project. Check the engine connection.')) }
  }
  const folder = <>
    <Project project={project} select={select}/>
    {error && <p role="status">{error}</p>}
  </>
  return <div className="welcome-page">
    <div className="pref-row welcome-intro"><Brand/><div>
      <h1>{t('欢迎使用 ', 'Welcome to ')}{__PRODUCT_NAME__}</h1>
      <p>{t('选择项目，查看本机可用的执行端。其余设置可以稍后完成。', 'Choose a project and review local providers. You can finish setup later.')}</p>
    </div></div>
    <div className="pref-head"><h2>{t('项目目录', 'Project folder')}</h2></div>
    {folder}
    <Providers configure={configure}/>
    <DispatchExample/>
    <footer className="pref-row"><small className="stretch">{t('可在设置中重新打开引导', 'You can reopen setup from Settings.')}</small>
      <Button tone="primary" onClick={() => api.finishWelcome()}>{t('进入工作区', 'Open workspace')}<ArrowRight size={15}/></Button>
    </footer>
  </div>
}

export function ShellPage({ route, configure }: { route: Route; configure(id: string): void }) {
  if (route.panel === 'terminal') return <>
    <Suspense fallback={<div className="ts-panel"><div className="ts-empty">{t('正在加载终端…', 'Loading terminal…')}</div></div>}><TerminalPanel /></Suspense>
  </>
  return <div className="clef-shell"><Welcome configure={configure}/></div>
}
