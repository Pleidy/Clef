import { readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './commands.ts'
import type { CacheFile } from './ports.ts'
import { cachePath } from './storage.ts'

export const internalReceipts = `
  (operation_id LIKE 'projection/%' OR operation_id LIKE 'agent/%')
  AND NOT EXISTS (SELECT 1 FROM outbox WHERE outbox.operation_id = receipts.operation_id)`

function bytes(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0
}

function directoryBytes(path: string): number {
  let total = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name)
    if (entry.isDirectory()) total += directoryBytes(file)
    if (entry.isFile()) total += bytes(file)
  }
  return total
}

export function retention(directory: string, path: string, writer: DatabaseSync, reader: DatabaseSync) {
  const search = ['search.sqlite', 'search.sqlite-wal', 'search.sqlite-shm'].map(name => join(directory, 'indexes', name))
  function candidates(now: number) {
    return reader.prepare(`
      SELECT id, kind FROM cache_files f
      WHERE (kind IN ('temporary', 'index') OR (kind='replay' AND expires_at<=?))
        AND NOT EXISTS (SELECT 1 FROM cache_refs WHERE file_id=f.id)
    `).all(now).map(row => {
      const file = cachePath(directory, { id: String(row.id), kind: row.kind as CacheFile['kind'] })
      return { id: row.id, file, size: bytes(file) }
    })
  }

  return {
    registerCache(file: CacheFile, owners: string[]) {
      transaction(writer, () => {
        writer.prepare('INSERT INTO cache_files VALUES (?, ?, ?)')
          .run(file.id, file.kind, file.kind === 'replay' ? file.expiresAt : null)
        for (const owner of owners) {
          writer.prepare('INSERT INTO cache_refs VALUES (?, ?)').run(owner, file.id)
        }
      })
    },

    reference(id: string, owner: string, active: boolean) {
      if (active) writer.prepare('INSERT OR IGNORE INTO cache_refs VALUES (?, ?)').run(owner, id)
      else writer.prepare('DELETE FROM cache_refs WHERE owner=? AND file_id=?').run(owner, id)
    },

    collect(now: number) {
      let released = 0
      for (const entry of candidates(now)) {
        // Only registered disposable files have paths here. Retire metadata after unlink.
        if (statSync(entry.file, { throwIfNoEntry: false })) {
          unlinkSync(entry.file)
          released += entry.size
        }
        writer.prepare('DELETE FROM cache_files WHERE id=?').run(entry.id)
      }
      return released
    },

    pruneInternalReceipts(limit = 500) {
      const deleted = Number(writer.prepare(`
        DELETE FROM receipts WHERE rowid IN (
          SELECT rowid FROM receipts WHERE ${internalReceipts} LIMIT ?
        )`).run(limit).changes)
      const more = deleted === limit && !!writer.prepare(`SELECT 1 FROM receipts WHERE ${internalReceipts} LIMIT 1`).get()
      return { deleted, more }
    },

    clearSearch() {
      for (const file of search) rmSync(file, { force: true })
    },

    usage(now: number, { includeCheckpoints = true }: { includeCheckpoints?: boolean } = {}) {
      const wal = bytes(path + '-wal')
      const free = Number(reader.prepare('PRAGMA freelist_count').get()!.freelist_count)
      const pageSize = Number(reader.prepare('PRAGMA page_size').get()!.page_size)
      const internal = reader.prepare(`
        SELECT coalesce(sum(octet_length(operation_id) + octet_length(target) + octet_length(digest) + octet_length(result)), 0) AS bytes
        FROM receipts WHERE ${internalReceipts}`).get()!
      const sqliteBytes = free * pageSize + Number(internal.bytes) + (wal > 4 * 1024 * 1024 ? wal : 0)
      const indexBytes = search.reduce((sum, file) => sum + bytes(file), 0)
      return {
        database: bytes(path),
        wal,
        outputs: directoryBytes(join(directory, 'outputs')) + directoryBytes(join(directory, 'commands')),
        indexes: directoryBytes(join(directory, 'indexes')),
        attachments: directoryBytes(join(directory, 'attachments')),
        diagnostics: directoryBytes(join(directory, 'diagnostics')),
        masterCopies: directoryBytes(join(directory, 'master-copies')),
        snapshots: directoryBytes(join(directory, 'snapshots')),
        worktrees: directoryBytes(join(directory, 'worktrees')),
        checkpoints: includeCheckpoints ? directoryBytes(join(directory, 'checkpoints')) : 0,
        reclaimable: candidates(now).reduce((sum, entry) => sum + entry.size, indexBytes + sqliteBytes),
      }
    },
  }
}
