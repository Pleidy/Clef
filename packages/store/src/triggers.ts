import type { DatabaseSync } from 'node:sqlite'
import type { TriggerEvent } from './ports.ts'

const columns = `id, source, action, request_digest AS requestDigest, status, decision, revision,
  summary_json AS summary, payload_json AS payload, result_json AS outcome,
  decided_by AS decidedBy, decided_at AS decidedAt, expires_at AS expiresAt,
  created_at AS createdAt, updated_at AS updatedAt`

function decode(row: Record<string, unknown>): TriggerEvent {
  const { summary, payload, outcome, ...fields } = row
  return { ...fields, summary: JSON.parse(String(summary)), payload: JSON.parse(String(payload)),
    ...JSON.parse(String(outcome)) }
}

export function triggers(db: DatabaseSync) {
  return {
    trigger(id: string) {
      const row = db.prepare(`SELECT ${columns} FROM trigger_events WHERE id = ?`).get(id)
      return row ? decode(row) : null
    },
    triggerEvents(recover: boolean) {
      const filter = recover ? "status IN ('pending_approval','running')" :
        "status = 'pending_approval' OR id IN (SELECT id FROM trigger_events WHERE status != 'pending_approval' ORDER BY updated_at DESC LIMIT 50)"
      return db.prepare(`SELECT ${columns} FROM trigger_events WHERE ${filter} ORDER BY updated_at DESC`).all().map(decode)
    },
    insertTrigger(e: TriggerEvent) {
      db.prepare('INSERT INTO trigger_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        e.id, e.source, e.action, e.requestDigest, e.status, e.decision, e.revision,
        JSON.stringify(e.summary), JSON.stringify(e.payload), JSON.stringify({ result: e.result, error: e.error }),
        e.decidedBy, e.decidedAt, e.expiresAt, e.createdAt, e.updatedAt)
    },
    updateTrigger(e: TriggerEvent, from: 'pending_approval' | 'running') {
      return db.prepare(`UPDATE trigger_events SET status=?, decided_by=?, decided_at=?, updated_at=?, result_json=?
        WHERE id=? AND status=? AND revision=?`).run(e.status, e.decidedBy, e.decidedAt, e.updatedAt,
        JSON.stringify({ result: e.result, error: e.error }), e.id, from, e.revision).changes === 1
    },
  }
}
