import { useEffect, useState } from 'react'
import { Activity, ChevronRight, Clock, Settings, RefreshCw, Database } from '@clef/desktop-ui'
import type { MetricSnapshot, MetricSource, MetricCommand, MetricSettings } from '../ports'
import { compactTokens as compact, windowLabel } from './home/usage-summary'
import { t } from './language'
import './monitor.css'

export function useMetrics(enabled=true){
  const [data,set]=useState<MetricSnapshot>()
  useEffect(()=>{
    if(!enabled||!window.clef?.metrics)return
    let active=true
    const dispose=window.clef.onMetrics(s=>{if(active)set(s)})
    void window.clef.metrics().then(s=>{if(active)set(s)}).catch(()=>{})
    return ()=>{active=false;dispose()}
  },[enabled])
  return data
}

const bytes=(n:number)=>n>1048576?(n/1048576).toFixed(1)+' MB':n>1024?(n/1024).toFixed(1)+' KB':Math.round(n)+' B'
const left=(used:number|null)=>used===null?'—':Math.round(100-used)+'%'
const stamp=(n:number)=>new Date(n).toLocaleString(document.documentElement.lang,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
const label=(s:string)=>({codex:'Codex',agy:'Antigravity',claude:'Claude Code'}[s]??s)
export function MonitorPanel(){
  const s=useMetrics()
  const [history,show]=useState(false)
  if(!s?.settings.enabled)return null
  const {today,trend,agents,rate,settings}=s
  const peak=Math.max(10,...trend)
  const points=Array.from({length:40},(_,i)=>[i*3,37-(trend[i-40+trend.length]||0)*32/peak].join(',')).join(' ')
  const windows=s.quotas.filter(q=>!q.stale)
  return <section className="mt">
    <div className="mt-head"><div><b>{rate}</b> tok/s
      <small>{s.data.busy?t('索引本地记录中','Indexing'):rate?t('近期输出估速','Recent estimate'):t('待机','Idle')}</small></div>
      <svg viewBox="0 0 118 40" aria-hidden="true"><polygon points={'0,39 '+points+' 117,39'} fill="currentColor" opacity=".09"/>
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round"/></svg>
    </div>
    {agents.length>0&&<div className="mt-agents">{agents.map((a,i)=><div key={i} className="mt-line" title={a.title}>
      <span className="clip">{a.title}</span><small className="clip">{[a.model||label(a.provider),a.effort].filter(Boolean).join(' · ')}</small>
      <b>{a.rate?'~'+Math.round(a.rate):'—'}</b></div>)}</div>}
    <div className="mt-line"><strong>{history?t('最近 7 天','Last 7 days'):t('今天','Today')}</strong>
      <button onClick={()=>show(!history)}><Clock/>{history?t('返回今天','Today'):t('历史','History')}</button></div>
    {history?<div className="mt-list">{Array.from({length:7},(_,i)=>{
      const d=new Date(); d.setDate(d.getDate()-i)
      const id=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
      const day=s.history[id]
      return <div className="mt-line" key={id}><span>{id.slice(5)}</span><small>↓ {compact(day?.input??0)}</small><b>↑ {compact(day?.output??0)}</b></div>
    })}</div>:<>
      <div className="mt-grid">
        <span>{t('输出','Output')}<b>{compact(today.output)}</b></span>
        <span>{t('输入含缓存','Input incl. cache')}<b>{compact(today.input)}</b></span>
        <span>{t('记录数','Records')}<b>{compact(today.count)}</b></span>
      </div>
      <div className="mt-line mt-dim" title={t('包含工具用时，峰值自启动起统计','Includes tool time. Peak since launch.')}>
        <span>{t('平均','Avg')} {today.ms?Math.round(today.timed*1000/today.ms):'—'} tok/s</span>
        <span>{t('峰值','Peak')} {s.peak||'—'}</span>
        <span>{t('已报费用','Reported')} {today.cost===null?'—':'$'+today.cost.toFixed(2)}</span>
      </div>
    </>}
    {windows.length>0&&<div className="mt-list">{windows.map(q=>
      <div key={JSON.stringify([q.routeId,q.family,q.window])} className="mt-line" title={stamp(q.updatedAt)}>
        <span className="clip">{label(q.family)}</span><small>{windowLabel(q.window,t)}</small>
        <b data-low={(q.usedPercent??0)>80}>{t('余 ','')}{left(q.usedPercent)}{t('',' left')}</b>
      </div>)}</div>}
    <div className="mt-line mt-sys"><span>CPU <b>{s.cpu??'—'}%</b></span>
      <span title={t('物理内存含系统缓存','Includes system caches')}>{t('内存','RAM')} <b>{s.memory??'—'}%</b></span></div>
    {settings.network&&<div className="mt-list">
      {s.traffic.length>0&&<div className="mt-line mt-dim"><span>{t('应用流量','App traffic')}</span>
        <small>↓ {bytes(s.traffic.reduce((v,a)=>v+a.rx,0))}/s</small>
        <small>↑ {bytes(s.traffic.reduce((v,a)=>v+a.tx,0))}/s</small></div>}
      {s.traffic.map(a=><div className="mt-line" key={a.name}><span>{a.name}</span><small>↓ {bytes(a.rx)}/s</small><small>↑ {bytes(a.tx)}/s</small></div>)}
      {!s.traffic.length&&<small>{s.networkError?t('网络采样不可用','Traffic unavailable'):t('等待应用流量','Waiting for traffic')}</small>}
    </div>}
    <div className="mt-line mt-tools"><button aria-pressed={settings.floating} onClick={()=>void window.clef.metrics({action:'toggle',key:'floating',value:!settings.floating})}><Activity/>{t('悬浮窗','Gauge')}</button>
      <button onClick={()=>void window.clef.metrics({action:'settings'})}><Settings/>{t('数据来源','Sources')}</button></div>
  </section>
}

type Flag=Exclude<keyof MetricSettings,'folders'|'sources'>|MetricSource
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
    try{await window.clef.metrics(cmd);time(Date.now())}catch{warn(true)}finally{wait(false)}
  }
  const toggle=(key:Flag,title:string)=>{
    const value=key in p.sources?p.sources[key as MetricSource]:p[key as Exclude<Flag,MetricSource>]
    return <label className="mt-switch" key={key}><input type="checkbox" checked={value} disabled={busy} onChange={()=>run({action:'toggle',key,value:!value})}/>{title}</label>
  }
  const sources:Record<MetricSource,string>={codex:'Codex',claude:'Claude Code',desktop:'Claude Desktop',dsh:'DSH'}
  const minutes=Math.max(0,Math.ceil((s.cooldown-now)/60000))
  return <div className="mt-options">
    <div className="cf-card">
      <div className="mt-line"><strong>{t('菜单栏与悬浮窗','Menu bar & gauge')}</strong>{toggle('enabled',t('显示统计','Show metrics'))}</div>
      <div className="mt-flags">
        {toggle('speed',t('输出速度','Speed'))}{toggle('cpu','CPU')}{toggle('memory',t('内存','Memory'))}
        {toggle('weekly',t('周额度剩余','Weekly left'))}{toggle('running',t('运行数','Running'))}
        {toggle('floating',t('悬浮窗','Gauge'))}{toggle('animate',t('动态光效','Glow'))}
        {toggle('network',t('应用网络流量','App traffic'))}
      </div>
      <p>{t('流量统计开启后，每 5 秒用本机 nettop 读取已识别进程的收发字节差值，含本地代理连接。速度根据近期输出估算。','Traffic uses nettop to sample known processes every 5s, including local proxy connections. Speed is estimated.')}</p>
    </div>
    <details className="cf-card" >
      <summary><ChevronRight size={15}/><Database size={15}/>{t('数据来源','Data sources')}
        <small>{s.data.busy?t('正在索引…','Indexing…'):p.all?t('Clef 与本机记录','Clef + local'):t('仅 Clef','Clef only')}</small></summary>
      <div className="mt-line">{toggle('all',t('合并外部会话用量','Include external usage'))}
        <button disabled={busy||s.data.busy} onClick={()=>run({action:'reload'})}><RefreshCw size={13}/>{t('重读本地记录','Rescan local files')}</button></div>
      <p>{t('目录内仅解析 JSONL 用量并去重。Claude Code 和 Desktop 共享目录，按记录来源区分。','Only JSONL usage is indexed. Shared Claude folders are split by record origin.')}</p>
      {Object.entries(sources).map(([id,name])=>{
        const source=id as MetricSource
        return <div key={source} className="mt-source">
          <div className="mt-line">{toggle(source,name)}<small>{!p.all||!p.sources[source]?t('未计入','Excluded'):(s.data.files[source]??0)+t(' 个会话',' sessions')}</small></div>
          {p.folders[source].map((path,remove)=><div className="mt-line" key={path}>
            <span className="clip" title={path}>{path}</span>
            <button disabled={busy} onClick={()=>run({action:'folder',source,remove})}>{t('移除','Remove')}</button></div>)}
          <div className="mt-line">
            <button disabled={busy} onClick={()=>run({action:'folder',source})}>＋ {t('添加文件夹','Add folder')}</button>
            <button disabled={busy} onClick={()=>run({action:'folder',source,reset:true})}>{t('恢复默认','Reset')}</button>
          </div>
        </div>
      })}
      <div className="mt-flags">{toggle('codexQuota',t('Codex 日志额度','Codex log quotas'))}
        {toggle('desktopQuota',t('Claude Desktop 本地额度缓存','Claude Desktop local quota cache'))}</div>
      {s.data.errors>0&&<p role="alert">{t('部分本地记录无法读取，请检查目录权限。','Some records were unavailable. Check folder permissions.')}</p>}
    </details>
    <div className="cf-card">
      <div className="mt-line"><strong>Antigravity</strong>{toggle('manual',t('允许手动联网查额','Allow manual online check'))}</div>
      <p>{t('默认只接收会话上报。开启后仍需单独点击查询，至少间隔 30 分钟。失败后自动暂停。','Passive by default. Each online check requires a click, with a 30-minute cooldown. Failure pauses checks.')}</p>
      {p.manual&&<button disabled={busy||minutes>0} onClick={()=>run({action:'quota'})}>{minutes?t('可再次查询还需 ','Retry in ')+minutes+' min':t('联网查询一次','Check online once')}</button>}
      {s.message==='paused'&&<p role="alert">{t('查询失败，已暂停。请先检查 CLI、登录状态和限流提示。','Paused after failure. Check CLI, sign-in and rate limits.')}</p>}
      {s.message==='ok'&&<p>{t('已保存本次查询结果。','Saved this result.')}</p>}
    </div>
    {failed&&<p role="alert">{t('未能保存设置，请重试。','Settings could not be saved.')}</p>}
  </div>
}
