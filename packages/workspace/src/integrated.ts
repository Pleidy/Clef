import { execFile } from 'node:child_process'
import { mkdtempDisposable, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { MergePreview } from '@clef/contracts'
import { branch, git, repositoryEnv, rev } from './git.ts'
import type { Worktree } from './index.ts'

const execute = promisify(execFile)
const ancestor = (cwd: string, base: string, tip: string) =>
  git(cwd, ['merge-base', '--is-ancestor', base, tip]).then(() => true, () => false)

// merge-tree writes objects. Keep them and any merge driver configuration outside the project.
async function reapplied(cwd: string, { head, targetHead }: MergePreview, tip: string) {
  const base = (await git(cwd, ['merge-base', targetHead, head])).trim()
  if (await rev(cwd, base + '^{tree}') === await rev(cwd, head + '^{tree}')) return false
  await using temp = await mkdtempDisposable(join(tmpdir(), 'clef-merge-'))
  const options = { cwd: temp.path, timeout: 5000, env: {
    ...repositoryEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0',
  } }
  await execute('git', ['init', '-q', '--bare', '--template=', '--object-format=' + await rev(cwd, '--show-object-format')], options)
  const objects = await rev(cwd, '--path-format=absolute', '--git-path', 'objects')
  await writeFile(join(temp.path, 'objects/info/alternates'), objects + '\n')
  const mergedTree = (onto: string) => execute('git', ['merge-tree', '--write-tree', '--no-messages', onto, head], options)
    .then(({ stdout }) => stdout.trim(), error => {
      if (error.code !== 1) throw error
      return undefined
    })
  const merged = await mergedTree(tip)
  if (merged) return merged === await rev(cwd, tip + '^{tree}')

  // Later edits may now conflict. Locate a contiguous cherry-pick by author time and
  // subject, then require a clean replay producing the exact historical tree, renames included.
  const log = async (range: string, limit: number) => (await git(cwd, ['log', '--first-parent',
    '--format=%H %at %s', '-n', String(limit), range])).trimEnd().split('\n')
  const source = await log(targetHead + '..' + head, 65)
  if (source.length > 64) return false
  const history = await log(targetHead + '..' + tip, 256)
  const metadata = (line: string) => line.slice(line.indexOf(' '))
  const index = history.findIndex((_, i) => source.every((line, j) =>
    history[i + j] && metadata(history[i + j]) === metadata(line)))
  if (index < 0) return false
  const candidate = history[index].split(' ')[0]
  const parent = await rev(cwd, candidate + '~' + source.length)
  if (!await ancestor(cwd, targetHead, parent)) return false
  const tree = await rev(cwd, candidate + '^{tree}')
  return tree !== await rev(cwd, parent + '^{tree}') && await mergedTree(parent) === tree
}

// Only cache negative history checks for this immutable request. A new tip needs a new check.
const misses = new WeakMap<MergePreview, string>()

// Resolve against the original target even if the user has since switched branches.
// This only retires a prompt and never authorizes removing the checkout.
export function containsPreview(tree: Worktree, prior: MergePreview, current?: MergePreview) {
  // A missing ref, unsupported Git or inconclusive replay leaves the request open.
  return integrated(tree, prior, current).catch(() => false)
}

async function integrated(tree: Worktree, prior: MergePreview, current?: MergePreview) {
  if (prior.branch !== tree.branch || prior.targetHead === prior.head || current &&
      (current.artifactId !== prior.artifactId || current.branch !== prior.branch || current.head !== prior.head)) return false
  const target = 'refs/heads/' + prior.targetBranch
  const tip = await rev(tree.project, '--verify', target)
  if (tip === prior.targetHead || misses.get(prior) === tip ||
      current?.targetBranch === prior.targetBranch && current.targetHead !== tip) return false
  if (!await ancestor(tree.project, prior.targetHead, tip)) return false
  if (!await ancestor(tree.project, prior.head, tip) && !await reapplied(tree.project, prior, tip)) {
    misses.set(prior, tip)
    return false
  }
  return await branch(tree.path) === tree.branch && await rev(tree.path, 'HEAD') === prior.head &&
    await rev(tree.project, '--verify', target) === tip
}
