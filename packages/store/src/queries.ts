import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { Cursor, Delivery, EventQuery, Json, OutboxItem, Projection, StoreEvent } from './ports.ts'
import { transaction } from './commands.ts'

type Row = Record<string, SQLOutputValue>

function withPayload<T>(row: Row): T {
  return { ...row, payload: JSON.parse(String(row.payload)) } as T
}

export function queries(reader: DatabaseSync, writer: DatabaseSync) {
  function first(db: DatabaseSync, inbox: string, consumer: string): Delivery | null {
    const row = db.prepare(`
      SELECT id, inbox, payload FROM deliveries d WHERE inbox=?
      AND NOT EXISTS (SELECT 1 FROM acknowledgements WHERE consumer=? AND delivery_id=d.id)
      ORDER BY seq LIMIT 1
    `).get(inbox, consumer)
    return row ? withPayload<Delivery>(row) : null
  }

  return {
    cleanup() {
      return reader.prepare("SELECT key,state FROM projections WHERE key GLOB 'cleanup/delete-*'").all()
        .map(row => ({ key: String(row.key), state: JSON.parse(String(row.state)) as Json }))
    },
    cleaned(key:string) {
      if (key.startsWith('cleanup/delete-')) writer.prepare('DELETE FROM projections WHERE key=?').run(key)
    },
    deliveryIndex() {
      const seq = Number(reader.prepare('SELECT seq FROM delivery_watermark WHERE id=1').get()!.seq)
      const rows = reader.prepare('SELECT id,seq FROM deliveries').all().map(r => [String(r.id),Number(r.seq)] as const)
      return { seq, rows }
    },
    recovery() {
      // UPSERT preserves rowid, including the original ordering of turns, attempts and deliveries.
      const projections: Json[] = []
      let watermark = 0
      for (const row of reader.prepare(`
        SELECT state, seq FROM projections WHERE seq IS NOT NULL AND
          (key GLOB 'task/*' OR key GLOB 'session/*' OR key GLOB 'attempt/*' OR key GLOB 'turn/*'
           OR key GLOB 'decision/*' OR key GLOB 'effect/*' OR key GLOB 'delivery/*')
        ORDER BY rowid
      `).iterate()) {
        projections.push(JSON.parse(String(row.state)))
        watermark = Math.max(watermark, Number(row.seq))
      }
      const tail = reader.prepare(`
        SELECT payload FROM events WHERE seq>? AND type NOT IN ('desktopOutput','operationRecorded','noop') ORDER BY seq
      `).all(watermark).map(row => JSON.parse(String(row.payload)) as Json)
      const nativeAgents = reader.prepare("SELECT state FROM projections WHERE key GLOB 'nativeAgent/*' ORDER BY rowid")
        .all().map(row => JSON.parse(String(row.state)) as Json)
      return { projections, watermark, tail, nativeAgents }
    },

    events(query: EventQuery) {
      const where = ['seq > ?']
      const args: (string | number)[] = [query.after ?? 0]
      for (const [field, value] of [
        ['run_id', query.runId], ['parent_id', query.parentId], ['session_id', query.sessionId], ['type', query.type],
      ] as const) {
        if (value !== undefined) {
          where.push(field + ' = ?')
          args.push(value)
        }
      }
      if (query.attemptIds) {
        where.push(`type IN ('turnChanged','attemptChanged','delivered') AND
          coalesce(json_extract(payload,'$.turn.attemptId'),json_extract(payload,'$.attempt.attemptId'),
            json_extract(payload,'$.delivery.attemptId')) IN (SELECT value FROM json_each(?))`)
        args.push(JSON.stringify(query.attemptIds))
      }
      return reader.prepare(`
        SELECT seq, run_id AS runId, parent_id AS parentId, session_id AS sessionId, type, payload
        FROM events WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?
      `).all(...args, query.limit ?? -1).map(withPayload<StoreEvent & { seq: number }>)
    },

    projection(key: string): (Projection & { seq: number | null }) | null {
      const row = reader.prepare('SELECT state, seq FROM projections WHERE key=?').get(key)
      return row ? { key, state: JSON.parse(String(row.state)), seq: row.seq as number | null } : null
    },

    cursor({ host, stream, generation }: Omit<Cursor, 'seq'>): Cursor | null {
      const row = reader.prepare('SELECT seq FROM cursors WHERE host=? AND stream=? AND generation=?')
        .get(host, stream, generation)
      return row ? { host, stream, generation, seq: Number(row.seq) } : null
    },

    effects(state: OutboxItem['state']) {
      return reader.prepare(`SELECT id, operation_id AS operationId, payload, state
                             FROM outbox WHERE state=? ORDER BY seq`).all(state).map(withPayload<OutboxItem>)
    },

    claim(): OutboxItem | null {
      const row = writer.prepare(`
        UPDATE outbox SET state='sent'
        WHERE seq=(SELECT seq FROM outbox WHERE state='unclaimed' ORDER BY seq LIMIT 1)
        RETURNING id, operation_id AS operationId, payload, state
      `).get()
      return row ? withPayload<OutboxItem>(row) : null
    },

    unread(consumer: string, inbox?: string, after = 0) {
      const filter = inbox === undefined ? '' : 'AND inbox=?'
      return reader.prepare(`
        SELECT seq, id, inbox, payload FROM deliveries d WHERE seq>? ${filter}
        AND NOT EXISTS (SELECT 1 FROM acknowledgements WHERE consumer=? AND delivery_id=d.id)
        ORDER BY seq
      `).all(after, ...(inbox === undefined ? [] : [inbox]), consumer)
        .map(withPayload<Delivery & { seq: number }>)
    },

    peek(inbox: string, consumer: string) {
      return first(reader, inbox, consumer)
    },

    consume(inbox: string, consumer: string) {
      return transaction(writer, () => {
        const item = first(writer, inbox, consumer)
        if (item) writer.prepare('INSERT INTO acknowledgements VALUES (?, ?)').run(consumer, item.id)
        return item
      })
    },

    acknowledge(inbox: string, consumer: string, id: string) {
      return transaction(writer, () => {
        if (first(writer, inbox, consumer)?.id !== id) return false
        writer.prepare('INSERT INTO acknowledgements VALUES (?, ?)').run(consumer, id)
        return true
      })
    },
  }
}
