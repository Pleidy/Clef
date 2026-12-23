import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { CacheFile } from './ports.ts'

export const categories = ['outputs', 'commands', 'indexes', 'attachments', 'diagnostics', 'snapshots', 'master-copies', 'worktrees', 'checkpoints'] as const

export function cachePath(directory: string, file: Pick<CacheFile, 'id' | 'kind'>) {
  if (file.kind === 'replay' && file.id.startsWith('command/')) {
    return join(directory, 'commands', createHash('sha256').update(file.id.slice(8)).digest('hex') + '.blocks')
  }
  return join(directory, file.kind === 'index' ? 'indexes' : 'outputs',
    file.kind + '-' + Buffer.from(file.id).toString('hex'))
}
