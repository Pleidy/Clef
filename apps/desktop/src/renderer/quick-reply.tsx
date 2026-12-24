import { useRef, useState, type ReactNode } from 'react'
import type { TurnActivity, SessionRow } from '../ports'
import type { QuickQuestion } from '@clef/contracts'
import { t } from './language'
import './quick-reply.css'

export function latestQuestion(activity: TurnActivity, message: string, steers?: {messageId:string}[]) {
  const last = activity.messages.at(-1)
  return last?.id === message && !!last.questions?.length && !last.answered &&
    !steers?.some(s => s.messageId === last.answerId) && last.index === activity.steps.length
}

function Choices({heading,options,selected,reply,children}:{
  heading?:string,options:string[],selected?:number,reply?:(i:number)=>void,children:ReactNode
}) {
  if (!reply) return <div className="quick-history">
    {heading && heading !== t('快捷回复','Quick reply') && <b>{heading}</b>}
    <ul>{options.map((option,i) => <li key={i}>{option}</li>)}</ul>{children}
  </div>
  return <div role="group" aria-label={heading} className="turn-quick">
    <small>{heading}</small>
    {options.map((option,i)=><button key={i} aria-pressed={selected===i}
      disabled={selected!=null} onClick={()=>reply(i)}>{option}</button>)}
    {children}
  </div>
}

export function RecordedQuestion({ question }: {question:QuickQuestion & {answer?:string}}) {
  const {title,options,answer}=question
  return <Choices heading={title} options={options} selected={answer ? options.indexOf(answer) : undefined}>
    <small role="status">{answer || t('未回答','Unanswered')}</small>
  </Choices>
}

export function QuickReply({ question, body, row, enabled, live }: {
  question: QuickQuestion; body: string; row: Pick<SessionRow, 'session' | 'attempt'>; enabled: boolean; live: boolean
}) {
  const title = question.title
  const heading = title && title.length <= 36 && !body.includes(title) ? title : t('快捷回复', 'Quick reply')
  const locked = useRef(false)
  const [selected, select] = useState<number>()
  const [sent, markSent] = useState(false)
  const [error, report] = useState('')
  async function reply(index: number) {
    if (!enabled || locked.current) return
    locked.current = true
    select(index)
    report('')
    try {
      const result = await window.clef.taskAction({ kind: 'resume', sessionId: row.session,
        attemptId: row.attempt, prompt: question.options[index], ...(live && { mode: 'steer' as const }) })
      if (result.status === 'accepted') return markSent(true)
      report(result.status === 'rejected' ? result.reason : t('请核对发送结果', 'Check delivery'))
    } catch {
      report(t('发送失败，请重试', 'Failed to send. Try again.'))
    }
    locked.current = false
    select(undefined)
  }
  if (!enabled && question.options.every(o => body.includes(o))) return null
  return <Choices heading={heading} options={question.options} selected={selected} reply={enabled && !sent ? reply : undefined}>
    {selected != null && <small role="status">{sent ? t('已发送', 'Sent') : t('发送中…', 'Sending…')}</small>}
    {error && <small role="alert">{error}</small>}
  </Choices>
}
