import { expect, it } from 'vitest'
import { groups } from '@clef/product/process'
import type { MessageBlock, PhoneActivity } from '@clef/contracts'
import { failureReason, numberedAnswer, primaryAction, sendMode, processSummary, questionText, replyContext, splitTurn, timeDivider } from '../src/conversation'
import { Timeline } from '../src/timeline'

const question = { options: ['蓝色', '绿色'] }
it('keeps unknown, failed and destructive actions separate on mobile',()=>{
  const command=(value:string,status='done')=>({name:'Bash',command:value,value,status})
  const tool={name:'custom',value:'custom',status:'done'}
  const rows=groups([tool,tool,command('test a'),command('test b','failed'),command('test c'),
    command('cp --force a b'),command('git rm file'),command('npm publish'),command('git push'),
    command('pnpm lint'),command('pnpm build')],'mobile')
  expect(rows.map(r=>r.length)).toEqual([1,1,1,1,1,1,1,1,1,2])
})
const group = { id: 'q', items: [question] }
const activity: PhoneActivity = { type: 'phone.activity', turnId: 't', subscriptionId: 's', assets: [], steps: [], questions: [group] }
function history() {
  const h = new Timeline('host', 's')
  h.rows.set('t', { id: 't', kind: 'state', cursor: h.cursor, revision: 1 })
  h.activity.set('t', activity)
  return h
}

it('only offers the last question and consumes it on any subsequent user turn', () => {
  const h = history()
  h.activity.set('t', { ...activity, questions: [{ ...group, id: 'first' }, group] })
  h.item('steers/t', JSON.stringify([{ messageId: 's1', prompt: '其他', afterMessageId: 'first' }]))
  expect(replyContext(h).pending?.group).toEqual(group)
  h.rows.set('next', { id: 'next', kind: 'state', cursor: h.cursor, revision: 2, text: '其他' })
  expect(replyContext(h).pending).toBeUndefined()
  expect(replyContext(h).bubbles.size).toBe(0)
})

it('uses the same options for a steer after an answer and rebuilds labels from history', () => {
  const h = history()
  h.rows.set('next', { id: 'next', kind: 'state', cursor: h.cursor, revision: 2, text: '蓝色' })
  h.item('steers/next', JSON.stringify([{ messageId: 's1', prompt: '绿色', afterMessageId: 'm' }]))
  const { pending, recent, bubbles } = replyContext(h)
  expect(pending).toBeUndefined()
  expect(numberedAnswer('2', recent)).toBe('绿色')
  expect([...bubbles]).toEqual([['next', '1 · 蓝色'], ['s1', '2 · 绿色']])
  h.rows.set('later', { id: 'later', kind: 'state', cursor: h.cursor, revision: 3, text: '绿色' })
  expect(replyContext(h).recent).toBeUndefined()
  expect(replyContext(h).bubbles.has('later')).toBe(false)
})

it('handles free-form steers after the question or a later message', () => {
  for (const position of [{ afterMessageId: 'q' }, { afterMessageId: 'm', afterQuestionId: 'q' }]) {
    const h = history()
    h.steers.set('t', [{ messageId: 's', prompt: '蓝色!', ...position }])
    const result = replyContext(h)
    expect(result.pending).toBeUndefined()
    expect(result.bubbles.size).toBe(0)
    expect(result.recent).toEqual(group)
  }
})

it('uses a title or the last non-empty paragraph and converts only exact single-question numbers', () => {
  expect(questionText({ ...question, title: '标题' }, '正文')).toBe('标题')
  expect(questionText(question, '说明\n\n第一行\n第二行\n\n ')).toBe('第一行\n第二行')
  expect(questionText(question, '字'.repeat(121))).toBe('字'.repeat(120))
  for (const input of ['1', '1.', '１']) expect(numberedAnswer(input, group)).toBe('蓝色')
  for (const input of ['0', '3', '1 蓝色', '1.2']) expect(numberedAnswer(input, group)).toBe(input)
  expect(numberedAnswer('1', { ...group, items: [question, question] })).toBe('1')
  expect(numberedAnswer('1')).toBe('1')
})

it('splits live blocks and archived text identically, placing unpositioned steers first', () => {
  const blocks = ['第一段', '后续'].map((text, i): MessageBlock => ({
    turnId: 't', sessionId: 's', kind: 'text', messageId: 'm' + i, blockId: 'text', text, version: 1, mode: 'final',
  }))
  const old = { messageId: 'u', prompt: '补充' }
  const message = { messageId: 'v', prompt: '插话', afterMessageId: 'm0' }
  const separated = [{ kind: 'answer', text: '第一段\n\n后续' }]
  expect(splitTurn('', [], blocks)).toEqual(separated)
  expect(splitTurn('第一段后续', [], [], [3])).toEqual(separated)
  const live = splitTurn('', [old, message], blocks)
  expect(live).toEqual([{ kind: 'steer', message: old }, { kind: 'answer', text: '第一段' },
    { kind: 'steer', message }, { kind: 'answer', text: '后续' }])
  expect(splitTurn('第一段后续', [old, { ...message, offset: 3 }])).toMatchObject(live)
})

it('counts operations and changed files and applies the ten second and failure rules', () => {
  const value = { ...activity, startedAt: 1000, steps: [{ id: 'r', title: '思考摘要', state: 'done' }] }
  expect(processSummary(value, false, 10999).visible).toBe(false)
  expect(processSummary(value, false, 11000)).toEqual({ seconds: 10, operations: 0, files: 0, visible: true })
  expect(processSummary(undefined, true).visible).toBe(true)
  expect(processSummary({ ...value, endedAt: 3000, fileCount: 25, steps: [...value.steps,
    { id: 'op', title: '修改文件', state: 'done' }] }, false)).toEqual({ seconds: 2, operations: 1, files: 25, visible: true })
})

it('shows the first time, ten minute gaps and local date changes', () => {
  const at = new Date(2026, 1, 2, 0, 1).getTime()
  expect(timeDivider(at, undefined, at)).toBe('00:01')
  expect(timeDivider(at + 599999, at, at)).toBeUndefined()
  expect(timeDivider(at + 600000, at, at)).toBe('00:11')
  expect(timeDivider(at, at - 120000, at)).toBe('00:01')
  expect(timeDivider(at, undefined, at + 86400000)).toBe('昨天 00:01')
  expect(timeDivider(at, undefined, at + 172800000)).toBe('2月2日 00:01')
  expect(timeDivider(at, undefined, new Date(2027, 0, 1).getTime())).toBe('2026年2月2日 00:01')
})

it('matches an unpositioned exact option and restores only a missing question heading', () => {
  const h = history()
  h.activity.set('t', { ...activity, questions: [{ id: 'q', items: [{ ...question, title: '哪种颜色？' }] }] })
  h.steers.set('t', [{ messageId: 'u', prompt: '其他' }])
  expect(replyContext(h).pending).toBeDefined()
  h.steers.set('t', [{ messageId: 'u', prompt: '绿色' }])
  const context = replyContext(h)
  expect(context.pending).toBeUndefined()
  expect(context.bubbles.get('u')).toBe('2 · 绿色')
  expect(context.headings.get('u')).toBe('哪种颜色？')
  h.rows.set('outcome/t', { kind: 'result', state: 'completion', cursor: h.cursor, revision: 2, id: 'outcome/t', text: '哪种颜色？' })
  expect(replyContext(h).headings.size).toBe(0)
})

it('uses one main action for blank, ready, running and stopping states', () => {
  expect(primaryAction(false, false, false)).toBe('disabled')
  expect(primaryAction(false, true, false)).toBe('send')
  expect(primaryAction(true, false, false)).toBe('stop')
  expect(primaryAction(true, true, false)).toBe('queue')
  expect(primaryAction(true, false, true)).toBe('stopping')
  expect(primaryAction(true, true, true)).toBe('stopping')
})

it('defaults both typed answers and option taps to steering only for a pending question with steering available', () => {
  expect(sendMode(true, true)).toBe('steer')
  expect(sendMode(true, false)).toBe('queue')
  expect(sendMode(false, true)).toBe('queue')
})

it('merges earlier steps by ID and keeps them when the live window moves',()=>{
  const h=history()
  const step=(id:string)=>({id,title:'运行命令',state:'done'})
  h.updateActivity({...activity,stepCount:3,omittedSteps:2,steps:[step('c')]})
  expect(processSummary(h.activity.get('t'),false).operations).toBe(3)
  h.item('steps/t',JSON.stringify([step('a'),step('b')]))
  h.updateActivity({...activity,stepCount:4,omittedSteps:2,steps:[step('c'),step('d')]})
  expect(h.activity.get('t')).toMatchObject({omittedSteps:0,steps:['a','b','c','d'].map(step)})
})

it('explains API failures and gives the computer-side action',()=>{
  expect(failureReason('API error 429')).toContain('在电脑上重试')
  expect(failureReason('authentication_failed')).toContain('登录')
  expect(failureReason('billing_error')).toContain('额度')
})
