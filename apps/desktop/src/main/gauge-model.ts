import { gaugeDiameter, meterPhase, phaseLabel, pinnedQuota, pinnedWindow, quotaName, quotaPercent, runningCount, trafficRates } from '../metric-sources'
import type { MetricSnapshot } from '../ports'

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

export function panelLayout(area:Rect, dial:Rect, count:number, detail:boolean, page:number) {
  const right = dial.x + dial.width / 2 >= area.x + area.width / 2
  const above = dial.y + dial.height / 2 >= area.y + area.height / 2
  const edge = right ? dial.x + dial.width - 12 : dial.x + 12
  const room = right ? edge - area.x : area.x + area.width - edge
  const widths = [420,444,782,1102,1310]
  let columns = detail ? Math.min(4,count) : 0
  while (columns > 1 && widths[columns] > room) columns--
  const width = Math.min(room, !detail && count ? 500 : widths[columns])
  const top = above ? dial.y + 4 : dial.y + dial.height - 4
  const available = above ? top - area.y : area.y + area.height - top
  const height = Math.min(available, columns ? columns === 1 ? 644 : 604 : 134 + count * 72)
  const start = columns ? Math.min(page, Math.ceil(count / columns)-1) * columns : 0
  return {
    bounds:{ x:right ? edge-width : edge, y:above ? top-height : top, width, height },
    columns, start, end:columns ? Math.min(count,start+columns) : count, count,
  }
}
export type Card = {
  key:number; open:boolean; title:string; source:string; model:string; rate:string; elapsed:string
  phase:'generating'|'tool'|'waiting'|'completed'|'failed'|'stopped'
  status:string; progress:string; note:string
  user:string; earlier:string; answer:string
  steps:{approved?:boolean; title:string; status:string; command:boolean}[]
}
export type PanelModel = Omit<ReturnType<typeof panelLayout>,'bounds'> & {stats:GaugeModel; cards:Card[]}
