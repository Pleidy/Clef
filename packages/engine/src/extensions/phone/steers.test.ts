import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OutputStore } from '@clef/output'
import type { TurnData } from '../../session-features/state.ts'
import { steers } from './steers.ts'

const input = { messageId: 'u', prompt: '继续' }
const turn: TurnData = { turnId: 't', attemptId: 'a', sessionId: 's', workspaceId: '', input: '', status: 'ended',
  checkpoint: 'none', merge: 'unavailable', steers: [input], outcome: { work: 'succeeded', checks: 'not-run', summary: '前文后文' } }
async function archive(dir: string, frames: object[]) {
  const store = new OutputStore(join(dir, 'outputs'), 0)
  await store.open('t')
  await store.append('t', Buffer.from(frames.map(f => JSON.stringify(f)).join('\n') + '\n'))
  await store.close('t')
}

it('matches Codex steer receipts, excluding child output and omitted commentary', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-codex-'))
  const message = (threadId: string, id: string, text: string) => ({ method: 'item/completed', params: {
    threadId, item: { type: 'agentMessage', id, text, questions: id === 'q' ? [{ options: ['继续'] }] : [] },
  } })
  await archive(dir.path, [
    { method: 'turn/started', params: { threadId: 'main' } },
    message('main', 'q', '前'), message('main', 'm', '文'), message('child', 'c', '其他'),
    { id: 'u', result: { turnId: 'native' } }, message('main', 'end', '后文'),
  ])
  const positioned = { ...input, afterMessageId: 'm', afterQuestionId: 'q' }
  expect(JSON.parse(await steers(dir.path, turn, 29))).toEqual([{ ...positioned, offset: 2 }])
  expect(JSON.parse(await steers(dir.path, { ...turn, outcome: { ...turn.outcome!, summary: '后文' } }, 29))).toEqual([positioned])
  expect(JSON.parse(await steers(dir.path, turn, 28))).toEqual([input])
})

it('uses the Claude API message id before a user echo, never the result UUID list alone', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-echo-'))
  const other = { messageId: 'v', prompt: '补充' }
  await archive(dir.path, [
    { type: 'assistant', uuid: 'uuid', message: { id: 'm', content: [{ type: 'text', text: '前文' }] } },
    { type: 'user', uuid: 'u' },
    { type: 'assistant', message: { id: 'end', content: [{ type: 'text', text: '后文' }] } },
    { type: 'result', user_message_uuids: ['u', 'v'] },
  ])
  expect(JSON.parse(await steers(dir.path, { ...turn, steers: [input, other] }, 29)))
    .toEqual([{ ...input, afterMessageId: 'm', offset: 2 }, other])
})

it('matches ACP user chunks only with an identifiable steer', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-acp-'))
  const chunk = (sessionUpdate: string, text: string, messageId?: string) => ({ method: 'session/update',
    params: { update: { sessionUpdate, content: { type: 'text', text }, messageId } } })
  await archive(dir.path, [chunk('agent_message_chunk', '前'), chunk('user_message_chunk', '继续'),
    chunk('agent_message_chunk', '文'), chunk('user_message_chunk', '继续', 'u')])
  expect(JSON.parse(await steers(dir.path, turn, 29))).toEqual([{ ...input, afterMessageId: 't', offset: 2 }])
})
