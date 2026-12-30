import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { beginTurn, checkpoint, inspectShadowRepo, maintainShadowRepo, removeCheckpoints, restorePlan, withShadow } from '../src/index.ts'

const MiB = 1024 * 1024
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
function fixture() {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'clef-shadow-'))
  const cwd = dir.path, data = join(cwd, 'state')
  const file = (name: string) => join(cwd, name)
  const write = (name: string, value: string | number) => {
    writeFileSync(file(name), typeof value === 'string' ? value : '')
    if (typeof value === 'number') truncateSync(file(name), value * MiB)
  }
  const begin = (id: string) => beginTurn(cwd, id, data)
  return { cwd, file, write, begin, [Symbol.dispose]: () => dir.remove() }
}

it('refreshes exclusions and omits both directions of the size crossing from captured and retried diffs', async () => {
  using f = fixture()
  const { shadow } = await f.begin('init')
  writeFileSync(join(shadow!, 'info/exclude'), '.git\n')
  for (const dir of ['.build', 'DerivedData', 'app.dSYM', 'dist', 'node_modules']) {
    mkdirSync(f.file(dir))
    f.write(dir + '/artifact', 'ignored')
  }
  f.write('data.sqlite-wal', 'ignored')
  f.write('source', 'before')
  f.write('shrinks', 15)
  f.write('grows', 8)
  const { base, baseOversized } = await f.begin('turn')
  expect(baseOversized).toEqual(['shrinks'])
  expect(git(shadow!, 'ls-tree', '-r', '--name-only', base)).toBe('grows\nsource')
  f.write('shrinks', 8)
  f.write('grows', 15)
  f.write('source', 'after')
  const save = () => checkpoint(f.cwd, { base, baseOversized, attemptId: 'a', turnId: 'turn' }, undefined, shadow)
  const changes = await save()
  expect(changes.files.map(f => f.path)).toEqual(['source'])
  expect(git(shadow!, 'ls-tree', '-r', '--name-only', changes.commit)).toBe('shrinks\nsource')
  expect(await save()).toEqual(changes)
  expect(git(shadow!, 'cat-file', '--batch-all-objects', '--batch-check=%(objectsize)').split('\n').map(Number))
    .not.toContain(15 * MiB)
})

it('checks deletions, renames and oversized conflicts only on paths affected by the selected turns', async () => {
  using f = fixture()
  for (const name of ['normal', 'gone', 'large', 'unrelated', 'old']) f.write(name, name)
  const { shadow, base } = await f.begin('turn')
  for (const name of ['normal', 'gone', 'large']) f.write(name, 'changed')
  renameSync(f.file('old'), f.file('new'))
  const changes = await checkpoint(f.cwd, { base, attemptId: 'a', turnId: 'turn' }, undefined, shadow)
  changes.files.find(file => file.path === 'large')!.possible = true
  rmSync(f.file('gone'))
  f.write('large', 12)
  f.write('unrelated', 14)
  const turns = [{ shadow, changes }]
  const plan = await restorePlan(f.cwd, turns, { includePossible: ['large'] })
  expect(plan.conflicts.sort()).toEqual(['gone', 'large'])
  expect(plan.unresolved).toBe(true)
  const selected = await restorePlan(f.cwd, turns, {
    conflicts: [{ path: 'gone', action: 'overwrite' }, { path: 'large', action: 'skip' }],
  })
  expect(selected.unresolved).toBe(false)
  await selected.apply()
  for (const name of ['normal', 'gone', 'old']) expect(readFileSync(f.file(name), 'utf8')).toBe(name)
  expect(existsSync(f.file('new'))).toBe(false)
  expect(statSync(f.file('large')).size).toBe(12 * MiB)
  expect(statSync(f.file('unrelated')).size).toBe(14 * MiB)
  expect(Math.max(...git(shadow!, 'cat-file', '--batch-all-objects', '--batch-check=%(objectsize)').split('\n').map(Number))).toBeLessThan(MiB)
})

it('expires even a small history strictly after seven days and reads live ids under the shadow lock', async () => {
  using f = fixture()
  const { shadow, base } = await f.begin('starting')
  const live = new Map<string, number | undefined>()
  for (let i = 0; i < 3; i++) {
    live.set(String(i), i)
    git(shadow!, 'update-ref', 'refs/clef/bases/' + i, base)
  }
  git(shadow!, 'update-ref', 'refs/clef/checkpoints/orphan', base)
  const now = 7 * 86400000 + 1
  const order: string[] = []
  const hold = withShadow(shadow! + '/.', async () => {
    await new Promise<void>(resolve => setImmediate(resolve))
    live.set('starting', undefined)
    order.push('released')
  })
  const maintain = maintainShadowRepo(shadow!, () => { order.push('read'); return live }, now)
  await hold
  expect((await maintain).evictedTurnIds).toEqual(['0'])
  expect(order).toEqual(['released', 'read'])
  const refs = git(shadow!, 'show-ref')
  expect(refs).toContain('bases/starting')
  expect(refs).not.toContain('orphan')
  expect(refs.split('\n')).toHaveLength(3)
  await removeCheckpoints(shadow!, [...live.keys()])
  expect(existsSync(shadow!)).toBe(false)
})

it('prunes a legacy oversize object in one batch and stops before newer refs', async () => {
  using f = fixture()
  const { shadow, base } = await f.begin('newest')
  const live = new Map([['newest', 5]])
  for (let i = 1; i <= 4; i++) {
    live.set(String(i), i)
    git(shadow!, 'update-ref', 'refs/clef/bases/' + i, base)
  }
  f.write('legacy', 513)
  const blob = git(shadow!, '-c', 'core.compression=0', '-c', 'core.bigFileThreshold=1m', 'hash-object', '-w', f.file('legacy'))
  git(shadow!, 'update-ref', 'refs/clef/checkpoints/1', blob)
  const before = await inspectShadowRepo(shadow!, () => live, 6)
  expect(before.bytes).toBeGreaterThan(512 * MiB)
  expect(before.reclaimable).toBe(before.bytes - 512 * MiB)
  const result = await maintainShadowRepo(shadow!, () => live, 6)
  expect(result.evictedTurnIds).toEqual(['1', '2', '3', '4'])
  expect(result.bytes).toBeLessThan(512 * MiB)
  expect(git(shadow!, 'show-ref')).toBe(base + ' refs/clef/bases/newest')
  expect(git(shadow!, 'count-objects')).toMatch(/^0 objects/)
  await removeCheckpoints(shadow!, ['newest'])
  expect(existsSync(shadow!)).toBe(false)
}, 30000)
