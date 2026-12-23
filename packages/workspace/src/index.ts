import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, mkdtempDisposable, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { branch, existingCommit, git, keyFile, pathsOf, rev } from './git.ts'
import type { MergePreview, TurnChanges, WorktreeDecision } from '@clef/contracts'

export * from './restore.ts'
export * from './publish.ts'

const author = ['-c', 'user.name=Clef', '-c', 'user.email=clef@localhost']

const hasGit = (path: string) => stat(join(path, '.git')).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error
  return false
})

export type Worktree = { project: string; path: string; branch: string }

// Resolve through Git: linked checkouts may have a .git file and a shared exclude file.
async function ensureTreeDirectory(root: string) {
  for (const dir of [join(root, '.clef'), join(root, '.clef', 'worktrees')]) {
    try { await mkdir(dir, { mode: 0o700 }) } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir) throw new Error('unsafe-worktree-root')
  }
  const exclude = await rev(root, '--path-format=absolute', '--git-path', 'info/exclude')
  const rule = '/.clef/worktrees/'
  await mkdir(dirname(exclude), { recursive: true })
  const prev = await readFile(exclude, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return ''
  })
  if (!prev.split(/\r?\n/).includes(rule)) await appendFile(exclude, (prev.endsWith('\n') ? '' : '\n') + rule + '\n')
}

export async function openWorktree({ project, path, branch: name }: Worktree) {
  const root = await repository(project)
  const managed = root && dirname(path) === join(root, '.clef', 'worktrees')
  if (managed) {
    await ensureTreeDirectory(root)
    const existing = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing && (!existing.isDirectory() || !await hasGit(path))) throw new Error('worktree-path-occupied')
  }
  if (!await hasGit(path)) {
    const existing = await existingCommit(project, 'refs/heads/' + name)
    await git(project, ['worktree', 'add', ...(existing ? [path, name] : ['-b', name, path, 'HEAD'])])
  } else if (await branch(path) !== name ||
    await rev(path, '--path-format=absolute', '--git-common-dir') !==
    await rev(project, '--path-format=absolute', '--git-common-dir')) {
    throw new Error('worktree-changed')
  }
}

// Snapshot shared work without touching the checked-out branch, staging area or working files.
// Both ends of the diff include edits that predated the turn.
async function snapshot(cwd: string, ref: string, shadow?: string) {
  await using dir = await mkdtempDisposable(join(tmpdir(), 'clef-index-'))
  const index = join(dir.path, 'index')
  const parent = await existingCommit(cwd, 'HEAD', shadow)
  if (parent) await git(cwd, ['read-tree', parent], index, shadow)
  await git(cwd, ['add', '-A'], index, shadow)
  const tree = (await git(cwd, ['write-tree'], index, shadow)).trim()
  const commit = (await git(cwd, [...author, 'commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', ref], undefined, shadow)).trim()
  await git(cwd, ['update-ref', ref, commit], undefined, shadow)
  return commit
}

export async function repository(cwd: string) {
  const path = await realpath(cwd).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!path) return
  for (let dir = path; ; dir = dirname(dir)) {
    if (await hasGit(dir)) return dir
    if (dir === dirname(dir)) return
  }
}

// Linked worktrees have different indexes but share refs and repository operations.
const writers = new Map<string, Promise<void>>()
async function repositoryKey(cwd: string) {
  const root = await repository(cwd)
  return root ? rev(root, '--path-format=absolute', '--git-common-dir') : cwd
}

export async function withRepository<T>(cwd: string, run: () => Promise<T>) {
  const key = await repositoryKey(cwd)
  const before = writers.get(key)
  const done = Promise.withResolvers<void>()
  writers.set(key, done.promise)
  try {
    await before
    return await run()
  } finally {
    if (writers.get(key) === done.promise) writers.delete(key)
    done.resolve()
  }
}

export async function waitForRepository(cwd: string) {
  if (!writers.size) return
  const key = await repositoryKey(cwd)
  while (writers.has(key)) await writers.get(key)
}

// Non-Git workspaces keep their object store outside the user's directory.
export async function shadowRepository(cwd: string, directory: string) {
  if (await repository(cwd)) return
  const path = join(directory, 'checkpoints', createHash('sha256').update(cwd).digest('hex'))
  await mkdir(path, { recursive: true })
  try {
    await git(cwd, ['init', '--bare', '--quiet', path])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const data = relative(cwd, directory)
  const excluded = ['.git', '.clef', 'node_modules', '.venv', '__pycache__']
  if (data && !data.startsWith('..')) excluded.push('/' + data + '/')
  await writeFile(join(path, 'info/exclude'), excluded.join('\n') + '\n')
  return path
}

export async function beginTurn(cwd: string, turnId: string, shadow?: string) {
  if (shadow || await repository(cwd)) return snapshot(cwd, 'refs/clef/bases/' + turnId, shadow)
}

export function hasSnapshot(cwd: string, base: string, shadow?: string) {
  return git(cwd, ['cat-file', '-e', base], undefined, shadow).then(() => true, () => false)
}

function fileStats(raw: string): TurnChanges['files'] {
  const parts = raw.split('\0')
  const files: TurnChanges['files'] = []
  for (let i = 0; i < parts.length - 1; i++) {
    const [added, deleted, ...path] = parts[i].split('\t')
    const name = path.join('\t')
    files.push({
      additions: added === '-' ? null : Number(added),
      deletions: deleted === '-' ? null : Number(deleted),
      ...(name ? { path: name } : { from: parts[++i], path: parts[++i] }),
    })
  }
  return files
}

async function worktreeStatus(cwd: string) {
  const added: string[] = [], skipped: string[] = []
  let tracked = false
  const status = await git(cwd, ['status', '--porcelain', '-z', '--untracked-files=all', '--no-renames'])
  for (const entry of status.split('\0')) {
    if (!entry) continue
    const path = entry.slice(3)
    if (!entry.startsWith('?? ')) tracked = true
    else if (keyFile(path)) skipped.push(path)
    else added.push(path)
  }
  return { dirty: tracked || added.length > 0, added, skipped }
}

export async function checkpoint(cwd: string, { concurrent, ...turn }: Pick<TurnChanges, 'attemptId' | 'turnId' | 'base'> & { concurrent?: boolean },
  worktree?: Worktree, shadow?: string): Promise<TurnChanges & { skipped?: string[] }> {
  const ref = 'refs/clef/checkpoints/' + turn.turnId
  let commit = await existingCommit(cwd, ref, shadow)
  const status = worktree && await worktreeStatus(cwd)
  if (!commit && worktree && status) {
    if (await branch(cwd) !== worktree.branch || await git(cwd, ['ls-files', '-u'])) throw new Error('worktree-changed')
    if (status.dirty) {
      await git(cwd, ['add', '-u'])
      if (status.added.length) await git(cwd, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'],
        undefined, undefined, status.added.join('\0') + '\0')
      await git(cwd, [...author, 'commit', '-m', 'Clef checkpoint ' + turn.turnId])
    }
    commit = await rev(cwd, 'HEAD')
    await git(cwd, ['update-ref', ref, commit], undefined, shadow)
  }
  if (!commit) commit = await snapshot(cwd, ref, shadow)
  // Git can pair a deletion in one session with an addition in another as a rename.
  const renames = concurrent ? ['--no-renames'] : []
  const files = fileStats(await git(cwd, ['diff', '--numstat', '-z', ...renames, turn.base, commit], undefined, shadow))
  const skipped = status?.skipped
  const changes = { ...turn, commit, files, diffRef: 'diff/' + turn.turnId }
  if (!skipped?.length) return changes
  // A prior local snapshot can contain files that were never added to the branch.
  return { ...changes, skipped, files: files.filter(f => !skipped.includes(f.path) && !(f.from && skipped.includes(f.from))) }
}

export async function turnDiff(cwd: string, { base, commit, files }: TurnChanges, shadow?: string) {
  if (!files.length) return ''
  const root = shadow ? cwd : await rev(cwd, '--show-toplevel')
  const renames = files.some(f => f.from) ? [] : ['--no-renames']
  return git(root, ['diff', '--no-ext-diff', '--no-color', ...renames, base, commit, '--', ...pathsOf(files)], undefined, shadow)
}

export async function preview({ path, project }: Worktree, artifactId: string): Promise<MergePreview> {
  const [source, head, targetBranch, targetHead] = await Promise.all([
    branch(path), rev(path, 'HEAD'), branch(project), rev(project, 'HEAD'),
  ])
  const files = fileStats(await git(path, ['diff', '--numstat', '-z', targetHead + '...' + head]))
  return { artifactId, branch: source, head, targetBranch, targetHead, files }
}

// The merge covers the whole branch, even when the latest turn touched no files.
export async function mergeReview({ project }: Worktree, { targetHead, head }: MergePreview, conflict: boolean, selected?: NonNullable<MergePreview['files']>) {
  const diff = ['diff', '--no-color', '--no-ext-diff', '--no-textconv']
  if (!conflict) {
    const base = (await git(project, ['merge-base', targetHead, head])).trim()
    return { patch: await git(project, [...diff, base, head, ...(selected ? ['--', ...pathsOf(selected)] : [])]), fastForward: base === targetHead }
  }
  // A changed source checkout also stops a merge, without starting a merge on the target.
  if (await existingCommit(project, 'MERGE_HEAD') !== head) return { conflicts: [] }
  const entries = await git(project, ['ls-files', '--unmerged', '-z'])
  const files = new Map<string, string[]>()
  for (const entry of entries.split('\0').slice(0, -1)) {
    const tab = entry.indexOf('\t')
    const [, hash, stage] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    const versions = files.get(path) ?? []
    versions[Number(stage)] = hash
    files.set(path, versions)
  }
  const conflicts = []
  for (const [path, [, , ours, theirs]] of files) {
    if (selected && !selected.some(f=>f.path===path)) continue
    const patch = ours && theirs ? await git(project, [...diff, '-U1', ours, theirs]) : ''
    conflicts.push({ path, patch })
  }
  return { conflicts }
}

// An external merge resolves the prompt, but is never permission to remove a checkout.
export async function containsPreview(tree: Worktree, prior: MergePreview, current: MergePreview) {
  if (current.artifactId !== prior.artifactId || current.branch !== tree.branch || prior.branch !== tree.branch ||
      current.targetBranch !== prior.targetBranch || current.head !== prior.head || prior.targetHead === prior.head ||
      current.targetHead === prior.targetHead) return false
  const ancestor = (head: string) => git(tree.project, ['merge-base', '--is-ancestor', head, current.targetHead])
    .then(() => true, () => false)
  return await ancestor(prior.head) && await ancestor(prior.targetHead) &&
    await branch(tree.project) === prior.targetBranch && await rev(tree.project, 'HEAD') === current.targetHead &&
    await branch(tree.path) === tree.branch && await rev(tree.path, 'HEAD') === prior.head
}

// Discard archives the result only. Removing a worktree is a separate, explicit operation.
export async function applyDecision(worktree: Worktree, artifactId: string, choice: WorktreeDecision) {
  const current = await preview(worktree, artifactId)
  if (!isDeepStrictEqual(current, choice.preview)) {
    return { status: 'stale', preview: current } as const
  }
  if (choice.kind === 'discard') return { status: 'discarded' } as const
  if (current.branch !== worktree.branch || (await worktreeStatus(worktree.path)).dirty) return { status: 'conflict' } as const
  try {
    await git(worktree.project, [...author, 'merge', '--no-edit', current.head])
    return { status: 'merged' } as const
  } catch (error) {
    if (await git(worktree.project, ['ls-files', '-u'])) return { status: 'conflict' } as const
    throw error
  }
}

export function removeWorktree({ project, path, branch: expected }: Worktree) {
  return withRepository(project, async () => {
    if (await branch(path) !== expected || await git(path, ['status', '--porcelain', '--ignored'])) {
      throw new Error('worktree-changed')
    }
    await git(project, ['worktree', 'remove', path])
  })
}

export async function initProject(path: string) {
  await withRepository(path, () => git(path, ['init', '--quiet']))
}
