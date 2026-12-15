import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { dataVariable } from '@clef/product'
import { expect, it, vi } from 'vitest'
import { activity, archiveMetrics } from '../src/main/task-activity'

it('indexes one completed archive once for simultaneous readers and reads zero bytes on reopen', async () => {
  using home = mkdtempDisposableSync('/tmp/clef-index-')
  vi.stubEnv(dataVariable, home.path)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const message = { type: 'agentMessage', id: 'msg', delivery: 'async' }
    const start = JSON.stringify({ method: 'item/started', params: { item: { ...message, startedAtMs: 42 } } })
    const end = JSON.stringify({ method: 'item/completed', params: { item: {
      ...message, questions: [{ options: ['yes', 'no'], private: 'secret' }] } } })
    const commands = Array.from({ length: 152 }, (_, i) => JSON.stringify({ method: 'item/completed', params: {
      item: { type: 'commandExecution', id: String(i), status: 'completed', command: 'test ' + i, aggregatedOutput: 'a'.repeat(1024) }
    } })).join('\n') + '\n'
    const frames = start + '\n' + commands + end + '\n'
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames), 0)
    header.writeUInt32BE(content.length, 4)
    const file = join(home.path, 'outputs', createHash('sha256').update('test-turn').digest('hex') + '.blocks')
    writeFileSync(file, Buffer.concat([header, content]))
    const count = () => new Promise<number>(resolve => activity(home.path, 'test-turn', false, v => resolve(v.steps.length)))
    const before = { ...archiveMetrics }
    expect(await Promise.all([count(), count()])).toEqual([152, 152])
    await vi.waitFor(() => expect(archiveMetrics.completed).toBe(before.completed + 1))
    expect(archiveMetrics.compressedBytes - before.compressedBytes).toBe(content.length + 8)
    expect(archiveMetrics.decodedBytes - before.decodedBytes).toBe(Buffer.byteLength(frames))
    const indexed = { ...archiveMetrics }
    expect(await count()).toBe(152)
    const messages = await new Promise(resolve => activity(home.path, 'test-turn', false, v => resolve(v.messages)))
    expect(messages).toEqual([{ id: 'msg', at: 42, index: 0, questions: [{ options: ['yes', 'no'] }] }])
    expect(archiveMetrics).toEqual(indexed)
  } finally { vi.unstubAllEnvs() }
})

it('watches a live Pi turn before the first block exists', async () => {
  using home = mkdtempDisposableSync('/tmp/clef-live-')
  vi.stubEnv(dataVariable, home.path)
  const publish = vi.fn()
  const close = activity(home.path, 'pi', true, publish)
  try {
    mkdirSync(join(home.path, 'outputs'))
    const frames = [
      { type: 'tool_execution_start', toolCallId: 'one', toolName: 'write', args: { path: 'result.md' } },
      { type: 'tool_execution_end', toolCallId: 'one', isError: false },
    ].map(row => JSON.stringify(row) + '\n').join('')
    const content = gzipSync(frames)
    const header = Buffer.alloc(8)
    header.writeUInt32BE(Buffer.byteLength(frames))
    header.writeUInt32BE(content.length, 4)
    writeFileSync(join(home.path, 'outputs', createHash('sha256').update('pi').digest('hex') + '.blocks'), Buffer.concat([header, content]))
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      steps: [expect.objectContaining({ status: 'success', changes: [{ path: 'result.md' }] })],
    })))
  } finally { close(); vi.unstubAllEnvs() }
})
