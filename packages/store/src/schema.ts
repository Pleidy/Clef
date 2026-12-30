import type { DatabaseSync } from 'node:sqlite'

// Only the database owned by Clef has this schema version sequence.
export function migrate(db: DatabaseSync) {
  const version = db.prepare('PRAGMA user_version').get()!.user_version
  if (version !== 1 && version !== 0) throw new Error('Unsupported Clef schema version')
  if (version === 0) db.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE events (
      seq INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL, parent_id TEXT, session_id TEXT NOT NULL,
      type TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX events_run ON events(run_id, seq);
    CREATE INDEX events_parent ON events(parent_id, seq);
    CREATE INDEX events_session ON events(session_id, seq);

    CREATE TABLE projections (
      key TEXT PRIMARY KEY, state TEXT NOT NULL, seq INTEGER REFERENCES events(seq)
    ) STRICT;
    CREATE TABLE receipts (
      operation_id TEXT PRIMARY KEY, target TEXT NOT NULL,
      digest TEXT NOT NULL, result TEXT NOT NULL
    ) STRICT;
    CREATE TABLE outbox (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
      operation_id TEXT NOT NULL REFERENCES receipts(operation_id),
      payload TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('unclaimed','sent','confirmed','void'))
    );
    CREATE INDEX outbox_pending ON outbox(state, seq);

    CREATE TABLE ended_attempts (attempt_id TEXT PRIMARY KEY) STRICT;
    CREATE TABLE decisions (
      request_id TEXT, attempt_id TEXT, revision INTEGER,
      state TEXT NOT NULL CHECK (state IN ('pending','decided','delivered','cancelled')),
      expires_at INTEGER, actor TEXT, decided_at INTEGER, value TEXT,
      PRIMARY KEY (request_id, attempt_id, revision)
    ) STRICT;
    CREATE INDEX decisions_attempt ON decisions(attempt_id, state);

    CREATE TABLE deliveries (
      seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
      inbox TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX deliveries_inbox ON deliveries(inbox, seq);
    CREATE TABLE acknowledgements (
      consumer TEXT, delivery_id TEXT REFERENCES deliveries(id),
      PRIMARY KEY (consumer, delivery_id)
    ) STRICT;
    CREATE TABLE cursors (
      host TEXT, stream TEXT, generation INTEGER, seq INTEGER NOT NULL,
      PRIMARY KEY (host, stream, generation)
    ) STRICT;

    CREATE TABLE cache_files (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, expires_at INTEGER
    ) STRICT;
    CREATE TABLE cache_refs (
      owner TEXT, file_id TEXT REFERENCES cache_files(id),
      PRIMARY KEY (file_id, owner)
    ) STRICT;
    PRAGMA user_version = 1;
    COMMIT;
  `)
  db.exec(`CREATE TABLE IF NOT EXISTS delivery_watermark (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
    INSERT OR IGNORE INTO delivery_watermark SELECT 1, coalesce(max(seq),0) FROM deliveries;`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS trigger_events (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      action TEXT NOT NULL,
      request_digest TEXT NOT NULL,
      status TEXT NOT NULL,
      decision TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      summary_json TEXT,
      payload_json TEXT NOT NULL,
      result_json TEXT,
      decided_by TEXT,
      decided_at INTEGER,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS trigger_events_status ON trigger_events(status, updated_at);
  `)
  // One command may schedule other sessions. Index the affected attempt, not the issuer.
  db.exec(`CREATE INDEX IF NOT EXISTS events_attempt ON events(
    coalesce(json_extract(payload,'$.turn.attemptId'),json_extract(payload,'$.attempt.attemptId'),
      json_extract(payload,'$.delivery.attemptId')), seq)
    WHERE type IN ('turnChanged','attemptChanged','delivered')`)
  db.exec('CREATE INDEX IF NOT EXISTS outbox_operation ON outbox(operation_id);')
}
