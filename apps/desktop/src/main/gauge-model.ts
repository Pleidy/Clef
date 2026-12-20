import { gaugeDiameter, meterPhase, phaseLabel, pinnedQuota, pinnedWindow, quotaName, quotaPercent, runningCount, trafficRates } from '../metric-sources'
import type { MetricSnapshot } from '../ports'

const compact = new Intl.NumberFormat('en', {notation: 'compact', maximumFractionDigits: 1}).format
const panelWidth = 232
const rateLabel = (value: number) => value >= 10000 ? compact(value) : String(Math.round(value))

// Only presentation data crosses into the floating window. The same snapshot
// drives the menu bar, including stale quota handling and silent tool calls.
export function gaugeModel(s: MetricSnapshot, en: boolean, expanded: boolean) {
  const {settings, today} = s
  const diameter = settings.gaugeSize
  const scale = diameter / gaugeDiameter.standard
  const minimal = diameter < 116
  const q = pinnedQuota(s.quotas, settings.pin)
  const period = q?.window ?? pinnedWindow(settings.pin)
  const remaining = !q || q.stale || q.usedPercent == null ? null : quotaPercent(q.usedPercent, 'remaining')
  const quotaLabel = period === 'weekly' ? (en ? '7d left' : '周剩余') :
    period === '5h' ? (en ? '5h left' : '5h 剩余') : (en ? 'Quota left' : '剩余额度')
  const dialQuota = period === 'weekly' ? quotaLabel :
    period === '5h' ? (en ? '5h left' : '5h 余') : (en ? 'Left' : '剩余')
  const source = q ? quotaName(q) : settings.pin ? (en ? 'Pinned quota unavailable' : '固定额度暂无记录') : ''
  const phase = meterPhase(s)
  const dialStatus = en ? {generating:'Active', idle:'Idle', tool:'Tools', waiting:'Waiting'}[phase] : phaseLabel(phase, en)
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
  const width = expanded ? panelWidth : diameter
  const height = diameter + (expanded ? 8 + 110 + listHeight + (minimal ? 36 : 0) + (traffic ? 23 : 0) : 0)
  // No fixed speed limit. 100 tok/s is the midpoint, with room for faster concurrent sessions.
  const speed = Math.max(0, s.rate)
  return {
    en, expanded, dialQuota, dialStatus, diameter, scale, minimal, width, height, listHeight, agents, traffic,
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
  return {width: model.width + 24, height: model.height + 24}
}

// Keep the user's chosen display and anchor the side nearest its edge.
export function gaugeBounds(area: Rect, size: Pick<Rect, 'width'|'height'>, previous?: Rect,
  anchor?: { alignRight: boolean; above: boolean }) {
  const alignRight = anchor?.alignRight ?? (!previous || previous.x + previous.width / 2 > area.x + area.width / 2)
  const above = anchor?.above ?? (!previous || previous.y + previous.height / 2 > area.y + area.height / 2)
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
