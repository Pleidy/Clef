import { expect, it } from 'vitest'
import type { NativeHistorySession } from '@clef/contracts'
import { historyFailure, historyView } from '../src/renderer/external-chat'

const session: NativeHistorySession = {
  nativeId: 'main', driver: 'codex', origin: 'tui', cwd: '/project', title: 'Main', updatedAt: 1, writer: null,
}
const history = { messages: [{ role: 'user' as const, text: 'hello' }], live: { active: true }, files: undefined }

it('only shows the overview for missing history with children and returns to native chat on recheck', () => {
  const missing = historyFailure(Error('missing'))
  expect(historyView(missing, 0).overview).toBe(false)
  expect(historyView(missing, 2).overview).toBe(true)
  expect(historyView({ status: 'loading' }, 2)).toMatchObject({ overview: false, messages: [] })
  const ready = historyView({ status: 'ready', session, history }, 2)
  expect(ready).toMatchObject({ overview: false, messages: history.messages, live: history.live })
  expect(historyView({ status: 'ready', session, history: { messages: [], live: undefined, files: undefined } }, 2))
    .toMatchObject({ overview: false, messages: [], message: '' })
})

it('retains cached messages offline and drops stale progress and takeover on failed reads', () => {
  expect(historyView({ status: 'offline', session, history }, 2))
    .toMatchObject({ overview: false, messages: history.messages, live: undefined })
  expect(historyView({ status: 'loading', session, history }, 2))
    .toMatchObject({ overview: false, messages: [], live: undefined })
  for (const reason of ['ambiguous', 'unverified', 'invalid-cursor']) {
    const failure = historyFailure(Error(reason))
    expect(failure.status).toBe(reason === 'ambiguous' ? 'ambiguous' : 'error')
    expect(failure.session).toBeUndefined()
    const view = historyView(failure, 2)
    expect(view).toMatchObject({ overview: true, messages: [], live: undefined })
    expect(view.message).toBeTruthy()
  }
})

it('distinguishes an empty desktop session from a removed Claude or other local record', () => {
  expect(historyView(historyFailure(Error('empty')),1,true)).toMatchObject({ overview:true, message:'这个会话还没有对话。' })
  expect(historyView(historyFailure(Error('missing')),1,true).message).toContain('Claude 默认只保留约 30 天')
  expect(historyView(historyFailure(Error('missing')),1).message).toBe('没有找到这个主会话的本机记录。')
})
