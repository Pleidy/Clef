import { useMetrics } from './monitor'
import { useEffect, useRef, useState } from 'react'
import type { TurnChanges, UsageReport } from '@clef/contracts'
import { Activity, FileCode, RefreshCw } from '@clef/desktop-ui'
import type { SessionRow } from '../ports'
import { FileViewer, useFileViewer } from './file-viewer'
import { PanelResizer } from './layout'
import { rowKey } from './model'
import { t } from './language'
import { sessionRoute } from './tree'
import { turnFile } from './turn-files'
import { ClockTime, DiffCount, type HomeData, providerName } from './home/parts'
import { cleanSummary, compactTokens, quotaSummary, resetLabel, usageSummary, windowLabel } from './home/usage-summary'
import './home/panel.css'

function duration(ms: number | null) {
  if (ms === null) return '—'
  if (ms < 60000) return '<1m'
  return ms < 3600000 ? (ms / 60000).toFixed(1) + 'm' : (ms / 3600000).toFixed(1) + 'h'
}

type DashboardProps = HomeData & { visible: boolean; online?: boolean }

function Dashboard({ records, notices, navigate, visible, online }: DashboardProps) {
  const viewer = useFileViewer()
  const metrics=useMetrics(visible)
  const [today, period] = useState(true)
  const [usage, setUsage] = useState<UsageReport>()
  const [revision, refresh] = useState(0)
  const [files, setFiles] = useState(new Map<string, TurnChanges['files']>())
  const requested = useRef(new Set<string>())
  const roots = useRef(new Map<string, string>())
  const sources = useRef(new Map<string, SessionRow>())
  const finished = records.filter(r => r.state === 'completed' || r.state === 'failed')
  const usageRead = useRef<{ key: string; time: number }>(undefined)
  const signature = JSON.stringify(finished.map(r => r.turnId))
  useEffect(() => {
    if (!visible || !online) return
    const key = JSON.stringify([signature, revision])
    const last = usageRead.current
    if (last?.key === key && Date.now() - last.time < 30000) return
    let active = true
    void window.clef.providerAdmin({ kind: 'usage' }).then(report => {
      if (!active) return
      if (report.kind === 'usage') usageRead.current = { key, time: Date.now() }
      setUsage(report.kind === 'usage' ? report : undefined)
    }, () => { if (active) setUsage(undefined) })
    return () => { active = false }
  }, [visible, online, signature, revision])

  const recent = finished.filter(r => r.state === 'completed' && !r.reused).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).slice(0, 5)
  const updates = new Map(notices.filter(n => !n.decision).map(n => [n.turnId, n]))
  const previews = new Map<string, TurnChanges['files']>()
  for (const { decision, turnId } of notices) {
    const prompt = decision?.prompt
    if (prompt?.kind === 'worktree' && prompt.preview.files) previews.set(turnId, prompt.preview.files)
  }
  const committed = recent.filter(r => r.checkpoint === 'committed' && !previews.has(r.turnId))
  useEffect(() => {
    if (!visible || !online) return
    for (const { turnId } of committed) {
      if (requested.current.has(turnId)) continue
      requested.current.add(turnId)
      void window.clef.turnFiles(turnId).then(changes => {
        if (changes) setFiles(previous => new Map(previous).set(turnId, changes))
      }, () => requested.current.delete(turnId))
    }
  }, [visible, online, JSON.stringify(committed.map(row => row.turnId))])

  async function preview(row: SessionRow, path: string) {
    try {
      const root = roots.current.get(row.session) ?? (await window.clef.taskInfo(row.session)).checkoutRoot
      roots.current.set(row.session, root)
      const { href } = turnFile(row.projectId, path, root)
      sources.current.set(href, row)
      viewer.open(href)
    } catch { navigate(sessionRoute(row)) }
  }
  const stats = usageSummary(records, usage?.turns ?? [], today,new Date(),metrics?.data)
  const quotas=metrics?.quotas??usage?.quotas
  const daily = t('今日消耗', 'Today')
  const history = t('历史累计', 'All time')
  const source = viewer.active && sources.current.get(viewer.active)
  return <FileViewer viewer={viewer} onReadError={source ? () => navigate(sessionRoute(source)) : undefined}>
    <div className="home-inspector">
      <section className="usage-card">
        <h3 className="home-line">{t('用量与配额', 'Usage & quotas')}
          <span className="home-segment">
            <button aria-pressed={today} onClick={() => period(true)}>{t('今日', 'Today')}</button>
            <button aria-pressed={!today} onClick={() => period(false)}>{t('累计', 'Total')}</button>
          </span>
          <button className="usage-refresh" aria-label={t('刷新用量', 'Refresh usage')} onClick={() => {refresh(r => r + 1);void window.clef.metrics?.({action:'reload'})}}><RefreshCw size={14}/></button>
        </h3>
        <section>
          <div className="home-line usage-label"><Activity size={13}/>{t('Token 遥测', 'Token telemetry')}<small>{metrics?.data.busy?t('正在索引…','Indexing…'):metrics?.settings.all?t('含本机记录','Incl. local'):'Clef'}</small></div>
          <div className="home-line usage-total" title={stats.tokens.toLocaleString() + ' tokens · ' + t('覆盖 ', 'Coverage ') + stats.coverage + '/' + stats.count + t(' 轮', ' turns')}>
            {today ? daily : history}<b>{compactTokens(stats.tokens)}</b>
            <span>{today ? history : daily}</span><b>{compactTokens(today ? stats.totalTokens : stats.todayTokens)}</b>
          </div>
          <div className="usage-stack">
            {stats.tokens > 0 && <>
              {stats.cacheRead > 0 && <i className="usage-cache" style={{ flex: stats.cacheRead }}/>}
              {stats.freshInput > 0 && <i className="usage-fresh" style={{ flex: stats.freshInput }}/>}
              {stats.output > 0 && <i className="usage-output" style={{ flex: stats.output }}/>}
            </>}
          </div>
          <div className="usage-legend">
            <div title={t('缓存读取量 / 输入量', 'Cache reads / input')}>
              <span><i className="usage-cache"/>{t('缓存命中', 'Cache hit')}</span>
              <b>{stats.cacheHitRate === null ? '—' : stats.cacheHitRate + '%'}</b>
            </div>
            <div><span><i className="usage-output"/>{t('输出', 'Output')}</span><b>{stats.coverage||stats.output ? compactTokens(stats.output) : '—'}</b></div>
            <div><span>↳ {t('推理', 'Reasoning')}</span><b>{stats.reasoning === null ? '—' : compactTokens(stats.reasoning)}</b></div>
          </div>
          <div className="home-line usage-input">
            <small>{t('输入合计', 'Total input')}</small>{compactTokens(stats.input)}
            <i className="usage-fresh"/><small>{t('新输入', 'New input')}</small>{compactTokens(stats.freshInput)}
          </div>
          {stats.providers.length > 0 && <div className="usage-routes">
            <div className="usage-stack">
              {stats.providers.map(p => <i key={p.id} data-provider={p.id} style={{ flex: p.tokens }}/>)}
            </div>
            {stats.providers.map(p => <div key={p.id} className="home-line">
              <span className="clip" data-provider={p.id}>{providerName(p.id)}</span>
              <span>{compactTokens(p.tokens)}</span><b>{p.share}%</b>
            </div>)}
          </div>}
        </section>
        <section>
          <div className="home-line usage-label">
            <svg viewBox="0 0 24 24"><path d="M4 19v-7m7 7V5m7 14V9" strokeWidth="3"/></svg>
            {t('执行统计', 'Execution')}<small>{today ? t('今日', 'Today') : t('累计', 'Total')}</small>
          </div>
          <div className="usage-stats">
            <div><b>{stats.completed} {t('项', 'tasks')}</b><small>{t('完成任务', 'Completed')}</small></div>
            <div><b>{stats.successRate ?? '—'}%</b><small>{t('任务成功率', 'Success rate')}</small></div>
            <div><b>{stats.count} {t('轮', 'turns')}</b><small>{t('执行轮次', 'Turns')}</small></div>
            <div><b>{duration(stats.durationMs)}</b><small>{t('累计耗时', 'Total time')}</small></div>
            <div><b>{duration(stats.avgDurationMs)}</b><small>{t('平均单轮', 'Avg. turn')}</small></div>
            <div><b>{stats.cost === null ? '—' : '$' + stats.cost.toFixed(2)}</b><small>{t('估算费用', 'Est. cost')}</small></div>
          </div>
        </section>
        <section>
          <div className="home-line usage-label">
            <svg viewBox="0 0 24 24"><path d="M3 18a10 10 0 1 1 18 0H3ZM12 14l5-6"/><circle cx="12" cy="14" r="1"/></svg>
            {t('配额窗口', 'Quota windows')}<small>{t('剩余', 'Remaining')}</small>
          </div>
          {quotas?.map(q => {
            const info=quotaSummary(q,Date.now())
            const stale=q.stale||info.minutes===0
            const {remaining,minutes}=stale?{remaining:null,minutes:null}:info
            return <div className="usage-meter" key={JSON.stringify([q.routeId, q.family, q.window])} data-stale={stale} title={t('更新于 ','Updated ')+new Date(q.updatedAt).toLocaleString()}
              data-low={remaining !== null && remaining <= 30} data-provider={q.family}>
              <div className="home-line">
                <span title={q.routeId}>{providerName(q.family)}</span>
                <span className="quota-window">{windowLabel(q.window, t)}</span>
                <b>{remaining === null ? '—' : remaining + '%'}</b>
              </div>
              <div className="quota-detail">
                <div className="quota-track">{remaining !== null && <i style={{ width: remaining + '%' }}/>}</div>
                {stale&&<time>{t('已过期，待更新','Expired')}</time>}
                {minutes !== null && <time>{resetLabel(minutes, t)}</time>}
              </div>
            </div>
          })}
          {quotas?.length === 0 && <div className="quota-empty">{t('等待执行端上报额度', 'Waiting for quota reports')}
            <button onClick={() => navigate({ panel: 'settings', settingsPage: 'usage' })}>{t('设置 → 用量与额度', 'Settings → Usage & quotas')}</button>
          </div>}
        </section>
      </section>
      <section className="recent">
        <h3>{t('近期交付', 'Recent deliveries')}</h3>
        {recent.map(row => {
          const changes = previews.get(row.turnId) ?? files.get(row.turnId)
          const summary = cleanSummary(updates.get(row.turnId)?.delivery.summary ?? '') ||
            [row.provider, row.model].filter(Boolean).join(' · ') || t('已完成', 'Completed')
          return <div className="delivery" key={rowKey(row)}>
            <button className="home-line" onClick={() => navigate(sessionRoute(row))}>
              <b className="clip">{row.title}</b><ClockTime at={row.updatedAt}/>
            </button>
            {changes?.length ? <div className="home-line">
              <button title={changes[0].path} className="home-line" onClick={() => preview(row, changes[0].path)}>
                <FileCode size={13}/><span className="clip">{changes[0].path.split('/').at(-1)}</span>
                {changes.length > 1 && '+' + (changes.length - 1)}
              </button>
              <DiffCount files={changes}/>
            </div> : <small className="clip" title={summary}>{summary}</small>}
          </div>
        })}
      </section>
    </div>
  </FileViewer>
}

export default function HomePanel(props: DashboardProps) {
  return <aside className="right-panel home-side">
    <PanelResizer side="right"/>
    <Dashboard {...props}/>
  </aside>
}
