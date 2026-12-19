import { Acknowledgement } from '../Acknowledgement'
import { reminderId } from '@clef/contracts'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight, Button, ChevronRight, FolderOpen, GitBranch, GitMerge, ShieldCheck, SquareTerminal, Tabs, Terminal
} from '@clef/desktop-ui'
import type { Answer, DesktopActivity, DesktopNotice } from '@clef/contracts'
import { noticeRoute, startupHint, type Route, type SessionRow } from '../../ports'
import { useReply } from '../reply-drafts'
import { useActivity } from './activity'
import { t } from '../language'
import type { Overview } from '../model'
import { SessionPanel } from '../panel'
import { MergeTag } from '../tree'
import { Icon } from '../ui'
import { Request, requestText } from '../request'
import { Question } from './question'
import { type Away, ClockTime, AttentionRows, type HomeData, Path, State } from './parts'
import './inbox.css'

function Source({ item, row, open, visible }: { item: DesktopNotice; row: SessionRow; open(): void; visible: boolean }) {
  const activity = useActivity(row.session, item.turnId, visible)
  return <>
    <section className="inbox-source">
      <button className="panel-row" onClick={open}><b>{t('请求来源', 'Request source')}</b><ArrowUpRight size={15}/></button>
      <div className="panel-row"><SquareTerminal size={15}/><span className="clip">{[row.provider, row.model].filter(Boolean).join(' · ')}</span></div>
      <div className="panel-row"><FolderOpen size={15}/><span className="clip" title={item.project}>{item.project.split('/').at(-1)}</span></div>
      {row.branch && <div className="panel-row"><GitBranch size={15}/><span className="clip">{row.branch}</span></div>}
    </section>
    <section>
      <h3 className="panel-row">{t('最近操作', 'Recent activity')}</h3>
      {item.decision && <div className="home-line"><ClockTime at={item.decision.requestedAt}/><span className="clip">{requestText(item.decision)}</span></div>}
      {activity?.steps.slice(-3).reverse().map(step => <div className="home-line" key={step.id}><ClockTime at={step.endedAt ?? step.startedAt}/><span className="clip" title={step.title}>{step.title}</span></div>)}
    </section>
  </>
}

function DecisionCard({ item, row, open, send }: {
  item: DesktopNotice; row?: SessionRow; open(): void; send(answer: Answer): void
}) {
  const { prompt, impact } = item.decision!
  const { draft, remember } = useReply(item.decision!)
  if (prompt.kind === 'question') return <Question decision={item.decision!} send={send}>
    <button type="button" className="home-link" onClick={open}>{t('查看子会话', 'Open child session')}<ArrowUpRight size={13}/></button>
  </Question>
  if (prompt.kind === 'form') return <form className="home-form sh-group" onChange={remember} onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    send({ kind: 'form', values: Object.fromEntries(prompt.fields.map(f =>
      [f.fieldId, f.type === 'boolean' ? data.has(f.fieldId) : String(data.get(f.fieldId))])) })
  }}>
    <Request {...item.decision!}/>
    {prompt.fields.map(f => <label key={f.fieldId}>{f.label}
      {f.options ? <select name={f.fieldId} defaultValue={draft?.fields?.get(f.fieldId)?.toString()}>{f.options.map(option => <option key={option}>{option}</option>)}</select>
        : <input type={f.type === 'boolean' ? 'checkbox' : 'text'} name={f.fieldId}
          defaultChecked={f.type === 'boolean' ? draft?.fields?.get(f.fieldId) === true : undefined}
          defaultValue={f.type === 'boolean' ? undefined : draft?.fields?.get(f.fieldId)?.toString()} required={f.required && f.type === 'text'} />}
    </label>)}
    <Button tone="primary" type="submit">{t('提交回答', 'Submit answer')}</Button>
  </form>
  if (prompt.kind !== 'approval') return null
  if (prompt.conflicts?.length) return <Button onClick={open}>{t('处理文件冲突', 'Resolve file conflict')}</Button>
  return <>
    {prompt.text.startsWith('{') ? <div className="sh-group"><Request {...item.decision!}/></div> : <>
      <div className="home-line"><ShieldCheck className="amber" size={17}/><h3 className="stretch">{prompt.text}</h3><State state="waiting"/></div>
      {impact && impact !== prompt.text && <pre className="home-line"><Terminal size={16}/>{impact}</pre>}
    </>}
    <small className="home-line"><FolderOpen size={14}/><span className="clip" title={item.project}>{item.project.split('/').at(-1)}</span>
      {row?.branch && <><i className="home-divider"/><GitBranch size={14}/><span className="clip">{row.branch}</span></>}
    </small>
    <div className="home-line inbox-actions">
      <Button tone="danger" onClick={() => send({ kind: 'reject' })}>{t('拒绝', 'Deny')}</Button><span className="stretch"/>
      {prompt.sessionApproval && <Button onClick={() => send({ kind: 'approve', scope: 'session' })}>{t('本次会话允许', 'Allow for session')}</Button>}
      <Button tone="primary" onClick={() => send({ kind: 'approve', scope: 'once' })}>{t('允许一次', 'Allow once')}</Button>
    </div>
  </>
}

export default function Inbox({ route, needs, notices, navigate, tree, records, right, visible, inspect, model, away, awayError }: HomeData & {
  route: Route; right: boolean; visible: boolean; inspect(session?: string): void; model: Overview; away?: Away; awayError: boolean
}) {
  const [history, read] = useState<DesktopActivity[]>()
  const [message, say] = useState('')
  const [page, setPage] = useState<string>()
  const [selected, select] = useState(route.resultId)
  const { pending, merges, alerts, conflicts, pendingCount } = needs
  const unread = [...alerts, ...notices.filter(n => !n.decision && n.delivery.payload.kind === 'completed')]
  const target = notices.find(n => n.delivery.resultId === route.resultId)
  const locate = !!target && !page
  const fallback = !pendingCount && alerts.length ? 'unread' : 'pending'
  const tab = page ?? (target && unread.includes(target) ? 'unread' : target && merges.includes(target) ? 'merge' : fallback)
  const mergeCount = merges.length + conflicts.length
  const empty = tab === 'pending' ? !pendingCount : tab === 'merge' ? !mergeCount : !unread.length
  const extra = tab === 'pending' ? conflicts.length + needs.quickReplies.length : tab === 'merge' ? conflicts.length : 0
  const items = tab === 'pending' ? [...pending, ...merges] : tab === 'merge' ? merges : tab === 'unread' ? unread : []
  const current = items.find(n => n.delivery.resultId === selected) ?? items[0]
  const find = (item: DesktopNotice) => records.find(r => r.run === item.delivery.runId && r.session === item.delivery.sessionId)
  const row = current && find(current)
  const master = tree.masters.get(row?.masterSessionId ?? '')
  const run = master?.runs.find(r => r.run === row?.run)
  useEffect(() => {
    inspect(row?.session)
    return () => inspect()
  }, [row?.session, inspect])
  useEffect(() => {
    if (visible && tab === 'handled') void window.clef.readActivity().then(read, () => say(t('无法读取已读动态。', 'Could not load read activity.')))
  }, [tab, visible])
  useEffect(() => {
    if (locate) document.getElementById('notice-' + route.resultId)?.scrollIntoView({ block: 'center' })
  }, [locate, route.resultId])
  async function act(id: string, answer: Answer) {
    try { say(await window.clef.answerNotice(id, answer)) } catch { say(t('未送达，请核对引擎连接和请求状态。', 'Check engine connection and request status.')) }
  }
  async function markRead(id: string) {
    try { await window.clef.markRead(id) } catch { say(t('未能标为已读，请检查引擎连接。', 'Could not mark as read. Check the engine connection.')) }
  }
  const label = (kind: string) => kind === 'completed' ? t('已完成', 'Completed') :
    kind === 'failed' ? t('执行失败', 'Failed') : t('需要关注', 'Needs attention')
  function mute(item: DesktopNotice) {
    return <button className="mute" onClick={() => window.clef.mute(item.project, true).then(() => say(t('此项目已静音，可在通用设置恢复。', 'Project muted. Unmute it in General.')))}>{t('静音', 'Mute')}</button>
  }
  const view = row && model.view(row.session)
  const files = current && view?.turns.get(current.turnId)?.changes?.files
  return <>
    <main className="home-page home-inbox"><div>
      <div className="home-title"><h1>{t('需要你', 'Needs you')}</h1>
        {away && <button className="home-link" onClick={() => navigate({ panel: 'home', away: true })}>{t('离开期间', 'While you were away')}<Icon name="review" size={14}/></button>}
      </div>
      <Tabs value={tab} onChange={id => { setPage(id); select(undefined); say('') }} items={[
        { id: 'pending', label: t('等你决定', 'Decisions'), count: pendingCount },
        { id: 'merge', label: t('待合并', 'Pending merge'), count: mergeCount },
        { id: 'unread', label: t('未读动态', 'Unread activity'), count: unread.length },
        { id: 'handled', label: t('已处理', 'Handled') }
      ]}/>
      {awayError && <p role="status">{t('无法读取离开期间的动态。', 'Could not load activity while away.')}</p>}
      {message && <p role="status">{message}</p>}
      {route.resultId && !target && !page && <p>{t('这条请求已处理或已失效。', 'Request handled or expired.')}</p>}
      {tab === 'handled' ? <>
        {history?.length === 0 && <p>{t('暂无已读动态', 'No read activity')}</p>}
        {history?.map(({ sessionId, attemptId, turnId, title, at, kind }) =>
          <button className="home-line inbox-history" key={turnId + at} onClick={() => navigate({ panel: 'session', sessionId, attemptId, turnId })}>
            <b className="clip">{title}</b><span className="stretch"/>{label(kind)}<time>{new Date(at).toLocaleString(document.documentElement.lang)}</time>
          </button>)}
      </> : empty && <p>{tab === 'unread' ? t('暂无新动态', 'No new activity') : t('暂无待处理事项', 'No pending decisions')}</p>}
      {!!extra && <div className="home-card"><AttentionRows {...{ needs, navigate }} mergeOnly={tab === 'merge'}/></div>}
      {tab !== 'merge' && (tab === 'pending' ? pending : items).map(item => {
        const { resultId, summary, payload } = item.delivery
        const row = find(item)
        const open = () => {
          if (!item.decision) void markRead(resultId)
          navigate(noticeRoute(item))
        }
        return <section className="home-card" key={resultId} id={'notice-' + resultId} data-selected={item === current}
          onFocus={() => select(resultId)} onClick={() => select(resultId)}>
          <header className="home-line">
            <button className="home-line clip" onClick={open}><Path tree={tree} row={row}/><ChevronRight size={12}/><span className="clip">{item.title}</span></button>
            <span className="stretch"/>{mute(item)}
            {row?.provider}<i className="home-divider"/><ClockTime at={item.decision?.requestedAt ?? row?.updatedAt}/>
          </header>
          <div>{item.decision ? <><DecisionCard key={reminderId(item.decision)} {...{ item, row, open }} send={answer => act(resultId, answer)}/><Acknowledgement id={reminderId(item.decision)}/></> : <>
            <b>{label(payload.kind)}</b>
            <pre>{payload.kind === 'failed' ? startupHint(summary, t) ?? summary : summary}</pre>
            <div className="home-line"><Button onClick={open}>{t('打开会话', 'Open session')}</Button>
              <Button onClick={() => markRead(resultId)}>{t('标为已读', 'Mark as read')}</Button></div>
          </>}</div>
        </section>
      })}
      {(tab === 'merge' || tab === 'pending') && merges.map(item =>
        <div key={item.delivery.resultId} className="home-line inbox-merge" id={'notice-' + item.delivery.resultId}
          onFocus={() => select(item.delivery.resultId)} onClick={() => select(item.delivery.resultId)}>
          <span className="home-tile"><GitMerge size={16}/></span>
          <div><button className="home-line" onClick={() => navigate({ ...noticeRoute(item), preview: false })}>
            <b className="clip">{item.title}</b><MergeTag/></button><Path tree={tree} row={find(item)}/></div>
          <span className="stretch"/>{mute(item)}
          <Acknowledgement id={reminderId(item.decision!)}/>
          <button className="home-link" onClick={() => navigate(noticeRoute(item))}>{t('审阅变更', 'Review changes')}<ChevronRight size={13}/></button>
        </div>)}
    </div></main>
    {right && current && row && view && <SessionPanel key={current.turnId} {...{ row, view, notices }} selection={{ master, run, navigate }}
      source={<Source item={current} row={row} visible={visible} open={() => navigate(noticeRoute(current))}/>}>
      <div className="panel-body"><section>
        <h3>{current.title}</h3>
        {files?.map(file => <div className="panel-row" key={file.path}><span className="clip">{file.path}</span>
          <small>{file.additions != null && '+' + file.additions} {file.deletions != null && '−' + file.deletions}</small></div>)}
        <Button onClick={() => navigate(noticeRoute(current))}>{current.decision?.prompt.kind === 'worktree' ? t('预览合并', 'Preview merge') : t('打开会话', 'Open session')}</Button>
      </section></div>
    </SessionPanel>}
  </>
}
