import { useEffect, useState } from 'react'
import { RefreshCw, Search, X } from '@clef/desktop-ui'
import { expired, platforms, type Board, type Configuration, type DialState, type Platform, type Point, type Profile } from '../modeldial'
import { Bars, axes, cost, duration, number, official, pct, signal, source, takePlatform, useDial } from './modeldial-view'
import { useSetup } from './task'
import { useModelCatalog } from './model-catalog'
import type { Route } from '../ports'
import { t } from './language'

const stamp=(ms?:number)=>ms?new Date(ms).toLocaleString(document.documentElement.lang,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—'
const levels=['low','medium','high','xhigh','max']
function configurations(b:Board,model:string){
  return b.entries.filter(r=>r.model===model).sort((a,c)=>levels.indexOf(a.effort)-levels.indexOf(c.effort))
}
function Config({board:b,row,set}:{board:Board;row:Configuration;set:(r:Configuration)=>void}){
  const models=Array.from(new Map(b.entries.map(r=>[r.model,r.name])))
  const rows=configurations(b,row.model)
  return <div className="md-config">
    <select aria-label={t('模型','Model')} value={row.model} onChange={e=>{
      const list=configurations(b,e.target.value)
      set(list.find(v=>v.effort===row.effort)??list.find(v=>b.ranking.some(i=>i.id===v.id))??list[0])
    }}>{models.map(([id,name])=><option value={id} key={id}>{name}</option>)}</select>
    <select aria-label={t('思考强度','Effort')} value={row.id} onChange={e=>set(rows.find(v=>v.id===e.target.value)!)}>
      {rows.map(v=><option key={v.id} value={v.id}>{v.effort}{rows.some(r=>r.id!==v.id&&r.effort===v.effort)?' · '+v.route:''}</option>)}
    </select></div>
}
const family=(id:string)=>/^(openai\/)?gpt-/.test(id)?'GPT':/^(anthropic\/)?claude-/.test(id)?'Claude':/^(google\/)?gemini-/.test(id)?'Gemini':''
type Select=(ids:string[],compare?:boolean)=>void
function Ranking({b,ids,choose}:{b:Board;ids:string[];choose:Select}){
  const [brand,filter]=useState(''),[query,search]=useState(''),[price,toggle]=useState(false)
  const [detail,inspect]=useState<Configuration>()
  const rows=(b.ranking.length?b.ranking.flatMap(a=>{
    const entry=b.entries.find(r=>r.id===a.id)
    return entry?[{entry,rank:String(a.rank).padStart(2,'0')}]:[]
  }):b.entries.map(entry=>({entry,rank:'—'}))).filter(({entry:r})=>
    (!brand||brand===family(r.model))&&(r.name+' '+r.model).toLowerCase().includes(query.trim().toLowerCase()))
  const pick=(id:string)=>choose(ids.includes(id)?ids.filter(v=>v!==id):[...ids.slice(-1),id])
  return <>
    <div className="md-line md-controls">
      <div className="md-group">{['','GPT','Claude','Gemini'].map(v=><button aria-pressed={brand===v} key={v} onClick={()=>filter(v)}>{v||t('全部','All')}</button>)}</div>
      <label className="md-search"><Search size={14}/><input type="search" placeholder={t('搜索模型','Find a model')} value={query} onChange={e=>search(e.target.value)}/></label>
      <select value={Number(price)} aria-label={t('展示指标','Metrics')} onChange={e=>toggle(e.target.value==='1')}>
        <option value="0">{t('五轴评分','Five axes')}</option><option value="1">{t('耗时与费用','Time & cost')}</option></select>
    </div>
    {!b.ranking.length&&<p className="md-warn">{t('暂未匹配到同一批次的榜单，仅列出配置成绩。','Official order unavailable. Showing configurations only.')}</p>}
    <div className="md-card md-table" data-cost={price}><div className="md-row md-heading">
      <span/><span>#</span><span>{t('模型 / 思考强度','Model / effort')}</span><span>{t('综合分','Score')}</span>
      {(price?[t('评测耗时','Time'),t('参考费用','Est. cost')]:axes()).map(v=><span key={v}>{v}</span>)}
    </div>
    {rows.map(({entry:r,rank})=><div key={r.id} className="md-row" data-picked={ids.includes(r.id)}>
      <input type="checkbox" checked={ids.includes(r.id)} aria-label={t('对比 ','Compare ')+r.name+' '+r.effort} onChange={()=>pick(r.id)}/>
      <small>{rank}</small><button className="md-model" onClick={()=>inspect(r)} title={r.model+' · '+r.route}><b>{r.name}</b><small>{r.effort}</small></button>
      <b className="md-score">{number(r.score)}</b>{(price?[duration(r),cost(r)]:r.axes.map(number)).map((v,i)=><span key={i}>{v}</span>)}
    </div>)}
    {!rows.length&&<p>{t('未找到相关模型','No matching models')}</p>}
    </div>
    <div className="md-line md-picks"><small>{t('已选','Selected')} {ids.length}/2</small>
      {ids.map(id=><button key={id} className="md-pill" onClick={()=>pick(id)}>{b.entries.find(v=>v.id===id)?.name}<X size={12}/></button>)}
      <button className="md-action primary" disabled={ids.length!==2} onClick={()=>choose(ids,true)}>{t('对比模型','Compare')}</button>
    </div>
    <small>{price?t('评测费用为估算值，与个人账单无关。','Estimated benchmark costs only.'):t('保留榜单原始顺序，点击模型可查看不同档位。','Published order. Click a model to explore efforts.')}</small>
    {detail&&<div className="md-overlay" onClick={()=>inspect(undefined)}><section role="dialog" aria-modal="true" className="md-card md-detail" onClick={e=>e.stopPropagation()}>
      <div className="md-line"><b>{t('评测详情','Results')}</b><button aria-label={t('关闭','Close')} onClick={()=>inspect(undefined)}><X size={17}/></button></div>
      <Config board={b} row={detail} set={inspect}/><div className="md-line"><small>{detail.route}</small><b className="md-score">{number(detail.score)}</b></div>
      <Bars row={detail}/><div className="md-line"><span>{duration(detail)} · {cost(detail)}</span>{source('leaderboard/coding')}</div>
      <button className="md-action" onClick={()=>{choose([...ids.filter(i=>i!==detail.id).slice(-1),detail.id]);inspect(undefined)}}>{t('加入对比','Add to comparison')}</button>
    </section></div>}
  </>
}
function Compare({b,ids,choose}:{b:Board;ids:string[];choose:Select}){
  const list=ids.map(id=>b.entries.find(v=>v.id===id)!).filter(Boolean)
  const fallback=[...b.ranking.map(v=>b.entries.find(r=>r.id===v.id)!),...b.entries].filter(Boolean)
  for(const row of fallback)if(list.length<2&&!list.includes(row))list.push(row)
  if(list.length<2)return <p>{t('暂无可比配置','No comparable entries')}</p>
  return <>
    <div className="md-grid">{list.map((row,i)=><div className="md-card md-block" key={i}>
      <Config board={b} row={row} set={next=>choose(list.map((v,j)=>i===j?next.id:v.id),true)}/>
      <div className="md-line"><small>{row.route}</small><b className="md-total" style={{color:i?'var(--clef-green)':'var(--clef-accent)'}}>{number(row.score)}</b></div>
    </div>)}</div>
    <div className="md-card md-compare">{axes().map((name,i)=><div key={name}><span>{name}<small>{[25,20,25,15,15][i]}%</small></span>
      <div className="md-bars">{list.map((r,j)=><div key={j}><i><i style={{width:(r.axes[i]??0)+'%',background:j?'var(--clef-green)':'var(--clef-accent)'}}/></i><b>{number(r.axes[i])}</b></div>)}</div>
    </div>)}</div>
    <div className="md-card md-compare">{[duration,cost].map((format,i)=><div key={i}><span>{i?t('参考费用','Est. cost'):t('评测耗时','Duration')}</span>
      {list.map((v,j)=><b key={j}>{format(v)}</b>)}</div>)}</div>
    <small>{t('可对比同一模型的不同档位。费用与耗时仅代表该次评测。','Compare different efforts on the same model. Cost and time are for the benchmark run.')}</small>
  </>
}

function Trend({values}:{values:Point[]}){
  const [hover,set]=useState<number>()
  const x=(i:number)=>34+i*568/Math.max(values.length-1,1), y=(v:number)=>148-v*1.32
  const line=(key:'full'|'baseline')=>values.map((p,i)=>{
    const v=p[key]
    return v==null?'':(values[i-1]?.[key]==null?'M':'L')+x(i)+','+y(v)
  }).join(' ')
  const hit=hover==null?undefined:values[hover]
  return <div className="md-chart">
    <svg viewBox="0 0 632 178" role="img" aria-label={t('满血率走势','Full-strength trend')} onMouseLeave={()=>set(undefined)}>
      {[0,25,50,75,100].map(v=><g key={v}><text textAnchor="end" x="29" y={y(v)+4}>{v}%</text>
        <path stroke="var(--clef-line)" strokeDasharray="3 4" d={'M34 '+y(v)+' H602'}/></g>)}
      <path d={line('baseline')} fill="none" stroke="var(--clef-muted)" strokeDasharray="5 4" strokeWidth="1.5"/>
      <path d={line('full')} fill="none" stroke="var(--clef-accent)" strokeWidth="2.5" strokeLinejoin="round"/>
      {values.map((v,i)=><g key={i}>
        {v.full!=null&&<circle cx={x(i)} cy={y(v.full)} r={hover===i?5:3} fill={v.signal==='elevated'||v.signal==='watch'?'var(--clef-amber)':'var(--clef-accent)'}/>}
        {i%Math.ceil(values.length/4)===0&&<text x={x(i)} y="170" textAnchor="middle">{new Date(v.time).toLocaleString(document.documentElement.lang,values.length>25?{month:'numeric',day:'numeric'}:{hour:'2-digit',minute:'2-digit'})}</text>}
        <rect x={x(i)-284/(values.length-1||1)} width={568/(values.length-1||1)} height="155" fill="transparent" onMouseEnter={()=>set(i)}/>
      </g>)}
    </svg>
    <small>{hit?stamp(hit.time)+'　'+pct(hit.full)+' / '+pct(hit.baseline):t('实线为群体满血率，虚线为平时水平。橙点标记偏低时段，缺少样本时留空。','Solid line shows measured rates, dashed line shows baseline. Gaps indicate missing samples.')}</small>
  </div>
}
function Stability({s,initial}:{s:DialState;initial?:Platform}){
  const [platform,select]=useState(initial),[days,period]=useState(false),[all,expand]=useState(false)
  const status=s.status!,row=status.products.find(p=>p.id===platform)??status.products[0],stale=expired(s)||status.stale
  return <>
    <div className="md-line md-controls">
      <div className="md-group">{status.products.map(r=><button key={r.id} aria-pressed={r===row} onClick={()=>{select(r.id);expand(false)}}>
        {platforms[r.id]} {r.signal==='insufficient'&&<small>{signal(r,stale)}</small>}</button>)}</div>
      <label><input type="checkbox" checked={s.alerts} onChange={()=>void window.clef.modelDial(s.alerts?'mute':'notify')}/> {t('异常与恢复提醒','Alert & recovery')}</label>
    </div>
    <div className="md-card md-block">
      <div className="md-line md-controls">
        <div><small>{t('近 2 小时满血率','2h full-strength')}</small><div className="md-flex"><b className="md-total">{stale?'—':pct(row.full)}</b><span className="md-pill">{signal(row,stale)}</span></div></div>
        <div><small>{t('平时水平','Baseline')}</small><b>{stale?'—':pct(row.baseline)}</b></div>
        <div><small>{t('官方服务','Official service')}</small><b>{expired(s)?'—':official(row)}</b></div>
        <div className="md-group"><button aria-pressed={!days} onClick={()=>period(false)}>24h</button><button aria-pressed={days} onClick={()=>period(true)}>30d</button></div>
      </div>
      {(days?row.days:row.hours).some(p=>p.full!=null)?<Trend key={row.id+String(days)} values={days?row.days:row.hours}/>:
        <div className="md-empty">{signal(row,stale)}<small>{t('数据充足后展示趋势','Trend appears when sufficient data is available')}</small></div>}
      <div className="md-line"><small>{t('群体实测仅供参考，无法判断个人账号。','Group observations cannot diagnose individual accounts.')} · {stamp(status.observed)}</small>{source()}</div>
    </div>
    <div className="md-line"><h3>{t('近期异常','Recent incidents')} · {row.incidents.length}</h3>
      {row.incidents.length>3&&<button className="md-link" onClick={()=>expand(!all)}>{all?t('收起','Less'):t('全部记录','All events')}</button>}</div>
    {!!row.incidents.length&&<div className="md-card">
      <div className="md-event md-heading"><span>{t('发生时间','Started')}</span><span>{t('持续时间','Duration')}</span><span>{t('满血率 / 平时水平','Full / baseline')}</span><span>{t('状态','Status')}</span></div>
      {row.incidents.slice(0,all?undefined:3).map((v,i)=><div className="md-event" key={i}><span>{stamp(v.time)}</span><span>{v.end>v.time?number((v.end-v.time)/3600000)+'h':'—'}</span><span>{pct(v.full)} / {pct(v.baseline)}</span><span>{v.recovered?t('已恢复','Recovered'):t('未确认恢复','Unconfirmed')}</span></div>)}
    </div>}
  </>
}

type Open=(route:Route)=>void
function Draft({worker,open,back}:{worker:Configuration;open:Open;back:()=>void}){
  const {setup}=useSetup()
  const driver=({GPT:'codex',Claude:'claude',Gemini:'gemini'} as Record<string,string>)[family(worker.model)]
  const route=setup?.routes.find(r=>r.route.kind==='native'&&r.route.driver===driver)
  const {models,status}=useModelCatalog(route,!!route)
  const available=route&&!status.failed&&!status.loading&&models.some(r=>!r.builtin&&r.id===worker.model&&r.efforts.includes(worker.effort))
  return <div className="md-overlay"><div role="dialog" aria-modal="true" className="md-card md-detail">
    <h2>{t('预览派发配置','Preview delegation')}</h2>
    {[[t('执行端','Provider'),route?.name??'—'],[t('子会话模型','Worker model'),worker.model],[t('思考强度','Effort'),worker.effort],[t('权限','Permissions'),t('沿用执行端设置','Provider defaults')]].map(([k,v])=><div className="md-line" key={k}><small>{k}</small><b>{v}</b></div>)}
    <small>{available?t('仅填入新聊天草稿。发送时需再次确认派发，主会话设置保持不变。','Draft only. Confirm again before delegating. Main settings stay unchanged.'):
      status.loading?t('核对本机模型目录…','Checking local catalog…'):t('本机原生执行端尚未确认此模型和档位，暂时仅供参考。','Exact native model and effort unavailable. Reference only.')}</small>
    <div className="md-line"><button className="md-action" onClick={back}>{t('返回','Back')}</button>
      <button className="md-action primary" disabled={!available} onClick={()=>{if(available)open({panel:'new',query:'派发 @'+route.id+' 子会话 ',worker:{routeId:route.id,model:worker.model,effort:worker.effort}})}}>{t('带入草稿','Use in draft')}</button></div>
  </div></div>
}
function Plans({profiles,open}:{profiles:Profile[];open:Open}){
  const [index,set]=useState(0),[preview,show]=useState(false)
  const profile=profiles[index]??profiles[0]
  return <>
    <div className="md-line"><h3>{t('主会话与子会话','Coordinator and worker')}　<small>{t('三轴评测','Three-axis')}</small></h3>{source('agent#api',t('搭配依据','Source'))}</div>
    <div className="md-grid plans">{profiles.map((p,i)=><button key={p.id} aria-pressed={p===profile} className="md-card md-block" onClick={()=>set(i)}>
      <b>{{balanced:t('综合平衡','Balanced'),quality:t('质量优先','Quality'),value:t('性价比优先','Value')}[p.id]}</b>
      <small>{{balanced:t('兼顾质量与效率','Quality and speed'),quality:t('优先考虑任务质量','Prioritize quality'),value:t('降低子任务成本','Reduce worker cost')}[p.id]}</small>
    </button>)}</div>
    <div className="md-grid">{[profile.main,profile.worker].map((r,i)=><section className="md-card md-block" key={i}>
      <div className="md-line"><b>{i?t('子会话','Worker'):t('主会话','Coordinator')}</b><small>{i?t('执行与验证','Execute & verify'):t('规划与验收','Plan & review')}</small></div>
      <div className="md-line"><b>{r.model}</b><span className="md-pill">{r.effort}</span><b className="md-score">{number(r.score)}</b></div>
      <Bars row={r} labels={[t('后端','Backend'),t('前端','Frontend'),t('知识','Knowledge')]}/>
      <small>{r.route} · {duration(r)} · {cost(r)}</small>
    </section>)}</div>
    <p>{profile.fallback&&t('子会话使用备选配置。','Fallback worker. ')}{t('推荐依据单模型三轴成绩，组合效果未经联合实测。','Based on individual three-axis benchmarks. Pair performance is untested.')}</p>
    <div className="md-line"><small>{t('仅提供建议，保留现有模型及权限。','Advisory only. Model defaults and permissions are preserved.')}</small>
      <button className="md-action primary" onClick={()=>show(true)}>{t('预览派发配置','Preview worker')}</button></div>
    {preview&&<Draft worker={profile.worker} open={open} back={()=>show(false)}/>}
  </>
}

export default function ModelDial({open}:{open:Open}){
  const s=useDial()
  const [platform]=useState(takePlatform)
  const [tab,select]=useState(platform?2:0)
  const [pair,set]=useState<string[]>([])
  const [message,report]=useState('')
  useEffect(()=>{if(s.enabled)void window.clef.modelDial('benchmarks')},[s.enabled])
  useEffect(()=>{if(s.loading)report('')},[s.loading])
  const key=tab===2?'status':tab===3?'advice':'board'
  const ids=pair.filter(id=>s.board?.entries.some(r=>r.id===id))
  const choose:Select=(next,compare)=>{set(next);if(compare)select(1)}
  return <div className="md-scope md-page">
    <div className="md-line"><h1>{t('模型评测','Model insights')}</h1>
      <div className="md-flex">{s.enabled&&<button className="md-action" disabled={s.loading} onClick={()=>void window.clef.modelDial('refresh').then(r=>{if(!r.loading)report(t('一分钟内已刷新','Updated within the past minute'))})}><RefreshCw size={14}/>{s.loading?t('更新中','Updating'):t('刷新','Refresh')}</button>}
        <label><input type="checkbox" checked={s.enabled} onChange={()=>void window.clef.modelDial(s.enabled?'disable':'enable')}/> ModelDial</label></div>
    </div>
    {!s.enabled?<div className="md-card md-block"><h2>{t('查看公开评测与服务状态','Public benchmarks and service health')}</h2>
      <p>{t('开启后，电脑每 15 分钟匿名读取一次监测摘要，按需读取榜单和编排推荐。不会发送会话、账号或密钥。关闭后清除本机评测缓存。','Fetch public status every 15 minutes and benchmarks on demand. No chats, accounts or keys are sent. Turning off clears the cache.')}</p>
      <div className="md-line">{source('data-license',t('数据使用说明','Data license'))}<button className="md-action primary" onClick={()=>void window.clef.modelDial('enable')}>{t('开启模型评测','Enable insights')}</button></div></div>:<>
      <nav className="md-tabs">{[t('能力榜单','Leaderboard'),t('模型对比','Compare'),t('稳定监测','Stability'),t('编排推荐','Orchestration')].map((name,i)=><button key={i} aria-pressed={tab===i} onClick={()=>select(i)}>{name}</button>)}</nav>
      <div className="md-line"><small>{s.failed[key]?t('更新失败 · 以下为缓存','Refresh failed · cached'):message||t('更新于','Updated')} {stamp(s.updated[key])} {tab<2&&s.board?' · '+s.board.batch:''}</small>
        {source(tab===2?'status':tab===3?'agent#api':'leaderboard/coding')}</div>
      {!s[key]?<div className="md-empty">{s.loading?t('正在载入…','Loading…'):t('暂无数据，请稍后刷新','Data unavailable. Try refreshing later.')}</div>:
        tab===0?<Ranking b={s.board!} ids={ids} choose={choose}/>:tab===1?<Compare b={s.board!} ids={ids} choose={choose}/>:
          tab===2?<Stability s={s} initial={platform}/>:<Plans profiles={s.advice!.profiles} open={open}/>}
      <div className="md-line"><small>{tab===2?t('每 15 分钟更新 · 仅访问公开摘要','Every 15 minutes · Public summary only'):'ModelDial · CC BY 4.0 · '+stamp(tab===3?s.advice?.published:s.board?.published)}</small>{source('data-license',t('数据许可','License'))}</div>
    </>}
  </div>
}
