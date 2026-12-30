import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Clock, RefreshCw, Database } from '@clef/desktop-ui'
import type { MeterQuota, MetricSnapshot, MetricSource, MetricCommand, MetricFlag } from './types'
import { compactTokens as compact } from '../../renderer/home/usage-summary'
import { windowLabel } from './quotas'
import { t } from '../../renderer/language'
import { critical, gaugeDiameter, metricSources, sourceIds, pinnedQuota, quotaKey, quotaName, quotaPercent, runningCount, trafficRates, phaseLabel } from './metric-sources'
import './monitor.css'
import { manifest } from './manifest'

export const readMetrics=(command:MetricCommand={action:'read'})=>window.clef.extension<MetricSnapshot>(manifest.id,command)

export function useMetrics(enabled=true){
  const [data,set]=useState<MetricSnapshot>()
  useEffect(()=>{
    if(!enabled)return
    let active=true
    let received=false
    const dispose=window.clef.onExtension<MetricSnapshot>(manifest.id,s=>{received=true;if(active)set(s)})
    void readMetrics().then(s=>{if(active&&!received)set(s)}).catch(()=>{})
    return ()=>{active=false;dispose()}
  },[enabled])
  return enabled?data:undefined
}

function TrafficStatus({s}:{s:MetricSnapshot}){
  if(s.networkError)return <small>{t('采样失败，30 秒后重试','Unavailable. Retrying in 30s')}</small>
  if(!s.networkReady)return <small>{t('正在采样…','Sampling…')}</small>
  if(!s.traffic.length)return <small>{t('未检测到支持的应用','No supported apps detected')}</small>
  const [rx,tx]=trafficRates(s.traffic)
  return <span className="mt-rates">↓ {rx}　↑ {tx}</span>
}
const left=(used:number|null)=>used===null?'—':quotaPercent(used,'remaining')+'%'
const stamp=(n:number)=>new Date(n).toLocaleString(document.documentElement.lang,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
const label=(s:string)=>({codex:'Codex',agy:'Antigravity',claude:'Claude Code'}[s]??s)
function QuotaGroups({s}:{s:MetricSnapshot}){
  const {settings,quotas}=s
  const selected=pinnedQuota(quotas,settings.pin)
  const columns=['weekly','5h'].filter(span=>quotas.some(q=>q.window===span))
  const platforms=[...Map.groupBy(quotas,q=>q.routeId)].sort(([a],[b])=>label(a).localeCompare(label(b)))
  function cell(q:MeterQuota,extra=false){
    const key=quotaKey(q)
    const pinned=settings.pin===key&&settings.weekly
    const amount=q.stale?t('待更新','Stale'):left(q.usedPercent)
    const name=[label(q.routeId),...(q.family===q.routeId?[]:[label(q.family)]),windowLabel(q.window,t),amount].join(' · ')
    return <button type="button" key={key} className="mt-quota" aria-pressed={pinned} aria-label={name}
      title={[name,stamp(q.updatedAt),q.source,pinned?t('取消固定','Unpin'):t('固定到菜单栏','Pin to menu bar')].join(' · ')}
      disabled={!pinned&&(q.stale||q.usedPercent==null)}
      onClick={()=>void readMetrics({action:'pin',key:pinned?'':key})}>
      {extra&&<span className="clip">{windowLabel(q.window,t)}</span>}
      {settings.weekly&&q===selected&&<i aria-hidden="true">{pinned?'✓':'•'}</i>}
      <b data-low={!q.stale&&(q.usedPercent??0)>80}>{amount}</b>
    </button>
  }
  return <>
    <div className="mt-caption">
      <strong>{t('剩余额度','Quota left')}</strong>
      <small className="clip">{quotas.length?t('点击固定到菜单栏','Click to pin'):t('等待本地用量记录','Waiting for local usage')}</small>
      {columns.map(span=><span className="mt-period" key={span}>{span==='weekly'?t('周额度','Weekly'):t('5 小时','5 hours')}</span>)}
    </div>
    {platforms.length>0&&<div className="mt-windows">{platforms.map(([route,items])=>{
      const families=[...Map.groupBy(items,q=>q.family)].sort(([a],[b])=>a.localeCompare(b))
      const split=families.length>1||families[0][0]!==route
      return <div key={route} className="mt-platform" role="group" aria-label={label(route)}>
        <span className="mt-platform-name clip" title={label(route)}>{label(route)}</span>
        <div className="mt-families" data-split={split}>{families.map(([family,rows])=>{
          const extras=rows.filter(q=>!columns.includes(q.window)).sort((a,b)=>a.window.localeCompare(b.window))
          const standard=rows.some(q=>columns.includes(q.window))
          return <div className="mt-family" key={family}>
            <div className="mt-family-row">
              {split&&<span className="clip" title={family}>{label(family)}</span>}
              {standard?columns.map(span=>{
                const q=rows.find(r=>r.window===span)
                return q?cell(q):<span key={span} className="mt-period" aria-hidden="true">—</span>
              }):cell(extras[0],true)}
            </div>
            {extras.slice(standard?0:1).map(q=>cell(q,true))}
          </div>
        })}</div>
      </div>
    })}</div>}
    {settings.pin&&!selected&&settings.weekly&&<div className="mt-line mt-dim">{t('固定额度暂无记录','Pinned quota unavailable')}
      <button onClick={()=>void readMetrics({action:'pin',key:''})}>{t('取消固定','Unpin')}</button></div>}
  </>
}

function MonitorPanel({s,cards}:{s:MetricSnapshot;cards:ReactNode}){
  const [history,show]=useState(false)
  const {today,trend,rate,settings}=s
  const peak=Math.max(10,...trend)
  const points=Array.from({length:40},(_,i)=>[i*3,37-(trend[i-40+trend.length]||0)*32/peak].join(',')).join(' ')
  return <section className="mt">
    <div className="mt-head" title={t('最近 3 秒的合计输出速度，收到用量后自动校正。','Combined output rate over the last 3 seconds, corrected as usage arrives.')}>
      <div><b>{rate}</b> tok/s
      {s.data.busy&&<small>{t('索引本地记录中','Indexing')}</small>}</div>
      <svg viewBox="0 0 118 40" aria-hidden="true"><polygon points={'0,39 '+points+' 117,39'} fill="currentColor" opacity=".09"/>
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/></svg>
    </div>
    <div className="mt-line"><strong>{history?t('最近 7 天','Last 7 days'):t('今天','Today')}</strong>
      <button onClick={()=>show(!history)}><Clock/>{history?t('返回今天','Today'):t('历史','History')}</button></div>
    {history?<div className="mt-list">{Array.from({length:7},(_,i)=>{
      const d=new Date(); d.setDate(d.getDate()-i)
      const id=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
      const day=s.history[id]
      return <div className="mt-line" key={id}><span>{id.slice(5)}</span><small>{day?.ms?Math.round(day.timed*1000/day.ms):'—'} tok/s</small><small>↓ {compact(day?.input??0)}</small><b>↑ {compact(day?.output??0)}</b></div>
    })}</div>:<>
      <div className="mt-grid">
        <span>{t('输出','Output')}<b>{compact(today.output)}</b></span>
        <span>{t('输入含缓存','Input incl. cache')}<b>{compact(today.input)}</b></span>
        <span>{t('记录数','Records')}<b>{compact(today.count)}</b></span>
      </div>
      <div className="mt-line mt-dim" title={t('均速按有计时的请求加权计算，不计生成中的预测。峰值按最近 3 秒的实测输出统计。','Average uses timed requests only. Peak uses measured 3-second output.')}>
        <span>{t('平均','Avg')} {today.ms?Math.round(today.timed*1000/today.ms):'—'} tok/s</span>
        <span>{t('峰值','Peak')} {s.peak||'—'}</span>
        <span>{t('已报费用','Reported')} {today.cost===null?'—':'$'+today.cost.toFixed(2)}</span>
      </div>
    </>}
    <QuotaGroups s={s}/>
    {cards}
    <div className="mt-line mt-sys"><span className={critical(s.cpu)?'critical':undefined}>CPU <b>{s.cpu==null?'—':s.cpu+'%'}</b></span>
      <span className={critical(s.memory)?'critical':undefined} title={t('应用、系统常驻和压缩内存，不含可回收文件缓存','App, wired and compressed memory. Excludes file cache.')}>{t('内存','RAM')} <b>{s.memory==null?'—':s.memory+'%'}</b></span></div>
    {settings.network&&<div className="mt-list">
      <div className="mt-line mt-dim"><span>{t('应用流量','App traffic')}</span><TrafficStatus s={s}/></div>
      {s.traffic.map(a=>{
        const [rx,tx]=trafficRates([a])
        return <div className="mt-line" key={a.name}><span>{a.name}</span><small>↓ {rx}</small><small>↑ {tx}</small></div>
      })}
    </div>}
  </section>
}

export function useTray(enabled:boolean,cards:ReactNode){
  const s=useMetrics(enabled)
  return {
    running:s?runningCount(s):undefined,
    top:s?.settings.enabled?<MonitorPanel s={s} cards={cards}/>:cards,
    bottom:<SessionActivity s={s}/>,
  }
}

function SessionActivity({s}:{s?:MetricSnapshot}){
  if(!s?.settings.enabled||!s.agents.length)return null
  const english=document.documentElement.lang==='en'
  return <section className="mt mt-agents" aria-label={t('会话执行','Session activity')}>
    {s.agents.map((a,i)=>{
      const model=[a.model||label(a.provider),a.effort].filter(Boolean).join(' · ')
      return <div key={i} className="mt-line" title={[a.title,model].filter(Boolean).join(' · ')}>
        <span className="clip">{a.title}</span>
        <small className="clip">{model}</small>
        <small className="mt-phase" data-state={a.phase}>{phaseLabel(a.phase??'generating',english)}</small>
        <b>{Math.round(a.rate)||'—'}</b>
      </div>
    })}
  </section>
}

function GaugeSlider({initial, warn}:{initial:number; warn:(failed:boolean)=>void}){
  const [size,setSize]=useState(initial)
  const pending=useRef<number | null>(null)
  const change=(value:number,preview=false)=>{
    setSize(value)
    pending.current=preview ? value : null
    warn(false)
    void readMetrics({action:'gaugeSize',size:value,preview}).catch(()=>warn(true))
  }
  function commit(){
    if(pending.current!==null)change(pending.current)
  }
  useEffect(()=>()=> {
    if(pending.current!==null)void readMetrics({action:'gaugeSize',size:pending.current}).catch(()=>{})
  },[])
  const label=t('悬浮窗大小','Gauge size')
  return <div className="mt-line mt-size">
    <span>{label}</span>
    <div className="mt-slider">
      <input type="range" min={gaugeDiameter.min} max={gaugeDiameter.max} step={1} value={size}
        aria-label={label} aria-valuetext={size+t(' 像素',' pixels')}
        onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onChange={e=>change(e.currentTarget.valueAsNumber,true)}
        onLostPointerCapture={commit} onKeyUp={commit} onBlur={commit}/>
      <span className="mt-diameter" aria-hidden="true">{size} px</span>
      <button type="button" disabled={size===gaugeDiameter.standard}
        onClick={()=>change(gaugeDiameter.standard)}>{t('重置','Reset')}</button>
    </div>
  </div>
}

type Flag=MetricFlag|MetricSource
export function MetricOptions({s}:{s?:MetricSnapshot}){
  const [busy,wait]=useState(false)
  const [failed,warn]=useState(false)
  const [now,time]=useState(Date.now())
  useEffect(()=>{
    if(!s||s.cooldown<=Date.now())return
    const timer=setInterval(()=>time(Date.now()),15000)
    return ()=>clearInterval(timer)
  },[s?.cooldown])
  if(!s)return null
  const {settings:p}=s
  const run=async(cmd:MetricCommand)=>{
    wait(true);warn(false)
    try{await readMetrics(cmd);time(Date.now())}catch{warn(true)}finally{wait(false)}
  }
  const toggle=(key:Flag,title:string,disabled=false)=>{
    const value=key in p.sources?p.sources[key as MetricSource]:p[key as Exclude<Flag,MetricSource>]
    return <label className="mt-switch" key={key} title={disabled?t('先开启悬浮窗','Enable the floating gauge first'):undefined}><input type="checkbox" checked={value&&!disabled} disabled={busy||disabled} onChange={()=>run({action:'toggle',key,value:!value})}/>{title}</label>
  }
  const minutes=Math.max(0,Math.ceil((s.cooldown-now)/60000))
  return <div className="mt-options">
    <div className="cf-card">
      <div className="mt-line"><strong>{t('菜单栏与悬浮窗','Menu bar & gauge')}</strong>{toggle('enabled',t('显示统计','Show metrics'))}</div>
      <fieldset className="mt-flags" disabled={!p.enabled}>
        {toggle('speed',t('输出速度','Speed'))}{toggle('cpu','CPU')}{toggle('memory',t('内存','Memory'))}
        {toggle('weekly',t('剩余额度','Quota left'))}{toggle('running',t('运行数','Running'))}
        {toggle('floating',t('悬浮窗','Gauge'))}{toggle('animate',t('动态光效','Glow'),!p.floating)}
        {toggle('network',t('应用网络流量','App traffic'))}
      </fieldset>
      <GaugeSlider initial={p.gaugeSize} warn={warn}/>
      {p.enabled&&(p.running||p.network||p.floating)&&<div className="mt-feedback">
        {p.running&&<span>{t('运行数','Running')} <b>{runningCount(s)}</b></span>}
        {p.floating&&<span className="mt-glow" data-glow={p.animate}>{p.animate?t('悬浮窗 · 光效开启','Gauge · Glow on'):t('悬浮窗 · 光效关闭','Gauge · Glow off')}</span>}
        {p.network&&<TrafficStatus s={s}/>}
      </div>}
      {p.enabled&&p.weekly&&<label className="mt-line mt-select">{t('菜单栏额度','Menu bar quota')}
        <select disabled={busy} value={p.pin} onChange={event=>run({action:'pin',key:event.target.value})}>
          <option value="">{t('自动选择','Automatic')}</option>
          {p.pin&&!s.quotas.some(q=>quotaKey(q)===p.pin)&&<option value={p.pin} disabled>{t('固定额度暂无记录','Pinned quota unavailable')}</option>}
          {s.quotas.map(q=><option key={quotaKey(q)} value={quotaKey(q)} disabled={q.stale||q.usedPercent===null}>
            {quotaName(q)} · {windowLabel(q.window,t)} · {q.stale?t('待更新','Stale'):left(q.usedPercent)}
          </option>)}
        </select></label>}
      {p.enabled&&<p>{t('运行数开关仅控制菜单栏。下拉面板始终统计 Clef 和已启用来源的活跃会话。动态光效仅用于 Clef 悬浮窗。','Running toggles the menu bar count only. The panel includes active Clef and enabled external sessions. Glow applies to the Clef gauge.')}
        {p.network&&t(' 流量每 5 秒在本机采样，含本地代理连接。',' Traffic is sampled locally every 5s and includes local proxies.')}</p>}
    </div>
    <details className="cf-card" >
      <summary><ChevronRight size={15}/><Database size={15}/>{t('数据来源','Data sources')}
        <small>{s.data.busy?t('正在索引…','Indexing…'):p.all?t('Clef 与本机记录','Clef + local'):t('仅 Clef','Clef only')}</small></summary>
      <div className="mt-line">{toggle('all',t('合并外部会话用量','Include external usage'))}
        <button disabled={busy||s.data.busy} onClick={()=>run({action:'reload'})}><RefreshCw size={13}/>{t('重读本地记录','Rescan local files')}</button></div>
      <p>{t('每个来源可添加多个目录，同一条记录只统计一次。Claude Code 与 Claude Desktop 共用目录，按记录区分。Codex 额度来自会话日志，Claude Desktop 额度来自其本机用量记录。','Each source can use multiple folders. Records are counted once. Claude Code and Claude Desktop share a folder and are identified by their records. Codex quotas come from session logs and Claude Desktop quotas from its own local usage history.')}</p>
      {sourceIds.map(source=>{
        const name=metricSources[source][0],enabled=p.all&&p.sources[source]
        const paths=s.data.paths?.[source]
        const count=s.data.files[source]??0
        const status=!enabled?t('已停用','Off'):s.data.busy?t('读取中…','Reading…'):
          s.data.failures?.includes(source)?t('部分记录无法解析','Some records unreadable'):
          paths&&!paths.includes(true)?t('未找到文件夹','Folder not found'):count+t(' 个会话',' sessions')
        return <div key={source} className="mt-source">
          <div className="mt-line">{toggle(source,name)}<small>{status}</small></div>
          {enabled&&<div className="mt-quota-options">
            {source==='codex'&&toggle('codexQuota',t('显示 Codex 日志额度','Show Codex log quotas'))}
            {source==='desktop'&&toggle('desktopQuota',t('显示 Claude Desktop 本地额度','Show Claude Desktop cached quotas'))}
            {source==='agy'&&toggle('agyQuota',t('显示 Antigravity 本地额度','Show local Antigravity quotas'))}
          </div>}
          {p.folders[source].map((path,remove)=><div className="mt-line mt-folder" key={path}>
            <button className="clip" disabled={busy||paths?.[remove]===false}
              title={path+' · '+t('在访达中显示','Show in Finder')}
              onClick={()=>run({action:'reveal',source,index:remove})}>
              <span className="clip">{path.replace(/^\/Users\/[^/]+\//,'~/')}</span></button>
            <button disabled={busy||p.folders[source].length<2} onClick={()=>run({action:'folder',source,remove})}>{t('移除','Remove')}</button></div>)}
          <div className="mt-line">
            <button disabled={busy} onClick={()=>run({action:'folder',source})}>＋ {t('添加文件夹','Add folder')}</button>
            <button disabled={busy} onClick={()=>run({action:'folder',source,reset:true})}>{t('恢复默认','Reset')}</button>
          </div>
        </div>
      })}
      {s.data.errors>0&&<p role="alert">{t('部分本地记录无法读取，请检查目录权限。','Some records were unavailable. Check folder permissions.')}</p>}
    </details>
    <div className="cf-card">
      <div className="mt-line"><strong>Antigravity</strong>{toggle('manual',t('允许手动联网查额','Allow manual online check'))}</div>
      <p>{t('启用本地额度后，Clef 每 30 分钟最多读取一次正在运行的 Antigravity 本机服务，显示共享额度。联网查额需单独开启并点击，至少间隔 30 分钟，失败后自动暂停。','When local quotas are enabled, Clef reads shared quotas from the running Antigravity service on this Mac at most once every 30 minutes. Online checks require enabling the option and clicking the button. They have a 30-minute cooldown and pause on failure.')}</p>
      {p.manual&&<button disabled={busy||minutes>0} onClick={()=>run({action:'quota'})}>{minutes?t('可再次查询还需 ','Retry in ')+minutes+' min':t('联网查询一次','Check online once')}</button>}
      {s.message==='paused'&&<p role="alert">{t('查询失败，已暂停。请先检查 CLI、登录状态和限流提示。','Paused after failure. Check CLI, sign-in and rate limits.')}</p>}
      {s.message==='ok'&&<p>{t('已保存本次查询结果。','Saved this result.')}</p>}
    </div>
    {failed&&<p role="alert">{t('未能保存设置，请重试。','Settings could not be saved.')}</p>}
  </div>
}
