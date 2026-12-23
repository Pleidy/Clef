import { execFile } from 'node:child_process'
import { mkdtempDisposable } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { branch, existingCommit, git, keyFile, pathsOf, repositoryEnv, rev } from './git.ts'
import { patch, type Snapshot } from './restore.ts'

const execute = promisify(execFile)
const gh = async (cwd: string, args: string[]) =>
  (await execute('gh', args, { cwd, env: repositoryEnv() })).stdout.trim()

export async function prepareCommit(cwd: string) {
  await rev(cwd, '--show-toplevel')
  const [name, identityMissing, hasGh] = await Promise.all([
    branch(cwd).catch(() => ''),
    Promise.all(['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map(key => git(cwd, ['var', key]))).then(() => false, () => true),
    gh(cwd, ['--version']).then(() => true, () => false),
  ])
  return { branch: name, identityMissing, hasGh }
}

export async function commitFiles(cwd: string, changes: Snapshot['changes']) {
  const candidates = pathsOf(changes.files).filter(keyFile)
  if (!candidates.length) return { changes, skipped: [] }
  const root = await rev(cwd, '--show-toplevel')
  const head = await existingCommit(root, 'HEAD')
  const tracked = new Set(head ? (await git(root, ['ls-tree', '-rz', '--name-only', head, '--', ...candidates])).split('\0') : [])
  const skipped = candidates.filter(path => !tracked.has(path))
  const files = changes.files.filter(f => !skipped.includes(f.path) && !(f.from && skipped.includes(f.from)))
  return { changes: { ...changes, files }, skipped }
}

// Commit the captured patch, even if the user has staged other files or kept
// editing after this turn. Apply it to a temporary index based on HEAD.
export async function commitTurn(cwd: string, snapshot: Snapshot, name: string, message: string) {
  const root = await rev(cwd, '--show-toplevel')
  const current = await branch(root).catch(() => '')
  const head = await existingCommit(root, 'HEAD')
  if (name !== current) await git(root, ['check-ref-format', '--branch', name])
  const { changes, skipped } = await commitFiles(root, snapshot.changes)
  if (!changes.files.length && skipped.length) throw new Error('skipped-files')
  await using dir = await mkdtempDisposable(join(tmpdir(), 'clef-commit-'))
  const index = join(dir.path, 'index')
  const diff = await patch(root, { ...snapshot, changes })
  const files = pathsOf(changes.files)
  if (!diff || !message.trim()) throw new Error('empty-commit')
  if (head === changes.commit) {
    // An isolated checkout already committed this checkpoint. Publish that exact object.
    if (current !== name) await git(root, ['switch', '-c', name])
    return head
  }
  if (head) await git(root, ['read-tree', head], index)
  await git(root, ['apply', '--cached', '--whitespace=nowarn'], index, undefined, diff)
  // Avoid replacing an independent staged edit on one of the same paths.
  const staged = await git(root, ['diff', '--cached', '--name-only', '-z', '--no-renames'])
  const touched = new Set(staged.split('\0').filter(Boolean))
  const selected = files.filter(path => touched.has(path))
  if (selected.length) {
    const tree = (await git(root, ['write-tree'], index)).trim()
    await git(root, ['diff', '--cached', '--quiet', tree, '--', ...selected])
  }
  if (name !== current) await git(root, ['switch', '-c', name])
  await git(root, ['commit', '-m', message.trim()], index)
  const hash = await rev(root, 'HEAD')
  const unstaged = files.filter(path => !touched.has(path))
  if (unstaged.length) await git(root, ['restore', '--staged', '--source=' + hash, '--pathspec-from-file=-', '--pathspec-file-nul'],
    undefined, undefined, unstaged.join('\0') + '\0')
  return hash
}

export async function pushCommit(cwd: string, hash: string, name: string) {
  await git(cwd, ['push', 'origin', hash + ':refs/heads/' + name])
}

export async function pullRequest(cwd: string, hash: string, name: string) {
  const base = await gh(cwd, ['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])
  const [title, ...body] = (await git(cwd, ['show', '-s', '--format=%B', hash])).trim().split('\n')
  const result = await gh(cwd, ['pr', 'create', '--head', name, '--base', base, '--title', title,
    '--body', body.join('\n').trim()])
  const url = result.split(/\s+/).find(word => /^https?:\/\//.test(word))
  if (!url) throw new Error('missing-pr-url')
  const parsed = new URL(url)
  return parsed.origin + parsed.pathname
}
