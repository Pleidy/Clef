import { useEffect,useRef,useState,type ReactNode } from 'react'
import { Copy,Radio,X } from '@clef/desktop-ui'
import { preset,randomName,validateName,type ReportCommand,type ReportState,type Problem,type Sections } from './types'
import type { Route } from '../../ports'
import { t } from '../../renderer/language'
import { ExtensionHeader } from '../../renderer/extension-page'
import { manifest } from './manifest'
import './report.css'

function message(problem?:Problem){
  switch(problem){
    case 'taken':return t('昵称已被占用','Nickname already taken')
    case 'invalid':return t('请换一个昵称','Choose another nickname')
    case 'gone':return t('此设备已被移除','This device has been removed')
    case 'forbidden':return t('该服务不允许此设备上报','This service blocked reporting from this device')
    case 'conflict':return t('设备密钥不匹配','Device key mismatch')
    case 'version':return t('请更新 Clef 后重试','Update Clef and try again')
    case 'rejected':return t('该服务拒绝了上报','The service rejected the report')
    case 'offline':return t('无法连接上报服务，请检查地址和网络。','Check the service address and your connection.')
    case 'changed':return t('服务地址、条款或隐私政策有变化，请重新确认。','The destination or policies changed. Review them before continuing.')
    case 'key':return t('无法读取设备密钥，请检查钥匙串。','Could not access the device key. Check Keychain.')
    case 'delete':return t('未能从服务端删除此设备','Could not remove this device from the service')
    case 'clock':return t('请校准系统时间后重试','Check your system clock and try again')
    case 'storage':return t('无法保存设置，请检查磁盘和钥匙串。','Could not save settings. Check disk access and Keychain.')
    case 'unsupported':return t('这个服务与 Clef 不兼容','This service is incompatible with Clef')
  }
}
function external(url:string|undefined,name:string,style='md-link'){
  return url&&<button className={style} onClick={()=>void window.clef.openLink(url)}>{name} ↗</button>
}
function Status({s,run,rename,remove}:{s:ReportState;run:(cmd:ReportCommand)=>void;rename:()=>void;remove:()=>void}){
  const standby=s.status==='standby',paused=s.status==='paused',attention=s.status==='attention'
  const fix=s.problem==='taken'||s.problem==='invalid',deleting=s.problem==='delete'
  const label=standby?s.unknown?t('无法确认 Agent Speed 是否在上报，Clef 暂时待命','Agent Speed status unknown. Clef is standing by.'):
    t('Agent Speed 正在上报，Clef 待命','Agent Speed is reporting. Clef is standing by.'):
    attention?t('需要处理','Needs attention'):paused?t('已暂停','Paused'):s.status==='idle'?t('等待活动','Idle'):
    s.status==='retrying'?t('等待重试','Waiting to retry'):t('上报中','Reporting')
  const color=attention||s.status==='retrying'?'md-warn':s.status==='active'?'completed':'stopped'
  return <div className="md-card md-block">
    <div className="md-line">
      <div className="md-flex"><div className={'md-flex '+color}><i className="dot"/><h2>{label}</h2></div>{attention&&<b>{message(s.problem)}</b>}</div>
      {standby?external(s.service?.leaderboard,t('查看排行榜','View leaderboard'),'md-action'):
        attention?<button className="md-action primary" onClick={fix?rename:()=>run({op:deleting?'forget':'check'})}>{fix?t('修改昵称','Change nickname'):t('重试','Retry')}</button>:
        <button className="md-action" onClick={()=>run({op:paused?'resume':'pause'})}>
          {!paused&&<svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" fill="none" aria-hidden="true">
            <rect x="14" y="3" width="5" height="18" rx="1"/><rect x="5" y="3" width="5" height="18" rx="1"/></svg>}
          {paused?t('恢复上报','Resume reporting'):t('暂停上报','Pause reporting')}
        </button>}
    </div>
    {standby?<p>{s.unknown?t('为避免重复计数，Clef 会定期检查，确认没有重复上报后自动恢复。','Clef will check again and resume when it can rule out duplicate reports.'):
      t('为避免同一份用量被计算两次，Clef 已停止发送。在 Agent Speed 中关闭实时上报或退出该应用后，Clef 会自动接手。','To avoid counting usage twice, Clef will take over automatically when you turn off reporting in Agent Speed or quit it.')}</p>:
      attention?fix?<p>{t('Clef 已停止发送，换个昵称就能继续上报。','Reporting has stopped. Choose a different nickname to continue.')}</p>:
        deleting?<div className="md-line"><small>{t('仅从本机移除会保留服务端记录。','Local removal leaves the server record intact.')}</small>
          <button className="md-link forget" onClick={remove}>{t('仅从本机移除','Remove locally')}</button></div>:null:
      <div className="md-line md-controls report-stats">
        <div><small>{t('当前输出速度','Current output')}</small><div className="md-flex"><b className="md-total">{paused?'—':s.speed}</b><small>tok/s</small></div></div>
        <div><small>{t('最近送达','Last delivered')}</small><b>{s.delivered?new Date(s.delivered).toLocaleTimeString('en-GB'):'—'}</b></div>
        <div><small>{t('排行榜名次','Rank')}</small><b>{s.rank?t('第 '+s.rank+' 名','#'+s.rank):'—'}</b></div>
      </div>}
  </div>
}

const report=(command:ReportCommand={op:'read'})=>window.clef.extension<ReportState>(manifest.id,command)
function ReportPage({open}:{open:(route:Route)=>void}){
  const [s,set]=useState<ReportState>()
  useEffect(()=>{
    let live=true
    const off=window.clef.onExtension<ReportState>(manifest.id,value=>{live=false;set(value)})
    void report().then(r=>{if(live)set(r)})
    return ()=>{live=false;off()}
  },[])
  return <><ExtensionHeader pending={s?.confirming}/>{s&&<ReportView s={s} set={set} open={open}/>}</>
}
export async function copyReportText(text:string){
  try{await navigator.clipboard.writeText(text);return true}
  catch{return false}
}

function CopyButton({text,label,className}:{text:string;label:string;className:string}){
  const [copied,setCopied]=useState<boolean>()
  return <button className={className} onClick={()=>void copyReportText(text).then(setCopied)}><Copy size={14}/>
    {copied===undefined?label:copied?t('已复制','Copied'):t('复制失败','Copy failed')}</button>
}

export function ReportView({s,set,open}:{s:ReportState;set:(value:ReportState)=>void;open:(route:Route)=>void}){
  const [name,edit]=useState(s.username),[sections,select]=useState(s.sections)
  const [url,address]=useState(''),[custom,choose]=useState(false),[busy,wait]=useState(false)
  const [modal,show]=useState<'rename'|'preview'|'forget'|'remove'>(),[preview,body]=useState('')
  const [renameError,setRenameError]=useState<ReportState['renameError']>()
  const page=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    edit(s.username)
    select(s.sections)
    if(s.service){choose(s.service.origin!==preset);address(s.service.origin===preset?'':s.service.origin)}
  },[s.confirming,s.service?.origin,s.username])
  useEffect(()=>{
    if(!modal)return
    const parent=page.current?.closest('.pref-scroll')
    const panel=page.current?.querySelector<HTMLElement>('[role=dialog]')
    const previous=document.activeElement as HTMLElement|null
    panel?.querySelector<HTMLElement>('input,button')?.focus()
    if(parent)parent.scrollTop=0
    function escape(e:KeyboardEvent){if(e.key==='Escape'){e.preventDefault();show(undefined)}}
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('keydown',escape);previous?.focus()}
  },[modal])
  async function run(command:ReportCommand){
    if(busy&&command.op!=='cancel')return
    wait(true)
    try{
      const r=await report(command)
      if(!r.enabled&&!r.confirming&&['cancel','forget','remove'].includes(command.op)) {
        await window.clef.manageExtension(manifest.id,'disable')
        return
      }
      if(r.renameError){
        setRenameError(r.renameError)
        if(command.op==='start')show('rename')
        return
      }
      if(r.preview){body(r.preview);show('preview')}
      else{set(r);show(undefined)}
    }finally{wait(false)}
  }
  const service=s.service,consent=!!s.confirming,changed=s.problem==='changed',off=!consent&&!s.enabled,rename=s.problem==='taken'||s.problem==='invalid'
  const loading=s.status==='checking'||s.status==='registering',values=consent?sections:s.sections
  const host=service&&new URL(service.api).host,ready=service&&(!consent||custom===(service.origin!==preset)&&(!custom||url===service.origin))
  const invalid=validateName(name,service?.username)
  const changeName=()=>{edit(s.username);setRenameError(undefined);show('rename')}
  const draft=(value:string)=>{edit(value);setRenameError(undefined)}
  const nickname=<div className="md-flex">
    <label className="cf-input"><input value={name} aria-label={t('公开昵称','Public nickname')} onChange={e=>draft(e.target.value)}/></label>
    <button className="md-action" onClick={()=>draft(randomName())}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m18 14 4 4-4 4m0-20 4 4-4 4M2 18h2q2 0 4-3l4-6q2-3 4-3h6M2 6h2q2 0 4 2M22 18h-6q-2 0-4-2"/>
      </svg>{t('随机生成','Random')}
    </button>
  </div>
  const rules=service?.username
  const hint=invalid&&rules&&<small className="md-warn">{rules.minLength}–{rules.maxLength} {t('个字符，以字母或数字开头。','characters. Start with a letter or number. ')}
    {rules.charset==='ascii'?t('限英文字母、数字及 _ - .','Use A–Z, numbers and _ - .'):t('可用文字、数字及 _ - .','Use letters, numbers and _ - .')}
    {rules.spaces?t('可用单个空格分隔。','Single spaces between words are allowed.'):t('不能有空格。','No spaces.')}</small>
  function check(key:keyof Sections,text:string){
    const available=!!service?.sections[key]&&(key!=='traffic'||s.network)
    return <label><input type="checkbox" checked={available&&values[key]} disabled={!available||busy} onChange={e=>{
      const next={...values,[key]:e.target.checked}
      if(consent)select(next)
      else void run({op:'sections',sections:next})
    }}/>{text}</label>
  }
  const cancel=t('取消','Cancel'),forget=t('忘记此设备','Forget this device'),change=t('修改昵称','Change nickname'),view=t('报文预览','Report preview')
  const usage=<button className="md-link" onClick={()=>open({panel:'settings',settingsPage:'usage'})}>{t('前往「用量与额度」设置','Go to Usage & quotas')}</button>
  const closing=()=>show(undefined)
  const openService=()=>void run({op:'open'})
  return <div className="md-page md-scope report" ref={page}>
    {!off&&<>
      {loading&&<p>{s.status==='checking'?t('正在检查服务…','Checking service…'):t('正在注册设备…','Registering device…')}</p>}
      {!loading&&!consent&&<Status s={s} run={run} rename={changeName} remove={()=>show('remove')}/>}
      {(!loading||consent)&&<div className="md-card md-block">
        <div className="md-line">
          {consent?<h2>{t('上报服务','Reporting service')}</h2>:<div className="md-flex"><h2>{service?.name}</h2><small>{host}</small></div>}
          {consent?<div className="md-group">
            <button aria-pressed={!custom} onClick={()=>{choose(false);void run({op:'service',url:preset})}}>{t('速蹬雷达','Codex Radar')}</button>
            <button aria-pressed={custom} onClick={()=>choose(true)}>{t('自定义地址','Custom address')}</button>
          </div>:<button className="md-link" onClick={openService}>{t('更换服务','Change service')}</button>}
        </div>
        {consent&&custom&&<form className="md-line" onSubmit={e=>{e.preventDefault();void run({op:'service',url})}}>
          <label className="cf-input report-url"><input value={url} onChange={e=>address(e.target.value)} placeholder="https://example.org" aria-label={t('服务地址','Service address')}/></label>
          <button className="md-action" disabled={busy||!url}>{t('检查地址','Check address')}</button>
        </form>}
        {consent&&s.problem&&<p className="md-warn">{message(s.problem)}</p>}
        {service&&ready&&<>
          {consent&&<><div className="md-flex"><b>{service.name}</b><small>{host}</small></div>
            {service.description&&<p>{service.description}</p>}</>}
          <div className="md-line"><small>{service.retentionDays===0?t('不保留单条上报','Individual reports are not retained'):
            service.retentionDays!=null?t('单条上报保留 '+service.retentionDays+' 天','Each report is kept for '+service.retentionDays+' days'):t('未说明保留期限','Retention unspecified')}</small>
            <div className="md-flex report-links">{external(service.terms,t('服务条款','Terms'))}{external(service.privacy,t('隐私政策','Privacy'))}
              {(consent||s.status!=='standby')&&external(service.leaderboard,t('排行榜','Leaderboard'))}</div></div>
          <div className="md-line report-divider">
            {consent?<><div><h2>{t('公开昵称','Public nickname')}</h2><p>{t('排行榜会显示这个昵称。','Shown on the leaderboard.')}</p></div>{nickname}</>:
              <><div className="md-flex"><h2>{t('公开昵称','Public nickname')}</h2><span>{s.username}</span></div>
                {!rename&&<button className="md-link" onClick={changeName}>{change}</button>}</>}
          </div>
          {consent&&hint}
        </>}
      </div>}
      {ready&&!loading&&<>
        <div className={'md-card md-block'+(s.all?'':' report-no-stats')}>
          <div className="md-line"><h2>{t('发送内容','Shared data')}</h2>
            <button className="md-link" onClick={()=>void run({op:'preview',username:consent?name:s.username,sections:values,english:document.documentElement.lang==='en'})}>{view}</button></div>
          <p>{t('每次都会发送昵称、设备标识、系统和应用版本，以及速度、用量和活跃情况。','Always includes nickname, device ID, OS and app versions, speed, usage and activity.')}</p>
          {!s.all&&<div className="md-line"><small className="md-warn">{t('本机记录统计已关闭。用量为 0，速度仍会上报。','Local usage tracking is off. Usage is zero. Speed is still reported.')}</small>{usage}</div>}
          <div className="md-line report-divider">{check('sources',t('各来源明细','Breakdown by source'))}<small>{t('按工具分别发送速度和用量','Speed and usage for each tool')}</small></div>
          <div className="md-line">{check('models',t('使用中的模型','Models in use'))}<small>{t('发送公开模型名称、来源和用量','Public model names, sources and usage')}</small></div>
          <div className="md-line report-divider">
            <div className="md-flex">{check('traffic',t('网络流量','Network traffic'))}<small>{s.network?t('分享工具的收发速度和流量','Share transfer rates and byte counts'):t('本机未开启统计','Local tracking is off')}</small></div>
            {s.all&&usage}
          </div>
        </div>
        {!consent&&<div className="md-card md-block report-device">
          <div className="md-line">
            <h2>{t('此设备','This device')}</h2>
            <button className="md-link forget" onClick={()=>show('forget')}>{forget}</button>
          </div>
          {s.deviceId&&<div className="md-flex report-id">
            <small>{t('设备 ID','Device ID')}</small><code>{s.deviceId}</code>
            <CopyButton key={s.deviceId} text={s.deviceId} label={t('复制','Copy')} className="md-link md-flex"/>
          </div>}
          {s.fingerprint&&<small>{t('密钥指纹','Key fingerprint')}　<code>{s.fingerprint}</code></small>}
        </div>}
        {consent&&<p>{t('Clef 会以兼容 Agent Speed 协议的客户端身份上报，并标注来自 Clef。','Clef reports as an Agent Speed compatible client and identifies Clef as the source.')}</p>}
      </>}
      {consent&&<div className="md-line"><small>{ready&&(changed?t('确认后，Clef 才会继续上报。','Clef will resume reporting after you confirm.'):t('点击「开始上报」后才会注册设备并发送数据。','Registration and data sharing begin only after you click Start reporting.'))}</small>
        <div className="md-flex"><button className="md-action" disabled={busy&&s.status!=='checking'} onClick={()=>void run({op:'cancel'})}>{cancel}</button>
          {ready?<button className="md-action primary" disabled={busy||!!invalid} onClick={()=>void run({op:'start',username:name,sections})}>{changed?t('确认并继续','Confirm and resume'):t('开始上报','Start reporting')}</button>:
            !loading&&!custom&&<button className="md-action primary" onClick={()=>void run({op:'check'})}>{t('重试','Retry')}</button>}</div></div>}
    </>}
    {modal&&<div className="md-overlay" onClick={closing}>
      <section role="dialog" aria-modal="true" className={'md-card md-detail'+(modal==='preview'?' report-preview':'')} onClick={e=>e.stopPropagation()}>
        <div className="md-line"><h2>{modal==='preview'?view:modal==='rename'?change:modal==='remove'?t('仅从本机移除','Remove locally'):forget}</h2>
          <button aria-label={t('关闭','Close')} onClick={closing}><X size={17}/></button></div>
        {modal==='preview'?<>
          <p>{consent||s.hasRun===false?t('这是示例，设备信息将在开启后生成。','Example only. Device details are generated when reporting starts.'):
            t('下一份上报将发往 '+host+'。预览不会发送数据。','The next report goes to '+host+'. Previewing sends nothing.')}</p>
          <div className="report-paper"><pre>{preview}</pre></div>
          <div className="md-line"><small>{t('签名　…　　向下滚动查看完整报文','Signature …　Scroll to see the full report')}</small>
            <CopyButton text={preview} label={t('复制报文','Copy report')} className="md-action primary"/></div>
        </>:<>
          {modal==='rename'?<>{nickname}{hint}
            {renameError&&<small role="alert" className="md-warn">{renameError==='taken'?t('昵称已被占用，请换一个。','That nickname is taken. Try another one.'):
              renameError==='invalid'?t('这个昵称不符合要求，请换一个。','That nickname is not allowed. Try another one.'):
                t('暂时连不上上报服务，请稍后重试。','The service is temporarily unavailable. Try again later.')}</small>}
          </>:<p>{modal==='remove'?t('本机密钥将被删除，服务端记录仍会保留。','This deletes the local key and leaves the server record intact.'):
            t('将请求服务端删除此设备。成功后，Clef 会删除本机密钥并关闭上报。','Clef will ask the service to delete this device, then remove the local key and turn off reporting.')}</p>}
          <div className="md-line"><button className="md-action" onClick={closing}>{cancel}</button>
            <button className={'md-action '+(modal==='rename'?'primary':'forget')} disabled={busy||modal==='rename'&&!!invalid}
              onClick={()=>void run(modal==='rename'?{op:'rename',username:name}:{op:modal})}>
              {modal==='rename'?t('保存昵称','Save nickname'):modal==='remove'?t('仅从本机移除','Remove locally'):forget}</button></div>
        </>}
      </section>
    </div>}
  </div>
}

function Intro({children}:{children:ReactNode}) {
  return <div className="md-scope report"><div className="md-card md-block report-intro">
      <h2>{t('在社区排行榜上查看你的生成速度','See your generation speed on the community leaderboard')}</h2>
      <p>{t('开启后，Clef 会向你选择的服务发送昵称、设备标识、系统和应用版本，以及生成速度、用量和活跃情况。','Clef sends your nickname, device ID, OS and app versions, generation speed, usage and activity to the service you choose.')}<br/>
        {t('你可以选择是否分享各来源的用量、模型信息和网络流量。网络流量默认不分享。','You can also share usage by source, models and network traffic. Traffic sharing is off by default.')}</p>
      <p>{t('不会发送对话内容、会话标题、文件路径或电脑名称，也不会补发开启前的记录。','Chats, session titles, file paths, computer names and earlier records stay on this device.')}</p>
      <div className="md-line"><small>{t('开始前可以预览发送内容。','Preview the data before you start.')}</small>
        </div>
      {children}
    </div></div>
}
export default {manifest,Icon:Radio,Page:ReportPage,Intro}
