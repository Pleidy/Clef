import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SearchHit } from '@clef/contracts'

export type Document = {
  source: SearchHit['source']
  body: string
  path?: string
  turnId?: string
  sessionId?: string
}
export type Group = {
  scope: string
  key: string
  stamp: string
  rows: (Document & { tokens: string })[]
}
export type Update = { groups: Group[]; seq?: number }

// One ASCII token per Unicode code point. FTS phrase positions preserve punctuation,
// spaces, paths and even one-character words without a LIKE scan.
export function tokens(value: string) {
  return Array.from(value, c => {
    const lower = c.toLowerCase()
    return (lower.length === c.length ? lower : c).codePointAt(0)!.toString(36)
  }).join(' ')
}

function open(path: string) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY, scope TEXT, owner TEXT, stamp TEXT,
      source TEXT, path TEXT, turnId TEXT, sessionId TEXT, body TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS owners ON documents(scope, owner);
    CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(tokens, tokenize='ascii', content='', contentless_delete=1);
    CREATE TABLE IF NOT EXISTS watermark (id INTEGER PRIMARY KEY, seq INTEGER);
  `)
  // Rebuild legacy owners and encoded titles only in the disposable search index.
  if (Number(db.prepare('PRAGMA user_version').get()!.user_version) < 1) db.exec(`
    BEGIN IMMEDIATE;
    DELETE FROM terms;
    DELETE FROM documents;
    INSERT OR REPLACE INTO watermark VALUES (1,0);
    PRAGMA user_version=1;
    COMMIT;
  `)
  const forget = db.prepare('DELETE FROM terms WHERE rowid IN (SELECT id FROM documents WHERE scope=? AND owner=?)')
  const remove = db.prepare('DELETE FROM documents WHERE scope=? AND owner=?')
  const insert = db.prepare('INSERT INTO documents VALUES (NULL,?,?,?,?,?,?,?,?)')
  const index = db.prepare('INSERT INTO terms(rowid,tokens) VALUES (?,?)')
  const advance = db.prepare('INSERT OR REPLACE INTO watermark VALUES (1,?)')

  return {
    close: () => db.close(),
    write({ groups, seq }: Update) {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const { scope, key, stamp, rows } of groups) {
          forget.run(scope, key)
          remove.run(scope, key)
          for (const row of rows) {
            const { lastInsertRowid } = insert.run(scope, key, stamp, row.source, row.path ?? null,
              row.turnId ?? null, row.sessionId ?? null, row.body)
            index.run(lastInsertRowid, row.tokens)
          }
        }
        if (seq !== undefined) advance.run(seq)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
}

// The store worker owns both writers. The rebuildable index has its own WAL.
// A reader submits one prepared batch at a time, outside the command transaction.
export function indexWriter(directory: string, journal: string) {
  const index = join(directory, 'indexes', 'search.sqlite')
  let writer: ReturnType<typeof open> | undefined
  return {
    write(update?: Update) {
      writer ??= open(index)
      if (update) writer.write(update)
      return { journal, index }
    },
    close() { writer?.close(); writer = undefined },
  }
}

type Query = { text: string; offset?: number; limit?: number; sessionId?: string }
type Location = { sessionId: string; turnId: string }

export function indexReader(path: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('PRAGMA busy_timeout = 5000')
  return {
    close: () => db.close(),
    seq: () => Number(db.prepare('SELECT seq FROM watermark').get()?.seq ?? 0),
    stamps(scope: string) {
      const rows = db.prepare('SELECT owner, stamp FROM documents WHERE scope=? GROUP BY owner').all(scope)
      return new Map(rows.map(row => [String(row.owner), String(row.stamp)]))
    },
    find(scope: string, { text, offset = 0, limit = 100, sessionId }: Query, project?: Location) {
      const hits: SearchHit[] = []
      const pattern = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
      const filter = !project && sessionId ? 'AND sessionId=?' : ''
      const query = db.prepare(`SELECT source, path, turnId, sessionId, body FROM terms
        JOIN documents ON documents.id=terms.rowid WHERE terms MATCH ? AND scope=? ${filter}
        ORDER BY terms.rowid DESC LIMIT ? OFFSET ?`)
      const rows = query.iterate('"' + tokens(text) + '"', scope, ...(!project && sessionId ? [sessionId] : []),
        limit + 1, offset)
      for (const row of rows) {
        if (hits.length === limit) return { hits, more: true }
        const body = String(row.body)
        const match = pattern.exec(body)!
        const start = match.index
        const end = start + match[0].length
        const head = body.slice(0, start)
        hits.push({
          sessionId: project?.sessionId ?? String(row.sessionId), turnId: project?.turnId ?? String(row.turnId),
          source: row.source as SearchHit['source'], ...(row.path && { path: String(row.path) }),
          line: head.split('\n').length, column: start - head.lastIndexOf('\n'),
          before: head.slice(-40), match: match[0], after: body.slice(end, end + 64),
        })
      }
      return { hits, more: false }
    },
  }
}
