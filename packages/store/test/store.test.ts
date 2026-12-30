import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cachePath, openStore } from '../src/index.ts'
import type { CacheFile, Clock, Commit, Decision, Store } from '../src/index.ts'

let directory: string
let store: Store
const clock: Clock = {
  now: () => Date.now(),
  schedule(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(1000)
  directory = mkdtempSync(join(tmpdir(), 'clef-store-'))
  store = await openStore(directory, clock)
})

afterEach(async () => {
  await store.close()
  vi.useRealTimers()
  rmSync(directory, { recursive: true })
})

function command(type: string, sessionId = 'one'): Commit {
  return {
    operationId: sessionId + '/' + type,
    target: sessionId,
    content: { type, sessionId },
    events: [{ runId: 'run', parentId: 'root', sessionId, type, payload: null }],
    projections: [{ key: sessionId, state: type }],
  }
}

test('ordinary writes share the first 16 ms window, controls flush immediately', async () => {
  const a = store.commit(command('a'))
  vi.advanceTimersByTime(15)
  const b = store.commit(command('b'))
  expect(await store.events({ runId: 'run' })).toEqual([])
  vi.advanceTimersByTime(1)
  expect((await Promise.all([a, b])).map(r => r.lastSeq)).toEqual([1, 2])
  expect(store.metrics().transactions).toBe(1)
  const c = store.commit(command('c'))
  const stop = store.commit(command('stop'), 'control')
  expect((await Promise.all([c, stop])).map(r => r.lastSeq)).toEqual([3, 4])
  expect(store.metrics()).toMatchObject({ transactions: 2, queueLength: 0 })
  expect(await store.projection('one')).toEqual({ key: 'one', state: 'stop', seq: 4 })
})

test('receipt replay, target and content conflicts, savepoint rollback and outbox recovery', async () => {
  const send = {
    ...command('dispatch'),
    outbox: [{ id: 'start', payload: { task: 3 } }],
    cursor: { host: 'mac', stream: 'run', generation: 1, seq: 7 },
  }
  const original = await store.commit(send, 'control')
  const retry = { ...send, content: { sessionId: 'one', type: 'dispatch' } }
  expect(await store.commit(retry, 'control')).toEqual(original)
  await expect(store.commit({ ...send, target: 'two' }, 'control')).rejects.toThrow('OperationId conflict')
  await expect(store.commit({ ...send, content: { type: 'other' } }, 'control')).rejects.toThrow('OperationId conflict')

  const broken = {
    ...command('broken'),
    outbox: [{ id: 'rollback', payload: null }],
    deliveries: [{ id: 'duplicate', inbox: 'root', payload: 1 }, { id: 'duplicate', inbox: 'root', payload: 2 }],
    cursor: { ...send.cursor, seq: 99 },
  }
  const failed = expect(store.commit(broken)).rejects.toThrow('UNIQUE')
  const other = store.commit({ ...command('ok', 'two'), cursor: { ...send.cursor, seq: 4 } })
  vi.advanceTimersByTime(16)
  await failed
  expect((await other).lastSeq).toBe(2)
  expect(await store.receipt(broken.operationId)).toBeNull()
  expect(await store.peek('root', 'mcp')).toBeNull()
  expect((await store.projection('one'))?.state).toBe('dispatch')
  expect(await store.effects('unclaimed')).toHaveLength(1)
  expect(await store.claim()).toMatchObject({ id: 'start', state: 'sent' })

  await store.close()
  store = await openStore(directory, clock)
  expect(await store.receipt(send.operationId)).toEqual(original)
  expect(await store.cursor(send.cursor)).toEqual(send.cursor)
  expect(await store.cursor({ ...send.cursor, generation: 2 })).toBeNull()
  expect(await store.claim()).toBeNull()
  expect(await store.effects('sent')).toHaveLength(1)
  await store.commit({ ...command('started'), confirmEffectId: 'start' }, 'control')
  expect(await store.effects('sent')).toEqual([])
  expect(await store.effects('confirmed')).toEqual([{
    id: 'start', payload: { task: 3 }, operationId: send.operationId, state: 'confirmed',
  }])
})

const key: Decision = { requestId: 'q', attemptId: 'attempt', revision: 1 }

test('only the first matching decision writes events and effects, later callers see its outcome', async () => {
  await store.commit({ ...command('wait'), decision: { ...key, action: 'open' } })
  const answer = (actor: string, value: boolean): Commit => ({
    ...command(actor),
    decision: { ...key, action: 'answer', actor, value },
    outbox: [{ id: actor, payload: value }],
  })
  const [first, second] = await Promise.all([
    store.commit(answer('mobile', false)),
    store.commit(answer('mac', true)),
  ])
  expect(first.accepted).toBe(true)
  expect(second.accepted).toBe(false)
  expect(second.decision).toEqual(first.decision)
  expect(second.decision).toMatchObject({ ...key, actor: 'mobile', decidedAt: 1000, value: false, state: 'decided' })
  expect(await store.events({ sessionId: 'one' })).toHaveLength(2)
  expect(await store.effects('unclaimed')).toHaveLength(1)
  expect((await store.claim())?.id).toBe('mobile')
  await store.commit({
    ...command('delivered'), confirmEffectId: 'mobile', decision: { ...key, action: 'deliver' },
  })
  expect((await store.decision(key))?.state).toBe('delivered')
  expect(await store.commit(answer('mobile', false))).toEqual(first)
})

test('superseded, expired, cancelled and stopped requests stay invalid', async () => {
  const change = (type: string, decision: NonNullable<Commit['decision']>) =>
    store.commit({ ...command(type), decision })
  const late = (revision: number) => change('late' + revision, {
    ...key, revision, action: 'answer', actor: 'mac', value: 'yes',
  })
  await change('first', { ...key, action: 'open' })
  await change('second', { ...key, revision: 2, action: 'open', expiresAt: 1100 })
  expect((await late(1)).accepted).toBe(false)
  vi.advanceTimersByTime(100)
  expect(await late(2)).toMatchObject({ accepted: false, decision: { state: 'expired' } })
  await change('third', { ...key, revision: 3, action: 'open' })
  await change('cancel', { ...key, revision: 3, action: 'cancel' })
  expect((await late(3)).accepted).toBe(false)
  await change('fourth', { ...key, revision: 4, action: 'open' })
  await change('stop', { attemptId: key.attemptId, action: 'endAttempt' })
  expect((await late(4)).accepted).toBe(false)
  expect((await change('revive', { ...key, revision: 5, action: 'open' })).accepted).toBe(false)
})

test('each consumer sees the same FIFO, peek is stable, repeated ack never consumes the next item', async () => {
  const items = ['a', 'b', 'c'].map(id => ({ id, inbox: 'root', payload: 'same' }))
  await store.commit({ ...command('mail'), deliveries: items }, 'control')
  expect(await store.peek('root', 'cli')).toEqual(items[0])
  expect(await store.peek('root', 'cli')).toEqual(items[0])
  expect(await store.acknowledge('root', 'cli', 'b')).toBe(false)
  expect(await store.acknowledge('root', 'cli', 'a')).toBe(true)
  expect(await store.acknowledge('root', 'cli', 'a')).toBe(false)
  expect(await Promise.all([store.consume('root', 'cli'), store.consume('root', 'cli')])).toEqual(items.slice(1))
  expect(await store.consume('root', 'cli')).toBeNull()
  expect(await store.consume('root', 'phone')).toEqual(items[0])
})

test('online backup includes buffered writes up to the barrier and then resumes writing', async () => {
  const before = store.commit(command('before'))
  const snapshot = store.snapshot()
  const after = store.commit(command('after'), 'control')
  const [a, file, b] = await Promise.all([before, snapshot, after])
  const copy = new DatabaseSync(file, { readOnly: true })
  try {
    expect(copy.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
    expect(copy.prepare('SELECT type FROM events').all()).toEqual([{ type: 'before' }])
    expect(copy.prepare('SELECT operation_id FROM receipts').all()).toEqual([{ operation_id: a.operationId }])
    expect(copy.prepare('SELECT seq FROM projections').get()?.seq).toBe(1)
  } finally {
    copy.close()
  }
  expect(b.lastSeq).toBe(2)
  expect((await store.usage()).snapshots).toBeGreaterThan(0)
})

test('startup recovers only disposable, unreferenced files and keeps watermarks, receipts and user data', async () => {
  const cursor = { host: 'mac', stream: 'events', generation: 3, seq: 25 }
  const saved = await store.commit({ ...command('persist'), cursor }, 'control')
  const files: CacheFile[] = [
    { kind: 'temporary', id: 'temp' },
    { kind: 'temporary', id: 'owned' },
    { kind: 'replay', id: 'past', expiresAt: 999 },
    { kind: 'replay', id: 'future', expiresAt: 1200 },
    { kind: 'index', id: 'derived' },
  ]
  for (const file of files) {
    writeFileSync(cachePath(directory, file), 'abc')
    await store.registerCache(file, file.id === 'owned' ? ['task', 'run'] : [])
  }
  await store.reference('owned', 'task', false)
  for (const name of ['outputs', 'attachments', 'diagnostics', 'worktrees', 'checkpoints']) {
    writeFileSync(join(directory, name, 'user-data'), 'keep')
  }
  const usage = await store.usage()
  expect(usage.database).toBeGreaterThan(0)
  expect(usage.wal).toBeGreaterThan(0)
  expect(usage).toMatchObject({
    outputs: 16, indexes: 3, attachments: 4, diagnostics: 4, worktrees: 4, checkpoints: 4, reclaimable: 9,
  })
  expect((await store.usage({ includeCheckpoints: false })).checkpoints).toBe(0)
  await store.close()
  store = await openStore(directory, clock)
  expect(await store.usage()).toMatchObject({ outputs: 10, indexes: 0, reclaimable: 0 })
  expect(await store.receipt(saved.operationId)).toEqual(saved)
  expect(await store.cursor(cursor)).toEqual(cursor)
  expect(await store.events({ runId: 'run' })).toHaveLength(1)
  vi.advanceTimersByTime(200)
  await store.reference('owned', 'run', false)
  expect(await store.collect()).toBe(6)
  expect(await store.collect()).toBe(0)
  expect(readFileSync(join(directory, 'attachments', 'user-data'), 'utf8')).toBe('keep')
  expect(await store.usage()).toMatchObject({ outputs: 4, attachments: 4, diagnostics: 4, worktrees: 4 })
})

test('17 same-root sessions dispatch, wait, answer and stop with exactly one receipt per operation', async () => {
  const sessions = Array.from({ length: 17 }, (_, i) => 's' + i)
  const flows = sessions.map(async session => {
    const request = { ...key, attemptId: 'attempt-' + session }
    const commands: Commit[] = [
      { ...command('dispatch', session), outbox: [{ id: session, payload: 'dispatch' }] },
      { ...command('wait', session), decision: { ...request, action: 'open' } },
      { ...command('answer', session), decision: { ...request, action: 'answer', actor: 'mac', value: session } },
      { ...command('stop', session), decision: { action: 'endAttempt', attemptId: request.attemptId } },
    ]
    const receipts = []
    for (const item of commands) receipts.push(await store.commit(item))
    return receipts
  })
  vi.advanceTimersByTime(16)
  const receipts = (await Promise.all(flows)).flat()
  expect(receipts).toHaveLength(68)
  expect(receipts.every(r => r.accepted)).toBe(true)
  expect(new Set(receipts.map(r => r.operationId)).size).toBe(68)
  expect(await Promise.all(receipts.map(r => store.receipt(r.operationId)))).toEqual(receipts)
  const events = await store.events({ runId: 'run', parentId: 'root' })
  expect(events).toHaveLength(68)
  expect(events.map(e => e.seq)).toEqual(Array.from({ length: 68 }, (_, i) => i + 1))
  expect(await store.effects('unclaimed')).toHaveLength(17)
  await Promise.all(sessions.map(async sessionId => {
    const history = await store.events({ sessionId })
    expect(history.map(e => e.type)).toEqual(['dispatch', 'wait', 'answer', 'stop'])
    expect(await store.projection(sessionId)).toMatchObject({ state: 'stop', seq: history[3].seq })
    expect((await store.decision({ ...key, attemptId: 'attempt-' + sessionId }))?.value).toBe(sessionId)
  }))
})

test('20 mixed sessions report write pressure and event loop delay without performance thresholds', async () => {
  const walBefore = (await store.usage()).wal
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  try {
    for (let round = 0; round < 6; round++) {
      const writes = Array.from({ length: 20 }, (_, i) => {
        const session = 'mixed-' + i
        const attemptId = 'a-' + session
        const item = command('progress-' + round, session)
        if (i < 5) {
          item.deliveries = [{ id: item.operationId, inbox: 'root', payload: round }]
        } else if (i < 10) {
          const request = { requestId: session, attemptId, revision: Math.floor(round / 2) }
          item.decision = round % 2 === 0
            ? { ...request, action: 'open' }
            : { ...request, action: 'answer', actor: 'phone', value: round }
        } else if (i < 15) {
          item.outbox = [{ id: item.operationId, payload: 'send' }]
        } else {
          item.cursor = { host: 'mac', stream: session, generation: 1, seq: round }
        }
        return store.commit(item, i === 14 ? 'control' : 'normal')
      })
      vi.advanceTimersByTime(16)
      expect((await Promise.all(writes)).every(r => r.accepted)).toBe(true)
    }
  } finally {
    delay.disable()
  }
  const { peakQueueLength, longestWaitMs, queueLength, transactions } = store.metrics()
  expect(queueLength).toBe(0)
  expect(await store.events({ runId: 'run' })).toHaveLength(120)
  expect(await store.effects('unclaimed')).toHaveLength(30)
  console.log('Clef / store', JSON.stringify({
    sessions: 20, writes: 120, transactions, peakQueueLength,
    longestWaitMs: Number(longestWaitMs.toFixed(3)),
    eventLoopMaxMs: delay.max / 1e6,
    walGrowthBytes: (await store.usage()).wal - walBefore,
  }))
})

test('trigger approval is conditional on both revision and pending status', async () => {
  const event = {
    id: 'trigger_1', source: 'test', action: 'notify', status: 'pending_approval', decision: 'confirm',
    requestDigest: 'digest', revision: 1, summary: { title: 'test' }, payload: { title: 'test', body: 'hello' },
    result: null, error: null, decidedBy: null, decidedAt: null, createdAt: 1000, updatedAt: 1000, expiresAt: 2000,
  } as const
  await store.insertTrigger(event)
  expect(await store.triggerEvents(true)).toEqual([event])
  const approved = { ...event, status: 'running', decidedAt: 1100, updatedAt: 1100, decidedBy: 'desktop' } as const
  expect(await store.updateTrigger({ ...approved, revision: 2 }, 'pending_approval')).toBe(false)
  expect(await Promise.all([
    store.updateTrigger(approved, 'pending_approval'),
    store.updateTrigger({ ...approved, status: 'rejected' }, 'pending_approval'),
  ])).toEqual([true, false])
  expect(await store.trigger(event.id)).toEqual(approved)
})

test('ephemeral output persists without a receipt and retries of external commands stay idempotent', async () => {
  const output = { ...command('output', 'projection'), ephemeral: true }
  const first = await store.commit(output, 'control')
  expect(await store.receipt(output.operationId)).toBeNull()
  expect((await store.commit(output, 'control')).lastSeq).toBe(first.lastSeq! + 1)
  const external = command('dispatch')
  const receipt = await store.commit(external, 'control')
  expect(await store.commit(external, 'control')).toEqual(receipt)
  expect(await store.events({ sessionId: 'one' })).toHaveLength(1)
})

test('prunes only internal receipts in batches and keeps outbox references and deletion rejections', async () => {
  const db = new DatabaseSync(join(directory, 'clef.sqlite'), { readOnly: true })
  try {
    expect(db.prepare("SELECT name FROM pragma_index_info('outbox_operation')").all()).toEqual([{ name: 'operation_id' }])
  } finally { db.close() }
  for (const prefix of ['projection', 'agent']) await store.commit(command('old', prefix), 'control')
  const linked = await store.commit({ ...command('linked', 'agent'), ephemeral: true,
    outbox: [{ id: 'effect', payload: null }] }, 'control')
  const external = await store.commit(command('external', 'two'), 'control')
  const deleted = await store.commit({ ...command('dispatch'), ephemeral: true,
    wire: { type: 'receipt', digest: 'hash', operationId: 'dispatch', recordedAt: 1,
      result: { status: 'accepted', sessionId: 'one' } } }, 'control')
  const purge = await store.commit({ ...command('remove', 'two'), ephemeral: true, purge: {
    sessions: ['one'], attempts: [], turns: [], tasks: [], runs: [], decisions: [], effects: [],
    deliveries: [], batches: {}, cleanup: 'cleanup/delete-one', files: {},
  } }, 'control')
  expect(await store.pruneInternalReceipts(1)).toEqual({ deleted: 1, more: true })
  expect(await store.pruneInternalReceipts(1)).toEqual({ deleted: 1, more: false })
  for (const prefix of ['projection', 'agent']) expect(await store.receipt(prefix + '/old')).toBeNull()
  for (const item of [external, linked]) expect(await store.receipt(item.operationId)).toEqual(item)
  expect(await store.receipt(purge.operationId)).toMatchObject({ accepted: true })
  expect(await store.receipt(deleted.operationId)).toMatchObject({
    accepted: false, wire: { result: { status: 'rejected', reason: 'session-deleted' } },
  })
})

test('reclaim vacuums free pages and truncates WAL alongside the open read-only connection', async () => {
  const saved = await store.commit(command('keep'), 'control')
  const writes = Array.from({ length: 80 }, (_, i) => store.commit({
    operationId: 'projection/' + i, target: 'x'.repeat(4096), events: [], content: null,
  }))
  vi.advanceTimersByTime(16)
  await Promise.all(writes)
  await store.checkpoint()
  const before = await store.usage()
  expect(before.reclaimable).toBeGreaterThan(0)
  await store.pruneInternalReceipts(79)
  const free = await store.usage()
  expect(free.reclaimable).toBeGreaterThan(4096 * 79)
  const after = await store.reclaim()
  expect(after.database).toBeLessThan(before.database)
  expect(after).toMatchObject({ wal: 0, reclaimable: 0 })
  expect(await store.pruneInternalReceipts()).toEqual({ deleted: 0, more: false })
  expect(await store.receipt(saved.operationId)).toEqual(saved)
  expect(await store.events({ sessionId: 'one' })).toHaveLength(1)
})
