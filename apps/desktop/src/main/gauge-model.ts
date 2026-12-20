import { meterPhase, phaseLabel, pinnedQuota, pinnedWindow, quotaName, quotaPercent, runningCount, trafficRates } from '../metric-sources'
import type { MetricSnapshot } from '../ports'

const compact = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1}).format
const scaleFor = {small: 0.88, medium: 1, large: 1.2}
const rateLabel = (value: number) => value >= 10000 ? compact(value) : String(Math.round(value))

// Only presentation data crosses into the floating window. The same snapshot
// drives the menu bar, including stale quota handling and silent tool calls.
export function gaugeModel(s: MetricSnapshot, en: boolean, expanded: boolean) {
  const {settings, today} = s
  const scale = scaleFor[settings.gaugeSize] ?? 1
  const q = pinnedQuota(s.quotas, settings.pin)
  const period = q?.window ?? pinnedWindow(settings.pin)
  const remaining = !q || q.stale || q.usedPercent == null ? null : quotaPercent(q.usedPercent, 'remaining')
  const quotaLabel = period === 'weekly' ? (en ? '7d left' : '周剩余') :
    period === '5h' ? (en ? '5h left' : '5h 剩余') : (en ? 'Quota left' : '剩余额度')
  const source = q ? quotaName(q) : settings.pin ? (en ? 'Pinned quota unavailable' : '固定额度暂无记录') : ''
  const phase = meterPhase(s)
  const traffic = !settings.network ? null : s.networkReady ? trafficRates(s.traffic) :
    s.networkError ? ['—', '—'] : ['…', '…']
  const agents = expanded ? s.agents.map(a => ({
    name: a.title || a.provider || 'Clef',
    model: [a.model || a.provider, a.effort].filter(Boolean).join(' · '),
    phase: a.phase ?? 'generating',
    status: phaseLabel(a.phase ?? 'generating', en),
    rate: a.rate > 0 ? rateLabel(a.rate) : '—',
  })) : []
  // Fixed row heights keep geometry stable while the numbers change.
  const listHeight = 35 * Math.min(agents.length, 3)
  const height = 124 + (traffic ? 25 : 0) + (expanded ? 74 + listHeight : 0)
  return {
    en, expanded, scale, height, listHeight, agents, traffic,
    animate: settings.animate && phase !== 'idle',
    phase, status: phaseLabel(phase, en), running: runningCount(s), rate: rateLabel(s.rate),
    trend: s.trend.slice(-40), cpu: s.cpu, memory: s.memory, remaining, quotaLabel, source,
    input: compact(today.input), output: compact(today.output), peak: s.peak ? rateLabel(s.peak) : '—',
  }
}
export type GaugeModel = ReturnType<typeof gaugeModel>

type Rect = { x:number; y:number; width:number; height:number }
export function gaugeSize(model: GaugeModel) {
  return {width: Math.ceil(220 * model.scale) + 24, height: Math.ceil(model.height * model.scale) + 24}
}

// Keep the user's chosen display and anchor the side nearest its edge.
export function gaugeBounds(area: Rect, size: Pick<Rect, 'width'|'height'>, previous?: Rect) {
  const left = previous ? previous.x + (previous.x + previous.width / 2 > area.x + area.width / 2 ? previous.width - size.width : 0)
    : area.x + area.width - size.width - 14
  const top = previous ? previous.y + (previous.y + previous.height / 2 > area.y + area.height / 2 ? previous.height - size.height : 0)
    : area.y + area.height - size.height - 115
  return {
    ...size,
    x: Math.max(area.x, Math.min(left, area.x + area.width - size.width)),
    y: Math.max(area.y, Math.min(top, area.y + area.height - size.height)),
  }
}
