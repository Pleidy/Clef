import { MonitorPanel, useMetrics } from './monitor'
import { runningCount } from '../metric-sources'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { Counts, Driver, FilePage, ProviderHealth, ProviderInspection, ServiceStatus } from '@clef/contracts'
import { type RemoteStatus, type Preferences, type Route } from '../ports'
import { admin } from './actions'
import { t } from './language'
import {
  ArrowRight, ArrowUpRight, Button, ChevronRight, CircleCheck, Cpu, FolderOpen, Info, Layers, ListChecks,
  Inbox as InboxIcon, LayoutGrid, PackageOpen, Power, RefreshCw, Settings, SquareTerminal, StatusDot, Tag,
} from '@clef/desktop-ui'
import type { List } from './models'
import { DispatchExample } from './welcome'
import { Brand } from './ui'
import './onboarding.css'

declare const __PRODUCT_NAME__: string
declare const __PRODUCT_VERSION__: string
const api = window.clef
const TerminalPanel = lazy(() => import('./terminal-panel'))

export function TrayMenu({ counts, online }: { counts: Counts; online?: boolean }) {
  useEffect(() => {
    void api.showTree([])
    const content=document.querySelector('.sh-tray-inner')
    if(!content||!api.metrics)return
    const resize=new ResizeObserver(()=>{
      void api.metrics({action:'resize',height:Math.ceil(content.getBoundingClientRect().height)+28})
    })
    resize.observe(content)
    return ()=>resize.disconnect()
  }, [])
  const metrics=useMetrics()
  const running=metrics?.settings.enabled&&metrics.settings.running?runningCount(metrics):counts.running
  const [status,setActive]=useState<RemoteStatus>()
  const active=status?.active,stats=status?.telemetry
  useEffect(()=>{
    void api.remoteStatus().then(s=>setActive(s))
    return api.onRemoteStatus(s=>setActive(s))
  },[])
  return <div className="sh-tray"><div className="sh-tray-inner">
    <header><div className="brand"><Brand/>{__PRODUCT_NAME__}</div>
      <small><StatusDot state={online ? 'completed' : 'waiting'}/>
        {online === undefined ? t('正在连接引擎', 'Connecting') : online ? t('本机引擎已连接', 'Local engine connected') : t('本机引擎已断开', 'Local engine disconnected')}</small>
    </header>
    {active && <section className="sh-remote">
      <div className="sh-remote-name"><StatusDot state="completed"/>
        <strong className="clip">{t('正在控制 · ','Controlled by ')}{status.devices.find(d=>d.deviceId===active)?.name ?? t('手机','Phone')}</strong>
      </div>
      <small>{stats ? [stats.route, stats.rtt+' ms', stats.fps+' FPS', stats.transfer === undefined ? '' : stats.transfer+'%'].filter(Boolean).join(' · ') : t('握手成功','Connected')}</small>
      <div className="sh-remote-actions">
        {status.canSendFiles && <button onClick={()=>void api.remoteSendFiles()}><FolderOpen/>{t('传文件','Send files')}</button>}
        <button onClick={()=>void api.remoteDisconnect()}>{t('断开','Disconnect')}</button>
      </div>
    </section>}
    <div className="sh-metrics">
      <button onClick={() => api.showPanel('home')}><StatusDot state="running"/><b>{running}</b>{t('运行中', 'Running')}</button>
      <button onClick={() => api.showPanel('inbox')}><StatusDot state="waiting"/><b>{counts.needsYou}</b>{t('需要你', 'Needs you')}</button>
    </div>
    <MonitorPanel s={metrics}/>
    <button onClick={() => api.showPanel('home')}><LayoutGrid/>{t('打开工作区', 'Open workspace')}</button>
    <button onClick={() => api.showPanel('terminal')}><SquareTerminal/>{t('终端', 'Terminal')}<kbd>⌃ `</kbd></button>
    <button onClick={() => api.showPanel('inbox')}><InboxIcon/>{t('需要你', 'Needs you')}
      {!!counts.needsYou && <Tag tone="amber">{counts.needsYou}</Tag>}</button>
    <button onClick={() => api.showPanel('settings')}><Settings/>{t('设置', 'Settings')}<kbd>⌘ ,</kbd></button>
    <button onClick={() => api.showPanel('updates')}><RefreshCw/>{t('检查更新…', 'Check for updates…')}</button>
    <hr/>
    <button onClick={() => api.quit()}><Power/>{t('退出 ', 'Quit ')}{__PRODUCT_NAME__}<kbd>⌘ Q</kbd></button>
    <p>{t('任务会继续运行，托盘和本机通知将关闭。', 'Tasks will keep running. The tray and local notifications will close.')}</p>
  </div></div>
}

export function useProviders(active: boolean) {
  const [list, setList] = useState<List>()
  const [health, set] = useState<Partial<Record<Driver, ProviderInspection | null>>>({})
  const [error, fail] = useState(false)
  async function detect() {
    set({})
    fail(false)
    try {
      const next = await admin({ kind: 'list' }, 'list')
      setList(next)
      for (const { driver } of next.providers) {
        void admin({ kind: 'inspect', driver }, 'inspection').then(
          result => set(state => ({ ...state, [driver]: result })),
          () => set(state => ({ ...state, [driver]: null })))
      }
    } catch { fail(true) }
  }
  useEffect(() => { if (active) void detect() }, [active])
  function inspected(info: ProviderInspection) { set(state => ({ ...state, [info.driver]: info })) }
  return { list, setList, health, error, detect, inspected }
}

export function providerStatus(info?: ProviderInspection | null, proxy?: boolean, credential?: boolean) {
  if (info === undefined) return t('检测中…', 'Checking…')
  if (!info) return t('检测失败', 'Check failed')
  if (!info.installed) return t('未安装', 'Not installed')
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
  return <span className="provider-diagnostic">
    {info.reason}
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
    {error ? <p role="alert">{t('无法连接引擎，请在诊断中检查连接。', 'Engine unavailable. Check Diagnostics.')}</p> :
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

function General({ first, configure, online }: { first: boolean; configure(id: string): void; online?: boolean }) {
  const [editors, setEditors] = useState<Extract<FilePage['result'], { kind: 'editors.list' }>['editors']>([])
  async function detectEditors() {
    const result = await api.fileQuery({ kind: 'editors.list' })
    if (result.kind === 'editors.list') setEditors(result.editors)
  }
  useEffect(() => { if (!first) void detectEditors() }, [first])
  const [prefs, set] = useState<Preferences>()
  const [shortcut, change] = useState('')
  const [error, warn] = useState('')
  useEffect(() => { void api.preferences().then(next => { set(next); change(next.shortcut) }, () => warn(t('无法读取本机设置。', 'Could not read local settings.'))) }, [])
  if (!prefs) return <p>{error || t('正在读取设置…', 'Loading settings…')}</p>
  const { project, muted } = prefs
  const select = async () => {
    try {
      const chosen = await api.selectProject()
      if (chosen) set({ ...prefs, project: chosen })
    } catch { warn(t('无法选择项目，请检查引擎连接。', 'Could not select the project. Check the engine connection.')) }
  }
  async function save() {
    try {
      if (await api.saveShortcut(shortcut)) { warn(t('快捷键已保存', 'Shortcut saved')); return }
    } catch { /* Show the same actionable message for invalid shortcuts. */ }
    warn(t('组合键不可用或已被占用，请换一组。', 'Shortcut unavailable or in use. Try another.'))
  }
  const folder = <>
    <Project project={project} select={select}/>
    {error && <p role="status">{error}</p>}
  </>
  if (first) return <div className="welcome-page">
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
  return <>
    {online === false && <p role="status">{t('本机引擎未连接，无法读取手机状态。', 'Engine disconnected. Phone status unavailable.')}</p>}
    {folder}
    <div className="sh-group">
      <div className="sh-line">
        <strong>{t('默认编辑器', 'Default editor')}</strong>
        <select aria-label={t('默认编辑器', 'Default editor')} key={editors.length} defaultValue={localStorage.editor ?? ''}
          onChange={e => { localStorage.editor = e.target.value }}>
          <option value="">{t('未设置', 'Not set')}</option>
          {editors.map(editor => <option key={editor.id} value={editor.id}>{editor.name}</option>)}
        </select>
        <button onClick={detectEditors}>{t('重新检测', 'Refresh')}</button>
      </div>
      <label className="sh-line">{t('同工作区写入冲突时', 'Concurrent writes in the same workspace')}
        <select aria-label={t('冲突策略', 'Conflict policy')} value={prefs.workspaceConflictPolicy}
          onChange={e => void api.preferences(e.target.value as Preferences['workspaceConflictPolicy']).then(set)}>
          <option value="parallel">{t('并行（默认）', 'Parallel (default)')}</option>
          <option value="queue">{t('排队', 'Queue')}</option>
          <option value="worktree">{t('独立工作树', 'Separate worktree')}</option>
        </select>
      </label>
      <div className="sh-line">
        <div><strong>{t('工作树根目录', 'Worktree directory')}</strong>
          <p>{prefs.worktreeRoot ?? t('项目内 .clef/worktrees/', 'Project .clef/worktrees/')}</p>
          <small>{t('自定义目录请选择项目外的文件夹。仅对新工作树生效。', 'Choose an external folder. Existing worktrees stay in place.')}</small></div>
        <button onClick={() => void api.preferences(undefined, 'choose').then(set)}>{t('选择目录…', 'Choose folder…')}</button>
        {prefs.worktreeRoot && <button onClick={() => void api.preferences(undefined, 'default').then(set)}>{t('恢复默认', 'Reset')}</button>}
      </div>
      <div className="sh-line">
        <div><strong>{t('登录后启动', 'Open at login')}</strong><p>{t('登录 macOS 时自动打开应用。', 'Launch automatically when you sign in to macOS.')}</p></div>
        <input className="switch" aria-label={t('登录后启动', 'Open at login')} type="checkbox" checked={prefs.login}
          onChange={async e => set({ ...prefs, login: await api.setLogin(e.target.checked) })} />
      </div>
      <div className="sh-line">
        <div><strong>{t('全局快捷键', 'Global shortcut')}</strong><p>{t('点击后按下组合键，退格可清除。', 'Press a key combination. Backspace clears it.')}</p></div>
        <input aria-label={t('全局快捷键', 'Global shortcut')} readOnly placeholder={t('未设置', 'Not set')} value={shortcut} onKeyDown={event => {
          if (event.key === 'Tab') return
          event.preventDefault()
          if (event.key === 'Backspace') return change('')
          const modifiers = [event.metaKey && 'Command', event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift'].filter(Boolean)
          const key = event.code.replace(/^(Key|Digit)/, '')
          if (modifiers.length && /^([A-Z0-9]|Space|F\d+)$/.test(key)) change([...modifiers, key].join('+'))
        }} />
        <button onClick={save}>{t('保存', 'Save')}</button>
      </div>
      {[...new Set(project ? [project, ...muted] : muted)].map(name => <div className="sh-line" key={name}>
        <div><strong>{t('静音此项目', 'Mute project')}</strong><p>{name}{t(' · 待办仍保留在通知中', ' · Pending decisions stay in Notifications')}</p></div>
        <input className="switch" type="checkbox" aria-label={t('静音此项目', 'Mute project')} checked={muted.includes(name)} onChange={async event => {
          await api.mute(name, event.target.checked); set(await api.preferences())
        }} />
      </div>)}
    </div>
  </>
}

function Updates({ service, open }: { service?: ServiceStatus; open(route: Route): void }) {
  const [message, set] = useState('')
  const [busy, setBusy] = useState(false)
  const [checked, stamp] = useState('')
  const [current, mark] = useState(false)
  async function update(install: boolean) {
    setBusy(true)
    mark(false)
    try {
      if (install) { await api.installUpdate(); set(''); return }
      const result = await api.checkUpdate()
      stamp(new Date().toTimeString().slice(0, 5))
      mark(result.state === 'current')
      set(result.state === 'current' ? t('当前已是最新版本', 'You’re up to date') : result.state === 'available' ? t('发现新版本 ', 'New version available ') + result.latestVersion :
        result.state === 'unpublished' ? t('暂无已发布的版本', 'No release available') : t('检查失败，请检查网络后重试。', 'Check your connection and try again.'))
    } catch { set(t('操作失败，请检查引擎连接。', 'Operation failed. Check the engine connection.')) }
    finally { setBusy(false) }
  }
  const disabled = busy || service?.phase === 'trial' || service?.phase === 'waiting'
  return <div className="updates-page">
    <div className="pref-title"><h1>{t('更新', 'Updates')}</h1></div>
    <p className="pref-summary">{t('查看 Clef 桌面版和本机引擎的版本。', 'Check the versions of Clef and the local engine.')}</p>
    <section className="cf-card update-check">
      <Brand/><div className="pref-value">{__PRODUCT_NAME__} {__PRODUCT_VERSION__}</div>
      {message && <span role="status" className={'pref-row' + (current ? ' completed' : '')}>
        {current && <CircleCheck size={16}/>}{message}</span>}
      <Button disabled={disabled} tone="primary" onClick={() => update(false)}><RefreshCw size={14}/>{t('检查更新', 'Check for updates')}</Button>
      {checked && <small>{t('上次检查于今天 ', 'Last checked today at ')}{checked}</small>}
    </section>
    {service && service.phase !== 'ready' && <div className="sh-group" role="status">{{
      waiting: t('正在等待当前轮次结束，再更新至 ', 'Waiting for this turn to finish before updating to ') + service.pending,
      trial: t('正在试运行 ', 'Testing ') + service.pending + t('，暂时停止接收新任务。', '. New tasks are paused.'),
      updated: t('更新成功，工作区已重新打开。无法热替换的外部客户端需重新连接。', 'Update installed. The workspace reopened. Reconnect external clients if needed.'),
      rolledBack: t('试运行失败，已恢复旧版本和原有数据。', 'Trial failed. Previous version and data restored.'),
      rejected: t('未安装更新。请检查更新包、签名和磁盘空间。', 'Update failed. Check the package, signature and disk space.'),
    }[service.phase]}</div>}
    <div className="pref-head"><h2>{t('本机引擎', 'Local engine')}</h2>
      <button className="pref-bare" onClick={() => open({ panel: 'settings', settingsPage: 'diagnostics' })}>
        {t('查看诊断', 'Diagnostics')}<ArrowUpRight size={14}/></button></div>
    <div className="pref-list update-engine">
      <div className="pref-row"><Cpu size={17}/>Clef Engine{service && <Tag>{service.version}</Tag>}<span className="stretch"/>
        {service ? <span className="pref-status completed"><StatusDot state="completed"/>{t('已连接', 'Connected')}</span> :
          <span>{t('引擎未连接', 'Engine disconnected')}</span>}</div>
      {service && <>
        <div className="pref-row"><ListChecks size={17}/><span className="stretch">{t('可见任务', 'Visible tasks')}</span>{service.tasks}</div>
        <div className="pref-row"><Layers size={17}/><span className="stretch">{t('旧宿主', 'Previous host')}</span>
          <p>{service.oldHostDraining ? t('旧宿主收尾中', 'Previous host draining') : t('无收尾任务', 'No tasks draining')}</p></div>
      </>}
    </div>
    <section className="cf-card pref-action">
      <span className="pref-icon"><PackageOpen size={18}/></span>
      <div className="stretch"><strong>{t('安装本地更新包', 'Install a local update')}</strong>
        <p>{t('Clef 会校验签名，并在当前轮次结束后试运行新版本。', 'Clef checks the signature and tests the update after active turns finish.')}</p></div>
      <Button disabled={disabled} onClick={() => update(true)}>{t('选择更新包…', 'Choose package…')}</Button>
    </section>
    <div className="pref-hint"><Info size={14}/>{t('试运行成功后会重新打开工作区。若试运行失败，将恢复原版本和数据。',
      'The workspace reopens after a successful trial. If it fails, the previous version and data are restored.')}</div>
  </div>
}

export function ShellPage({ route, service, online, open, configure }: {
  route: Route; service?: ServiceStatus; online?: boolean; open(route: Route): void; configure(id: string): void
}) {
  if (route.panel === 'terminal') return <>
    <Suspense fallback={t('正在加载终端…', 'Loading terminal…')}><TerminalPanel /></Suspense>
  </>
  return <div className="clef-shell">
    {route.panel === 'updates' ? <Updates service={online ? service : undefined} open={open}/> :
      <General first={route.panel === 'welcome'} configure={configure} online={online}/>}
  </div>
}
