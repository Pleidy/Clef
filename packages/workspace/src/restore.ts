import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TurnChanges } from '@clef/contracts'
import { git, pathsOf, rev } from './git.ts'

export type Snapshot = { changes: TurnChanges; shadow?: string }
const binary = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '--full-index']

export function patch(cwd: string, { changes, shadow }: Snapshot) {
  return git(cwd, [...binary, changes.base, changes.commit], undefined, shadow)
}

// Reverse the individual turns in memory first. Git checks all affected files
// before writing the combined patch and never changes the user's staging area.
export async function restorePlan(cwd: string, turns: Snapshot[]) {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'clef-restore-'))
  const index = join(dir.path, 'index')
  const { changes, shadow } = turns.at(-1)!
  const root = shadow ? cwd : await rev(cwd, '--show-toplevel')
  const run = (args: string[], input?: string) => git(root, args, index, shadow, input)
  await run(['read-tree', changes.commit])
  await run(['add', '-A'])
  const before = (await run(['write-tree'])).trim()
  for (const turn of turns.toReversed()) {
    const diff = await patch(cwd, turn)
    if (diff) await run(['apply', '--cached', '--reverse', '--whitespace=nowarn'], diff)
  }
  const after = (await run(['write-tree'])).trim()
  const diff = await run([...binary, before, after])
  if (diff) await run(['apply', '--check'], diff)
  return {
    files: [...new Set(turns.flatMap(t => pathsOf(t.changes.files)))],
    async apply() {
      if (diff) await run(['apply', '--whitespace=nowarn'], diff)
    },
  }
}
