import { once } from 'node:events'
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads'
import type { FilePage, FileQuery } from '@clef/contracts'
import type { Update } from '@clef/search'
import type { Store } from '@clef/store'

export type Request = {
  query: Extract<FileQuery['query'], { kind: 'search' | 'files.search' }>
  project?: { root: string; sessionId: string; turnId: string }
}
export type Result = Extract<FilePage['result'], { kind: 'search' }>

export function searchService(store: Store) {
  async function start() {
    const workerData = await store.writeIndex()
    const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './search.js', import.meta.url),
      { workerData, execArgv: [] })
    const replies = new Set<PromiseWithResolvers<Result>>()
    let failure: Error | undefined
    const stopped = once(worker, 'exit').catch(error => { failure = error }).then(() => {
      running = undefined
      failure ??= new Error('search-closed')
      for (const reply of replies) reply.reject(failure)
    })
    worker.on('message', ({ update, port }: { update: Update; port: MessagePort }) => {
      void store.writeIndex(update).then(() => port.postMessage(true), () => port.postMessage(false))
    })
    return {
      async request(request: Request) {
        if (failure) throw failure
        const reply = Promise.withResolvers<Result>()
        const { port1, port2 } = new MessageChannel()
        replies.add(reply)
        port1.once('message', result => result ? reply.resolve(result) : reply.reject(new Error('search-failed')))
        worker.postMessage({ ...request, port: port2 }, [port2])
        try { return await reply.promise } finally {
          replies.delete(reply)
          port1.close()
        }
      },
      async close() {
        worker.postMessage(null)
        await stopped
      },
    }
  }
  let running: ReturnType<typeof start> | undefined
  return {
    async request(request: Request) {
      return (await (running ??= start().catch(error => { running = undefined; throw error }))).request(request)
    },
    async close() {
      await (await running)?.close()
      running = undefined
    },
  }
}
