import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronRight } from '@clef/desktop-ui'
import { expired, matchScore, platforms, platformFor, warning, type Configuration, type DialState, type Health } from '../modeldial'
import type { TaskRoute } from '../ports'
import { t } from './language'
import './modeldial.css'

let data:DialState={enabled:false,alerts:false,loading:false,failed:{},updated:{}}
const listeners=new Set<()=>void>()
let unsubscribe:(()=>void)|undefined
function receive(next:DialState){
  if(!next)return
  data=next
  for(const update of listeners)update()
}
function subscribe(update:()=>void){
  listeners.add(update)
  if(!unsubscribe&&window.clef?.onModelDial){
    const current=data
    unsubscribe=window.clef.onModelDial(receive)
    void window.clef.modelDial().then(s=>{if(current===data)receive(s)}).catch(()=>{})
  }
  return ()=>{
    listeners.delete(update)
    if(!listeners.size){unsubscribe?.();unsubscribe=undefined}
  }
}
export function useDial(){return useSyncExternalStore(subscribe,()=>data,()=>data)}
export function source(path='status',title='ModelDial'){
  return <button type="button" className="md-link" onClick={()=>void window.clef.openLink('https://modeldial.com/'+path)}>{title} ↗</button>
}
export const pct=(n:number|null)=>n==null?'—':n+'%'
export const number=(n:number|null)=>n==null?'—':String(Math.round(n*10)/10)
export const duration=(r:Configuration)=>r.ms==null?'—':Math.floor(r.ms/60000)+'m '+Math.floor(r.ms%60000/1000)+'s'
export const cost=(r:Configuration)=>r.cost==null?'—':'$'+r.cost.toFixed(2)
export const axes=()=>[t('后端','Backend'),t('前端','Frontend'),t('自主交付','Delivery'),t('审美','Design'),t('可维护性','Maintenance')]
export function official(p:Health){
  if(p.stale)return t('数据过期','Stale')
  return {operational:t('正常','Normal'),unknown:t('未知','Unknown'),degraded_performance:t('性能下降','Degraded'),
    partial_outage:t('部分中断','Partial outage'),major_outage:t('严重中断','Outage')}[p.official]
}
export function signal(p:Health,stale?:boolean){
  if(stale)return t('数据过期','Stale')
  return {normal:t('平稳','Stable'),watch:t('偏低观察','Watch'),elevated:t('明显偏低','Elevated'),
    insufficient:p.calibrating?t('基线校准中','Calibrating'):t('样本不足','Low sample'),unknown:t('未知','Unknown')}[p.signal]
}
export function DialSummary(){
  const s=useDial(), [show,set]=useState(false)
  if(!s.enabled)return null
  const valid=!expired(s), alert=warning(s)
  const summary=!valid?(s.loading?t('更新中','Updating'):t('暂无新数据','Unavailable')):
    alert?t('异常','Alert'):s.status?.stale?t('数据过期','Stale'):
    s.status?.products.some(p=>p.signal==='watch')?t('偏低观察','Watch'):
    s.status?.products.some(p=>p.signal==='normal')?t('未见异常','No alert'):t('样本不足','Low sample')
  return <section className="md-strip">
    <div className="md-line"><button type="button" aria-expanded={show} onClick={()=>set(!show)}>
      <ChevronRight size={13}/>{t('模型状态','Model health')}<span className={alert?'md-warn':''}>{summary}</span>
    </button>{source()}</div>
    {show&&<><div className="md-mini"><span>{t('平台','Platform')}</span><span>{t('官方服务','Official')}</span><span>{t('群体实测','Group signal')}</span></div>
      {s.status?.products.map(p=><div className="md-mini" key={p.id}><b>{platforms[p.id]}</b>
        <span>{valid?official(p):'—'}</span><span>{valid?signal(p,s.status?.stale):'—'} {valid&&!s.status?.stale&&p.full!=null&&pct(p.full)}</span>
      </div>)}
      <button className="md-link" onClick={()=>void window.clef.modelDial('open')}>{t('查看模型评测','View insights')} →</button></>}
  </section>
}
export function Bars({row,labels=axes()}:{row:Configuration;labels?:string[]}){
  return <div className="md-bars">{row.axes.map((v,i)=><div key={i}><span>{labels[i]}</span>
    <i><i style={{width:(v??0)+'%'}}/></i><b>{number(v)}</b></div>)}</div>
}

let selected:string|undefined
export function takeComparison(){const id=selected;selected=undefined;return id}
export function useEvidence(route?:TaskRoute){
  const s=useDial()
  if(!s.enabled||!route)return
  const id=platformFor(route.route.kind==='native'?route.route.driver:undefined)
  const product=s.status?.products.find(p=>p.id===id)
  return {
    score:(model:string,effort?:string)=>{
      const row=matchScore(s.board,model,effort)
      return row?<span className="md-badge" title={'ModelDial · '+row.effort+' · '+row.route}>{number(row.score)}</span>:null
    },
    card:(model?:string,effort?:string):ReactNode=><Evidence row={matchScore(s.board,model,effort)} state={s} product={product} native={!!id}/>,
  }
}
function Evidence({row,state,product,native}:{row?:Configuration;state:DialState;product?:Health;native:boolean}){
  useEffect(()=>{void window.clef.modelDial('benchmarks')},[])
  return <aside className="md-evidence md-scope">
    <div className="md-line"><b>{t('五轴评测','Benchmark')}</b>{source('leaderboard/coding')}</div>
    {row?<><div className="md-line"><span>{row.name} · {row.effort}</span><b className="md-score">{number(row.score)}</b></div>
      <Bars row={row}/><small>{duration(row)}　{cost(row)} · {row.route}</small></>:
      <p>{state.loading?t('正在读取评测…','Loading…'):t('此模型与档位暂无对应成绩','No exact benchmark for this configuration')}</p>}
    {!native&&<small>{t('自定义线路，仅供参考','Custom route · reference only')}</small>}
    {state.failed.board&&<small>{t('刷新失败 · 缓存','Refresh failed · cached')}</small>}
    {product&&!expired(state)&&<div className="md-line"><small>{t('群体实测','Group')} · {signal(product,state.status?.stale)}</small>{source()}</div>}
    <button type="button" className="md-action" onClick={e=>{
      selected=row?.id
      e.currentTarget.closest<HTMLElement>('.model-panel')?.hidePopover()
      void window.clef.modelDial('open')
    }}>{row?t('加入模型对比','Compare model'):t('查看模型评测','View insights')}</button>
  </aside>
}
