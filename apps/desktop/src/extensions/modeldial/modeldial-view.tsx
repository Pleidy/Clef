import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronRight } from '@clef/desktop-ui'
import { expired, matchScore, platforms, platformFor, tierSignal, warning, type DialCommand, type Configuration, type DialState, type Health, type Platform } from './types'
import type { TaskRoute } from '../../ports'
import { t } from '../../renderer/language'
import './modeldial.css'

export const dial=(command:DialCommand='read')=>window.clef.extension<DialState>('modeldial',command)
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
  if(!unsubscribe){
    const current=data
    unsubscribe=window.clef.onExtension('modeldial',receive)
    void dial().then(s=>{if(current===data)receive(s)}).catch(()=>{})
  }
  return ()=>{
    listeners.delete(update)
    if(!listeners.size){unsubscribe?.();unsubscribe=undefined}
  }
}
const inactive=()=>()=>{}
export function useDial(active=true){return useSyncExternalStore(active?subscribe:inactive,()=>data,()=>data)}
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
      <button className="md-link" onClick={()=>void dial('open')}>{t('查看模型评测','View insights')} →</button></>}
  </section>
}
export function Bars({row,labels=axes()}:{row:Configuration;labels?:string[]}){
  return <div className="md-bars">{row.axes.map((v,i)=><div key={i}><span>{labels[i]}</span>
    <i><i style={{width:(v??0)+'%'}}/></i><b>{number(v)}</b></div>)}</div>
}

let selected:Platform|undefined
export function takePlatform(){const id=selected;selected=undefined;return id}
export function useEvidence(route:TaskRoute|undefined, active:boolean){
  const s=useDial(active)
  if(!active||!s.enabled||!route)return
  const id=platformFor(route.route.kind==='native'?route.route.driver:undefined)
  return {
    score:(model:string,effort?:string)=>{
      const row=matchScore(s.board,model,effort)
      return row?<span className="md-badge" title={'ModelDial · '+row.effort+' · '+row.route}>{number(row.score)}</span>:null
    },
    card:(model?:string,effort?:string):ReactNode=><Evidence row={matchScore(s.board,model,effort)} state={s} platform={id}/>,
  }
}
function TierMonitor({state,platform}:{state:DialState;platform:Platform}){
  const reading=tierSignal(state,platform)
  const label={
    normal:t('平稳','Stable'),watch:t('略有偏低','Watch'),elevated:t('明显偏低','Elevated'),
    insufficient:t('样本不足','Low sample'),calibrating:t('基线校准中','Calibrating'),
    loading:t('更新中','Updating'),paused:t('监测暂停','Paused'),stale:t('数据过期','Stale'),
    unavailable:t('暂无数据','Unavailable'),
  }[reading.signal]
  return <div className="md-tier" role="status">
    <div className="md-line">
      <b>{platforms[platform]} {t('降智监测','tier check')}</b>
      <span data-signal={reading.signal}>{label}</span>
    </div>
    {reading.full!=null&&<div className="md-line">
      <span>{t('近 2 小时群体满血率','2h group full rate')} <b>{pct(reading.full)}</b></span>
      {reading.baseline!=null&&<span>{t('平时','Usual')} <b>{pct(reading.baseline)}</b></span>}
    </div>}
  </div>
}
function Evidence({row,state,platform}:{row?:Configuration;state:DialState;platform?:Platform}){
  useEffect(()=>{void dial('benchmarks')},[])
  const names=axes(), labels=[t('后端','Back'),t('前端','Front'),t('交付','Delivery'),t('审美','Design'),t('维护','Maint.')]
  return <aside className="md-evidence md-scope">
    <div className="md-line">
      <div className="md-flex">
        <b>{t('综合评分','Score')}</b>
        {row&&<b className="md-score">{number(row.score)}</b>}
        {row&&state.failed.board&&<small>{t('缓存','Cached')}</small>}
      </div>
      <button type="button" className="md-credit" title={t('在 Clef 中查看模型评测','View insights in Clef')} onClick={e=>{
        selected=platform
        e.currentTarget.closest<HTMLElement>('.model-panel')?.hidePopover()
        void dial('open')
      }}>ModelDial</button>
    </div>
    {row?<div className="md-axis-row">{labels.map((label,i)=>
      <span key={i} title={names[i]}>{label}<b>{number(row.axes[i])}</b></span>)}</div>:
      <p>{state.loading?t('读取中…','Loading…'):state.failed.board?t('评测暂不可用','Benchmark unavailable'):t('该档位暂无评分','No matching score')}</p>}
    {platform?<TierMonitor platform={platform} state={state}/>:<small>{t('此线路暂无降智监测，评分仅供参考','No tier data for this route. Reference score only.')}</small>}
  </aside>
}
