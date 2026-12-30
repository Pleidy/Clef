import { randomUUID } from 'node:crypto'
import { on } from 'node:events'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { indexWriter } from '@clef/search'
import { commitBatch, receipt } from './commands.ts'
import { readDecision } from './decisions.ts'
import type { Commit, Decision, OperationId } from './ports.ts'
import { queries } from './queries.ts'
import { internalReceipts, retention } from './retention.ts'
import { migrate } from './schema.ts'
import { triggers } from './triggers.ts'
import { categories } from './storage.ts'

function open(directory: string, now: number) {
  const path = join(directory, 'clef.sqlite')
  for (const name of categories) mkdirSync(join(directory, name), { recursive: true, mode: 0o700 })
  const writer = new DatabaseSync(path)
  writer.exec('PRAGMA busy_timeout = 5000')
  chmodSync(path, 0o600)
  writer.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON')
  migrate(writer)
  const reader = new DatabaseSync(path, { readOnly: true })
  reader.exec('PRAGMA busy_timeout = 5000')
  const files = retention(directory, path, writer, reader)
  const index = indexWriter(directory, path)
  files.collect(now)

  return {
    ...files,
    ...triggers(writer),
    ...queries(reader, writer),
    writeIndex: index.write,
    checkpoint() {
      writer.exec('PRAGMA wal_checkpoint(PASSIVE)')
    },
    reclaim(at: number, options?: Parameters<typeof files.usage>[1]) {
      index.close()
      files.clearSearch()
      files.collect(at)
      const { changes } = writer.prepare(`DELETE FROM receipts WHERE ${internalReceipts}`).run()
      writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const free = Number(writer.prepare('PRAGMA freelist_count').get()!.freelist_count)
      if (free > 0 || changes) writer.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
      return files.usage(at, options)
    },

    batch(commands: Commit[], at: number) {
      const started = performance.now()
      return { started, results: commitBatch(writer, commands, at) }
    },

    receipt: (id: OperationId) => receipt(reader, id),
    decision: (key: Decision, at: number) => readDecision(reader, key, at),

    async snapshot() {
      const file = join(directory, 'snapshots', randomUUID() + '.sqlite')
      await backup(writer, file)
      return file
    },

    close() {
      index.close()
      reader.close()
      writer.close()
    },
  }
}

export type Operations = ReturnType<typeof open>
type Request = {
  [K in keyof Operations]: { method: K; args: Parameters<Operations[K]> }
}[keyof Operations]

const operations = open(workerData.directory, workerData.now)
const port = parentPort!
port.postMessage({ ready: true })

// Await each operation, including online backup, before starting the next queued write.
for await (const [request] of on(port, 'message')) {
  const { method, args } = request as Request
  try {
    const result = await Reflect.apply(operations[method], operations, args)
    port.postMessage({ result: result ?? null })
  } catch (error) {
    port.postMessage({ error: (error as Error).message })
  }
  if (method === 'close') break
}
port.close()
