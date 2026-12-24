import type { MessageBlock, PhoneActivity, PhoneSteer, QuickQuestion } from '@clef/contracts'
import type { Timeline } from './timeline'

export type Group = NonNullable<PhoneActivity['questions']>[number]
export type Question = { turnId: string, group: Group, body: string }

export function liveQuestionBody(history: Timeline, turnId: string, group: Group) {
  return [...history.blocks.values()].filter(b => b.kind === 'text' && b.turnId === turnId && b.messageId === group.id)
    .map(b => b.text).join('')
}

export function questionText(item: QuickQuestion, answer: string) {
  if (item.title) return item.title
  const paragraph = answer.trim().split(/\r?\n[ \t]*\r?\n/).at(-1) ?? ''
  return Array.from(paragraph.trim()).slice(0, 120).join('')
}

export function numberedOption(text: string, group?: Group) {
  if (group?.items.length !== 1) return
  const number = text.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10))
  const match = /^([1-9]\d*)[.．]?$/.exec(number)
  return match ? group.items[0].options[Number(match[1]) - 1] : undefined
}

export function numberedAnswer(text: string, group?: Group) {
  return numberedOption(text, group) ?? text
}

export function sendMode(pending: boolean, canSteer: boolean) {
  return pending && canSteer ? 'steer' : 'queue'
}

export function primaryAction(running: boolean, ready: boolean, stopping: boolean) {
  if (stopping) return 'stopping'
  if (running) return ready ? 'queue' : 'stop'
  return ready ? 'send' : 'disabled'
}

// Rebuild associations from shared history. A turn's opening message answers
// the previous question and its steers may revise that answer until it ends.
export function replyContext(history: Timeline) {
  const bubbles = new Map<string, string>()
  const headings = new Map<string, string>()
  const bodies = new Map<string, string>()
  let turn = ''
  for (const row of history.rows.values()) {
    if (row.kind === 'state') turn = row.id
    else if (row.state === 'completion' && row.text) bodies.set(turn,row.text)
  }
  function questionBody(turnId: string, group: Group) {
    return bodies.get(turnId) ?? liveQuestionBody(history,turnId,group)
  }
  const shown = new Set<Group>()
  function heading(id: string, turnId: string, group: Group) {
    if (shown.has(group)) return
    shown.add(group)
    const body = questionBody(turnId, group)
    const missing = group.items.map(item => item.title).filter(title => title && !body.includes(title))
    if (missing.length) headings.set(id, missing.join('\n'))
  }
  let pending: Question | undefined
  let recent: Group | undefined
  function label(id: string, text?: string, group?: Group) {
    if (!text || !group) return
    for (const item of group.items) {
      const index = item.options.indexOf(text)
      if (index >= 0) {
        bubbles.set(id, (index + 1) + ' · ' + text)
        return
      }
    }
  }
  for (const row of history.rows.values()) {
    if (row.kind !== 'state') continue
    if (pending) heading(row.id, pending.turnId, pending.group)
    recent = pending?.group
    label(row.id, row.text, recent)
    const groups = history.activity.get(row.id)?.questions
    const group = groups?.at(-1)
    pending = group && { turnId: row.id, group, body: questionBody(row.id,group) }
    for (const steer of history.steers.get(row.id) ?? []) {
      const id = steer.afterQuestionId ?? steer.afterMessageId
      const answered = id ? groups?.find(g => g.id === id)
        : groups?.findLast(g => g.items.some(item => item.options.includes(steer.prompt)))
      if (answered) {
        heading(steer.messageId, row.id, answered)
        recent = answered
        if (answered === group) pending = undefined
      }
      label(steer.messageId, steer.prompt, recent)
    }
  }
  return { pending, recent, bubbles, headings }
}

type Segment = { kind: 'answer', text: string } | { kind: 'steer', message: PhoneSteer }

export function splitTurn(body: string, steers: PhoneSteer[], blocks: MessageBlock[] = [], messageBreaks: number[] = []) {
  const ends = new Map<string, number>()
  if (blocks.length) {
    body = ''
    messageBreaks = []
    let last: string | undefined
    for (const block of blocks) {
      if (block.kind !== 'text') continue
      if (last && block.messageId !== last) messageBreaks.push(body.length)
      last = block.messageId
      body += block.text
      ends.set(block.messageId, body.length)
    }
  }
  const parts: Segment[] = []
  let start = 0
  function answer(end: number) {
    if (end > start) {
      const cuts = messageBreaks.filter(at => start < at && at < end)
      const text = [...cuts, end].map((at, i) => body.slice(cuts[i - 1] ?? start, at)).join('\n\n')
      parts.push({ kind: 'answer', text })
    }
    start = end
  }
  const positions = steers.map(message => ({
    message, at: message.offset ?? ends.get(message.afterMessageId ?? '') ?? 0,
  }))
  for (const { message, at } of positions.sort((a, b) => a.at - b.at)) {
    answer(at)
    parts.push({ kind: 'steer', message })
  }
  answer(body.length)
  return parts
}

type ProcessData = Partial<Pick<PhoneActivity, 'startedAt'|'endedAt'|'steps'|'omittedSteps'|'files'|'fileCount'>> & { operations?: number }
export function processSummary(activity: ProcessData | undefined, failed: boolean, now = Date.now()) {
  const elapsed = activity?.startedAt == null ? 0 : (activity.endedAt ?? now) - activity.startedAt
  const seconds = Math.max(0, Math.floor(elapsed / 1000))
  const operations = activity?.operations ?? activity?.steps?.reduce((n,s)=>n+Number(s.title !== '思考摘要'),activity.omittedSteps ?? 0) ?? 0
  const files = activity?.fileCount ?? activity?.files?.length ?? 0
  return { seconds, operations, files, visible: failed || operations > 0 || seconds >= 10 || (activity?.startedAt == null && files > 0) }
}

export function timeDivider(current: number, previous?: number, now = Date.now()) {
  const date = new Date(current)
  const changed = previous != null && date.toDateString() !== new Date(previous).toDateString()
  if (!changed && previous != null && current - previous < 600_000) return
  const time = [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) return time
  const year = date.getFullYear() === today.getFullYear() ? '' : date.getFullYear() + '年'
  today.setDate(today.getDate() - 1)
  if (!year && date.toDateString() === today.toDateString()) return '昨天 ' + time
  return year + (date.getMonth() + 1) + '月' + date.getDate() + '日 ' + time
}

export function failureReason(error='') {
  if (/401|403|authenticat|api.key|unauthorized|登录|权限/i.test(error)) return '服务拒绝了请求，请在电脑上检查登录和访问权限。'
  if (/quota|credit|billing|balance|额度|余额/i.test(error)) return '服务额度不足，请在电脑上检查账户。'
  if (/429|rate.limit|overloaded|限流/i.test(error)) return '服务繁忙，请稍后在电脑上重试。'
  if (/timeout|timed out|connection|network|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|超时|网络/i.test(error)) return '连接服务失败，请在电脑上检查网络后重试。'
  if (/context.length|context.window|too many tokens|上下文/i.test(error)) return '对话过长，请在电脑上缩短上下文后重试。'
  return '服务未能完成请求，请在电脑上查看详情并重试。'
}
