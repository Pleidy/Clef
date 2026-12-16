import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { applyDecision, beginTurn, checkpoint, openWorktree, preview, removeWorktree, turnDiff } from '../src/index.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function repository(root: string) {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  const project = join(root, 'project')
  mkdirSync(project)
  git(project, 'init', '-q', '-b', 'main')
  git(project, 'config', 'user.name', 'Test')
  git(project, 'config', 'user.email', 'test@localhost')
  writeFileSync(join(project, 'file'), 'base\n')
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'initial')
  return { project, path: join(root, 'task'), branch: 'clef/task' }
}

afterEach(() => vi.unstubAllEnvs())

it('isolates the round diff from pre-existing edits and leaves HEAD, index and files intact', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-shared-')
  const { project } = repository(dir.path)
  const head = git(project, 'rev-parse', 'HEAD')
  writeFileSync(join(project, 'file'), 'staged\n')
  git(project, 'add', 'file')
  writeFileSync(join(project, 'file'), 'before\n')
  writeFileSync(join(project, 'untracked'), 'prior')
  const base = (await beginTurn(project, 'one'))!
  writeFileSync(join(project, 'file'), 'after\n')
  writeFileSync(join(project, '新文件'), 'new\n')
  const changes = await checkpoint(project, { turnId: 'one', attemptId: 'a', base })
  expect(changes.files).toEqual([
    { path: 'file', additions: 1, deletions: 1 }, { path: '新文件', additions: 1, deletions: 0 },
  ])
  expect(await turnDiff(project, changes)).toContain('-before\n+after')
  expect(git(project, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(project, 'show', ':file')).toBe('staged')
  expect(readFileSync(join(project, 'file'), 'utf8')).toBe('after\n')
})

it('takes concurrent bases and checkpoints with independent refs and untouched staging', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-parallel-')
  const { project } = repository(dir.path)
  writeFileSync(join(project, 'file'), 'staged')
  git(project, 'add', 'file')
  writeFileSync(join(project, 'file'), 'before')
  const ids = ['first', 'second']
  const bases = await Promise.all(ids.map(id => beginTurn(project, id)))
  writeFileSync(join(project, 'file'), 'after')
  const changes = await Promise.all(ids.map((turnId, i) =>
    checkpoint(project, { turnId, attemptId: turnId, base: bases[i]!, concurrent: true })))
  expect(new Set(changes.map(c => c.commit)).size).toBe(2)
  for (const { turnId, base, commit } of changes) {
    expect(git(project, 'rev-parse', 'refs/clef/bases/' + turnId)).toBe(base)
    expect(git(project, 'rev-parse', 'refs/clef/checkpoints/' + turnId)).toBe(commit)
    expect(git(project, 'show', base + ':file')).toBe('before')
    expect(git(project, 'show', commit + ':file')).toBe('after')
  }
  expect(git(project, 'show', ':file')).toBe('staged')
})

it('reuses the dirty worktree, refreshes a moved target and merges only the reviewed head', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-merge-')
  const tree = repository(dir.path)
  await openWorktree(tree)
  writeFileSync(join(tree.path, 'prior'), 'incomplete')
  await openWorktree(tree)
  const base = (await beginTurn(tree.path, 'retry'))!
  writeFileSync(join(tree.path, 'new'), 'change')
  const turn = { turnId: 'retry', attemptId: 'a2', base }
  const changes = await checkpoint(tree.path, turn, tree)
  expect(changes.files.map(f => f.path)).toEqual(['new'])
  expect(await checkpoint(tree.path, turn, tree)).toEqual(changes)
  const old = await preview(tree, 'retry')
  expect(old.head).toBe(changes.commit)
  writeFileSync(join(tree.project, 'target-only'), 'not part of the merge')
  git(tree.project, 'add', 'target-only')
  git(tree.project, 'commit', '-qm', 'target moved')
  const stale = await applyDecision(tree, 'retry', { kind: 'merge', preview: old })
  expect(stale.status).toBe('stale')
  expect(existsSync(join(tree.project, 'new'))).toBe(false)
  expect(stale.preview!.targetHead).not.toBe(old.targetHead)
  expect(stale.preview!.files?.map(f => f.path)).toEqual(['new', 'prior'])
  expect(await applyDecision(tree, 'retry', { kind: 'merge', preview: stale.preview! })).toEqual({ status: 'merged' })
  expect(readFileSync(join(tree.project, 'prior'), 'utf8')).toBe('incomplete')
  expect(readFileSync(join(tree.project, 'new'), 'utf8')).toBe('change')
})

it('retains the branch, worktree, merge state and conflict markers', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-conflict-')
  const tree = repository(dir.path)
  await openWorktree(tree)
  const base = (await beginTurn(tree.path, 'conflict'))!
  writeFileSync(join(tree.path, 'file'), 'task\n')
  const { commit } = await checkpoint(tree.path, { turnId: 'conflict', attemptId: 'a', base }, tree)
  writeFileSync(join(tree.project, 'file'), 'target\n')
  git(tree.project, 'commit', '-qam', 'target changed')
  const result = await applyDecision(tree, 'conflict', { kind: 'merge', preview: await preview(tree, 'conflict') })
  expect(result.status).toBe('conflict')
  expect(git(tree.project, 'rev-parse', 'MERGE_HEAD')).toBe(commit)
  expect(git(tree.project, 'rev-parse', tree.branch)).toBe(commit)
  expect(readFileSync(join(tree.path, 'file'), 'utf8')).toBe('task\n')
  expect(readFileSync(join(tree.project, 'file'), 'utf8')).toContain('<<<<<<<')
})

it('discards without removing the tree or branch and keeps cleanup explicit', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-discard-')
  const tree = repository(dir.path)
  await openWorktree(tree)
  const inspected = await preview(tree, 't')
  git(tree.project, 'switch', '-qc', 'other')
  const moved = await applyDecision(tree, 't', { kind: 'discard', preview: inspected })
  expect(moved).toMatchObject({ status: 'stale', preview: { targetBranch: 'other' } })
  expect(await applyDecision(tree, 't', { kind: 'discard', preview: moved.preview! })).toEqual({ status: 'discarded' })
  expect(existsSync(tree.path)).toBe(true)
  await removeWorktree(tree)
  expect(existsSync(tree.path)).toBe(false)
  expect(git(tree.project, 'rev-parse', tree.branch)).toBe(inspected.head)
})
