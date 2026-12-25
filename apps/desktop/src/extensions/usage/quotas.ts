import type { UsageReport } from '@clef/contracts'
import { quotaPercent } from './metric-sources'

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
