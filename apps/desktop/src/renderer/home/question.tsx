import { Button, Tag } from '@clef/desktop-ui'
import type { ReactNode } from 'react'
import { useReply } from '../reply-drafts'
import type { Answer, Decision } from '@clef/contracts'
import { t } from '../language'
import { Icon } from '../ui'
import { ClockTime } from './parts'
import './question.css'

export function Question({ decision, send, busy, children, acknowledgement }: {
  decision: Decision; send(answer: Answer): void; busy?: boolean; acknowledgement?: ReactNode; children?: ReactNode
}) {
  const { prompt, impact, requestedAt } = decision
  const { draft, edit } = useReply(decision)
  const custom = draft?.custom ?? ''
  const setCustom = (custom: string) => edit({ custom, option: draft?.option })
  if (prompt.kind !== 'question') return null
  const selected = draft?.option ?? prompt.options?.[0] ?? ''
  const raw = impact.startsWith('[')
  return <form className="home-question" onSubmit={e => {
    e.preventDefault()
    send({ kind: 'reply', text: custom || selected })
  }}>
    <div className="home-line">
      <Icon name="waiting"/><b className="stretch">{prompt.text}</b>
      {acknowledgement}{children ? <Tag tone="amber">{t('提问', 'Question')}</Tag> : <ClockTime at={requestedAt}/>}
    </div>
    {impact && impact !== prompt.text && !raw && <p>{impact}</p>}
    {raw && <details><summary>{t('原始 JSON', 'Raw JSON')}</summary><pre>{impact}</pre></details>}
    {prompt.options?.map(option => <label key={option}>
      <input type="radio" name="option" checked={!custom && selected === option} onChange={() => edit({ option })}/>{option}
    </label>)}
    {!prompt.options?.length && <input required aria-label={t('输入回答', 'Enter a reply')} placeholder={t('输入回答', 'Enter a reply')} value={custom} onChange={e => setCustom(e.target.value)}/>}
    <div className="home-line">{children}<span className="stretch"/>
      {!!prompt.options?.length && <input className="custom-reply" aria-label={t('输入回答', 'Enter a reply')} placeholder={t('输入回答', 'Enter a reply')}
        value={custom} onChange={e => setCustom(e.target.value)}/>}
      <Button type="submit" tone="primary" disabled={busy}>{t('提交回答', 'Submit answer')}</Button></div>
  </form>
}
