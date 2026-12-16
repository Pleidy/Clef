import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Command, TurnChanges } from '@clef/contracts'
import { git, pathsOf, rev } from './git.ts'

export type Snapshot = { changes: TurnChanges; shadow?: string }
const binary = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '--full-index']

export function patch(root: string, { changes, shadow }: Snapshot) {
  if (!changes.files.length) return ''
  return git(root, [...binary, changes.base, changes.commit, '--', ...pathsOf(changes.files)], undefined, shadow)
}

// Reverse the individual turns in memory first. Git checks all affected files
// before writing the combined patch and never changes the user's staging area.
export async function restorePlan(cwd: string, turns: Snapshot[],
  options: Pick<Extract<Command['body'], { kind: 'undo' }>, 'includePossible' | 'conflicts'> = {}) {
  const changed = turns.flatMap(t => t.changes.files)
  const possible = new Set(pathsOf(changed.filter(f => f.possible)))
  const files = pathsOf(changed).filter(path => !possible.has(path))
  const choices = new Map(options.conflicts?.map(c => [c.path, c.action]))
  const selected = new Set([...files, ...options.includePossible ?? []].filter(path => choices.get(path) !== 'skip'))
  const conflicts = new Set<string>()
  await using dir = await mkdtempDisposable(join(tmpdir(), 'clef-restore-'))
  const index = join(dir.path, 'index')
  const { changes, shadow } = turns.at(-1)!
  const root = shadow ? cwd : await rev(cwd, '--show-toplevel')
  const run = (args: string[], input?: string) => git(root, args, index, shadow, input)
  await run(['read-tree', changes.commit])
  await run(['add', '-A'])
  const before = (await run(['write-tree'])).trim()
  for (const { changes } of turns.toReversed()) {
    const paths = pathsOf(changes.files)
    if (!paths.length) continue
    const different = async (ref: string) => (await run(['diff', '--cached', '--name-only', '-z', '--no-renames',
      ref, '--', ...paths])).split('\0').filter(Boolean)
    for (const path of await different(changes.commit)) {
      conflicts.add(path)
      if (choices.get(path) !== 'overwrite') selected.delete(path)
    }
    const restore = (await different(changes.base)).filter(path => selected.has(path))
    if (restore.length) await run(['restore', '--staged', '--source=' + changes.base, '--', ...restore])
  }
  const after = (await run(['write-tree'])).trim()
  const diff = await run([...binary, before, after])
  if (diff) await run(['apply', '--check'], diff)
  return {
    files, possibleFiles: [...possible], conflicts: [...conflicts], changed: !!diff,
    unresolved: [...conflicts].some(path => !choices.has(path) && (!possible.has(path) || options.includePossible?.includes(path))),
    async apply() {
      if (diff) await git(root, ['apply', '--whitespace=nowarn'], undefined, shadow, diff)
    },
  }
}
