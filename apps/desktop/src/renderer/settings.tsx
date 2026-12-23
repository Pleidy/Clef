import { lazy, Suspense, useEffect, useState } from 'react'
import type { DesktopNotice, ProjectList, ServiceStatus } from '@clef/contracts'
import { ShellPage } from './onboarding'
import type { Counts, Route, SessionRow, SettingsPage } from '../ports'
import { useTask } from './actions'
import {
  Activity, ArrowUpRight, BatteryCharging, Bell, Boxes, ChevronDown, ChevronRight, Download, HardDrive,
  History, Layers, LayoutGrid, Settings as Gear, Search, X, Monitor, Smartphone, Sparkles, SquareTerminal,
} from '@clef/desktop-ui'
import type { Master } from './model'
import { Diagnostics, Notifications, Power, Storage } from './settings-data'
import { WelcomePanel } from './welcome'
import { t } from './language'
import './management.css'
import './settings.css'
import './preferences.css'
import { canLeaveProfile } from './profile-guard'

const api = window.clef
const NativeHistory = lazy(() => import('./native-history'))
const Providers = lazy(() => import('./providers'))
const ReportPage=lazy(()=>import('./report-page'))
function Radio({size}:{size:number}){
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.48M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14M7.76 16.24a6 6 0 0 1 0-8.48"/>
  </svg>
}
const ModelDial = lazy(()=>import('./modeldial-page'))
const Usage = lazy(() => import('./usage'))
const Integrations = lazy(() => import('./integrations'))
const Remote = lazy(() => import('./remote-settings'))
const Triggers = lazy(() => import('./triggers'))
const Phone = lazy(() => import('./phone-settings'))

function Projects() {
  const [projects, set] = useState<ProjectList>([])
  const { run, busy, message } = useTask()
  useEffect(() => { void run(async () => set(await api.projects())) }, [])
  return <section>
    <div className="row"><h2>{t('项目目录', 'Projects')}</h2><span className="stretch"/>
      <button disabled={busy} onClick={() => run(async () => { if (await api.selectProject()) set(await api.projects()) })}>
        {t('添加项目', 'Add project')}</button></div>
    <p>{t('项目和模型配置自动同步到已配对的手机。移出列表会保留项目文件。', 'Projects and model profiles sync to paired phones. Removing a project keeps its files.')}</p>
    {projects.map(p => <form key={p.projectId + p.name} className="entry" onSubmit={event => {
      event.preventDefault()
      const name = String(new FormData(event.currentTarget).get('name')).trim()
      void run(async () => set(await api.projects({ kind: 'projectRename', projectId: p.projectId, name })))
    }}>
      <div className="row"><input className="stretch" aria-label={t('项目名', 'Project name')} required name="name" defaultValue={p.name}/>
        <button disabled={busy}>{t('重命名', 'Rename')}</button>
        <button disabled={busy} type="button" onClick={() => run(async () => set(await api.projects({ kind: 'projectRemove', projectId: p.projectId })))}>
          {t('移出列表', 'Remove from list')}</button>
      </div>
      <code>{p.projectId}</code>
    </form>)}
    <output>{message}</output>
  </section>
}

function Appearance({ languageChanged }: { languageChanged(): void }) {
  return <>
    <section>
      <h2>{t('外观与语言', 'Appearance & language')}</h2>
      <div className="fields">
        <label>{t('主题', 'Theme')}<select defaultValue={localStorage.theme ?? 'light dark'} onChange={e => {
          localStorage.theme = document.documentElement.style.colorScheme = e.target.value
        }}><option value="light dark">{t('跟随系统', 'System')}</option><option value="light">{t('浅色', 'Light')}</option><option value="dark">{t('深色', 'Dark')}</option></select></label>
        <label>{t('语言', 'Language')}<select value={document.documentElement.lang} onChange={e => {
          localStorage.language = document.documentElement.lang = e.target.value
          void api.setLanguage(e.target.value)
          languageChanged()
        }}><option value="zh-CN">简体中文</option><option value="en">English</option></select></label>
      </div>
    </section>
    <Projects/>
  </>
}

function directory() {
  return [
    [t('会话', 'Sessions'), [
      ['providers', SquareTerminal, t('执行端', 'Providers')], ['models', Boxes, t('模型服务', 'Model services')],
      ['modeldial', Activity, t('模型评测','Model insights')],
      ['report', Radio, t('实时上报','Live reporting')], ['history', History, t('原生历史', 'Native history')],
    ]],
    [t('设备与数据', 'Devices & data'), [
      ['phone', Smartphone, t('手机与中继', 'Phone & relay')], ['remote', Monitor, t('远程控制', 'Remote control')], ['power', BatteryCharging, t('电源与休眠', 'Power & sleep')],
      ['storage', HardDrive, t('存储', 'Storage')],
    ]],
    [t('应用', 'Application'), [
      ['triggers', Activity, t('事件监听', 'Triggers')],
      ['notifications', Bell, t('通知', 'Notifications')], ['updates', Download, t('更新', 'Updates')],
      ['diagnostics', Activity, t('诊断', 'Diagnostics')],
    ]],
    [t('其他设置', 'More settings'), [
      ['appearance', LayoutGrid, t('外观与项目', 'Appearance & projects')], ['general', Gear, t('通用', 'General')],
      ['usage', Activity, t('用量与额度', 'Usage & quotas')], ['integrations', Layers, t('集成', 'Integrations')],
    ]],
  ] as const
}

function currentPage(route: Route) {
  return route.panel === 'phone' || route.panel === 'updates' ? route.panel : route.settingsPage ?? 'providers'
}

export function SettingsLocation({ route, open }: { route: Route; open(route: Route): void }) {
  if (route.panel === 'welcome') return <><Sparkles size={16}/>Clef<ChevronRight size={13}/><b>{t('首次引导', 'Get started')}</b></>
  const page = currentPage(route)
  const groups = directory()
  return <><Gear size={16}/>{t('设置', 'Settings')}<ChevronRight size={13}/>
    <label className="settings-location">
      <b>{groups.flatMap(([, items]) => [...items]).find(([id]) => id === page)?.[2]}</b><ChevronDown size={13}/>
      <select aria-label={t('设置目录', 'Settings')} value={page}
        onChange={e => open({ panel: 'settings', settingsPage: e.target.value as SettingsPage })}>
        {groups.map(([name, items]) => <optgroup key={name} label={name}>
          {items.map(([id, , title]) => <option key={id} value={id}>{title}</option>)}
        </optgroup>)}
      </select>
    </label>
  </>
}

const keywords: Partial<Record<SettingsPage,string>> = {
  report:'Agent Speed Codex Radar 速蹬雷达 排行榜 昵称 实时上报 live reporting',
  modeldial:'ModelDial 能力榜单 模型对比 稳定监测 降智 编排推荐 benchmarks status',
  models:'接口 服务商 API 地址 密钥 模型目录 model services',
  providers:'快捷配置 思考强度 默认模型 别名 行为约束 权限 快速模式 instructions permissions effort 认证 网络 密钥 代理端 登录 安装 codex claude endpoint network key',
  appearance:'项目 文件夹 主题 深色 语言 theme language project',
  remote:'控制电脑 触控板 键盘 手机 Tailscale remote trackpad keyboard', phone:'扫码 配对 设备 pairing relay', power:'睡眠 唤醒 sleep', history:'接管 导入 native',
  diagnostics:'日志 引擎 连接 logs', storage:'清理 缓存 cache', notifications:'提醒 声音 sound',
}
function present(node: HTMLDialogElement | null) {
  if (!node) return
  node.showModal()
  return () => node.close()
}

export default function Settings({ close, counts, service, online, route, open, languageChanged, records, masters, notices, visible }: {
  close?(): void; counts: Counts; service?: ServiceStatus; online?: boolean; route: Route; open(route: Route): void; languageChanged(): void
  records: SessionRow[]; masters: Map<string, Master>; last?: SessionRow; previous?: Route; notices: DesktopNotice[]; visible: boolean
}) {
  const [query, search] = useState('')
  const filter = query.trim().toLowerCase()
  const [provider, choose] = useState(route.claudeNetwork ? 'claude' : 'codex')
  const page = currentPage(route)
  const first = route.panel === 'welcome'
  const select = (settingsPage: SettingsPage) => {
    if (page !== settingsPage && canLeaveProfile()) open({ panel: 'settings', settingsPage })
  }
  const configure = (id: string) => { choose(id); select('providers') }
  if (route.panel === 'terminal') {
    return <main className="settings terminal-page"><div className="settings-body" key={route.panel}>
      <div className="sh-term">
        <ShellPage route={route} online={online} service={service} open={open} configure={configure}/>
      </div>
    </div></main>
  }
  const groups = directory()
  const extra = (page === 'appearance' || page === 'general') && groups[3][1].find(([id]) => id === page)
  const results = groups.map(([name, items]) => ({name, items: items.filter(([id,,title]) =>
    !filter || [id, title, name, keywords[id]].join(' ').toLowerCase().includes(filter))})).filter(g => g.items.length)
  const content = <main className="settings prefs">
    {first ? <WelcomePanel/> : <aside className="prefs-sidebar">
      <label className="rail-search"><Search size={16}/><input aria-label={t('搜索设置','Search settings')} type="search"
        placeholder={t('搜索设置','Search settings')} value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && results.length) select(results[0].items[0][0]) }}/></label>
      <nav aria-label={t('设置目录', 'Settings')}>
        {!results.length && <small>{t('没有匹配的设置','No matching settings')}</small>}
        {results.map(group => <div key={group.name} aria-label={group.name}>
          {group.items.map(([id, Icon, title]) => <button key={id} aria-current={id === page} onClick={() => select(id)}>
            <Icon size={16}/>{title}</button>)}
        </div>)}
      </nav>
      <button className="setup-again" onClick={() => { if (canLeaveProfile()) open({panel:'welcome'}) }}>
        <Sparkles size={16}/>{t('重新打开引导','Reopen setup')}<ArrowUpRight size={14}/>
      </button>
    </aside>}
    <div className="pref-scroll" key={first ? 'welcome' : page}>
      <div className="pref-page" data-page={page}>
        <Suspense fallback={<p>{t('正在载入…', 'Loading…')}</p>}>
          {first ? <ShellPage route={route} online={online} open={open} configure={configure}/> : <>
            {extra && <div className="management">
              <h1>{extra[2]}</h1>
              {page === 'appearance' && <Appearance languageChanged={languageChanged}/>}
              {page === 'general' && <ShellPage route={route} online={online} open={open} configure={configure}/>}
            </div>}
            {page === 'report' && <ReportPage open={open}/>}
            {page === 'modeldial' && <ModelDial open={open}/>}
            {page === 'usage' && <Usage/>}
            {page === 'integrations' && <Integrations/>}
            {page === 'history' && <NativeHistory upgrade={() => configure('gemini')} open={(runId, sessionId) => open({ panel: 'session', runId, sessionId })}/>}
            {(page === 'providers' || page === 'models') &&
              <Providers claudeNetwork={route.claudeNetwork} routeId={provider} select={choose} profiles={page === 'models'} visible={visible}
                tryProfile={prompt => open({ panel:'new', query:prompt })}/>}
            {page === 'phone' && <Phone visible={visible} remote={()=>select('remote')}/>}
            {page === 'remote' && <Remote phone={()=>select('phone')}/>}
            {page === 'power' && <Power running={counts.running} visible={visible} records={records} masters={masters} open={open}/>}
            {page === 'storage' && <Storage/>}
            {page === 'triggers' && <Triggers/>}
            {page === 'notifications' && <Notifications records={records} masters={masters} notices={notices} open={open}/>}
            {page === 'updates' && <ShellPage route={{ panel: 'updates' }} online={online} service={service} open={open} configure={configure}/>}
            {page === 'diagnostics' && <Diagnostics online={online} counts={counts} service={service} records={records} masters={masters} open={open}/>}
          </>}
        </Suspense>
      </div>
    </div>
  </main>
  if (first || !close) return content
  const dismiss = () => { if (canLeaveProfile()) close() }
  return <dialog ref={present} className="prefs-dialog" aria-label={t('设置','Settings')}
    onCancel={e => { e.preventDefault(); dismiss() }}
    onClick={e => { if (e.target === e.currentTarget) {
      const rect = e.currentTarget.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dismiss()
    } }}>
    <header><b>{t('设置','Settings')}</b><button aria-label={t('关闭设置','Close settings')} onClick={dismiss}><X size={19}/></button></header>
    {content}
  </dialog>
}
