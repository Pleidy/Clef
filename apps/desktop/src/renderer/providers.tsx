import { confirmModal } from './confirm-dialog'
import { useEffect, useState } from 'react'
import type { AdminResult, InstallJob, ProviderInspection } from '@clef/contracts'
import { Button, Choice, History, Box, RefreshCw, SquareTerminal } from '@clef/desktop-ui'
import { ProviderDiagnostic, providerStatus, type useProviders } from './onboarding'
import type { Endpoint, ModelEdit, ModelSettings, Route } from '../ports'
import { admin, useTask } from './actions'
import { DefaultModel, names, Profiles, type List, type Save } from './models'
import { Services, Bindings } from './services'
import { SettingRow, Heading, Foot, useExpansion } from './setting-row'
import { canLeaveProfile } from './profile-guard'
import { Network, unset } from './network'
import NativeHistory from './native-history'
import './model-settings.css'
import { t } from './language'

const api = window.clef
type Provider = List['providers'][number]

function Install({ configure, provider, info, inspected, visible, job, update }: {
  configure?:()=>void; job?:InstallJob; update(job:InstallJob):void
  provider: Provider; info?: ProviderInspection | null; inspected(value: ProviderInspection): void; visible: boolean
}) {
  const { driver, methods } = provider
  const [plan, setPlan] = useState<Extract<AdminResult, { kind: 'plan' }>>()
  const [method, choose] = useState(methods[0])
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
  const preview=<button className="quiet" disabled={active||busy||!info} onClick={()=>run(async()=>{
    if(configure)return configure()
    setPlan(await admin({kind:'plan',driver,action,method:info?.source??method},'plan'))
  })}>{info?.installed?t('预览更新','Preview update'):t('预览安装','Preview install')}</button>
  const picker=info?.source??(methods.length===1?method:
    <Choice label={t('安装方式','Installation method')} disabled={active} value={method} choices={methods.map(id=>({id,label:id}))}
      change={v=>{choose(v as typeof method);setPlan(undefined)}}/>)
  return <div className={info?.installed?'install':'setting-card install'}>
    {info?.installed?<Foot note={<>{driver==='codex'?'Codex CLI':names[driver]} {info.version} · {picker}</>}>{preview}</Foot>:
      <><div className="pref-row"><b className="stretch">{names[driver]}</b>{preview}</div>
        <small>{t('安装方式','Install via')}　{picker}</small></>}
    {driver==='gemini'&&info?.runnable&&<small>{t('若无法恢复原会话，请更新 Gemini CLI。','Update Gemini CLI if resume is unavailable.')}</small>}
    {plan && <div className="setting-card plan"><code>{plan.command}</code>
      <p>{plan.location} {plan.latest}</p>
      <div className="pref-row"><Button tone="primary" disabled={busy} onClick={() => run(async () => {
        update(await admin({ kind: 'start', driver, action: plan.action, method: plan.method }, 'job'))
        setPlan(undefined)
      })}>{t('确认执行', 'Confirm')}</Button>
        <button onClick={() => setPlan(undefined)}>{t('取消', 'Cancel')}</button></div></div>}
    {job && <div className="setting-card plan pref-row"><span>{labels[job.state]} {job.exitCode}</span>
      {active && <button onClick={() => run(async () => update(await admin({ kind: 'cancel', jobId: job.jobId }, 'job')))}>{t('取消任务', 'Cancel job')}</button>}</div>}
    <output>{message}</output>
  </div>
}

type PageProps = {providers?:ReturnType<typeof useProviders>;visible:boolean;open(route:Route):void}

export default function ModelSettingsPage({providers,visible,open}:PageProps) {
  const [models,setModels]=useState<ModelSettings>()
  const {run,message}=useTask()
  useEffect(()=>{void run(async()=>setModels(await api.modelSettings()))},[])
  async function save(edit:ModelEdit) {
    setModels(await api.modelSettings(edit))
    window.dispatchEvent(new Event('clef:settings-closed'))
    if(providers&&edit.kind!=='model')providers.setList(await admin({kind:'list'},'list'))
  }
  if(!models)return <p>{message||t('正在连接…','Connecting…')}</p>
  return providers?<Providers providers={providers} visible={visible} open={open} models={models} save={save}/>:
    <Services data={models} save={save}/>
}

export function Providers({providers,visible,open,models,save}:Required<PageProps> & {models:ModelSettings;save:Save}) {
  const {list,health,detect,error,setList,inspected}=providers
  const [previewClaude,preview]=useState(false)
  const [jobs,setJobs]=useState<Record<string,InstallJob>>({})
  const {row,show}=useExpansion()
  const {run,busy,message}=useTask()
  if(error)return <p role="alert"><button onClick={detect}>{t('重新检测','Refresh')}</button>{t('无法连接引擎，请在维护中检查本机引擎。','Engine unavailable. Check the local engine in Maintenance.')}</p>
  if(!list)return <p>{t('正在连接…','Connecting…')}</p>
  const missing=list.providers.filter(p=>health[p.driver]?.installed===false)
  const absent=missing.find(p=>p.driver===row)
  const close=()=>show(undefined,true)
  const add=t('新增执行端','New provider')
  const install=(provider:Provider)=><Install
    configure={provider.driver==='claude'&&health.claude?.installed===false&&unset(provider.network,true)?()=>preview(true):undefined} key={provider.driver} provider={provider} visible={visible}
    job={jobs[provider.driver]} update={job=>setJobs(previous=>({...previous,[provider.driver]:job}))}
    inspected={inspected} info={health[provider.driver]}/>
  const providerRow=(item:Provider|Endpoint)=>{
    const endpoint='id' in item?item:undefined
    const provider='methods' in item?item:undefined
    const id=endpoint?.id??provider!.driver
    const route=provider??list.routes.find(r=>r.routeId===id)
    const info=provider&&health[provider.driver]
    const driver=endpoint?.runMode==='direct'?undefined:item.driver??endpoint?.defaultDriver
    const required=driver==='claude'
    const warning=required&&route&&unset(route.network,true)
    const groups=endpoint?.bindings?.map(b=>({...b,name:models.services.find(s=>s.id===b.serviceId)?.name??b.serviceId}))
    const props={routeId:id,profiles:models.profiles[id]??[],save,groups}
    const name=endpoint?.name??names[provider!.driver]
    const hint=endpoint?[driver?names[driver]:t('直接 API','Direct API'),groups?.map(g=>g.name).join('、')].join(' · '):info?.version??''
    const status=warning?t('未设置允许地区或 IP，暂不可用','Allow a region or IP first'):
      endpoint?t('已配置','Configured'):info?.authorized===false?t('未登录','Signed out'):providerStatus(info,false,provider?.hasCredential)
    const network=(identity?:React.ReactNode)=>route&&<Network key={JSON.stringify([route.network,required])} routeId={id} required={required}
      provider={provider} info={info} identity={identity} network={route.network} reload={setList} inspected={inspected}/>
    return <SettingRow key={id} id={id} title={name} icon={<SquareTerminal size={16}/>} hint={hint} actions={<>
      <DefaultModel {...props} runnable={!!info?.runnable}/>
      <small className={warning||info?.reason==='exit-blocked'||info?.reason==='exit-unavailable'?'clip provider-status warning':'clip provider-status'} title={status}>{status}</small>
      <input className="switch" type="checkbox" aria-label={t('启用 ','Enable ')+name} disabled={busy} checked={item.enabled!==false}
        onChange={e=>{
          const enabled=e.target.checked
          void run(async()=>{
            if(provider)setList(await admin({kind:'configure',driver:provider.driver,enabled},'list'))
            else await save({kind:'endpoint',id,enabled})
          })
        }}/>
    </>}>
      {!warning&&<ProviderDiagnostic info={info}/>}
      <Profiles {...props} providerName={endpoint?.name??id} tryProfile={query=>open({panel:'new',query})}/>
      {provider&&<>{network()}{install(provider)}</>}
      {endpoint&&<>
        <Bindings endpoint={endpoint} data={models} save={save} close={close} network={network}/>
        <Foot note={t('移除执行端会删除其配置，保留模型服务。','Removing this provider deletes its profiles but keeps model services.')}>
          <button className="quiet" onClick={async ()=>{
            if (!await canLeaveProfile()) return
            if (await confirmModal({
              title: t('移除此执行端及配置？', 'Remove this provider and its profiles?'),
              message: t('已接入的模型服务会保留。', 'Model services will be kept.'),
              confirmLabel: t('移除', 'Remove'), tone: 'danger',
            })) void run(async()=>{await save({kind:'endpoint',id});close()})
          }}>{t('移除执行端','Remove provider')}</button>
        </Foot>
      </>}
    </SettingRow>
  }
  return <>
    <Heading title={t('本机执行端','Local providers')}>
      <button aria-label={t('重新检测','Refresh')} onClick={detect}><RefreshCw size={15}/></button>
    </Heading>
    <div className="setting-box provider-list">
      {list.providers.filter(p=>!missing.includes(p)).map(providerRow)}
      {!!missing.length&&<SettingRow id={absent?.driver??"missing"} icon={<Box size={16}/>} hint={missing.length+t(' 个未安装',' not installed')}>
        <div className="setting-grid">{missing.map(install)}</div>
        {previewClaude&&missing.filter(p=>p.driver==='claude'&&unset(p.network,true)).map(p=><Network key={JSON.stringify(p.network)} provider={p}
          routeId="claude" required info={health.claude} network={p.network} reload={setList} inspected={inspected}/>)}
      </SettingRow>}
    </div>
    <Heading title={t('自定义执行端','Custom providers')} add={add} onAdd={()=>show('new-provider')}/>
    <div className="setting-box provider-list">
      {row==='new-provider'&&<SettingRow id={row} icon={<SquareTerminal size={16}/>} title={add}>
        <Bindings data={models} save={save} close={close}/>
      </SettingRow>}
      {models.endpoints.map(providerRow)}
      {!models.endpoints.length&&row!=='new-provider'&&<div className="setting-line"><small>
        {t('选一个本机执行端，搭配模型服务使用。','Pair a local provider with a model service.')}
      </small></div>}
    </div>
    <div className="setting-box">
      <SettingRow id="history" title={t('原生历史','Native history')} hint={t('查看和接管执行端自己的旧会话','View or take over past provider sessions')} icon={<History size={16}/>}>
        <NativeHistory upgrade={()=>show('gemini')} open={(runId,sessionId)=>open({panel:'session',runId,sessionId})}/>
      </SettingRow>
    </div>
    <output>{message}</output>
  </>
}
