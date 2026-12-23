import { quotaPercent } from '../metric-sources'
import { MetricOptions, useMetrics } from './monitor'
import { useEffect, useRef, useState } from 'react'
import type { UsageReport } from '@clef/contracts'
import { Button, ChevronDown, ChevronRight, CircleAlert, Clock, Database, RefreshCw, Tag, useVisibleClock } from '@clef/desktop-ui'
import { admin, useTask } from './actions'
import { names, ProviderIcon, type List } from './models'
import { compactTokens, quotaSummary, resetLabel, windowLabel } from './home/usage-summary'
import { t } from './language'
import './settings-pages.css'

const date = (time: number) => new Date(time).toLocaleString(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' })
const exact = (n: number | null) => n === null ? '—' : n.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 8 })
const compact = (n: number | null) => n === null ? '—' : compactTokens(n)

function Quotas({ quotas }: Pick<UsageReport, 'quotas'>) {
  const ref = useRef<HTMLElement>(null)
  const now = useVisibleClock(ref, quotas.some(q => q.resetsAt !== null && !q.stale))
  return <section className="cf-card pref-rows" ref={ref}>
    {!quotas.length && <p className="quota">{t('尚未上报额度窗口，收到会话数据后会自动显示。', 'No quota windows reported yet. They appear when a session reports them.')}</p>}
    {[...Map.groupBy(quotas, q => q.routeId)].map(([route, windows]) => <div className="quota" key={route}>
      <div className="pref-row">
        <ProviderIcon id={route}/><b className="stretch">{Object.hasOwn(names, route) ? names[route as keyof typeof names] : route}</b>
        {[...new Set(windows.map(q => q.source))].map(source => <Tag key={source}>{source==='agy usage'?t('手动查询','Manual'):t('本地记录','Local')} · {source}</Tag>)}
      </div>
      <div className="quota-windows">{windows.map(q => {
        const { usedPercent: used, resetsAt } = q
        const { minutes } = quotaSummary(q, now)
        const stale = q.stale || minutes === 0
        const label = (q.family === route ? '' : q.family + ' · ') + windowLabel(q.window, t)
        return <div key={q.family + '/' + q.window} className={used === null ? '' : used > 90 ? 'negative' : used >= 70 ? 'warning' : 'positive'}>
          <div className="pref-row"><span className="stretch">{label}</span>
            {!stale && used !== null && <>
              <b>
                {t('已用 ', '')}{quotaPercent(used,'used')}%{t('', ' used')}
              </b>
              <small>{t('剩余 ', '')}{quotaPercent(used,'remaining')}%{t('', ' left')}</small>
            </>}
          </div>
          {!stale && used !== null && <progress aria-label={label} max={100} value={used}/>}
          {q.exhaustsAt && q.exhaustsAt > now && <small className="pref-row amber">{t('按现在的速度，大约 ', 'At this rate, quota runs out around ') + new Date(q.exhaustsAt).toLocaleTimeString(document.documentElement.lang,{hour:'2-digit',minute:'2-digit'}) + t(' 用完','')}</small>}
          <small>{t("更新于 ","Updated ")}{date(q.updatedAt)}</small>
          <small className="pref-row" data-stale={stale}>
            {stale ? <CircleAlert size={13}/> : <Clock size={13}/>}
            {stale ? t('已过期 · 等待下次会话上报', 'Expired · Awaiting next session') :
              resetsAt === null ? t('未上报重置时间', 'Reset time unavailable') : resetLabel(minutes, t) + ' · ' + date(resetsAt)}
          </small>
        </div>
      })}</div>
    </div>)}
  </section>
}

function Overview({ totals, turns, coverage }: UsageReport) {
  const { input, output, cacheRead, durationMs } = totals
  const total = input === null && output === null ? null : (input ?? 0) + (output ?? 0)
  const reported = turns.filter(turn => turn.input !== null || turn.output !== null).length
  const duration = durationMs === null ? '—' : durationMs < 60000 ? exact(durationMs / 1000) + 's' :
    Math.floor(durationMs / 3600000) + 'h ' + Math.floor(durationMs / 60000) % 60 + 'm'
  const covered = (count: number) => t('覆盖 ', 'Coverage ') + count + ' / ' + turns.length + t(' 轮', ' turns')
  const details = [
    ['cacheWrite', t('缓存写入', 'Cache write')], ['reasoning', t('推理', 'Reasoning')],
    ['estimatedUsd', t('估算费用', 'Estimate')], ['billedUsd', t('账单', 'Billed')],
  ] as const
  return <>
    <div className="pref-head"><h2>{t('Token 与费用概览', 'Tokens & costs')}<Tag>{turns.length}{t(' 轮', ' turns')}</Tag></h2>
      <small>{t('仅合计已上报的轮次', 'Reported values only')}</small></div>
    <div className="diagnostic-metrics usage-metrics">
      <div>{t('总 Token', 'Total tokens')}<strong title={exact(total)}>{exact(total)}</strong><small>{covered(reported)}</small></div>
      <div>{t('输入 / 输出', 'Input / Output')}<strong title={exact(input) + ' / ' + exact(output)}>{compact(input)} / {compact(output)}</strong>
        <small>{coverage.input === coverage.output ? covered(coverage.input) : covered(coverage.input) + ' · ' + covered(coverage.output)}</small></div>
      <div>{t('缓存命中 · 读取', 'Cache hits · Read')}<strong title={exact(cacheRead)}>{compact(cacheRead)}</strong><small>{covered(coverage.cacheRead)}</small></div>
      <div>{t('累计用时', 'Total time')}<strong title={durationMs === null ? '—' : exact(durationMs) + ' ms'}>{duration}</strong>
        <small>{covered(coverage.durationMs)}</small></div>
    </div>
    <div className="pref-row usage-breakdown">{details.map(([key, label]) => {
      const sum = totals[key]
      return sum !== null && <span key={key}>{label} <b title={exact(sum)}>{key.endsWith('Usd') ? '$' + exact(sum) : compact(sum)}</b> <small>· {covered(coverage[key])}</small></span>
    })}</div>
    <details className="usage-sources" open>
      <summary className="pref-row"><ChevronRight className="disclosure" size={14}/><h2>{t('数据来源明细', 'Data sources')}</h2></summary>
      <div className="pref-list">
        {[...Map.groupBy(turns, turn => turn.source)].map(([source, group]) => {
          const last = group.reduce((at, turn) => Math.max(at, turn.updatedAt ?? 0), 0)
          return <div className="pref-row" key={source}><Database size={15}/>
            <code>{source === 'unknown' ? t('未上报', 'Unreported') : source}</code>
            <span className="stretch">{group.length} {t('轮', 'turns')}</span>
            <small>{t('更新于', 'Updated')} {last ? date(last) : '—'}</small>
          </div>
        })}
      </div>
    </details>
  </>
}

export default function Usage() {
  const metrics=useMetrics()
  const [usage, set] = useState<UsageReport>()
  const [list, load] = useState<List>()
  const [route, select] = useState('')
  const { run, message, busy } = useTask()
  const refresh = (manual = false) => run(async () => {
    if (!list) load(await admin({ kind: 'list' }, 'list'))
    set(await admin({ kind: 'usage', routeId: route || undefined }, 'usage'))
    if(manual)await window.clef.metrics?.({action:'reload'})
    if (manual) return t('已读取本地缓存', 'Local cache refreshed')
  })
  useEffect(() => { void refresh() }, [route])
  return <>
    <div className="pref-title"><h1>{t('用量与额度', 'Usage & quotas')}</h1>
      <label className="pref-select">
        <select aria-label={t('执行端', 'Provider')} value={route} onChange={e => select(e.target.value)}>
          <option value="">{t('全部执行端', 'All providers')}</option>
          {list?.providers.map(p => <option key={p.driver} value={p.driver}>{names[p.driver]}</option>)}
          {list?.routes.map(p => <option key={p.routeId}>{p.routeId}</option>)}
        </select><ChevronDown size={14}/>
      </label>
      <Button onClick={() => refresh(true)} disabled={busy}><RefreshCw size={14}/>{t('刷新', 'Refresh')}</Button>
    </div>
    <p className="pref-summary">{t('刷新只读取本地数据。下方执行端明细统计 Clef 会话，外部记录计入总览和菜单栏。',
      'Refresh reads local data only. Provider details cover Clef sessions. External usage is included in Home and the menu bar.')}</p>
    <output>{message}</output>
    <MetricOptions s={metrics}/>
    {usage && <>
      <div className="pref-head"><h2>{t('额度窗口与重置倒计时', 'Quota windows & resets')}</h2>
        <small>{t('报告时间', 'Report time')} · {date(usage.asOf)}</small></div>
      <Quotas quotas={metrics?.quotas.filter(q=>!route||q.routeId===route)??usage.quotas}/>
      <Overview {...usage}/>
    </>}
  </>
}
