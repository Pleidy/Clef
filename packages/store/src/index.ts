import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import type { Update } from '@clef/search'
import type { TriggerEvent, CacheFile, Clock, Commit, Cursor, Decision, EventQuery, OperationId, OutboxItem, Receipt } from './ports.ts'
import type { Operations } from './worker.ts'

export type * from './ports.ts'
export { cachePath } from './storage.ts'

const systemClock: Clock = {
  now: () => Date.now(),
  schedule(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}

interface Pending {
  command: Commit
  enqueued: number
  resolve: (result: Receipt) => void
  reject: (error: Error) => void
}

export type Store = Awaited<ReturnType<typeof openStore>>

export async function openStore(directory: string, clock: Clock = systemClock) {
  const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url), {
    workerData: { directory, now: clock.now() },
  })
  await once(worker, 'message')

  // One response per request, in the same order on the worker's message port.
  const replies: Array<(message: { result?: unknown; error?: string }) => void> = []
  let ended: Error | undefined
  const exited = new Promise<void>(resolve => {
    worker.on('message', message => replies.shift()!(message))
    worker.once('error', error => { ended = error })
    worker.once('exit', () => {
      ended ??= new Error('Store closed')
      for (const reply of replies) reply({ error: ended.message })
      resolve()
    })
  })

  function call<K extends keyof Operations>(method: K, ...args: Parameters<Operations[K]>) {
    type Result = Awaited<ReturnType<Operations[K]>>
    return new Promise<Result>((resolve, reject) => {
      if (ended) return reject(ended)
      worker.postMessage({ method, args })
      replies.push(message => {
        if (message.error !== undefined) reject(new Error(message.error))
        else resolve(message.result as Result)
      })
    })
  }

  const stats = { queueLength: 0, peakQueueLength: 0, longestWaitMs: 0, transactions: 0 }
  let pending: Pending[] = []
  let cancel: (() => void) | undefined
  function flush() {
    if (!pending.length) return
    cancel?.()
    cancel = undefined
    const batch = pending
    pending = []
    const commands = batch.map(item => item.command)
    void call('batch', commands, clock.now()).then(({ started, results }) => {
      stats.queueLength -= batch.length
      stats.transactions++
      stats.longestWaitMs = Math.max(stats.longestWaitMs, started - batch[0].enqueued)
      results.forEach((response, i) => {
        if (response.result) batch[i].resolve(response.result)
        else batch[i].reject(new Error(response.error))
      })
    }, error => {
      stats.queueLength -= batch.length
      for (const item of batch) item.reject(error)
    })
  }

  function commit(command: Commit, priority: 'normal' | 'control' = 'normal') {
    return new Promise<Receipt>((resolve, reject) => {
      pending.push({ command, enqueued: performance.now(), resolve, reject })
      stats.queueLength++
      stats.peakQueueLength = Math.max(stats.peakQueueLength, stats.queueLength)
      if (priority === 'control' || command.decision) flush()
      else cancel ??= clock.schedule(16, flush)
    })
  }

  return {
    commit,
    trigger: (id: string) => call('trigger', id),
    triggerEvents: (recover = false) => call('triggerEvents', recover),
    insertTrigger: (event: TriggerEvent) => call('insertTrigger', event),
    updateTrigger: (event: TriggerEvent, from: 'pending_approval' | 'running') => call('updateTrigger', event, from),
    metrics: () => ({ ...stats }),
    cleanup: () => call('cleanup'),
    cleaned: (key:string) => call('cleaned',key),
    deliveryIndex: () => call('deliveryIndex'),
    recovery: () => call('recovery'),
    events: (query: EventQuery) => call('events', query),
    projection: (key: string) => call('projection', key),
    receipt: (id: OperationId) => call('receipt', id),
    decision: (key: Decision) => call('decision', key, clock.now()),
    cursor: (key: Omit<Cursor, 'seq'>) => call('cursor', key),
    effects: (state: OutboxItem['state']) => call('effects', state),
    claim: () => call('claim'),
    unread: (consumer: string, inbox?: string, after?: number) => call('unread', consumer, inbox, after),
    peek: (inbox: string, consumer: string) => call('peek', inbox, consumer),
    consume: (inbox: string, consumer: string) => call('consume', inbox, consumer),
    acknowledge: (inbox: string, consumer: string, id: string) => call('acknowledge', inbox, consumer, id),
    registerCache: (file: CacheFile, owners: string[]) => call('registerCache', file, owners),
    reference: (id: string, owner: string, active: boolean) => call('reference', id, owner, active),
    collect: () => call('collect', clock.now()),
    usage: (options?: Parameters<Operations['usage']>[1]) => call('usage', clock.now(), options),
    pruneInternalReceipts: (limit?: number) => call('pruneInternalReceipts', limit),
    checkpoint: () => call('checkpoint'),
    reclaim: (options?: Parameters<Operations['usage']>[1]) => call('reclaim', clock.now(), options),
    writeIndex: (update?: Update) => call('writeIndex', update),

    snapshot() {
      flush()
      return call('snapshot')
    },

    async close() {
      flush()
      await call('close')
      await exited
    },
  }
}
