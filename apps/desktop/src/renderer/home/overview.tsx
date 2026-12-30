import { useState } from 'react'
import { notedTurn, reminderId, type Answer } from '@clef/contracts'
import { ArrowUpRight, History, MessageCircleQuestion, SquareTerminal, X } from '@clef/desktop-ui'
import type { PendingNotice } from '../../needs'
import { requestText, noticeRoute, type SessionRow } from '../../ports'
import { Acknowledgement } from '../Acknowledgement'
import { t } from '../language'
import { useNoted } from '../list-sync'
import { activityLabel, status } from '../model'
import { useReply } from '../reply-drafts'
import type { LiveSession } from '../tree'
import { Elapsed } from '../ui'
import { type Away, awayRequests, QuickRequests, type HomeData, HomeEmpty, providerName, StopTask, time, Wave } from './parts'
import './home.css'

function Summary({ away, needs, navigate }: Pick<HomeData, 'needs' | 'navigate'> & { away: Away }) {
  const [closed, close] = useState(false)
  const noted = useNoted()
  const items = away.items.filter(i => i.kind !== 'failed' || !notedTurn(i.turnId, noted))
  const requests = awayRequests(away, needs)
  if (closed || !items.length && !requests.length) return null
  return <div className="away-bar home-line">
    <button className="home-line stretch" onClick={() => navigate({ panel: 'home', away: true })}>
      <History size={15}/><strong>{t('离开期间', 'While away')}</strong><time>{time(away.from)}–{time(away.to)}</time>
      <i className="home-divider"/>
      <span>{t('手机处理', 'On phone')} <b>{items.filter(i => i.handledBy === 'phone').length}</b></span> ·
      <span>{t('完成', 'Done')} <b>{items.filter(i => i.kind === 'completed').length}</b></span> ·
      <span>{t('失败/待核对', 'Review')} <b>{items.filter(i => i.kind === 'failed').length}</b></span> ·
      <span>{t('待处理', 'Pending')} <b>{requests.length}</b></span>
    </button>
    <button aria-label={t('收起摘要', 'Dismiss summary')} onClick={() => close(true)}><X size={14}/></button>
  </div>
}

function RequestRow({ item, navigate, project }: Pick<HomeData, 'navigate'> & { item: PendingNotice; project: string }) {
  const decision = item.decision
  const { prompt, impact, requestedAt } = decision
  const { resultId } = item.delivery
  const [busy, setBusy] = useState(false)
  const [message, report] = useState('')
  const { draft, edit } = useReply(decision)
  const [custom, expand] = useState(false)
  const title = prompt.kind === 'question' ? prompt.text : item.title
  const command = requestText(decision) || impact
  async function send(answer: Answer) {
    setBusy(true)
    try { report(await window.clef.answerNotice(resultId, answer)) }
    catch { report(t('答复未送达，请重试', 'Reply failed. Try again.')) }
    finally { setBusy(false) }
  }
  return <div className="work-row work-request" data-kind={prompt.kind}>
    <span className="home-stamp">{prompt.kind === 'approval' ? <SquareTerminal/> : <MessageCircleQuestion/>}</span>
    <div className="work-body">
      <div className="home-line">
        <button className="work-name clip" title={title} onClick={() => navigate(noticeRoute(item))}>{title}</button>
        <small className="clip">{project} · {time(requestedAt)}</small>
      </div>
      <div className="home-line work-detail">
        {prompt.kind === 'approval' && <code title={command} className="clip">{command}</code>}
        {prompt.kind === 'form' && <span className="clip">{requestText(decision)}</span>}
        {prompt.kind === 'question' && (custom || draft?.custom || !prompt.options?.length ?
          <form className="home-line stretch" onSubmit={e => {
            e.preventDefault()
            void send({ kind: 'reply', text: e.currentTarget.reply.value })
          }}>
            <input required name="reply" autoFocus={custom} defaultValue={draft?.custom} onChange={e => { expand(true); edit({ custom: e.target.value }) }} placeholder={t('输入回答', 'Enter a reply')}/>
            <button className="home-key primary" disabled={busy}>{t('提交', 'Send')}</button>
          </form> : prompt.options.map(option => <button key={option} className="home-key option" disabled={busy}
            onClick={() => send({ kind: 'reply', text: option })}>{option}</button>))}
      </div>
      {message && <small role="status">{message}</small>}
    </div>
    <div className="work-controls">
      <div className="home-line">
        {prompt.kind === 'approval' && prompt.conflicts?.length && <button className="home-key" onClick={() => navigate(noticeRoute(item))}>{t('处理文件冲突', 'Resolve file conflict')}</button>}
        {prompt.kind === 'approval' && !prompt.conflicts?.length && <>
          <button className="home-key" disabled={busy} onClick={() => send({ kind: 'reject' })}>{t('拒绝', 'Deny')}</button>
          {prompt.sessionApproval && <button className="home-key" disabled={busy} onClick={() => send({ kind: 'approve', scope: 'session' })}>{t('本次会话', 'This session')}</button>}
          <button className="home-key primary" disabled={busy} onClick={() => send({ kind: 'approve', scope: 'once' })}>{t('允许一次', 'Allow once')}</button>
        </>}
        {prompt.kind === 'question' && !!prompt.options?.length && !custom && !draft?.custom &&
          <button className="home-key" onClick={() => expand(true)}>{t('自定义回复', 'Custom reply')}</button>}
        {prompt.kind === 'form' && <button className="home-key" onClick={() => navigate({ panel: 'inbox', resultId })}>{t('填写表单', 'Fill form')}</button>}
      </div>
      <Acknowledgement id={reminderId(decision)}/>
    </div>
  </div>
}

export default function Workbench({ running: sessions, projects, needs, navigate, manage, create, away }: Pick<HomeData, 'needs' | 'navigate'> & {
  running: LiveSession[]; projects: Map<string, string>; create(): void; manage(row: SessionRow): void; away?: Away
}) {
  const running = sessions.filter(({ master, row }) => master || row?.state !== 'waiting')
  const idle = !needs.count && !running.length
  const project = (root: string) => projects.get(root) ?? root.split('/').at(-1)!
  const now = new Date()
  const live = () => navigate({ panel: 'live' })
  return <main className="home-overview">
    <div className="stage-heading home-line">
      <h1>{t('工作台', 'Workbench')}</h1>
      <span className="stage-status" data-ready={idle}>{idle ? t('一切就绪', 'Ready') :
        needs.count + t(' 项需要关注 · ', ' need attention · ') + running.length + t(' 个任务进行中', ' running')}</span>
      <time>{now.toLocaleDateString(document.documentElement.lang, { month: 'short', day: 'numeric' })} · {time(now.getTime())}</time>
    </div>
    {away && <Summary key={away.from} {...{ away, needs, navigate }}/>}
    {!!needs.count && <section>
      <h3 className="home-line">{t('需要你处理', 'Needs you')}<small>{needs.count}</small></h3>
      <div className="home-card">{needs.pending.map(item =>
        <RequestRow key={reminderId(item.decision)} item={item} project={project(item.project)} navigate={navigate}/>)}
        <QuickRequests {...{ needs, navigate }}/>
      </div>
    </section>}
    {!!running.length && <section className="work-active">
      <h3 className="home-line">{t('正在执行', 'Running')}<small>{running.length}</small>
        <button onClick={live}>{t('实时会话', 'Live sessions')}<ArrowUpRight size={14}/></button></h3>
      <div className="home-card">{running.map(({key, row, route, title, master, driver, waiting}) =>
        <div className="work-row work-run" key={key} onContextMenu={row && (e => { e.preventDefault(); manage(row) })}>
          <button className="work-body home-line" onClick={() => navigate(route)}>
            <Wave/>
            <span className="work-body">
              <span className="home-line"><b className="work-name clip">{title}</b><small data-provider={row?.provider ?? driver}>{providerName(row?.provider ?? driver ?? master!.source ?? 'CLI')}</small></span>
              <span className="work-step clip">{waiting && (!row || status(row.state) !== 'running') ? t('等待子会话','Waiting for children') :
                row ? activityLabel(row) : t('正在执行','In progress')}{row && ' · ' + project(row.projectRoot ?? row.projectId)}</span>
            </span>
          </button>
          {row && <Elapsed row={row}/>}
          <div className="home-line"><button className="home-key" aria-label={t('切入实时会话', 'View live sessions')} onClick={live}><ArrowUpRight size={16}/></button>
            {row && status(row.state) === 'running' && <StopTask row={row}/>}</div>
        </div>)}</div>
    </section>}
    {idle && <HomeEmpty {...{ create, navigate }}/>}
  </main>
}
