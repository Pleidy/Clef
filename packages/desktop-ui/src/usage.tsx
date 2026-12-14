import type { Turn } from '@clef/contracts'
import { ChartNoAxesColumn, ChevronDown } from 'lucide-react'
import { duration, appLocale, labels, Surface, type Appearance } from './ui.tsx'
import './usage.css'

export interface UsageProps extends Appearance {
  usage?: Turn['usage']
  elapsedMs?: number
  context?: { used: number; limit: number }
  quota?: { remaining: string; resetAt?: number }
  estimate?: string
  billed?: string
}

export default function Usage({ usage, elapsedMs, context, quota, estimate, billed, ...appearance }: UsageProps) {
  const { locale = appLocale() } = appearance
  const t = labels(locale)
  const unknown = t('未知', 'Unknown')
  const number = (value?: number) => value?.toLocaleString(locale) ?? unknown
  const time = (at?: number) => at == null ? unknown : new Date(at).toLocaleString(locale)
  const total = usage?.input != null && usage.output != null ? usage.input + usage.output : undefined
  const cells = [
    [t('输入', 'Input'), number(usage?.input)], [t('输出', 'Output'), number(usage?.output)],
    [t('缓存读取', 'Cache read'), number(usage?.cacheRead)], [t('缓存写入', 'Cache write'), number(usage?.cacheWrite)],
    [t('上下文', 'Context'), context ? number(context.used) + ' / ' + number(context.limit) : unknown],
    [t('用时', 'Duration'), elapsedMs == null ? unknown : duration(elapsedMs)],
    [t('估算费用', 'Estimated cost'), estimate ?? unknown], [t('账单', 'Billed'), billed ?? unknown],
  ]
  return <Surface className="du-usage" {...appearance}>
    <details>
      <summary className="du-row"><ChartNoAxesColumn />{t('本轮用量', 'Turn usage')}
        <span className="du-fill">{number(total)} tokens</span>
        {elapsedMs != null && duration(elapsedMs)}<ChevronDown />
      </summary>
      <div className="du-metrics">{cells.map(([name, value]) =>
        <div key={name}><span className="du-muted">{name}</span><strong>{value}</strong></div>)}</div>
      <footer className="du-row du-muted">
        <span className="du-fill">{t('剩余额度', 'Remaining')} {quota?.remaining ?? unknown} · {t('重置', 'Reset')} {time(quota?.resetAt)}</span>
        {usage?.source ?? unknown} · {time(usage?.updatedAt)}
      </footer>
    </details>
  </Surface>
}
