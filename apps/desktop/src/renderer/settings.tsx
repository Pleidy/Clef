import { lazy, Suspense, useEffect, useState } from 'react'
import type { DesktopNotice, ProjectList, ServiceStatus } from '@clef/contracts'
import { extensions } from '../extensions/renderer'
import { ExtensionPage,phaseText } from './extension-page'
import { useExtensions } from './extension-state'
import { ShellPage, useProviders } from './onboarding'
import type { Counts, Route, SessionRow, SettingsPage } from '../ports'
import { useTask } from './actions'
import {
  ArrowUpRight, Folder, Wrench, ChevronDown, ChevronRight,
  Layers, Settings as Gear, Search, X, Sparkles, SquareTerminal,
} from '@clef/desktop-ui'
import type { Master } from './model'
import { Diagnostics, Notifications, Power, Storage } from './settings-data'
import { WelcomePanel } from './welcome'
import { t } from './language'
import './management.css'
import './settings.css'
import './preferences.css'
import { SettingsRows, SettingRow } from './setting-row'
import { canLeaveProfile } from './profile-guard'

const api = window.clef

const Providers = lazy(() => import('./providers'))
const Integrations = lazy(() => import('./integrations'))
const Triggers = lazy(() => import('./triggers'))

function Projects() {
  const [projects, set] = useState<ProjectList>([])
  const { run, busy, message } = useTask()
  useEffect(() => { void run(async () => set(await api.projects())) }, [])
  return <section>
    <div className="row"><h2>{t('项目目录', 'Projects')}</h2><span className="stretch"/>
      <button disabled={busy} onClick={() => run(async () => { if (await api.selectProject()) set(await api.projects()) })}>
        {t('添加项目', 'Add project')}</button></div>
    <p>{t('移出列表会保留项目文件。', 'Removing a project keeps its files.')}</p>
    {projects.map(p => <form key={p.projectId + p.name} className="entry" onChange={e=>{
      e.currentTarget.dataset.dirty=String(new FormData(e.currentTarget).get('name')!==p.name)
    }} onSubmit={event => {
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
  return <section>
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
}

function directory() {
  return [
    [t('设置','Settings'), [
      ['providers', SquareTerminal, t('执行端与模型','Providers & models')],
      ['projects', Folder, t('项目','Projects')],
      ['integrations', Layers, t('集成','Integrations')],
      ['general', Gear, t('通用','General')],
      ['maintenance', Wrench, t('维护','Maintenance')],
    ]],
    [t('扩展','Extensions'),extensions.map(({manifest,Icon})=>[manifest.id,Icon,t(...manifest.name)] as const)],
  ] as const
}

function currentPage(route: Route) {
  const id = route.panel === 'updates' ? 'updates' : route.settingsPage ?? 'providers'
  return destinations[id] ?? id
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

const destinations: Partial<Record<SettingsPage, SettingsPage>> = {
  models:'providers', history:'providers', notifications:'projects', triggers:'integrations',
  power:'general', appearance:'general', updates:'maintenance', storage:'maintenance', diagnostics:'maintenance',
}
function sections() {
  return [
    ['models', t('模型服务','Model services'), '接口 API 地址 密钥 模型目录'],
    ['history', t('原生历史','Native history'), '接管 导入 takeover'],
    ['notifications', t('通知','Notifications'), '提醒 静音 mute'],
    ['workspace', t('工作区','Workspace'), '目录 文件夹 冲突 工作树 worktree'],
    ['assistant', t('助手接入','Assistant setup'), 'MCP 技能 skills'],
    ['triggers', t('事件监听','Triggers'), '审批 监听 approval'],
    ['appearance', t('外观与语言','Appearance & language'), '主题 深色 theme'],
    ['startup', t('启动与快捷键','Startup & shortcuts'), '编辑器 editor'],
    ['power', t('电源与休眠','Power & sleep'), '睡眠 唤醒'],
    ['updates', t('更新','Updates'), '版本 安装包 version'],
    ['storage', t('存储','Storage'), '清理 缓存 副本 cache'],
    ['diagnostics', t('诊断','Diagnostics'), '日志 引擎 连接 logs engine'],
  ] as const
}
function ExtensionBadge({phase}:{phase:import('../ports').ExtensionStates[string]['phase']}) {
  if(phase==='running')return null
  return phase==='failed'||phase==='stopFailed'?<i className="extension-error" title={phaseText(phase)}/>:
    <small data-phase={phase}>{phaseText(phase)}</small>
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
  const states=useExtensions()
  const entry=extensions.find(e=>e.manifest.id===currentPage(route))
  const [query, search] = useState('')
  const filter = query.trim().toLowerCase()
  const page = currentPage(route)
  const providers=useProviders(route.panel!=='welcome'&&route.panel!=='terminal'&&(page==='providers'||!!filter))
  const first = route.panel === 'welcome'
  const legacy = route.panel === 'updates' ? 'updates' : route.settingsPage
  const target = route.settingsTarget ?? (legacy && destinations[legacy] ? legacy : undefined)
  const select = (settingsPage: SettingsPage, settingsTarget?:string) => open({panel:'settings', settingsPage, settingsTarget})
  const configure = (id: string) => select('providers',id)
  if (route.panel === 'terminal') {
    return <main className="settings terminal-page"><div className="settings-body" key={route.panel}>
      <div className="sh-term">
        <ShellPage route={route} online={online} service={service} open={open} configure={configure}/>
      </div>
    </div></main>
  }
  const groups = directory()
  const pages = groups.flatMap(([,items])=>[...items])
  const title = pages.find(([id])=>id===page)?.[2]
  const items = sections()
  const sectionPage = (id:string):SettingsPage => id==='workspace'?'projects':id==='assistant'?'integrations':
    id==='startup'?'general':destinations[id as SettingsPage]??'providers'
  const results = [
    ...pages.map(([id,,name])=>({id,name,words:extensions.find(e=>e.manifest.id===id)?.manifest.keywords??'',key:''})),
    ...items.map(([key,name,words])=>({id:sectionPage(key),name,words,key})),
    ...['Codex','Claude','Antigravity','OpenCode','pi','dsh','Gemini'].flatMap(name=>{
      const id = name==='Antigravity'?'agy':name.toLowerCase()
      if (!providers.list?.providers.some(p=>p.driver===id&&providers.health[p.driver]?.installed)) return []
      return [['network',t('网络','network'),'代理 出口 地区 IP proxy exit'],['auth',t('认证','sign-in'),'密钥 登录 OAuth key'],
        ['profiles',t('配置','profiles'),'快捷配置 默认模型 别名 权限 思考强度 行为约束 快速模式 effort model permissions instructions']]
        .map(([field,label,words])=>({id:'providers' as const,name:name+' '+label,words,key:id+'/'+field}))
    }),
    {id:'providers' as const,name:t('未安装','Not installed'),words:'安装 install',key:'missing'},
  ].filter(item=>[item.name,item.words,item.key].join(' ').toLowerCase().includes(filter))
  function result(index:number) {
    const item=results[index]
    if(item)select(item.id,item.key||undefined)
  }
  const content = <main className="settings prefs">
    {first ? <WelcomePanel/> : <aside className="prefs-sidebar">
      <label className="rail-search"><Search size={16}/><input aria-label={t('搜索设置','Search settings')} type="search"
        placeholder={t('搜索设置','Search settings')} value={query} onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && filter) result(0) }}/></label>
      <nav aria-label={t('设置目录', 'Settings')}>
        {!results.length && <small>{t('没有匹配的设置','No matching settings')}</small>}
        {filter ? results.map(({id,name,key},index)=><button key={id+key} aria-current={id===page && key===(target??'')} onClick={()=>result(index)}>
          <span>{name}</span>{key&&<small>{pages.find(([p])=>p===id)?.[2]}</small>}
        </button>) : groups.map(([name,items],i)=><div key={name} aria-label={name}>
          {i===1&&<h3>{name}</h3>}
          {items.map(([id,Icon,label])=><button key={id} aria-current={id===page} onClick={()=>select(id)}>
            <Icon size={16}/><span>{label}</span>{states[id]?.managed&&<ExtensionBadge phase={states[id].phase}/>}
          </button>)}
        </div>)}
      </nav>
      <button className="setup-again" onClick={() => { open({panel:'welcome'}) }}>
        <Sparkles size={16}/>{t('重新打开引导','Reopen setup')}<ArrowUpRight size={14}/>
      </button>
    </aside>}
    <div className="pref-scroll" key={first ? 'welcome' : page}>
      <div className="pref-page" data-page={page}>
        <Suspense fallback={<p>{t('正在载入…', 'Loading…')}</p>}>
          {first ? <ShellPage route={route} online={online} open={open} configure={configure}/> : <>
            {entry ? <ExtensionPage entry={entry} entries={extensions} states={states} open={open} visible={visible}/> :
              <SettingsRows route={route} target={target}>
                <div className="pref-title"><h1>{title}</h1></div>
                {page==='providers' ? <Providers providers={providers} visible={visible} open={open}/> :
                  <div className="setting-box">{items.map(([id,label])=>sectionPage(id)===page &&
                    <SettingRow key={id} id={id} title={label} icon={null}>
                      {id==='workspace'&&<div className="management"><Projects/><ShellPage route={{panel:'settings',settingsPage:'projects'}} online={online} open={open} configure={configure}/></div>}
                      {id==='notifications'&&<Notifications records={records} masters={masters} notices={notices} open={open}/>}
                      {id==='assistant'&&<Integrations/>}
                      {id==='triggers'&&<Triggers/>}
                      {id==='appearance'&&<div className="management"><Appearance languageChanged={languageChanged}/></div>}
                      {id==='startup'&&<div className="management"><ShellPage route={route} online={online} open={open} configure={configure}/></div>}
                      {id==='power'&&<Power running={counts.running} visible={visible} records={records} masters={masters} open={open}/>}
                      {id==='storage'&&<Storage/>}
                      {id==='updates'&&<ShellPage route={{ panel: 'updates' }} online={online} service={service} open={open} configure={configure}/>}
                      {id==='diagnostics'&&<Diagnostics online={online} counts={counts} service={service} records={records} masters={masters} open={open}/>}
                    </SettingRow>)}</div>}
              </SettingsRows>}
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
