import { useState, type ReactNode } from 'react'
import { ProviderNetwork, type ProviderInspection } from '@clef/contracts'
import { Button, Choice, ChevronDown, Input, TriangleAlert } from '@clef/desktop-ui'
import { admin, useTask } from './actions'
import { Cell, Heading } from './setting-row'
import { t } from './language'
import type { List } from './models'
import { canLeaveProfile } from './profile-guard'

type Provider = List['providers'][number]
const split = (value:string) => value.split(/[,，\s]+/).filter(Boolean)
export function unset(network:ProviderNetwork,required:boolean) {
  const guard=network.exitCheck
  return !guard?.enabled || !guard.allowedRegions.length && !guard.allowedIps?.length && (required || !guard.blockedRegions.length)
}

export function Network({routeId,network,required,provider,info,reload,inspected,identity}:{
  routeId:string; network:ProviderNetwork; required:boolean; provider?:Provider; info?:ProviderInspection|null
  reload(value:List):void; inspected(value:ProviderInspection):void; identity?:ReactNode
}) {
  const guard=network.exitCheck
  const [mode,setMode]=useState(network.mode)
  const [proxy,address]=useState(network.proxyUrl??'')
  const [editing,edit]=useState(false)
  const [check,enable]=useState(required||!!guard?.enabled)
  const [expanded,expand]=useState(false)
  const [allow,regions]=useState(guard?.allowedRegions.join(', ')??'')
  const [ips,addresses]=useState(guard?.allowedIps?.join(', ')??'')
  const [block,exclude]=useState(guard?.blockedRegions.join(', ')??'')
  const [keyMode,enter]=useState(false)
  const [secret,key]=useState('')
  const {busy,message,run}=useTask()
  const allowedRegions=split(allow.toUpperCase()), allowedIps=split(ips)
  const missing=required&&!allowedRegions.length&&!allowedIps.length
  const unconfigured=unset(network,required)
  const details=check&&(expanded||unconfigured)
  const http=mode==='proxy'&&(editing||network.mode!=='proxy')
  const count=guard?.allowedIps?.length
  const summary=!guard?.allowedRegions.length&&!count?t('排除 ','Block ')+guard?.blockedRegions.join(t('、',', ')):t('允许 ','Allow ')+[guard?.allowedRegions.join(t('、',', ')),count?count+t(' 个 IP',count===1?' IP':' IPs'):null].filter(Boolean).join(' · ')
  const changed=mode!==network.mode||mode==='proxy'&&proxy!==network.proxyUrl||check!==(required||!!guard?.enabled)||
    check&&(allow!==(guard?.allowedRegions.join(', ')??'')||ips!==(guard?.allowedIps?.join(', ')??'')||block!==(guard?.blockedRegions.join(', ')??''))
  function reset() {
    setMode(network.mode);address(network.proxyUrl??'');edit(false);expand(false);enable(required||!!guard?.enabled)
    regions(guard?.allowedRegions.join(', ')??'');addresses(guard?.allowedIps?.join(', ')??'');exclude(guard?.blockedRegions.join(', ')??'')
  }
  const auth=provider?.driver==='claude'||['pi','dsh'].includes(routeId)?'native_env':'oauth'
  const method=keyMode||provider?.hasCredential&&!provider.authMode?'key':provider?.authMode??auth
  const native=t('沿用本机环境','Native environment')
  const login=info?.authorized===false||!info?.authorized&&!info?.environmentConfigured&&routeId!=='claude'
  async function credential(enabled:boolean) {
    if(enabled&&secret)await window.clef.saveProviderKey(routeId,secret)
    await admin({kind:'credential',routeId,enabled},'ok')
    reload(await admin({kind:'list'},'list'))
    key('');enter(false)
  }
  const probe=<button type="button" className="pref-link" disabled={!guard?.enabled||required&&unconfigured} onClick={()=>run(async()=>{
    const result=await admin({kind:'exit',routeId},'exit')
    return [result.ip,result.region,result.allowed?t('允许','Allowed'):t('已阻止','Blocked')].filter(Boolean).join(' · ')
  })}>{t('检测当前出口','Check current exit')}</button>
  const buttons=<>
    {(!required||!unconfigured||changed&&!missing)&&<Button onClick={reset}>{t('取消','Cancel')}</Button>}
    <Button type="submit" tone="primary" disabled={missing}>{t('保存网络','Save network')}</Button>
  </>
  return <>
    <Heading title={provider?t('登录与网络','Sign-in & network'):t('名称与网络','Name & network')}/>
    <fieldset className="setting-card network-options" disabled={busy}>
      <div className="setting-cells">
        {provider?<Cell field="auth" label={routeId==='claude'?t('登录状态','Sign-in status'):t('认证方式','Authentication')}>
          {routeId==='claude'?native:<Choice label={t('认证方式','Authentication')} value={method} choices={[
            ...['pi','dsh'].includes(routeId)?[]:[{id:'oauth',label:'OAuth'}],
            {id:'native_env',label:native},{id:'key',label:t('API 密钥','API key')},
          ]} change={async value=>{
            if(value==='key'){
              if(provider.hasCredential&&provider.authMode)void run(()=>credential(true))
              else if(!provider.hasCredential)enter(true)
              return
            }
            if(secret&&!await canLeaveProfile())return
            key('');enter(false)
            void run(async()=>{
              reload(await admin({kind:'configure',driver:provider.driver,authMode:value as Provider['authMode']},'list'))
              inspected(await admin({kind:'inspect',driver:provider.driver},'inspection'))
            })
          }}/>}
          {method==='key'?provider.hasCredential&&!keyMode&&<>
            <button className="quiet" onClick={()=>enter(true)}>{t('更换','Replace')}</button>
            <button className="quiet" onClick={()=>run(()=>credential(false))}>{t('解除','Unlink')}</button>
          </>:provider.driver!=='pi'&&info?.installed&&<button disabled={required&&unconfigured} className={login?'pref-link':'quiet'} onClick={()=>run(async()=>{
            await admin({kind:'login',driver:provider.driver},'ok')
            return provider.driver==='gemini'?t('在终端使用 /auth 选择登录方式，完成后重新检测。','Use /auth in Terminal to sign in, then refresh.'):
              t('在终端完成登录后，请重新检测。','Finish signing in from Terminal, then refresh.')
          })}>{login?t('登录','Sign in'):t('重新登录','Sign in again')}</button>}
        </Cell>:identity}
        <Cell label={t('网络','Network')} field="network">
          <Choice label={t('网络','Network')} value={mode} change={v=>{setMode(v as ProviderNetwork['mode']);edit(v==='proxy')}}
            choices={[{id:'system',label:t('跟随系统','System')},{id:'direct',label:t('直连','Direct')},{id:'proxy',label:t('HTTP 代理','HTTP proxy')}]}/>
          {mode==='proxy'&&!http&&<button className="quiet" onClick={()=>edit(true)}>{t('修改地址','Edit URL')}</button>}
        </Cell>
        <Cell label={required?t('出口检查 · 必须开启','Exit check · Required'):t('出口检查','Exit check')} field="exit">
          {!check?t('已关闭','Off'):unconfigured?<span className="warning">{t('未设置','Not set')}</span>:
            <button className="cf-choice" title={summary} aria-expanded={details} onClick={()=>expand(!expanded)}>
              <span>{summary}</span><ChevronDown size={13}/></button>}
          {!required&&<input type="checkbox" className="switch" aria-label={t('出口检查','Exit check')} checked={check}
            onChange={e=>{enable(e.target.checked);expand(e.target.checked)}}/>}
        </Cell>
      </div>
      {keyMode&&<form autoComplete="off" className="pref-row" data-dirty={!!secret} onSubmit={e=>{e.preventDefault();void run(()=>credential(true))}}>
        {t('API 密钥','API key')}<Input type="password" required name="key" autoComplete="new-password" value={secret} onChange={e=>key(e.target.value)}/>
        <Button onClick={()=>{key('');enter(false)}}>{t('取消','Cancel')}</Button>
        <Button type="submit" tone="primary">{t('保存密钥','Save key')}</Button>
      </form>}
      {(details||http||changed)&&<form data-dirty={changed}
        onSubmit={e=>{
          e.preventDefault()
          void run(async()=>{
            if(check&&!ProviderNetwork.shape.exitCheck.unwrap().shape.allowedIps.safeParse(allowedIps).success)
              return t('IP 格式不正确，请填写 IPv4 或 IPv6 地址。','Invalid IP format. Enter an IPv4 or IPv6 address.')
            await admin({kind:'network',routeId,network:{mode,proxyUrl:mode==='proxy'?proxy:undefined,
              exitCheck:check?{enabled:true,allowedRegions,allowedIps,blockedRegions:split(block.toUpperCase())}:undefined}},'ok')
            reload(await admin({kind:'list'},'list'))
            edit(false);expand(false)
            if(provider&&required)inspected(await admin({kind:'inspect',driver:provider.driver},'inspection'))
          })
        }}>
        {http&&<div className="pref-row">{t('代理地址','Proxy URL')}<Input name="proxy" type="url" required placeholder="http://127.0.0.1:7890" value={proxy} onChange={e=>address(e.target.value)}/>{!details&&buttons}</div>}
        {details&&<>
          {missing&&<div className="pref-row warning"><TriangleAlert size={14}/>{t('至少填写一个允许地区或 IP 才能保存。','Enter at least one allowed region or IP to save.')}{probe}</div>}
          <div className="exit-fields">
            <div>{t('允许地区','Allowed regions')}<Input aria-label={t('允许地区','Allowed regions')} name="allow" value={allow} placeholder={t('地区代码','Region codes')} onChange={e=>regions(e.target.value)}/></div>
            <div>{t('允许 IP','Allowed IPs')}<Input aria-label={t('允许 IP','Allowed IPs')} name="ips" value={ips} placeholder={t('填写允许的 IP','Enter IP addresses')} onChange={e=>addresses(e.target.value)}/></div>
            <div>{t('排除地区','Blocked regions')}<Input aria-label={t('排除地区','Blocked regions')} name="block" value={block} placeholder={t('可选','Optional')} onChange={e=>exclude(e.target.value)}/></div>
          </div>
        </>}
        {(details||!http)&&<div className="pref-row">{details&&!missing&&probe}<span className="stretch"/>{buttons}</div>}
      </form>}
    </fieldset>
    <output>{message}</output>
  </>
}
