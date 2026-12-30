import { metricSources, gaugeDiameter, meterPhase, phaseLabel, pinnedQuota, pinnedWindow, quotaName, quotaPercent, runningCount, trafficRates } from './metric-sources'
import type { MetricSnapshot } from './types'
import type { UsageReport } from '@clef/contracts'
import type { CardBody, GaugeFeed } from './gauge-feed'
import { localDay } from './meter'

const compact = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1}).format
const rateLabel = (value: number) => value >= 10000 ? compact(value) : String(Math.round(value))

// Only presentation data crosses into the floating window. The same snapshot
// drives the menu bar, including stale quota handling and silent tool calls.
export function gaugeModel(s: MetricSnapshot, en: boolean, expanded: boolean, alarm=false) {
  const {settings, today} = s
  const diameter = settings.gaugeSize
  const scale = diameter / gaugeDiameter.standard
  const minimal = diameter < 116
  const q = pinnedQuota(s.quotas, settings.pin)
  const period = q?.window ?? pinnedWindow(settings.pin)
  const remaining = !q || q.stale || q.usedPercent == null ? null : quotaPercent(q.usedPercent, 'remaining')
  const quotaLabel = period === 'weekly' ? (en ? '7d left' : '周剩余') :
    period === '5h' ? (en ? '5h left' : '5h 剩余') : (en ? 'Quota left' : '剩余额度')
  const dialQuota = period === 'weekly' ? '7d' : period === '5h' ? '5h' : (en ? 'Left' : '剩余')
  const source = q ? quotaName(q).slice(0,120) : settings.pin ? (en ? 'Pinned quota unavailable' : '固定额度暂无记录') : ''
  const phase = meterPhase(s)
  const dialStatus = en ? {generating:'Active', idle:'Idle', tool:'Tools', waiting:'Waiting'}[phase] : phaseLabel(phase, en)
  const traffic = !settings.network ? null : s.networkReady ? trafficRates(s.traffic) :
    s.networkError ? ['—', '—'] : ['…', '…']
  // No fixed speed limit. 100 tok/s is the midpoint, with room for faster concurrent sessions.
  const speed = Math.max(0, s.rate)
  return {
    en, expanded, alarm, dialQuota, dialStatus, diameter, scale, minimal, traffic,
    sweep: speed / (speed + 100),
    animate: settings.animate && phase !== 'idle',
    phase, status: phaseLabel(phase, en), running: runningCount(s), rate: rateLabel(s.rate),
    trend: s.trend.slice(-40), cpu: s.cpu, memory: s.memory, remaining, quotaLabel, source,
    input: compact(today.input), output: compact(today.output), peak: s.peak ? rateLabel(s.peak) : '—',
  }
}
export type GaugeModel = ReturnType<typeof gaugeModel>

type Rect = { x:number; y:number; width:number; height:number }
export function gaugeSize(model: GaugeModel) {
  return {width: model.diameter + 24, height: model.diameter + 24}
}

// Keep the user's chosen display and anchor the side nearest its edge.
export function gaugeBounds(area: Rect, size: Pick<Rect, 'width'|'height'>, previous?: Rect) {
  const alignRight = (!previous || previous.x + previous.width / 2 > area.x + area.width / 2)
  const above = (!previous || previous.y + previous.height / 2 > area.y + area.height / 2)
  const left = previous ? previous.x + (alignRight ? previous.width - size.width : 0)
    : area.x + area.width - size.width - 14
  const top = previous ? previous.y + (above ? previous.height - size.height : 0)
    : area.y + area.height - size.height - 115
  return {
    ...size, alignRight, above,
    x: Math.max(area.x, Math.min(left, area.x + area.width - size.width)),
    y: Math.max(area.y, Math.min(top, area.y + area.height - size.height)),
  }
}

export function panelContains(bounds:Rect, point:{x:number;y:number}) {
  return point.x>=bounds.x && point.x<bounds.x+bounds.width && point.y>=bounds.y && point.y<bounds.y+bounds.height
}

export function panelUsage(s:MetricSnapshot, report:UsageReport|undefined, now:number) {
  const date=new Date(now)
  const today=localDay(now)
  const start=date.setHours(0,0,0,0)
  const end=date.setDate(date.getDate()+1)
  const sources=new Map<string,number>()
  function record(name:string,n:number) {
    if (n>0) sources.set(name,(sources.get(name) ?? 0)+n)
  }
  for (const t of report?.turns ?? []) {
    if (!t.updatedAt || t.updatedAt<start || t.updatedAt>=end) continue
    const name=metricSources[t.routeId as keyof typeof metricSources]?.[0] ?? t.routeId
    record(name,(t.input ?? 0)+(t.output ?? 0))
  }
  for (const [name,t] of Object.entries(s.data.daily[today] ?? {})) record(name,t.input+t.output)
  const total=s.today.input+s.today.output
  const providers=[...sources].sort((a,b)=>b[1]-a[1]).map(([name,value])=>({name,share:Math.round(100*value/total)}))
  const days=Array.from({length:7},(_,i)=>{
    const d=new Date(start)
    d.setDate(d.getDate()+i-6)
    const t=s.history[localDay(d.getTime())]
    return {day:d.getDay(),value:t?t.input+t.output:0}
  })
  return {providers,total:compact(total),days:days.some(d=>d.value)?days:[]}
}

export function panelQuotas(s:MetricSnapshot) {
  const rows=new Map<string,{name:string; windows:{period:string; left:number; reset:number|null}[]}>()
  for (const q of s.quotas) {
    if (q.stale || q.usedPercent==null) continue
    const name=quotaName(q)
    if (!rows.has(name)) rows.set(name,{name,windows:[]})
    rows.get(name)!.windows.push({period:q.window,left:quotaPercent(q.usedPercent,'remaining'),reset:q.resetsAt})
  }
  const quotas=[...rows.values()]
  for (const q of quotas) q.windows.sort((a,b)=>a.period.localeCompare(b.period))
  return quotas
}

export type PanelMode = 'live'|'info'
type Blocks = {quotas:number; lines:number; results:number; requests:number; providers:number; week:boolean}
export function panelLayout(area:Rect, dial:Rect, count:number, mode:PanelMode, b:Blocks) {
  const right = dial.x + dial.width / 2 >= area.x + area.width / 2
  const above = dial.y + dial.height / 2 >= area.y + area.height / 2
  const edge = right ? dial.x + dial.width - 12 : dial.x + 12
  const columns = mode==='live' ? Math.min(4,count) : 0
  const width = Math.min(area.width,mode==='info'?500:[420,420,744,1036,1216][columns])
  const x = Math.max(area.x,Math.min(right ? edge-width : edge,area.x+area.width-width))
  const top = above ? dial.y + 4 : dial.y + dial.height - 4
  const available = above ? top - area.y : area.y + area.height - top
  const info=122+Math.min(2,b.requests)*124+(b.requests>2?32:0)+(b.quotas?51+46*b.quotas:0)
    +(b.lines?39+43*b.lines+21*b.results:0)+(b.providers?71+Math.ceil(b.providers/3)*20:0)+(b.week?123:0)
  const live=count ? Math.max(458,Math.min(506,Math.round(area.height*.55)))+14+(count>columns?10:0) : 100
  const height=Math.min(available,52+(mode==='live'?live:info))
  return {bounds:{x,y:above ? top-height : top,width,height},mode,columns,count}
}
export type Card = {
  rev:number; bodyRev:number; detail:boolean; reuseBody?:boolean
  key:number; open:boolean; title:string; source:string; model:string; rate:string; elapsed:string
  phase:'generating'|'tool'|'waiting'|'completed'|'failed'|'stopped'
  status:string; progress:string; body?:CardBody; placeholder?:string
}

export function cardUpdates(cards:Card[], sent:Map<number,number>) {
  const updates=cards.map(card=>card.body && sent.get(card.key)===card.bodyRev ?
    {...card,body:undefined,reuseBody:true} : card)
  sent.clear()
  for (const card of cards) if (card.body) sent.set(card.key,card.bodyRev)
  return updates
}

export type PanelModel = Omit<ReturnType<typeof panelLayout>,'bounds'> & ReturnType<GaugeFeed['sections']> & {
  stats:GaugeModel; cards:Card[]; quotas:ReturnType<typeof panelQuotas>; usage?:ReturnType<typeof panelUsage>
  pinned:boolean
}
