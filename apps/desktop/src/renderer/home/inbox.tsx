import { Acknowledgement } from '../Acknowledgement'
import { reminderId } from '@clef/contracts'
import { useEffect, useState } from 'react'
import {
  ArrowUpRight, Button, Check, History, ChevronRight, FolderOpen, GitBranch, ShieldCheck, SquareTerminal, Terminal
} from '@clef/desktop-ui'
import type { Answer, DesktopActivity } from '@clef/contracts'
import type { PendingNotice } from '../../needs'
import { requestText, noticeRoute, stepTitle, type Route, type SessionRow } from '../../ports'
import { useReply } from '../reply-drafts'
import { useActivity } from './activity'
import { t } from '../language'
import type { Overview } from '../model'
import { SessionPanel } from '../panel'
import { Icon } from '../ui'
import { Request } from '../request'
import { Question } from './question'
import { type Away, ClockTime, QuickRequests, type HomeData, Path, State } from './parts'
import './inbox.css'

function Source({ item, row, open, visible }: { item: PendingNotice; row: SessionRow; open(): void; visible: boolean }) {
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
      <div className="home-line"><ClockTime at={item.decision.requestedAt}/><span className="clip">{requestText(item.decision)}</span></div>
      {activity?.steps.slice(-3).reverse().map(step => <div className="home-line" key={step.id}><ClockTime at={step.endedAt ?? step.startedAt}/><span className="clip" title={stepTitle(step,t)}>{stepTitle(step,t)}</span></div>)}
    </section>
  </>
}

function DecisionCard({ item, row, open, send }: {
  item: PendingNotice; row?: SessionRow; open(): void; send(answer: Answer): void
}) {
  const { prompt, impact } = item.decision
  const { draft, remember } = useReply(item.decision)
  if (prompt.kind === 'question') return <Question decision={item.decision} send={send}>
    <button type="button" className="home-link" onClick={open}>{t('查看子会话', 'Open child session')}<ArrowUpRight size={13}/></button>
  </Question>
  if (prompt.kind === 'form') return <form className="home-form sh-group" onChange={remember} onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    send({ kind: 'form', values: Object.fromEntries(prompt.fields.map(f =>
      [f.fieldId, f.type === 'boolean' ? data.has(f.fieldId) : String(data.get(f.fieldId))])) })
  }}>
    <Request {...item.decision}/>
    {prompt.fields.map(f => <label key={f.fieldId}>{f.label}
      {f.options ? <select name={f.fieldId} defaultValue={draft?.fields?.get(f.fieldId)?.toString()}>{f.options.map(option => <option key={option}>{option}</option>)}</select>
        : <input type={f.type === 'boolean' ? 'checkbox' : 'text'} name={f.fieldId}
          defaultChecked={f.type === 'boolean' ? draft?.fields?.get(f.fieldId) === true : undefined}
          defaultValue={f.type === 'boolean' ? undefined : draft?.fields?.get(f.fieldId)?.toString()} required={f.required && f.type === 'text'} />}
    </label>)}
    <Button tone="primary" type="submit">{t('提交回答', 'Submit answer')}</Button>
  </form>
  if (prompt.conflicts?.length) return <Button onClick={open}>{t('处理文件冲突', 'Resolve file conflict')}</Button>
  return <>
    {prompt.text.startsWith('{') ? <div className="sh-group"><Request {...item.decision}/></div> : <>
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
  const [message, say] = useState('')
  const [selected, select] = useState(route.resultId)
  const { pending, quickReplies, count } = needs
  const target = route.resultId && notices.find(n => n.delivery.resultId === route.resultId)
  const current = pending.find(n => n.delivery.resultId === selected) ?? pending[0]
  const find = (item: PendingNotice) => records.find(r => r.run === item.delivery.runId && r.session === item.delivery.sessionId)
  const row = current && find(current)
  const master = tree.masters.get(row?.masterSessionId ?? '')
  const run = master?.runs.find(r => r.run === row?.run)
  useEffect(() => {
    inspect(row?.session)
    return () => inspect()
  }, [row?.session, inspect])
  useEffect(() => {
    if (target) document.getElementById('notice-' + target.delivery.resultId)?.scrollIntoView({ block: 'center' })
  }, [target])
  async function act(id: string, answer: Answer) {
    try { say(await window.clef.answerNotice(id, answer)) } catch { say(t('未送达，请核对引擎连接和请求状态。', 'Check engine connection and request status.')) }
  }
  function mute(item: PendingNotice) {
    return <button className="mute" onClick={() => window.clef.mute(item.project, true).then(() => say(t('此项目已静音，可在设置 > 项目中恢复。', 'Project muted. Unmute it in Settings > Projects.')))}>{t('静音', 'Mute')}</button>
  }
  const view = row && model.view(row.session)
  const files = current && view?.turns.get(current.turnId)?.changes?.files
  return <>
    <main className="home-page home-inbox"><div>
      <div className="home-title"><h1>{t('需要你', 'Needs you')}</h1>
        {away && <button className="home-link" onClick={() => navigate({ panel: 'home', away: true })}>{t('离开期间', 'While you were away')}<Icon name="review" size={14}/></button>}
      </div>
      {awayError && <p role="status">{t('无法读取离开期间的动态。', 'Could not load activity while away.')}</p>}
      {message && <p role="status">{message}</p>}
      {route.resultId && !target && !message && <p>{t('这条请求已处理或已失效。', 'Request handled or expired.')}</p>}
      {target && target.decision?.prompt.kind === 'worktree' &&
        <Button onClick={() => navigate(noticeRoute(target))}>{t('在会话中预览合并', 'Preview merge in session')}</Button>}
      {!count && <div className="home-calm" role="status">
        <div className="home-orbit"><span className="home-stamp"><Check size={25}/></span></div>
        <h2>{t('暂无待回复的请求', 'No pending requests')}</h2>
        <p>{t('会话需要你回答或批准时，会显示在这里。', 'Questions and approval requests will appear here.')}</p>
      </div>}
      {!!quickReplies.length && <div className="home-card"><QuickRequests {...{ needs, navigate }}/></div>}
      {pending.map(item => {
        const { resultId } = item.delivery
        const row = find(item)
        const open = () => navigate(noticeRoute(item))
        return <section className="home-card" key={resultId} id={'notice-' + resultId} data-selected={item === current}
          onFocus={() => select(resultId)} onClick={() => select(resultId)}>
          <header className="home-line">
            <button className="home-line clip" onClick={open}><Path tree={tree} row={row}/><ChevronRight size={12}/><span className="clip">{item.title}</span></button>
            <span className="stretch"/>{mute(item)}
            {row?.provider}<i className="home-divider"/><ClockTime at={item.decision.requestedAt}/>
          </header>
          <div>
            <DecisionCard key={reminderId(item.decision)} {...{ item, row, open }} send={answer => act(resultId, answer)}/>
            <Acknowledgement id={reminderId(item.decision)}/>
          </div>
        </section>
      })}
    <ReadActivity open={navigate}/>
    </div></main>
    {right && current && row && view && <SessionPanel key={current.turnId} {...{ row, view, notices }} selection={{ master, run, navigate }}
      source={<Source item={current} row={row} visible={visible} open={() => navigate(noticeRoute(current))}/>}>
      <div className="panel-body"><section>
        <h3>{current.title}</h3>
        {files?.map(file => <div className="panel-row" key={file.path}><span className="clip">{file.path}</span>
          <small>{file.additions != null && '+' + file.additions} {file.deletions != null && '−' + file.deletions}</small></div>)}
        <Button onClick={() => navigate(noticeRoute(current))}>{t('打开会话', 'Open session')}</Button>
      </section></div>
    </SessionPanel>}
  </>
}

function ReadActivity({open}:{open(route:Route):void}) {
  const [history,read]=useState<DesktopActivity[]>([])
  return <details className="read-activity" onToggle={e=>{
    if(e.currentTarget.open)void window.clef.readActivity().then(read)
  }}>
    <summary><History size={14}/>{t('已读动态','Read activity')}<ChevronRight size={14}/></summary>
    {!history.length&&<p>{t('暂无已读动态','No read activity')}</p>}
    {history.map(({sessionId,turnId,attemptId,title,kind,at})=>{
      const date=new Date(at)
      return <button key={turnId+at} onClick={()=>open({panel:'session',sessionId,turnId,attemptId})}>
        <span className="clip">{title}</span>
        {{completed:t('已完成','Completed'),failed:t('失败','Failed'),escalation:t('需要关注','Needs attention'),
          answered:t('已回答','Answered'),approved:t('已批准','Approved'),merged:t('已合并','Merged')}[kind]}
        <span>{date.toDateString()===new Date().toDateString()?t('今天','Today'):(date.getMonth()+1)+'/'+date.getDate()} <ClockTime at={at}/></span>
        <ArrowUpRight size={14}/>
      </button>
    })}
  </details>
}
