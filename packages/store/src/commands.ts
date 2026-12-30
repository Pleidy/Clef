import { purge } from './purge.ts'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { applyDecision, readDecision } from './decisions.ts'
import type { Commit, OperationId, Receipt } from './ports.ts'

// Hash the incoming command, independent of key order and the reducer's generated IDs.
function digest({ content, decision, confirmEffectId }: Commit) {
  const json = JSON.stringify({ content, decision, confirmEffectId }, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  })
  return createHash('sha256').update(json).digest('hex')
}

export function receipt(db: DatabaseSync, id: OperationId): Receipt | null {
  const row = db.prepare('SELECT result FROM receipts WHERE operation_id=?').get(id)
  return row ? JSON.parse(String(row.result)) : null
}

function apply(db: DatabaseSync, command: Commit, hash: string, now: number): Receipt {
  const { operationId, target, decision } = command
  const ephemeral = command.ephemeral === true && !decision && !command.wire && !command.outbox && !command.purge
  const original = !ephemeral && receipt(db, operationId)
  if (original) {
    if (original.target !== target || original.digest !== hash) throw new Error('OperationId conflict')
    return original
  }

  const accepted = !decision || applyDecision(db, decision, now)
  const result: Receipt = { operationId, target, digest: hash, accepted, lastSeq: null }
  if (command.wire) result.wire = command.wire
  if (decision && decision.action !== 'endAttempt') {
    const record = readDecision(db, decision, now)
    if (record) result.decision = record
  }

  if (accepted) {
    const insert = db.prepare(`
      INSERT INTO events(run_id, parent_id, session_id, type, payload) VALUES (?, ?, ?, ?, ?)
    `)
    for (const event of command.events) {
      const row = insert.run(event.runId, event.parentId, event.sessionId, event.type, JSON.stringify(event.payload))
      result.lastSeq = Number(row.lastInsertRowid)
    }
  }

  if (!ephemeral) db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?)').run(operationId, target, hash, JSON.stringify(result))
  if (!accepted) return result

  if (command.purge) result.removedOperations = purge(db, command.purge,operationId)
  for (const projection of command.projections ?? []) {
    db.prepare(`INSERT INTO projections VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET state=excluded.state, seq=excluded.seq`)
      .run(projection.key, JSON.stringify(projection.state), result.lastSeq)
  }
  for (const effect of command.outbox ?? []) {
    db.prepare(`INSERT INTO outbox(id, operation_id, payload, state) VALUES (?, ?, ?, 'unclaimed')`)
      .run(effect.id, operationId, JSON.stringify(effect.payload))
  }
  if (command.claimEffectId !== undefined) {
    const row = db.prepare("UPDATE outbox SET state='sent' WHERE id=? AND state='unclaimed'")
      .run(command.claimEffectId)
    if (!row.changes) throw new Error('Effect is not available')
  }
  for (const id of command.voidEffectIds ?? []) {
    db.prepare("UPDATE outbox SET state='void' WHERE id=? AND state IN ('unclaimed','sent')").run(id)
  }
  if (command.confirmEffectId !== undefined) {
    const row = db.prepare(`UPDATE outbox SET state='confirmed' WHERE id=? AND state='sent'`)
      .run(command.confirmEffectId)
    if (!row.changes) throw new Error('Effect is not awaiting confirmation')
  }
  for (const delivery of command.deliveries ?? []) {
    const seq = db.prepare('UPDATE delivery_watermark SET seq=seq+1 WHERE id=1 RETURNING seq').get()!.seq
    db.prepare('INSERT INTO deliveries(seq,id, inbox, payload) VALUES (?, ?, ?, ?)')
      .run(seq, delivery.id, delivery.inbox, JSON.stringify(delivery.payload))
  }
  if (command.acknowledge) {
    const { consumerId, resultId } = command.acknowledge
    db.prepare('INSERT OR IGNORE INTO acknowledgements VALUES (?, ?)').run(consumerId, resultId)
  }
  if (command.cursor) {
    const { host, stream, generation, seq } = command.cursor
    db.prepare(`INSERT INTO cursors VALUES (?, ?, ?, ?)
                ON CONFLICT(host, stream, generation) DO UPDATE SET seq=max(seq, excluded.seq)`)
      .run(host, stream, generation, seq)
  }
  return result
}

export function transaction<T>(db: DatabaseSync, body: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = body()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function commitBatch(db: DatabaseSync, commands: Commit[], now: number) {
  const hashes = commands.map(digest)
  return transaction(db, () => commands.map((command, i) => {
    // A rejected command must not roll back unrelated sessions in the same batch.
    db.exec('SAVEPOINT command')
    try {
      const result = apply(db, command, hashes[i], now)
      db.exec('RELEASE command')
      return { result }
    } catch (error) {
      db.exec('ROLLBACK TO command; RELEASE command')
      return { error: (error as Error).message }
    }
  }))
}
