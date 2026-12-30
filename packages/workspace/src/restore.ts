import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Command, TurnChanges } from '@clef/contracts'
import { withShadow } from './index.ts'
import { git, pathsOf, rev, stageShadow } from './git.ts'

export type Snapshot = { changes: TurnChanges; shadow?: string }
const binary = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary', '--full-index']

export function patch(root: string, { changes, shadow }: Snapshot) {
  if (!changes.files.length) return ''
  const diff = () => git(root, [...binary, changes.base, changes.commit, '--', ...pathsOf(changes.files)], undefined, shadow)
  return shadow ? withShadow(shadow, diff) : diff()
}

// Reverse the individual turns in memory first. Git checks all affected files
// before writing the combined patch and never changes the user's staging area.
type Options = Pick<Extract<Command['body'], { kind: 'undo' }>, 'includePossible' | 'conflicts'>

export function restorePlan(cwd: string, turns: Snapshot[], options: Options = {}) {
  // A rewind can span a move or conversion to Git. Lock the persisted stores in a fixed order.
  const shadows = [...new Set(turns.flatMap(t => t.shadow ? [resolve(t.shadow)] : []))].sort()
  let plan = () => prepare(cwd, turns, options, shadows)
  for (const shadow of shadows) {
    const next = plan
    plan = () => withShadow(shadow, next)
  }
  return plan()
}

async function prepare(cwd: string, turns: Snapshot[], options: Options, shadows: string[]) {
  const changed = turns.flatMap(t => t.changes.files)
  const possible = new Set(pathsOf(changed.filter(f => f.possible)))
  const affected = pathsOf(changed)
  const files = affected.filter(path => !possible.has(path))
  const choices = new Map(options.conflicts?.map(c => [c.path, c.action]))
  const selected = new Set([...files, ...options.includePossible ?? []].filter(path => choices.get(path) !== 'skip'))
  const conflicts = new Set<string>()
  await using dir = await mkdtempDisposable(join(tmpdir(), 'clef-restore-'))
  const index = join(dir.path, 'index')
  const { changes } = turns.at(-1)!
  const [shadow, ...others] = shadows
  const alternates = others.map(path => join(path, 'objects'))
  if (shadow && turns.some(t => !t.shadow)) alternates.push(await rev(cwd, '--path-format=absolute', '--git-path', 'objects'))
  const root = shadow ? cwd : await rev(cwd, '--show-toplevel')
  const run = (args: string[], input?: string) => git(root, args, index, shadow, input, alternates)
  await run(['read-tree', changes.commit])
  let blocked = false
  if (shadow) {
    for (const path of await stageShadow(root, affected, run)) {
      conflicts.add(path)
      // A binary patch cannot safely overwrite a file omitted from the index.
      if (selected.delete(path)) blocked = true
    }
  } else await run(['add', '-A'])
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
    unresolved: blocked || [...conflicts].some(path => !choices.has(path) && (!possible.has(path) || options.includePossible?.includes(path))),
    async apply() {
      if (!diff) return
      const write = () => git(root, ['apply', '--whitespace=nowarn'], undefined, shadow, diff)
      await (shadow ? withShadow(shadow, write) : write())
    },
  }
}
