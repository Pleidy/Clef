import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { gitCheckpoints, containsPreview, mergeReview, applyDecision, beginTurn, checkpoint, commitFiles, commitTurn, openWorktree, preview, removeWorktree, turnDiff } from '../src/index.ts'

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
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-shared-'))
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
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-parallel-'))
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
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-merge-'))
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
  const patch = await mergeReview(tree, old, false, old.files!.filter(f=>f.path==='new'))
  expect(patch.patch).toContain('+change')
  expect(patch.patch).not.toContain('incomplete')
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

it('recognizes a complete replay after a rename and further edits only on the original target', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-replay-'))
  const tree = repository(dir.path)
  const { project, path } = tree
  await openWorktree(tree)
  writeFileSync(join(path, 'file'), 'base\nadded\n')
  git(path, 'commit', '-qam', 'extend')
  writeFileSync(join(path, 'more'), 'second change')
  git(path, 'add', 'more')
  git(path, 'commit', '-qm', 'add file')
  const prior = await preview(tree, 'turn')
  git(project, 'mv', 'file', 'renamed')
  git(project, 'commit', '-qm', 'rename')
  git(project, 'switch', '-qc', 'other')
  git(project, 'cherry-pick', prior.head + '~', prior.head)
  expect(await containsPreview(tree, prior, await preview(tree, 'turn'))).toBe(false)
  git(project, 'switch', '-q', 'main')
  git(project, 'cherry-pick', prior.head + '~')
  expect(await containsPreview(tree, prior)).toBe(false)
  git(project, 'cherry-pick', prior.head)
  expect(await containsPreview(tree, prior)).toBe(true)
  writeFileSync(join(project, 'renamed'), 'new version\n')
  git(project, 'commit', '-qam', 'edit after replay')
  git(project, 'switch', '-q', 'other')
  writeFileSync(join(path, 'untracked'), 'keep')
  expect(await containsPreview(tree, prior, await preview(tree, 'turn'))).toBe(true)
  expect(git(project, 'branch', '--show-current')).toBe('other')
  expect(readFileSync(join(path, 'untracked'), 'utf8')).toBe('keep')
  git(path, 'commit', '--allow-empty', '-qm', 'new source')
  expect(await containsPreview(tree, prior)).toBe(false)
})

it('keeps a request open for matching metadata with different contents or a removed target', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-partial-'))
  const tree = repository(dir.path)
  await openWorktree(tree)
  writeFileSync(join(tree.path, 'file'), 'wanted\n')
  git(tree.path, 'commit', '-qam', 'same title')
  const prior = await preview(tree, 'turn')
  writeFileSync(join(tree.project, 'file'), 'different\n')
  git(tree.project, 'commit', '-qa', '-C', prior.head)
  expect(await containsPreview(tree, prior)).toBe(false)
  git(tree.project, 'branch', '-m', 'main', 'other')
  expect(await containsPreview(tree, prior)).toBe(false)
})

it('leaves new key files in the checkout across checkpoints and merge but refuses removal', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-skip-'))
  const tree = repository(dir.path)
  await openWorktree(tree)
  const base = (await beginTurn(tree.path, 'first'))!
  writeFileSync(join(tree.path, '.env'), 'private')
  writeFileSync(join(tree.path, 'client.PEM'), 'private')
  writeFileSync(join(tree.path, '.env.example'), 'public')
  const first = await checkpoint(tree.path, { turnId: 'first', attemptId: 'a', base }, tree)
  expect(first.skipped).toEqual(['.env', 'client.PEM'])
  expect(first.files.map(file => file.path)).toEqual(['.env.example'])
  const next = await checkpoint(tree.path, { turnId: 'next', attemptId: 'a', base: (await beginTurn(tree.path, 'next'))! }, tree)
  expect(next.commit).toBe(first.commit)
  expect(next.files).toEqual([])
  const review = await preview(tree, 'next')
  expect(await applyDecision(tree, 'next', { kind: 'merge', preview: review })).toEqual({ status: 'merged' })
  expect(git(tree.project, 'ls-tree', '-r', '--name-only', 'HEAD')).toBe('.env.example\nfile')
  expect(readFileSync(join(tree.path, '.env'), 'utf8')).toBe('private')
  await expect(removeWorktree(tree)).rejects.toThrow('worktree-changed')
})

it('keeps tracked .env changes and excludes new credentials from the generated diff and commit', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-publish-'))
  const { project } = repository(dir.path)
  writeFileSync(join(project, '.env'), 'tracked')
  git(project, 'add', '.env')
  git(project, 'commit', '-qm', 'tracked')
  const base = (await beginTurn(project, 'share'))!
  writeFileSync(join(project, '.env'), 'updated')
  writeFileSync(join(project, 'credentials.json'), 'private')
  const changes = await checkpoint(project, { turnId: 'share', attemptId: 'a', base })
  const selected = await commitFiles(project, changes)
  expect(selected.skipped).toEqual(['credentials.json'])
  expect(await turnDiff(project, selected.changes)).not.toContain('private')
  await commitTurn(project, { changes }, 'main', 'update')
  expect(git(project, 'show', 'HEAD:.env')).toBe('updated')
  expect(git(project, 'status', '--porcelain')).toBe('?? credentials.json')
  expect(readFileSync(join(project, 'credentials.json'), 'utf8')).toBe('private')
})

it('uses HEAD for a staged .env addition and removal, leaving the local file in place', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-index-'))
  const { project } = repository(dir.path)
  const base = (await beginTurn(project, 'add'))!
  writeFileSync(join(project, '.env'), 'local')
  git(project, 'add', '.env')
  const changes = await checkpoint(project, { turnId: 'add', attemptId: 'a', base })
  await expect(commitTurn(project, { changes }, 'main', 'add')).rejects.toThrow('skipped-files')
  git(project, 'commit', '-qm', 'track explicitly')
  git(project, 'rm', '--cached', '.env')
  const removal = { ...changes, base: git(project, 'rev-parse', 'HEAD'), commit: git(project, 'write-tree') }
  await commitTurn(project, { changes: removal }, 'main', 'remove')
  expect(git(project, 'ls-tree', 'HEAD', '--', '.env')).toBe('')
  expect(readFileSync(join(project, '.env'), 'utf8')).toBe('local')
})

it('retains the branch, worktree, merge state and conflict markers', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-conflict-'))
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
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-discard-'))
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

it('expires orphan refs by their own commit dates and only deletes direct Clef snapshot refs', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-refs-'))
  const { project } = repository(dir.path)
  const run = (...args: string[]) => git(project, ...args)
  const file = join(project, 'file')
  run('tag', 'keep')
  writeFileSync(file, 'stash')
  run('stash', 'push', '-q')
  writeFileSync(file, 'staged')
  run('add', 'file')
  writeFileSync(file, 'worktree')
  run('update-ref', 'refs/clef/other/old', 'HEAD')
  run('symbolic-ref', 'refs/clef/bases/link', 'refs/heads/main')
  const now = Date.UTC(2026, 11, 30)
  vi.stubEnv('GIT_COMMITTER_DATE', new Date(now - 8 * 86400000).toISOString())
  const base = (await beginTurn(project, 'foreign'))!
  vi.stubEnv('GIT_COMMITTER_DATE', new Date(now - 7 * 86400000).toISOString())
  await checkpoint(project, { turnId: 'foreign', attemptId: 'a', base })
  for (const id of ['old', 'protected']) run('update-ref', 'refs/clef/bases/' + id, base)
  const userState = () => [
    run('rev-parse', 'HEAD'), run('symbolic-ref', 'HEAD'), run('show-ref', '--heads', '--tags'),
    run('stash', 'list'), run('reflog', '--all'), run('show', ':file'), readFileSync(file, 'utf8'),
    readFileSync(join(project, '.git/index')), readFileSync(join(project, '.git/config')),
  ]
  const before = userState()
  const live = new Map<string, number | undefined>([['old', 1], ['link', 1], ['protected', undefined]])
  const removed: string[] = []
  const clean = (mode: 'inspect' | 'reclaim') =>
    gitCheckpoints(project, new Set(), () => live, now, mode, async ids => { removed.push(...ids) })
  const usage = await clean('inspect')
  expect(usage.bytes).toBeGreaterThan(0)
  expect(usage.reclaimable).toBe(0) // The protected base shares the same objects.
  expect(await clean('reclaim')).toEqual(usage)
  expect(removed).toEqual(['old'])
  expect(run('for-each-ref', '--format=%(refname)', 'refs/clef').split('\n')).toEqual([
    'refs/clef/bases/link', 'refs/clef/bases/protected', 'refs/clef/checkpoints/foreign', 'refs/clef/other/old',
  ])
  expect(userState()).toEqual(before)
})
