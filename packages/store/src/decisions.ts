import type { DatabaseSync } from 'node:sqlite'
import type { Decision, DecisionChange, DecisionRecord } from './ports.ts'

export function readDecision(db: DatabaseSync, key: Decision, now: number): DecisionRecord | null {
  const row = db.prepare(`
    SELECT request_id AS requestId, attempt_id AS attemptId, revision,
           CASE WHEN state='pending' AND expires_at<=? THEN 'expired' ELSE state END AS state,
           expires_at AS expiresAt, actor, decided_at AS decidedAt, value
    FROM decisions WHERE request_id=? AND attempt_id=? AND revision=?
  `).get(now, key.requestId, key.attemptId, key.revision)
  if (!row) return null
  return { ...row, value: row.value === null ? null : JSON.parse(String(row.value)) } as DecisionRecord
}

export function applyDecision(db: DatabaseSync, change: DecisionChange, now: number): boolean {
  if (change.action === 'endAttempt') {
    db.prepare('INSERT OR IGNORE INTO ended_attempts VALUES (?)').run(change.attemptId)
    db.prepare(`UPDATE decisions SET state='cancelled'
                WHERE attempt_id=? AND state='pending'`).run(change.attemptId)
    return true
  }

  const key = [change.requestId, change.attemptId, change.revision] as const
  switch (change.action) {
    case 'open': {
      const result = db.prepare(`
        INSERT INTO decisions(request_id, attempt_id, revision, state, expires_at)
        SELECT ?, ?, ?, 'pending', ?
        WHERE NOT EXISTS (SELECT 1 FROM ended_attempts WHERE attempt_id=?)
          AND NOT EXISTS (SELECT 1 FROM decisions
                          WHERE request_id=? AND attempt_id=? AND revision>=?)
      `).run(...key, change.expiresAt ?? null, change.attemptId, ...key)
      if (!result.changes) return false
      db.prepare(`UPDATE decisions SET state='cancelled'
                  WHERE request_id=? AND attempt_id=? AND revision<? AND state='pending'`).run(...key)
      return true
    }
    case 'answer':
      return db.prepare(`
        UPDATE decisions SET state='decided', actor=?, decided_at=?, value=?
        WHERE request_id=? AND attempt_id=? AND revision=? AND state='pending'
          AND (expires_at IS NULL OR expires_at>?)
      `).run(change.actor, now, JSON.stringify(change.value), ...key, now).changes === 1
    case 'cancel':
      return db.prepare(`UPDATE decisions SET state='cancelled'
                         WHERE request_id=? AND attempt_id=? AND revision=? AND state='pending'`)
        .run(...key).changes === 1
    case 'deliver':
      return db.prepare(`UPDATE decisions SET state='delivered'
                         WHERE request_id=? AND attempt_id=? AND revision=? AND state='decided'`)
        .run(...key).changes === 1
  }
}
