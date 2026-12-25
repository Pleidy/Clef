import { extensions } from '../extensions/renderer'
import { useExtensions } from './extension-state'
import { useEffect, useState } from 'react'
import {
  Activity, Archive, ArrowUpRight, BellOff, Button, Camera, Card, ChevronRight, Cpu, Database, Eraser,
  FileClock, Flag, Folder, GitBranch, GitMerge, HardDrive, History, Laptop, Layers, Monitor, Moon,
  Paperclip, PlugZap, RefreshCw, Smartphone, SquareTerminal, StatusDot, Tag,
} from '@clef/desktop-ui'
import type { Counts, DesktopActivity, DesktopNotice, ProjectList, ServiceStatus, StorageUsage } from '@clef/contracts'
import { noticeRoute, type Preferences, type Route, type SessionRow, type SleepSettings } from '../ports'
import { useTask } from './actions'
import { Export } from './export'
import { t } from './language'
import { rowKey, status, type Master } from './model'
import { sessionRoute } from './tree'
import { Elapsed } from './ui'

const api = window.clef
type Sessions = { records: SessionRow[]; masters: Map<string, Master>; open(route: Route): void }

function Source({ row, masters }: { row: SessionRow; masters: Map<string, Master> }) {
  if (!row.masterSessionId) return <>{t('独立会话', 'Standalone')}<ChevronRight size={12}/>{(row.projectRoot ?? row.projectId).split('/').at(-1)}</>
  const master = masters.get(row.masterSessionId)
  const run = master?.runs.find(r => r.run === row.run)
  return <>{master?.title ?? row.masterSessionId}<ChevronRight size={12}/>Run {run?.number ?? row.run}</>
}

export function Power({ records, masters, open, running, visible }: Sessions & { running: number; visible: boolean }) {
  const states=useExtensions()
  const [sleep, set] = useState<SleepSettings>()
  const { run, busy, message } = useTask()
  useEffect(() => { if (visible) void run(async () => set(await api.sleepSettings())) }, [visible])
  const tasks = records.filter(row => !row.reused && status(row.state) === 'running')
  const awake = sleep?.preventSleep && !sleep.onBattery && running > 0
  return <>
    <div className="pref-title"><h1>{t('电源与休眠', 'Power & sleep')}</h1></div>
    <p className="pref-summary">{t('分别设置这台 Mac 和可续接执行端的休眠行为。', 'Manage sleep for this Mac and providers that support resuming.')}</p>
    {sleep && <>
      <section className="cf-card power-source pref-row">
        <div className="stretch">
          <small className="pref-status"><StatusDot state={sleep.onBattery ? 'waiting' : 'completed'}/>{t('供电状态', 'Power source')}</small>
          <div className="pref-value">{sleep.onBattery ? t('电池供电', 'On battery') : t('已接电源', 'Plugged in')}</div>
          <p>{running}{awake ? t(' 个任务正在运行，电脑将保持唤醒。', running === 1 ? ' active task is keeping this Mac awake.' : ' active tasks are keeping this Mac awake.') :
            t(' 个任务正在运行。', running === 1 ? ' active task.' : ' active tasks.')}</p>
        </div>
        <div className="power-diagram" aria-hidden><PlugZap/><i/><Laptop/><i/><SquareTerminal/></div>
      </section>
      <div className="pref-head"><h2>{t('休眠设置', 'Sleep settings')}</h2></div>
      <section className="cf-card pref-rows sleep-options">
        {([
          ['preventSleep', Monitor, t('接电运行任务时防止空闲睡眠', 'Keep this Mac awake during tasks'),
            t('仅在接入电源且有任务运行时生效。', 'Applies while plugged in and running at least one task.')],
          ['idleSleep', Moon, t('空闲 30 分钟后休眠执行端', 'Sleep idle providers after 30 minutes'),
            t('只休眠支持续接的执行端。', 'Only providers that support resuming sessions go to sleep.')],
        ] as const).map(([key, Icon, title, text]) => <label key={key} className="pref-row">
          <Icon size={18}/><span className="stretch"><strong>{title}</strong><span>{text}</span></span>
          <input className="switch" type="checkbox" disabled={busy} checked={sleep[key]} onChange={e => {
            const enabled = e.target.checked
            void run(async () => set(await api.sleepSettings({ key, enabled })))
          }}/>
        </label>)}
      </section>
      {extensions.some(e=>e.connectivity&&states[e.manifest.id]?.phase==='running')&&<div className="pref-hint"><Smartphone size={14}/>{t('合盖或电脑进入睡眠后，手机可能无法连接 Clef。', 'Closing the lid or putting this Mac to sleep may interrupt phone access.')}</div>}
    </>}
    <output>{message}</output>
    <div className="pref-head"><h2>{t('进行中的任务', 'Running tasks')}<Tag tone="count">{running}</Tag></h2>
      <button className="pref-bare" onClick={() => open({ panel: 'live' })}>{t('全局实时', 'Live view')}<ArrowUpRight size={14}/></button></div>
    <div className="pref-list">{tasks.map(row => <button className="pref-row pref-item" key={rowKey(row)} onClick={() => open(sessionRoute(row))}>
      <StatusDot state="running"/>
      <span className="stretch"><strong>{row.title}</strong><span className="pref-path"><Source row={row} masters={masters}/></span></span>
      <Tag><SquareTerminal size={13}/>{row.provider}</Tag><Elapsed row={row}/><ArrowUpRight size={14}/>
    </button>)}</div>
  </>
}

function bytes(value: number) {
  if (value >= 1e9) return (value / 1e9).toFixed(2) + ' GB'
  if (value >= 1e6) return Math.round(value / 1e6) + ' MB'
  if (value >= 1000) return Math.round(value / 1000) + ' KB'
  return value + ' B'
}

export function Storage() {
  const [copies, setCopies] = useState(true)
  const [usage, set] = useState<StorageUsage>()
  const [time, stamp] = useState('')
  const { run, busy, message } = useTask()
  function measure(reclaim = false) {
    return run(async () => {
      set(await api.storage(reclaim))
      setCopies((await api.preferences()).masterCopies !== false)
      stamp(new Date().toTimeString().slice(0, 5))
    })
  }
  useEffect(() => { void measure() }, [])
  const items = ([
    ['worktrees', GitBranch, t('工作树', 'Worktrees')], ['outputs', Archive, t('输出归档', 'Output archives')],
    ['database', Database, t('会话数据库', 'Session database')], ['checkpoints', Flag, t('检查点', 'Checkpoints')],
    ['indexes', Layers, t('可重建缓存', 'Rebuildable cache')], ['attachments', Paperclip, t('附件', 'Attachments')],
    ['masterCopies', History, t('主会话副本','Conversation copies')],
    ['snapshots', Camera, t('快照', 'Snapshots')], ['wal', FileClock, 'WAL'], ['diagnostics', Activity, t('诊断', 'Diagnostics')],
  ] as const).map(([key, Icon, title]) => ({ key, Icon, title, size: usage?.[key] ?? 0 })).sort((a, b) => b.size - a.size)
  const total = items.reduce((sum, item) => sum + item.size, 0)
  const opacity = [1, .8, .65, .52, .42, .35, .29, .23, .17, .12]
  return <div className="storage">
    <div className="pref-title"><h1>{t('存储', 'Storage')}</h1>
      <Button disabled={busy} onClick={() => measure()}><RefreshCw size={14}/>{busy ? t('统计中…', 'Measuring…') : t('重新统计', 'Measure again')}</Button>
    </div>
    <p className="pref-summary">{time && t('上次统计于今天 ' + time + '，', 'Measured today at ' + time + '. ')}
      {t('仅包含这台 Mac 上的 Clef 数据。', 'Includes local Clef data on this Mac.')}</p>
    <label className="cf-card pref-row">
      <History size={18}/><span className="stretch"><strong>{t('保存外部主会话副本','Save external conversation copies')}</strong>
        <span>{t('在本机保留派发过任务的对话，关闭后已有副本仍会保留。','Keep local copies of conversations that dispatch tasks. Turning this off keeps existing copies.')}</span></span>
      <input type="checkbox" className="switch" checked={copies} disabled={busy} onChange={e => {
        const checked = e.target.checked
        void run(async () => setCopies((await api.preferences(undefined, undefined, checked)).masterCopies !== false))
      }}/>
    </label>
    {usage && <>
      <section className="cf-card pref-card storage-chart">
        <div className="pref-row">
          <div className="stretch"><small>{t('Clef 已用空间', 'Used by Clef')}</small><div className="pref-value">{bytes(total)}</div></div>
          <div><small>{t('可回收', 'Reclaimable')}</small><div className="pref-value running">{bytes(usage.reclaimable)}</div></div>
        </div>
        <div className="storage-bar">{items.map(({ size, key, title }, i) => !!size &&
          <i key={key} title={title + ' · ' + bytes(size)} style={{ flex: size, opacity: opacity[i] }}/>)}</div>
      </section>
      <div className="pref-head"><h2>{t('空间占用', 'Storage breakdown')}</h2></div>
      <div className="pref-list">{items.map(({ Icon, title, size, key }, i) =>
        <div className="pref-row" key={key}>
          <Icon size={16}/><span className="stretch">{title}</span>
          <span className="storage-meter"><i style={{ width: (size ? size / items[0].size * 100 : 0) + '%', opacity: opacity[i] }}/></span>
          <span>{(total ? size / total * 100 : 0).toFixed(1)}%</span>
          <span title={size.toLocaleString() + ' B'}>{bytes(size)}</span>
        </div>)}</div>
      <section className="cf-card pref-action">
        <Eraser size={19}/><div className="stretch"><strong>{t('回收缓存', 'Clear cache')}</strong>
          <p>{t('仅清理搜索索引、无引用的临时文件和过期回放缓存。', 'Removes search indexes, unused temporary files and expired replays.')}</p></div>
        <Button tone="primary" disabled={busy || !usage.reclaimable} onClick={() => measure(true)}>{t('回收 ', 'Clear ')}{bytes(usage.reclaimable)}</Button>
      </section>
    </>}
    <output>{message}</output>
  </div>
}

export function Notifications({ open, records, masters, notices }: Sessions & { notices: DesktopNotice[] }) {
  const [prefs, set] = useState<Preferences>()
  const [projects, list] = useState<ProjectList>([])
  const [history, read] = useState<DesktopActivity[]>()
  const { run, message, busy } = useTask()
  useEffect(() => { void run(async () => {
    set(await api.preferences())
    list(await api.projects())
  }) }, [])
  const paths = new Map(projects.map(p => [p.projectId, p.name]))
  const muted = prefs?.muted ?? []
  const all = new Set([...(prefs?.project ? [prefs.project] : []), ...paths.keys(), ...muted])
  return <>
    <div className="pref-title"><h1>{t('通知', 'Notifications')}</h1></div>
    <p className="pref-summary">{t('按项目静音桌面通知。待办仍会出现在「需要你」里。', 'Mute desktop notifications by project. Pending decisions stay in Needs you.')}</p>
    <div className="pref-head"><h2>{t('项目静音', 'Mute projects')}</h2><small>{muted.length}{t(' 个项目已静音', ' muted')}</small></div>
    {!!all.size && <section className="cf-card pref-rows mute-projects">{Array.from(all, path => {
      const silent = muted.includes(path)
      return <label className="pref-row pref-item" key={path}>
        <span className="pref-icon">{silent ? <BellOff size={16}/> : <Folder size={16}/>}</span>
        <span className="stretch"><strong>{paths.get(path) ?? path.split('/').at(-1)}</strong><code>{path}</code></span>
        {silent ? t('已静音', 'Muted') : t('静音', 'Mute')}
        <input className="switch" type="checkbox" checked={silent} disabled={busy} onChange={e => {
          const checked = e.target.checked
          void run(async () => { await api.mute(path, checked); set(await api.preferences()) })
        }}/>
      </label>
    })}</section>}
    <output>{message}</output>
    <div className="pref-head"><h2>{t('最近通知', 'Recent notifications')}</h2>
      <button className="pref-link" onClick={() => open({ panel: 'inbox' })}>{t('打开「需要你」', 'Open Needs you')}<ArrowUpRight size={14}/></button>
    </div>
    {!notices.length ? <p>{t('暂无新动态', 'No new activity')}</p> :
      <section className="cf-card pref-rows pref-notices">{notices.toSorted((a, b) => b.delivery.seq - a.delivery.seq).map(item => {
        const { decision, delivery, title } = item
        const row = records.find(r => r.session === delivery.sessionId && r.run === delivery.runId)
        const prompt = decision?.prompt
        const merge = prompt?.kind === 'worktree'
        const failed = delivery.payload.kind === 'failed'
        return <div className="pref-row" key={delivery.resultId}>
          <div className="stretch">
            <div className="pref-path"><Layers size={14}/>{row && <><Source row={row} masters={masters}/><ChevronRight size={12}/></>}
              <span className="clip stretch">{title}</span>
              {decision && <time>{new Date(decision.requestedAt).toTimeString().slice(0, 5)}</time>}
            </div>
            <strong className="pref-row">
              {merge ? <GitMerge className="running" size={15}/> : <StatusDot state={decision ? 'waiting' : failed ? 'failed' : 'completed'}/>}
              {merge ? t('待合并 · 工作树变更', 'Pending merge · Worktree changes') :
                prompt?.kind === 'approval' ? t('需要你 · 审批请求', 'Needs you · Approval request') :
                prompt ? t('需要你 · 提问', 'Needs you · Question') : failed ? t('执行失败', 'Failed') :
                delivery.payload.kind === 'completed' ? t('已完成', 'Completed') : t('需要关注', 'Needs attention')}
            </strong>
            {merge ? <code>{prompt.preview.branch} → {prompt.preview.targetBranch}</code> : <p>{prompt?.text ?? delivery.summary}</p>}
          </div>
          <Button onClick={() => {
            if (!decision) void run(() => api.markRead(delivery.resultId))
            open({ ...noticeRoute(item), runId: delivery.runId })
          }}>{merge ? t('预览合并', 'Preview merge') : decision ? t('查看请求', 'Review request') : t('打开会话', 'Open session')}<ArrowUpRight size={14}/></Button>
        </div>
      })}</section>}
    <details className="pref-history" onToggle={e => {
      if (e.currentTarget.open) void run(async () => read(await api.readActivity()))
      else read(undefined)
    }}>
      <summary className="pref-row"><History size={16}/>{t('已读动态', 'Read activity')}<span className="stretch"/><ChevronRight className="disclosure" size={14}/></summary>
      {history?.length === 0 && <p>{t('暂无已读动态', 'No read activity')}</p>}
      {history?.map(({ sessionId, turnId, attemptId, title, kind, at }) =>
        <button className="pref-row" key={turnId + at} onClick={() => open({ panel: 'session', sessionId, turnId, attemptId })}>
          <span className="stretch clip">{title}</span>{{ completed: t('已完成', 'Completed'), failed: t('失败', 'Failed'),
            escalation: t('需要关注', 'Needs attention'), answered: t('已回答', 'Answered'), approved: t('已批准', 'Approved'), merged: t('已合并', 'Merged') }[kind]}
          <small>{new Date(at).toLocaleString(document.documentElement.lang)}</small><ArrowUpRight size={14}/>
        </button>)}
    </details>
  </>
}

export function Diagnostics({ online, service, counts, records, masters, open }: Sessions & {
  online?: boolean; service?: ServiceStatus; counts: Counts
}) {
  const [size, set] = useState<number>()
  const { run, message } = useTask()
  useEffect(() => { if (online) void run(async () => set((await api.storage()).diagnostics)) }, [online])
  const attention = online ? service?.attention : undefined
  return <>
    <div className="pref-title"><h1>{t('诊断', 'Diagnostics')}</h1></div>
    <p className="pref-summary">{t('检查本机引擎与任务状态，定位需要处理的会话。', 'Inspect the engine and find sessions that need attention.')}</p>
    <section className="cf-card pref-card diagnostic-status">
      <div className="pref-row"><span className="pref-icon tinted"><Cpu size={17}/></span>
        <strong>{t('本机引擎', 'Local engine')}</strong>{service && <Tag>{service.version}</Tag>}<span className="stretch"/>
        <span className={'pref-status pill ' + (online ? 'completed' : 'stopped')}><StatusDot state={online ? 'completed' : 'stopped'}/>
          {online === undefined ? t('正在连接', 'Connecting') : online ? t('已连接', 'Connected') : t('未连接', 'Disconnected')}</span>
      </div>
      {online && <div className="diagnostic-metrics">
        <div><small>{t('引擎状态', 'Phase')}</small><div className="pref-value">{service?.phase ?? '—'}</div></div>
        <div><small>{t('可见任务', 'Visible tasks')}</small><div className="pref-value">{service?.tasks ?? '—'}</div></div>
        <div><small>{t('进行中', 'Running')}</small><div className="pref-value running">{counts.running}</div></div>
        <div><small>{t('等待你', 'Needs you')}</small><div className="pref-value amber">{counts.needsYou}</div></div>
      </div>}
    </section>
    {attention && <>
      <div className="pref-head"><h2>{t('需要核对的会话', 'Sessions to review')}<Tag tone="count">{attention.length}</Tag></h2></div>
      <div className="pref-list diagnostic-list">{attention.map(({ sessionId, turnId, reason }) => {
        const row = records.find(r => r.turnId === turnId && r.session === sessionId)
        return <div className="pref-item pref-row" key={turnId}>
          <StatusDot state={reason === 'missingKey' ? 'failed' : 'stopped'}/>
          <div className="stretch">
            <div className="pref-row"><strong className="clip">{row?.title ?? sessionId}</strong><Tag>{{
              review: t('待核对', 'Review'), missingKey: t('缺少密钥', 'Missing key'),
              resumable: t('宿主失联，可续接', 'Host disconnected · Resumable'), history: t('仅可查看历史', 'History only'),
            }[reason]}</Tag></div>
            <div className="pref-path">{row && <><Layers size={14}/><Source row={row} masters={masters}/></>}
              <code className="clip" title={sessionId + ' · ' + turnId}>{sessionId} · {turnId}</code></div>
          </div>
          <Button onClick={() => open({ panel: 'session', sessionId, turnId, runId: row?.run })}>{t('打开会话', 'Open session')}<ArrowUpRight size={14}/></Button>
        </div>
      })}</div>
    </>}
    <div className="pref-head"><h2>{t('诊断包', 'Diagnostics archive')}</h2></div>
    <Card><Export/></Card>
    <div className="pref-row diagnostic-size"><HardDrive size={16}/>{t('诊断数据占用', 'Diagnostic data')}
      {size !== undefined && <b>{bytes(size)}</b>}<span className="stretch"/>
      <button className="pref-link" onClick={() => open({ panel: 'settings', settingsPage: 'storage' })}>{t('管理存储', 'Manage storage')}<ArrowUpRight size={14}/></button>
    </div>
    <output>{message}</output>
  </>
}
