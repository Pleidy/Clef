import { lazy, Suspense, useEffect, useState } from 'react'
import type { ProjectList, ServiceStatus } from '@clef/contracts'
import { extensions } from '../extensions/renderer'
import { ExtensionPage,phaseText } from './extension-page'
import { useExtensions } from './extension-state'
import { ShellPage, useProviders } from './onboarding'
import type { Route, SessionRow, SettingsPage } from '../ports'
import {
  ArrowUpRight, Boxes, Folder, Wrench, ChevronDown, ChevronRight,
  Layers, Settings as Gear, Search, X, Sparkles, SquareTerminal,
} from '@clef/desktop-ui'
import type { Master } from './model'
import { General, Projects } from './preferences'
import Maintenance, { interruptedSessions } from './settings-data'
import { WelcomePanel } from './welcome'
import { t } from './language'
import './settings.css'
import './preferences.css'
import { SettingsRows } from './setting-row'
import { canLeaveProfile } from './profile-guard'

const ModelSettingsPage = lazy(() => import('./providers'))
const Integrations = lazy(() => import('./integrations'))
function directory() {
  return [
    [t('设置','Settings'), [
      ['providers', SquareTerminal, t('执行端','Providers')],
      ['models', Boxes, t('模型服务','Model services')],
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
  history:'providers', triggers:'integrations',
  power:'general', appearance:'general', updates:'maintenance', storage:'maintenance', diagnostics:'maintenance',
}
function sections() {
  return [
    ['providers','history',t('原生历史','Native history'),'接管 导入 takeover'],
    ['projects','folders',t('项目通知','Project notifications'),'项目目录 默认项目 目录 添加项目 重命名 静音 mute folder rename default MCP'],
    ['projects','conflict',t('写入冲突','Write conflicts'),'工作区 并行 排队 workspace queue parallel'],
    ['projects','worktree',t('工作树根目录','Worktree directory'),'工作区 文件夹 workspace folder'],
    ['integrations','updates',t('客户端集成更新','Client integration updates'),'派发技能 MCP 配置 一键更新 检查更新 撤销 update skills'],
    ['integrations','assistant',t('Gemini 桌面端','Gemini desktop'),'外部主控助手 MCP 复制启动命令 接入 setup'],
    ['integrations','triggers',t('事件监听','Triggers'),'本机文件投递监听 审批 允许的执行端 工作目录 通知 安全边界 approval inbox policy'],
    ['integrations','uninstalled',t('未安装的执行端','Missing providers'),'接入 MCP install'],
    ['general','appearance',t('主题','Theme'),'外观 深色 浅色 appearance dark light'],
    ['general','language',t('语言','Language'),'英文 中文 English'],
    ['general','startup',t('登录后启动','Open at login'),'启动项'],
    ['general','shortcut',t('全局快捷键','Global shortcut'),'按键 hotkey'],
    ['general','editor',t('默认编辑器','Default editor'),'VS Code'],
    ['general','power',t('保持唤醒','Keep awake'),'电源 供电 睡眠 休眠 sleep battery'],
    ['general','sleep',t('休眠执行端','Sleep idle providers'),'空闲 手机 连接 睡眠 phone idle'],
    ['maintenance','updates',t('检查更新','Check for updates'),'Clef 版本 version'],
    ['maintenance','package',t('安装本地更新包','Install local update'),'选择更新包 package'],
    ['maintenance','externalDiscovery',t('发现外部会话','Discover external chats'),'Codex Claude Antigravity 外部会话 历史 discovery'],
    ['maintenance','storage',t('存储','Storage'),'清理 缓存 回收 统计 cache reclaim'],
    ['maintenance','copies',t('主会话副本','Conversation copies'),'保存外部 master'],
    ['maintenance','diagnostics',t('本机引擎','Local engine'),'诊断 导出 核对 日志 连接 logs export diagnostics'],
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

export default function Settings({ close, service, online, route, open, languageChanged, records, masters, visible }: {
  close?(): void; service?: ServiceStatus; online?: boolean; route: Route; open(route: Route): void; languageChanged(): void
  records: SessionRow[]; masters: Map<string, Master>; visible: boolean
}) {
  const states=useExtensions()
  const entry=extensions.find(e=>e.manifest.id===currentPage(route))
  const [query, search] = useState('')
  const filter = query.trim().toLowerCase()
  const page = currentPage(route)
  const [folders,list]=useState<ProjectList>([])
  useEffect(()=>{
    if(filter)void window.clef.projects().then(list)
  },[!!filter])
  const providers=useProviders(route.panel!=='welcome'&&route.panel!=='terminal'&&page!=='models'&&(page==='providers'||page==='integrations'||!!filter))
  const first = route.panel === 'welcome'
  const legacy = route.panel === 'updates' ? 'updates' : route.settingsPage
  const target = route.settingsTarget ?? (legacy && destinations[legacy] ? legacy : undefined)
  const select = (settingsPage: SettingsPage, settingsTarget?:string) => open({panel:'settings', settingsPage, settingsTarget})
  const configure = (id: string) => select('providers',id)
  if (route.panel === 'terminal') {
    return <main className="settings terminal-page"><div className="settings-body" key={route.panel}>
      <div className="sh-term">
        <ShellPage route={route} configure={configure}/>
      </div>
    </div></main>
  }
  const groups = directory()
  const pages = groups.flatMap(([,items])=>[...items])
  const title = pages.find(([id])=>id===page)?.[2]
  const inspections=Object.values(providers.health)
  const missing=inspections.some(info=>info?.installed===false)
  const interrupted = online && service ? interruptedSessions(records,service.attention) : []
  const results = [
    ...pages.map(([id,,name])=>({id,name,words:id==='models'?'接口 API 地址 密钥 模型目录 API URL API key base URL catalog':
      id==='providers'?'本机执行端 自定义执行端 新增执行端 local custom new provider':extensions.find(e=>e.manifest.id===id)?.manifest.keywords??'',key:''})),
    ...folders.map(({projectId,name})=>({id:'projects' as const,key:'project-'+encodeURIComponent(projectId),name,words:projectId})),
    ...interrupted.map(({row,field})=>({id:'maintenance' as const,key:'interrupted/'+field,
      name:row.title,words:'中断 核对 会话 review interrupted session'})),
    ...sections().filter(([,key])=>key!=='uninstalled'||missing).map(([id,key,name,words])=>({id,name,words,key})),
    ...['Codex','Claude','Antigravity','OpenCode','pi','dsh','Gemini'].flatMap(name=>{
      const id = name==='Antigravity'?'agy':name.toLowerCase()
      if (!inspections.some(info=>info?.driver===id&&info.installed)) return []
      return [['network',t('网络','network'),'代理 出口 地区 IP proxy exit'],['auth',t('认证','sign-in'),'密钥 登录 OAuth key'],
        ['profiles',t('配置','profiles'),'快捷配置 默认模型 别名 权限 思考强度 行为约束 快速模式 effort model permissions instructions']]
        .map(([field,label,words])=>({id:'providers' as SettingsPage,name:name+' '+label,words,key:id+'/'+field}))
        .concat({id:'integrations',key:'connect-'+id,name:name+' '+t('接入','integration'),words:'MCP 技能 状态栏 接入 Clef skills'})
    }),
    ...missing?[{id:'providers' as const,name:t('未安装','Not installed'),words:'安装 install',key:'missing'}]:[],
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
          {first ? <ShellPage route={route} configure={configure}/> : <>
            {entry ? <ExtensionPage entry={entry} entries={extensions} states={states} open={open} visible={visible}/> :
              <SettingsRows route={route} target={target}>
                {page!=='projects'&&page!=='models'&&<div className="pref-title"><h1>{title}</h1></div>}
                {(page==='providers'||page==='models')&&<ModelSettingsPage providers={page==='providers'?providers:undefined} visible={visible} open={open}/>}
                {page==='projects'&&<Projects/>}
                {page==='integrations'&&<Integrations health={providers.health}/>}
                {page==='general'&&<General visible={visible} languageChanged={languageChanged}/>}
                {page==='maintenance'&&<Maintenance online={online} service={service} interrupted={interrupted} masters={masters} open={open}/>}
              </SettingsRows>}
          </>}
        </Suspense>
      </div>
    </div>
  </main>
  if (first || !close) return content
  const dismiss = async () => { if (await canLeaveProfile()) close() }
  return <dialog ref={present} className="prefs-dialog" aria-label={t('设置','Settings')}
    onCancel={e => {
      if (e.target !== e.currentTarget) return
      e.preventDefault()
      void dismiss()
    }}
    onClick={e => { if (e.target === e.currentTarget) {
      const rect = e.currentTarget.getBoundingClientRect()
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dismiss()
    } }}>
    <header><b>{t('设置','Settings')}</b><button aria-label={t('关闭设置','Close settings')} onClick={dismiss}><X size={19}/></button></header>
    {content}
  </dialog>
}
