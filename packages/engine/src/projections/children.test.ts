import { expect, it } from 'vitest'
import { ChildThreads } from './children.ts'

it('attributes native replies and public operations to their own thread without exposing raw provider traffic', () => {
  const feed = new ChildThreads(1000)
  const activity = (threadId: string, item: object) => feed.observe({ method: 'item/completed', params: { threadId, item } })
  const live: string[] = []
  const stop = feed.follow((row, line) => live.push(row.childId + '/' + line?.text))
  activity('main', { type: 'collabAgentToolCall', tool: 'spawnAgent', id: 'a', receiverThreadIds: ['child'], model: 'm', prompt: 'check weather' })
  expect(activity('child', { type: 'commandExecution', id: 'tool', command: 'private data', aggregatedOutput: 'secret' })).toBe(true)
  activity('child', { type: 'reasoning', id: 'reason', content: ['private'], summary: ['public summary'] })
  activity('child', { type: 'agentMessage', id: 'answer', text: 'sunny' })
  expect(activity('main', { type: 'agentMessage', id: 'm', text: 'parent' })).toBe(false)
  activity('outside', { type: 'agentMessage', id: 'other', text: 'private' })
  feed.observe({ method: 'turn/completed', params: { threadId: 'child', turn: { completedAt: 20, status: 'completed' } } })
  activity('main', { type: 'collabAgentToolCall', tool: 'wait', receiverThreadIds: ['child'],
    agentsStates: { child: { message: 'sunny', status: 'completed' } } })
  activity('main', { type: 'collabAgentToolCall', tool: 'closeAgent', receiverThreadIds: ['child'], completedAtMs: 25000 })
  stop()
  expect(live.join(' ')).not.toMatch(/private|secret|parent/)
  const replay: string[] = []
  feed.follow((row, line) => {
    expect(row).toMatchObject({ childId: 'child', model: 'm', state: 'completed', startedAt: 1000, endedAt: 20000 })
    if (line) replay.push(line.text)
  })()
  expect(replay).toEqual(['check weather', '运行命令 · 完成', 'public summary', 'sunny'])
})

it('replays Claude Agent tools as separate conversations and retains failures', () => {
  const feed = new ChildThreads()
  feed.observe({ message: { content: [{ type: 'tool_use', name: 'Agent', id: 'worker', input: { description: 'review', prompt: 'check' } }] } }, 1000)
  expect(feed.observe({ parent_tool_use_id: 'worker', message: { content: [{ type: 'text', text: 'reply' }] } })).toBe(true)
  feed.observe({ message: { content: [{ type: 'tool_result', tool_use_id: 'worker', content: 'failed', is_error: true }] } }, 2000)
  const lines: string[] = []
  feed.follow((row, line) => {
    expect(row).toMatchObject({ state: 'failed', title: 'review', endedAt: 2000 })
    if (line) lines.push(line.text)
  })()
  expect(lines).toEqual(['check', 'reply', 'failed'])
})
