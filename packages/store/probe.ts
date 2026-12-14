import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
let fts5 = false
try {
  db.exec("CREATE VIRTUAL TABLE sample USING fts5(body)")
  db.prepare('INSERT INTO sample VALUES (?)').run('Clef')
  fts5 = db.prepare('SELECT rowid FROM sample WHERE sample MATCH ?').get('clef')?.rowid === 1
} catch (error) {
  if (!(error instanceof Error && error.message.includes('no such module: fts5'))) throw error
} finally {
  db.close()
}
console.log(JSON.stringify({ node: process.version, sqlite: process.versions.sqlite, fts5 }))
