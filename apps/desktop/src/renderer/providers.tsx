import { canLeaveProfile } from './profile-guard'
import { type ReactNode, useEffect, useState } from 'react'
import type { AdminResult, InstallJob, ProviderInspection, ProviderNetwork, UsageReport } from '@clef/contracts'
import {
  ArrowLeft, Button, ChevronDown, ChevronRight, Download, Globe, KeyRound,
  Plus, RefreshCw, SlidersHorizontal, SquareTerminal, Table, Tag,
} from '@clef/desktop-ui'
import { ProviderState, useProviders } from './onboarding'
import type { ModelEdit, ModelSettings } from '../ports'
import { admin, useTask } from './actions'
import { names, Profiles, type List } from './models'
import { Services, Bindings } from './services'
import './model-settings.css'
import { t } from './language'

const api = window.clef
type Provider = List['providers'][number]

function Native({ provider, info, inspected, visible, children }: {
  provider: Provider; info?: ProviderInspection | null; inspected(value: ProviderInspection): void; visible: boolean; children: ReactNode
}) {
  const { driver, methods } = provider
  const [plan, setPlan] = useState<Extract<AdminResult, { kind: 'plan' }>>()
  const [method, choose] = useState(methods[0])
  const [job, update] = useState<InstallJob>()
  const { run, busy, message } = useTask()
  const active = job?.state === 'running' || job?.state === 'checking'
  useEffect(() => {
    if (!visible || !active) return
    const timer = setTimeout(() => void run(async () => {
      const value = await admin({ kind: 'job', jobId: job.jobId }, 'job')
      update(value)
      if (value.inspection) inspected(value.inspection)
    }), 800)
    return () => clearTimeout(timer)
  }, [job, visible])
  const action = info?.installed ? 'update' : 'install'
  const labels = { running: t('安装中', 'Installing'), checking: t('正在复检', 'Checking'),
    succeeded: t('已完成', 'Done'), failed: t('失败', 'Failed'), cancelled: t('已取消', 'Cancelled') }
  return <>
    <div className="pref-head">
      <SquareTerminal size={18}/><h2>{driver}</h2>{info?.version && <Tag>{info.version}</Tag>}<span className="stretch"/>
      {info?.source ? <small>{info.source}</small> :
        <select aria-label={t('安装方式', 'Installation method')} value={method} disabled={active} onChange={e => {
          choose(e.target.value as typeof method)
          setPlan(undefined)
        }}>{methods.map(m => <option key={m}>{m}</option>)}</select>}
      <Button disabled={active || busy || !info} onClick={() => run(async () => {
        setPlan(await admin({ kind: 'plan', driver, action, method: info?.source ?? method }, 'plan'))
      })}><Download size={14}/>{info?.installed ? t('预览更新', 'Preview update') : t('预览安装', 'Preview install')}</Button>
    </div>
    <div className="management">
    {plan && <div className="inset"><code>{plan.command}</code>
      <p>{plan.location} {plan.latest}</p>
      <div className="row"><button className="accent" disabled={busy} onClick={() => run(async () => {
        update(await admin({ kind: 'start', driver, action: plan.action, method: plan.method }, 'job'))
        setPlan(undefined)
      })}>{t('确认执行', 'Confirm')}</button>
        <button onClick={() => setPlan(undefined)}>{t('取消', 'Cancel')}</button></div></div>}
    {job && <div className="row"><span>{labels[job.state]} {job.exitCode}</span>
      {active && <button onClick={() => run(async () => update(await admin({ kind: 'cancel', jobId: job.jobId }, 'job')))}>{t('取消任务', 'Cancel job')}</button>}</div>}
    </div>
    <output>{message}</output>
    <section className="cf-card provider-options">
      {children}
    </section>
  </>
}

function Network({ routeId, provider, network, credential, reload, info, inspected }: {
  routeId: string; provider?: Provider; network: ProviderNetwork; credential: boolean; reload(list: List): void
  info?: ProviderInspection | null; inspected(value: ProviderInspection): void
}) {
  const [expanded, expand] = useState(!provider)
  const [mode, setMode] = useState(network.mode)
  const { message, busy, run } = useTask()
  const [check, setCheck] = useState(!!network.exitCheck?.enabled)
  return <fieldset disabled={busy}>
    <div className="pref-fields">
      {provider && <label><span className="pref-label">{t('认证方式', 'Authentication')}</span><span className="pref-select">
        <KeyRound size={16}/><select value={provider.authMode ?? ''} onChange={e => {
          const authMode = e.target.value as Provider['authMode']
          void run(async () => {
            reload(await admin({ kind: 'configure', driver: provider.driver, authMode }, 'list'))
            inspected(await admin({ kind: 'inspect', driver: provider.driver }, 'inspection'))
          })
        }}>
          <option disabled value="">{credential ? t('钥匙串', 'Keychain') : t('默认', 'Default')}</option>
          {!['pi', 'dsh'].includes(provider.driver) && <option value="oauth">OAuth</option>}
          <option value="native_env">{t('沿用本机环境', 'Native environment')}</option>
          {provider.driver === 'claude' && <option value="gateway">{t('本机网关', 'Local gateway')}</option>}
        </select><ChevronDown size={13}/>
      </span></label>}
      <label><span className="pref-label">{t('网络', 'Network')}</span><span className="pref-select">
        <Globe size={16}/><select value={mode} onChange={e => { setMode(e.target.value as ProviderNetwork['mode']); expand(true) }}>
          <option value="system">{t('跟随系统', 'System')}</option><option value="direct">{t('直连', 'Direct')}</option>
          <option value="proxy">HTTP {t('代理', 'proxy')}</option>
        </select><ChevronDown size={13}/>
      </span></label>
    </div>
    <div className="pref-row provider-links">
      <button className="pref-bare" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <SlidersHorizontal size={15}/>{provider?t('认证与网络设置', 'Authentication & network'):t('网络设置','Network settings')}{expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
      </button>
      <span className="stretch"/>

    </div>
    <div className="management network-options" hidden={!expanded}>
      {provider && <div className="row">
        {info?.environmentConfigured && <small>{t('环境已配置', 'Environment configured')}</small>}
        {info?.authorized != null && <small>{info.authorized ? t('已登录', 'Signed in') : t('未登录', 'Signed out')}</small>}
        {provider.driver !== 'pi' && <button disabled={!info?.installed} onClick={() => run(async () => {
          await admin({ kind: 'login', driver: provider.driver }, 'ok')
          return t('在终端完成登录后，请重新检测。', 'Finish signing in from Terminal, then refresh.')
        })}>{t('登录', 'Sign in')}</button>}
      </div>}
      {provider && <form autoComplete="off" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const key = String(new FormData(form).get('key'))
        form.reset()
        void run(async () => {
          await api.saveProviderKey(routeId, key)
          await admin({ kind: 'credential', routeId, enabled: true }, 'ok')
          reload(await admin({ kind: 'list' }, 'list'))
          return t('密钥已存入系统钥匙串并启用。', 'Saved to Keychain and enabled.')
        })
      }}>
        <div className="row">
          <input name="key" className="stretch" type="password" required autoComplete="new-password"
            placeholder={credential ? t('已有密钥，输入新值可替换', 'Enter a new key to replace the saved key') : t('API 密钥', 'API key')}/>
          <button>{t('保存密钥', 'Save key')}</button>
          {credential && <button type="button" onClick={() => run(async () => {
            await admin({ kind: 'credential', routeId, enabled: false }, 'ok')
            reload(await admin({ kind: 'list' }, 'list'))
            return t('已解除密钥引用。', 'Key reference removed.')
          })}>{t('解除引用', 'Unlink key')}</button>}
        </div>
      </form>}
      <form onSubmit={e => {
        e.preventDefault()
        const data = new FormData(e.currentTarget)
        const regions = (key: string) => String(data.get(key) || '').toUpperCase().split(/[,，\s]+/).filter(Boolean)
        void run(async () => {
          await admin({ kind: 'network', routeId, network: { mode,
            proxyUrl: mode === 'proxy' ? String(data.get('proxy')) : undefined,
            exitCheck: check ? { enabled: true, allowedRegions: regions('allow'), blockedRegions: regions('block') } : undefined } }, 'ok')
          reload(await admin({ kind: 'list' }, 'list'))
          return t('已保存网络设置。', 'Network saved.')
        })
      }}>
        <div className="row">
          {mode === 'proxy' && <input type="url" name="proxy" className="stretch" defaultValue={network.proxyUrl} placeholder="http://127.0.0.1:7890" required/>}
          <label className="check"><input type="checkbox" checked={check} onChange={e => setCheck(e.target.checked)}/>{t('出口检查', 'Exit check')}</label>
          <span className="stretch"/><button>{t('保存网络', 'Save network')}</button>
        </div>
        {check && <div className="fields">
          <label>{t('允许地区', 'Allow regions')}<input name="allow" placeholder="US, SG" defaultValue={network.exitCheck?.allowedRegions.join(', ')}/></label>
          <label>{t('排除地区', 'Block regions')}<input name="block" defaultValue={network.exitCheck?.blockedRegions.join(', ')}/></label>
        </div>}
      </form>
      {network.exitCheck?.enabled && <button onClick={() => run(async () => {
        const status = await admin({ kind: 'exit', routeId }, 'exit')
        return [status.region, status.allowed ? t('允许', 'Allowed') : t('已阻止', 'Blocked')].join(' · ')
      })}>{t('检测当前出口', 'Check current exit')}</button>}
    </div>
    <output>{message}</output>
  </fieldset>
}

export function Usage() {
  const [usage, set] = useState<UsageReport>()
  const [list, load] = useState<List>()
  const [route, select] = useState('')
  const { run, message, busy } = useTask()
  const refresh = () => run(async () => {
    if (!list) load(await admin({ kind: 'list' }, 'list'))
    set(await admin({ kind: 'usage', routeId: route || undefined }, 'usage'))
  })
  useEffect(() => { void refresh() }, [route])
  const metrics = [
    ['input', t('输入', 'Input')], ['output', t('输出', 'Output')], ['reasoning', t('推理', 'Reasoning')],
    ['cacheRead', t('缓存读取', 'Cache read')], ['cacheWrite', t('缓存写入', 'Cache write')],
    ['durationMs', t('用时 (ms)', 'Time (ms)')], ['estimatedUsd', t('估算费用 ($)', 'Estimate ($)')], ['billedUsd', t('账单 ($)', 'Billed ($)')]
  ] as const
  return <>
    <div className="row">
      <select aria-label={t('执行端', 'Provider')} value={route} onChange={e => select(e.target.value)}>
        <option value="">{t('全部执行端', 'All providers')}</option>
        {list?.providers.map(p => <option key={p.driver} value={p.driver}>{names[p.driver]}</option>)}
        {list?.routes.map(p => <option key={p.routeId}>{p.routeId}</option>)}
      </select>
      <button onClick={refresh} disabled={busy}>{t('刷新', 'Refresh')}</button>
    </div>
    <output>{message}</output>
    {usage && <>
      <section><h2>{usage.turns.length} {t('轮用量', 'turns')}</h2>
        <p>{t('仅合计已上报的轮次。覆盖不全时，完整总量未知。', 'Only reported values are summed. Partial coverage means the full total is unknown.')}</p>
        <div className="metrics">{metrics.map(([key, name]) => {
          const sum = usage.totals[key]
          return <div key={key}><small>{name}</small>
            <strong>{sum !== null ? sum.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 8 }) : t('未知', 'Unknown')}</strong>
            <small>{t('覆盖', 'Coverage')} {usage.coverage[key]} / {usage.turns.length} {t('轮', 'turns')}</small>
          </div>
        })}</div>
        <p>{t('报告时间', 'Report time')} · {new Date(usage.asOf).toLocaleString(document.documentElement.lang)}</p>
        {[...Map.groupBy(usage.turns, turn => turn.source)].map(([source, turns]) => {
          const last = turns.reduce((at, turn) => Math.max(at, turn.updatedAt ?? 0), 0)
          return <div className="entry row" key={source}>
            <strong>{source === 'unknown' ? t('未上报', 'Unreported') : source}</strong>
            <small>{turns.length} {t('轮', 'turns')}</small><span className="stretch"/>
            <small>{t('更新于', 'Updated')} {last ? new Date(last).toLocaleString(document.documentElement.lang) : '—'}</small>
          </div>
        })}
      </section>
      <section><h2>{t('额度与重置时间', 'Quotas and resets')}</h2>
        {!usage.quotas.length && <p>{t('暂无执行端上报的额度。', 'Providers have not reported quotas yet.')}</p>}
        {usage.quotas.map((q, i) => <div className="entry row" key={i}>
          <strong>{q.routeId} · {q.family} · {q.window}</strong>
          {q.usedPercent !== null && <span>{q.usedPercent}% {t('已用', 'used')}</span>}
          <span>{q.resetsAt ? new Date(q.resetsAt).toLocaleString() : '—'}</span>{q.stale && <small>{t('已过期', 'Stale')}</small>}
        </div>)}
      </section>
    </>}
  </>
}

function LocalModel({ info }: { info: ProviderInspection }) {
  const [model, set] = useState<string>()
  useEffect(() => {
    void admin({ kind: 'catalog', routeId: info.driver }, 'catalog').then(result => set(result.defaultModel), () => set(undefined))
  }, [info])
  return model ?? '—'
}

export default function Providers({ routeId, select, profiles: services, visible, tryProfile }: {
  routeId: string; select(id: string): void; profiles: boolean; visible: boolean; tryProfile(text:string):void
}) {
  const { list, health, detect, error, setList, inspected } = useProviders(!services)
  const [models, setModels] = useState<ModelSettings>()
  const [page,view] = useState<'list'|'basic'|'profiles'|'new'|'default'>('list')
  const {run,busy,message} = useTask()
  useEffect(()=>{void run(async()=>setModels(await api.modelSettings()))},[])
  function go(next:typeof page,id=routeId,commit=false){
    if (!commit && !canLeaveProfile()) return
    select(id); view(next)
    document.querySelector('.pref-scroll')?.scrollTo(0,0)
  }
  async function save(value: ModelEdit) {
    setModels(await api.modelSettings(value))
    window.dispatchEvent(new Event('clef:settings-closed'))
    if(value.kind!=='model') setList(await admin({kind:'list'},'list'))
  }
  if(!models) return <p>{message||t('正在连接…','Connecting…')}</p>
  if(services) return <Services data={models} save={save}/>
  const endpoint = models.endpoints.find(p=>p.id===routeId)
  const provider = list?.providers.find(p=>p.driver===routeId)
  const route = provider ?? list?.routes.find(p=>p.routeId===routeId)
  const info = provider && health[provider.driver]
  const driver = endpoint ? endpoint.driver??endpoint.defaultDriver : routeId
  const quick = page==='profiles'||page==='default'
  const groups = endpoint?.bindings?.map(b=>({...b,name:models.services.find(s=>s.id===b.serviceId)?.name??b.serviceId}))
  function shortcut(id:string){
    const count=models?.profiles[id]?.filter(p=>p.id!=='default').length??0
    return <button className="quick-link" onClick={e=>{e.stopPropagation();go('profiles',id)}}>{t('快捷配置','Profiles')} <Tag>{count+1}</Tag><ChevronRight size={13}/></button>
  }
  if(page!=='list')return <div className="providers-page">
    <div className="pref-title">
      <Button tone="plain" aria-label={t('返回执行端','Back to providers')} onClick={()=>go('list')}><ArrowLeft size={17}/></Button>
      <h1>{page==='new'?t('新增执行端','New provider'):endpoint?.name??(provider?names[provider.driver]:routeId)}</h1>
      {page!=='new'&&driver&&<Tag>{driver==='codex'?'Codex CLI':driver}</Tag>}<span className="stretch"/>
    </div>
    {page!=='new'&&<div className="runner-tabs">
      <button aria-pressed={!quick} onClick={()=>go('basic')}>{endpoint?t('服务绑定','Service bindings'):t('基本设置','General')}</button>
      <button aria-pressed={quick} onClick={()=>go('profiles')}>{t('快捷配置','Profiles')}</button>
    </div>}
    {quick?<Profiles key={routeId+page} routeId={routeId} providerName={endpoint?.name || routeId} groups={groups} profiles={models.profiles[routeId]??[]} save={save} tryProfile={tryProfile} openDefault={page==='default'}/>:
      page==='new'?<Bindings data={models} save={save} close={()=>go('list',routeId,true)} profiles={()=>{}}/>:
      <>{provider&&<Native provider={provider} info={info} visible={visible} inspected={inspected}>
        <Button tone="plain" onClick={()=>go('default')}>{t('编辑默认配置','Edit default')}</Button>
      </Native>}
      {endpoint&&<Bindings endpoint={endpoint} data={models} save={save} close={()=>go('list',routeId,true)} profiles={()=>go('default')}/>}
      {route&&<Network key={routeId} routeId={routeId} provider={provider} network={route.network} credential={route.hasCredential}
        reload={setList} info={info} inspected={inspected}/>}
      {endpoint&&<Button tone="plain" onClick={()=>{
        if(canLeaveProfile()&&confirm(t('移除此执行端及快捷配置？已接入的模型服务会保留。','Remove this provider and profiles? Model services will be kept.')))
          void run(async()=>{await save({kind:'endpoint',id:routeId});go('list','codex',true)})
      }}>{t('移除执行端','Remove provider')}</Button>}</>}
    <output>{message}</output>
  </div>
  return <div className="providers-page">
    <div className="pref-title"><h1>{t('执行端','Providers')}</h1>
      <Button tone="primary" onClick={()=>go('new')}><Plus size={15}/>{t('新增执行端','New provider')}</Button></div>
    <div className="pref-head"><h2>{t('本机执行端','Local providers')}</h2><span className="stretch"/>
      <Button onClick={detect}><RefreshCw size={14}/>{t('重新检测','Refresh')}</Button></div>
    {error&&<p role="alert">{t('无法连接引擎，请在诊断中检查连接。','Engine unavailable. Check Diagnostics.')}</p>}
    <Table><thead><tr><th>{t('执行端 / 版本','Provider / version')}</th><th>{t('默认模型','Default model')}</th><th>{t('状态','Status')}</th><th>{t('子会话','Child sessions')}</th><th>{t('启用','On')}</th><th/></tr></thead>
      <tbody>{list?.providers.map(({driver,enabled,hasCredential})=>{
        const item=health[driver]
        const model=models.profiles[driver]?.find(p=>p.id==='default')?.model
        return <tr key={driver} onClick={()=>go('basic',driver)}>
          <td><button className="pref-row"><SquareTerminal size={16}/><b>{names[driver]}</b><small>{item?.version}</small></button></td>
          <td className="clip" title={model}>{model??(item?.installed?<LocalModel info={item}/>:'—')}</td>
          <td><ProviderState info={item} credential={hasCredential}/></td><td>{shortcut(driver)}</td>
          <td>{item&&!item.installed?'—':<input type="checkbox" className="switch" aria-label={t('启用 ','Enable ')+driver} disabled={busy} checked={enabled}
            onClick={e=>e.stopPropagation()} onChange={e=>{const enabled=e.target.checked;void run(async()=>setList(await admin({kind:'configure',driver,enabled},'list')))}}/>}</td>
          <td><ChevronRight size={14}/></td></tr>
      })}</tbody></Table>
    <div className="pref-head"><h2>{t('自定义执行端','Custom providers')}</h2></div>
    {!models.endpoints.length&&<p className="svc-help">{t('新增执行端，选择执行工具并绑定模型服务。','Create a provider and select its model services.')}</p>}
    {models.endpoints.map(p=><div className="svc-custom" key={p.id}>
      <button onClick={()=>go('basic',p.id)}><SquareTerminal size={18}/><span><b>{p.name}</b><small>{p.driver??p.defaultDriver??p.runMode}</small></span></button>
      <button onClick={()=>go('basic',p.id)}><span className="clip">{p.defaultModel||'—'}<small>{p.bindings?.map(b=>models.services.find(s=>s.id===b.serviceId)?.name).join('、')??p.protocol}</small></span></button>
      {shortcut(p.id)}
      <input type="checkbox" className="switch" checked={p.enabled!==false} aria-label={t('启用 ','Enable ')+p.name} disabled={busy}
        onChange={e=>{const enabled=e.target.checked;void run(()=>save({kind:'endpoint',id:p.id,enabled}))}}/>
      <button onClick={()=>go('basic',p.id)} aria-label={t('编辑 ','Edit ')+p.name}><ChevronRight size={15}/></button>
    </div>)}
    <output>{message}</output>
  </div>
}
