import { Acknowledgement } from './Acknowledgement'
import { reminderId } from '@clef/contracts'
import type { Answer, Decision, DecisionResult } from '@clef/contracts'
import { useEffect, useId, useState, useLayoutEffect, useRef, type ReactNode } from 'react'
import { t } from './language'
import { useReply } from './reply-drafts'
import { Question } from './home/question'
import { requestDetails } from './request'
import { ApprovalCard, ArrowUp, Button, ChevronDown, ChevronRight, CircleCheck, Input, MessageCircleQuestion, StatusDot } from '@clef/desktop-ui'
import { requestText, type SessionRow } from '../ports'

function decisionSource({actorId, handledBy}: DecisionResult) {
  if (actorId === 'Clef · assisted') return t('Clef 自动批准','Clef automatic approval')
  switch (handledBy ?? actorId) {
    case 'phone': case 'mobile': return t('手机', 'Phone')
    case 'desktop': return t('本机桌面', 'Desktop')
    case 'mcp': return 'MCP'
    case 'cli': return t('命令行', 'Command line')
    default: return t('来源未知', 'Unknown source')
  }
}

export function approved(d: Decision) {
  return d.state.status === 'delivered' && d.state.result.choice.kind === 'approve'
}

export function approvalLabel(n: number) {
  return n === 1 ? t('已批准','Approved') : t('批准了 ' + n + ' 次', n + ' approvals')
}

function decisionTime(at: number) {
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], {hour12:false}) :
    date.toLocaleString(t('zh-CN','en'), {hour12:false})
}

export function DecisionHistory({items}: {items: Decision[]}) {
  const first = items[0]
  const {state} = first
  if (state.status === 'pending') return null
  const choice = state.result?.choice
  if (approved(first)) {
    const source = state.result && decisionSource(state.result)
    const last = items.at(-1)!.state
    return <details className="approval-log">
      <summary><span><CircleCheck size={14}/>{approvalLabel(items.length)}<ChevronRight size={13}/></span>
        {items.every(d => d.state.status === 'delivered' && decisionSource(d.state.result) === source) && source}
        {state.result && <time>{decisionTime(state.result.decidedAt)}
          {items.length > 1 && last.status === 'delivered' && ' – ' + decisionTime(last.result.decidedAt)}</time>}
      </summary>
      {items.map(d => d.state.status === 'delivered' && <div key={reminderId(d)}>
        <code>{requestText(d)}</code><Result result={d.state.result}/>
      </div>)}
    </details>
  }
  const expired = state.status === 'void'
  const reasons: Record<string,string> = {
    'next-turn':t('已开始下一轮','Next turn started'), isolated:t('已转为独立工作树','Moved to a worktree'),
    'provider-exited':t('执行端已退出','Provider exited'), completed:t('任务已完成','Task completed'),
    failed:t('任务失败','Task failed'), expired:t('请求已过期','Expired'), revoked:t('执行端已撤回','Withdrawn by provider'),
    superseded:t('已被新请求替代','Replaced by a new request'), stopped:t('任务已停止','Task stopped'),
    archived:t('会话已归档','Session archived'), interrupted:t('执行中断','Interrupted')
  }
  const history = <div className="decision-history">
    <b className={expired ? 'amber' : choice?.kind === 'reject' ? 'failed' : 'completed'}>
      {expired ? t('请求已失效','Request expired') + ' · ' + (reasons[state.reason] ?? state.reason) :
        choice?.kind === 'reject' ? t('已拒绝','Denied') : t('已回答','Answered')}
    </b>　{requestText(first)}
    {state.result && <Result result={state.result}/>}
  </div>
  return expired ? <details><summary>{t('请求记录','Request history')}</summary>{history}</details> : history
}

export function deliveryLabel(result: DecisionResult, now: number) {
  if (now - result.decidedAt >= 10000) return t('送达待确认','Delivery unconfirmed')
  return result.choice.kind === 'approve' ? t('已批准，正在送达','Approved, sending') :
    result.choice.kind === 'reject' ? t('已拒绝，正在送达','Denied, sending') : t('已回答，正在送达','Answered, sending')
}

function Delivering({decision, result}: {decision:Decision; result:DecisionResult}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const ms = result.decidedAt + 10000 - Date.now()
    if (ms <= 0) { setNow(Date.now()); return }
    const timer = setTimeout(() => setNow(Date.now()), ms)
    return () => clearTimeout(timer)
  }, [result.decidedAt])
  return <div className="decision-history" role="status">
    <b className="amber">{deliveryLabel(result, now)}</b>　{requestText(decision)}
    <Result result={result}/>
  </div>
}

export function Result({ result }: { result: DecisionResult }) {
  const { choice, decidedAt } = result
  const actor = decisionSource(result)
  const text = choice.kind === 'approve' && choice.conflict === 'wait' ? t('等对方本轮结束后写入', 'Write after the other turn ends')
    : choice.kind === 'approve' && choice.conflict === 'overwrite' ? t('覆盖', 'Overwrite')
    : choice.kind === 'approve' ? (choice.scope === 'session' ? t('批准本会话', 'Approve for session') : t('批准一次', 'Approve once'))
    : choice.kind === 'reply' ? choice.text : choice.kind === 'form' ? Object.entries(choice.values).map(([key, value]) => key + ' · ' + value).join(t('，', ', '))
    : choice.kind === 'reject' ? t('拒绝 ', 'Reject ') + (choice.reason ?? '') : choice.kind === 'merge' ? t('合并', 'Merge') : t('放弃', 'Discard')
  return <p>{actor} · {decisionTime(decidedAt)} · {text}</p>
}

export function Requests({ pending, children }: { pending: Decision[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const first = pending[0] && reminderId(pending[0])
  useLayoutEffect(() => { ref.current!.scrollTop = 0 }, [first])
  return <>
    {pending.length > 1 && <div className="pending-count" role="status">{t('待处理', 'Pending')} · {pending.length}</div>}
    <div ref={ref} className="requests">{children}</div>
  </>
}

export function DecisionCard(props: { decision: Decision; row: SessionRow; pane?: boolean }) {
  return <DecisionBody key={reminderId(props.decision)} {...props}/>
}

function DecisionBody({ decision, row, pane }: { decision: Decision; row: SessionRow; pane?: boolean }) {
  const { prompt, risk, requestedAt, requestId, attemptId, revision, state } = decision
  const { session, title, provider, projectRoot, projectId } = row
  const id = useId()
  const [message, setMessage] = useState('')
  const { draft, edit, remember } = useReply(decision)
  const text = draft?.custom ?? draft?.option ?? ''
  const setText = (custom: string) => edit({ custom })
  const [busy, setBusy] = useState(false)
  const [winner, setWinner] = useState<DecisionResult>()
  async function submit(answer: Answer) {
    setBusy(true)
    try {
      const reply = await window.clef.answer(session, { requestId, attemptId, revision }, answer)
      setWinner(reply.decided)
      if (reply.state === 'rejected') {
        setMessage(t('未受理 · ', 'Rejected · ') + reply.summary)
        setBusy(false)
      } else setMessage(reply.decided ? t('已由其他端处理', 'Handled elsewhere') : t('引擎已接收 · 等待送达', 'Received · Waiting for delivery'))
    } catch { setMessage(t('待核对 · 尚未收到引擎回执', 'Unconfirmed · Waiting for engine receipt')) }
  }
  if (state.status === 'decided') return <Delivering decision={decision} result={state.result}/>
  if (state.status !== 'pending') return <DecisionHistory items={[decision]}/>
  if (winner) return <Delivering decision={decision} result={winner}/>
  if (pane && prompt.kind === 'question') return <>
    <Question decision={decision} send={submit} busy={busy} acknowledgement={<Acknowledgement id={reminderId(decision)}/>}/>
    {message && <p role="status">{message}</p>}
  </>
  const content = requestDetails(decision)
  const source = <>{title} · {provider}　/　{(projectRoot ?? projectId).split('/').at(-1)}</>
  const approval = prompt.kind === 'approval'
  const conflicts = approval && prompt.conflicts
  const receipt = t('回答将发回「', 'Reply to ') + title + t('」', '')
  return <article className={'decision ' + prompt.kind}>
    <fieldset disabled={busy}>
      <ApprovalCard title={content.title} icon={approval ? undefined : <MessageCircleQuestion size={16}/>}
        meta={<><Acknowledgement id={reminderId(decision)}/><span className="amber" title={risk === 'high' ? t('高影响', 'High impact') : t('一般影响', 'Normal impact')}>
          <StatusDot state="waiting"/>{t('等待你', 'Needs you')}</span></>}
        source={<>
          <time>{new Date(requestedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</time>
          {content.raw ? <details><summary title={t('原始 JSON', 'Raw JSON')}>{source}<ChevronDown size={11}/></summary>{content.raw}</details> : source}
        </>}
        actions={content.plan ? <>
          <Button onClick={() => submit({kind:'reject', reason:text || t('请继续修改方案','Please revise the plan')})}>{t('继续修改','Request changes')}</Button>
          <Button tone="primary" onClick={() => submit({kind:'approve', scope:'once'})}>{t('同意并开始','Approve and start')}</Button>
        </> : conflicts && conflicts.length ? <>
          <Button tone="danger" onClick={() => submit({ kind: 'approve', scope: 'once', conflict: 'overwrite' })}>{t('覆盖', 'Overwrite')}</Button>
          <Button onClick={() => submit({ kind: 'approve', scope: 'once', conflict: 'wait' })}>{t('等对方本轮结束', 'Wait for the other turn')}</Button>
          <Button onClick={async () => {
            setBusy(true)
            try {
              const { act } = await import('./task')
              await act({ kind: 'isolate', sessionId: session, attemptId, turnId: decision.turnId })
            } catch (error) { setMessage(String(error)); setBusy(false) }
          }}>{t('转为独立工作树', 'Move to a separate worktree')}</Button>
        </> : approval ? <>
          <Button tone="danger" popoverTarget={id}>{t('拒绝', 'Deny')}<ChevronDown size={12}/></Button>
          <form id={id} popover="auto" className="decision-deny" onSubmit={e => {
            e.preventDefault()
            e.currentTarget.hidePopover()
            void submit({ kind: 'reject', reason: text || undefined })
          }}>
            <Input autoFocus value={text} placeholder={t('原因或纠偏建议（可选）', 'Reason or guidance (optional)')} onChange={e => setText(e.target.value)}/>
            <Button tone="danger" type="submit">{t('拒绝', 'Deny')}</Button>
          </form>
          <span className="stretch"/>
          {prompt.sessionApproval && <Button onClick={() => submit({ kind: 'approve', scope: 'session' })}>{t('本次会话允许', 'Allow for session')}</Button>}
          <Button tone="primary" onClick={() => submit({ kind: 'approve', scope: 'once' })}>{t('允许一次', 'Allow once')}</Button>
        </> : <>
          <small className="stretch clip" title={receipt}>{receipt}</small>
          <Button tone="primary" type="submit" form={id} disabled={prompt.kind === 'question' && !text}>
            {prompt.kind === 'question' ? t('发送回答', 'Send reply') : t('提交回答', 'Submit answers')}<ArrowUp size={14}/>
          </Button>
        </>}>
        <div className="request-detail">
          {conflicts && <div role="alert">
            {conflicts.map(c => <p key={c.turnId + c.path} className="amber">{c.path} {t('已被', 'was modified by')} {c.title} {t('修改，已暂停写入。', '· write paused.')}</p>)}
            <p>{t('转为独立工作树会在新工作树中重新执行本轮请求，原目录已写入的内容保留。', 'Moving reruns this request in a new worktree. Existing writes remain in the original checkout.')}</p>
          </div>}
          {content.body}
          {content.plan && <textarea rows={2} aria-label={t('修改意见','Feedback')} value={text} onChange={e => setText(e.target.value)}
            placeholder={t('修改意见（可选）','Feedback for revision (optional)')}/>}
          {prompt.kind === 'question' && <form id={id} onSubmit={e => { e.preventDefault(); void submit({ kind: 'reply', text }) }}>
            <div className="decision-options">{prompt.options?.map(o =>
              <Button key={o} aria-pressed={text === o} onClick={() => edit({ option: o })}>{o}</Button>)}</div>
            <textarea value={text} rows={3} onChange={e => setText(e.target.value)} placeholder={t('输入回答', 'Enter a reply')}/>
          </form>}
          {prompt.kind === 'form' && <form id={id} onChange={remember} onSubmit={e => {
            e.preventDefault()
            const data = new FormData(e.currentTarget)
            const values: Record<string, string | boolean> = {}
            for (const field of prompt.fields) {
              if (field.type === 'boolean') values[field.fieldId] = data.has(field.fieldId)
              else if (data.get(field.fieldId)) values[field.fieldId] = String(data.get(field.fieldId))
            }
            void submit({ kind: 'form', values })
          }}>
            {prompt.fields.map(f => f.type === 'choice' ? <fieldset key={f.fieldId}>
              <legend>{f.label}</legend>
              <div className="decision-options">{f.options?.map(option => {
                const [label, ...example] = option.split('\n')
                return <label key={option}>
                  <input type="radio" value={option} defaultChecked={draft?.fields?.get(f.fieldId) === option} name={f.fieldId} required={f.required}/>
                  <span>{label}{example.length > 0 && <small>{example.join('\n')}</small>}</span>
                </label>
              })}</div>
            </fieldset> : f.type === 'boolean' ?
              <label key={f.fieldId}><input type="checkbox" defaultChecked={draft?.fields?.get(f.fieldId) === true} name={f.fieldId}/>{f.label}</label> :
              <div key={f.fieldId}>{f.label}<Input type="search" defaultValue={draft?.fields?.get(f.fieldId)?.toString()} aria-label={f.label} required={f.required} name={f.fieldId}/></div>)}
          </form>}
        </div>
      </ApprovalCard>
    </fieldset>
    {message && <p role="status">{message}</p>}
  </article>
}
