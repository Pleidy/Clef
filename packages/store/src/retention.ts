import { readdirSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { transaction } from './commands.ts'
import type { CacheFile } from './ports.ts'
import { cachePath } from './storage.ts'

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

    clearSearch() {
      for (const file of search) rmSync(file, { force: true })
    },

    usage(now: number) {
      const indexBytes = search.reduce((sum, file) => sum + bytes(file), 0)
      return {
        database: bytes(path),
        wal: bytes(path + '-wal'),
        outputs: directoryBytes(join(directory, 'outputs')) + directoryBytes(join(directory, 'commands')),
        indexes: directoryBytes(join(directory, 'indexes')),
        attachments: directoryBytes(join(directory, 'attachments')),
        diagnostics: directoryBytes(join(directory, 'diagnostics')),
        masterCopies: directoryBytes(join(directory, 'master-copies')),
        snapshots: directoryBytes(join(directory, 'snapshots')),
        worktrees: directoryBytes(join(directory, 'worktrees')),
        checkpoints: directoryBytes(join(directory, 'checkpoints')),
        reclaimable: candidates(now).reduce((sum, entry) => sum + entry.size, indexBytes),
      }
    },
  }
}
