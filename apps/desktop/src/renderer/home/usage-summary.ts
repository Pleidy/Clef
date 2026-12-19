import { quotaPercent } from '../../metric-sources'
import type { UsageReport } from '@clef/contracts'
import type { SessionRow, NativeStats } from '../../ports'

type Turn = Pick<UsageReport['turns'][number], 'turnId' | 'routeId' | 'updatedAt' | 'durationMs' | 'reasoning' | 'input' | 'output' | 'cacheRead' | 'estimatedUsd' | 'billedUsd'>
type Row = Pick<SessionRow, 'turnId' | 'updatedAt' | 'state'>

export function usageSummary(rows: Row[], turns: Turn[], today: boolean, now = new Date(), external?: NativeStats) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
  const isToday = (at?: number | null) => at != null && at >= start && at < end
  const rowByTurnId = new Map(rows.map(row => [row.turnId, row]))
  let completed = 0, failed = 0
  for (const row of rows) {
    if (today && !isToday(row.updatedAt)) continue
    if (row.state === 'completed') completed++
    if (row.state === 'failed') failed++
  }
  const successRate = completed + failed > 0 ? Math.round(completed * 100 / (completed + failed)) : null
  let todayTokens = 0, totalTokens = 0, coverage = 0, count = 0
  let input = 0, output = 0, cacheRead = 0, cacheCoverage = 0, timed = 0
  let reasoning: number | null = null, durationMs: number | null = null, cost: number | null = null
  const byRoute = new Map<string, number>()
  for (const turn of turns) {
    const used = (turn.input ?? 0) + (turn.output ?? 0)
    const inDay = isToday(turn.updatedAt ?? rowByTurnId.get(turn.turnId)?.updatedAt ?? null)
    totalTokens += used
    if (inDay) todayTokens += used
    if (today && !inDay) continue
    count++
    input += turn.input ?? 0
    output += turn.output ?? 0
    if (turn.input !== null || turn.output !== null) coverage++
    if (turn.cacheRead !== null) {
      cacheRead += turn.cacheRead
      cacheCoverage++
    }
    if (turn.reasoning !== null) reasoning = (reasoning ?? 0) + turn.reasoning
    if (turn.durationMs !== null) {
      durationMs = (durationMs ?? 0) + turn.durationMs
      timed++
    }
    const price = turn.billedUsd ?? turn.estimatedUsd
    if (price !== null) cost = (cost ?? 0) + price
    if (used > 0) byRoute.set(turn.routeId, (byRoute.get(turn.routeId) ?? 0) + used)
  }
  for(const [day,sources] of Object.entries(external?.daily??{})){
    const current=isToday(new Date(day+'T12:00:00').getTime())
    for(const [id,values] of Object.entries(sources)){
      const used=values.input+values.output
      totalTokens+=used
      if(current)todayTokens+=used
      if(today&&!current)continue
      input+=values.input
      output+=values.output
      cacheRead+=values.cache
      if(values.cache)cacheCoverage++
      if(values.reasoning)reasoning=(reasoning??0)+values.reasoning
      const route=id==='Codex'?'codex':id==='Claude Code'?'claude':id
      byRoute.set(route,(byRoute.get(route)??0)+used)
    }
  }
  const tokens = today ? todayTokens : totalTokens
  const providers = Array.from(byRoute, ([id, used]) => ({
    id, tokens: used, share: tokens > 0 ? Math.round(used * 100 / tokens) : 0
  })).sort((a, b) => b.tokens - a.tokens)
  return {
    completed, failed, successRate, tokens, todayTokens, totalTokens, input, output, cacheRead, cacheCoverage,
    freshInput: Math.max(0, input - cacheRead),
    cacheHitRate: input > 0 && cacheCoverage > 0 ? Math.min(100, Math.round(cacheRead * 100 / input)) : null,
    reasoning, durationMs, avgDurationMs: durationMs === null ? null : durationMs / timed, count, coverage, cost, providers
  }
}

export function quotaSummary(q: Pick<UsageReport['quotas'][number], 'usedPercent' | 'resetsAt'>, now: number) {
  return {
    remaining: q.usedPercent === null ? null : quotaPercent(q.usedPercent,'remaining'),
    minutes: q.resetsAt === null ? null : Math.max(0, Math.ceil((q.resetsAt - now) / 60000))
  }
}

type Translate = (zh: string, en: string) => string

export function windowLabel(window: string, t: Translate) {
  if (window === 'pool') return t('共享额度', 'Shared')
  if (window === 'weekly') return t('周额度', 'Weekly')
  if (window === '5h') return t('5h 窗口', '5h window')
  return window
}

export function resetLabel(minutes: number | null, t: Translate) {
  if (minutes === null) return null
  if (minutes < 60) return `${minutes}m ${t('后重置', 'reset')}`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h${minutes % 60 ? ' ' + minutes % 60 + 'm' : ''} ${t('后重置', 'reset')}`
  return `${Math.floor(minutes / 1440)}${t('天', 'd ')}${Math.floor((minutes % 1440) / 60)}${t('时后重置', 'h reset')}`
}

export const compactTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format

export function cleanSummary(text: string) {
  return text.replace(/^```.*$/gm, '').replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/\*\*|__|~~|`/g, '')
    .replace(/(\*|(?<!\w)_)(.+?)\1/g, '$2').replace(/\s+/g, ' ').trim()
}
