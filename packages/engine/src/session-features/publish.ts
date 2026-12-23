import type { FeatureProgress, GitAction } from '@clef/contracts'
import { commitFiles, commitTurn, prepareCommit, pullRequest, pushCommit, turnDiff, withRepository } from '@clef/workspace'
import type { Save, Update } from './jobs.ts'
import type { NativeRuntime } from './native.ts'
import { turnChange, type Published, type SessionData, type TurnData } from './state.ts'

function persist(turnId: string, published: Published): Update {
  return state => {
    const turn = state.turns[turnId]
    const attempt = state.attempts[turn.attemptId]
    const task = state.tasks[attempt.taskId]
    const artifacts = [...attempt.artifacts]
    const add = (kind: 'commit' | 'pr', ref: string) => {
      if (!artifacts.some(a => a.kind === kind && a.ref === ref)) {
        artifacts.push({ attemptId: attempt.attemptId, turnId, kind, ref })
      }
    }
    add('commit', published.hash)
    if (published.prUrl) add('pr', published.prUrl)
    return [
      turnChange({ ...turn, published }),
      { type: 'attemptChanged', attempt: { ...attempt, artifacts } },
      ...(task.worktree && task.worktree.branch !== published.branch ? [{
        type: 'taskAdded' as const, task: { ...task, worktree: { ...task.worktree, branch: published.branch } },
      }] : []),
    ]
  }
}

export async function publish(native: NativeRuntime, session: SessionData, turn: TurnData, git: GitAction, save: Save) {
  const { workspaceId: cwd, turnId, shadow } = turn
  const eligible = { ...turn.changes!, files: turn.changes!.files.filter(file => !file.possible) }
  const { changes, skipped } = turn.published ? { changes: eligible, skipped: [] } : await commitFiles(cwd, eligible)
  const names = turn.skipped ?? skipped
  if (!turn.published && !changes.files.length && names.length)
    return { progress: { state: 'failed' as const, reason: 'skipped-files', files: names } }
  const { action } = git
  if (action === 'prepare') return { progress: { state: 'completed' as const, ...await prepareCommit(cwd), ...(names.length && { files: names }) } }
  if (action === 'generate') {
    const diff = await turnDiff(cwd, changes, shadow)
    const prompt = '请根据以下轮次差异生成简短的 Git 提交说明，只返回提交说明，不调用工具。\n\n' + diff
    const message = await native.run(session, cwd, { kind: 'generate', prompt })
    return { progress: { state: 'completed' as const, message } }
  }

  let published = turn.published
  let step: FeatureProgress['failedStep'] = 'commit'
  const progress = (state: FeatureProgress['state']): FeatureProgress => ({
    state, hash: published?.hash, branch: published?.branch, pushed: published?.pushed, prUrl: published?.prUrl,
  })
  try {
    if (!published) {
      if (git.action !== 'submit') throw new Error('no-commit')
      const branch = git.branch.trim()
      const hash = await withRepository(cwd, () => commitTurn(cwd, { changes, shadow }, branch, git.message))
      published = { branch, hash, push: !!(git.push || git.pr), pr: !!git.pr }
      await save(progress('pending'), persist(turnId, published))
    } else if (action === 'push' || action === 'pr') {
      published = { ...published, push: true, pr: published.pr || action === 'pr' }
      await save(progress('pending'), persist(turnId, published))
    } else if (action === 'submit') return { progress: progress('completed') }
    const { hash, branch } = published
    if (published.push && !published.pushed) {
      step = 'push'
      await withRepository(cwd, () => pushCommit(cwd, hash, branch))
      published = { ...published, pushed: true }
      await save(progress('pending'), persist(turnId, published))
    }
    if (published.pr && !published.prUrl) {
      step = 'pr'
      const prUrl = await withRepository(cwd, () => pullRequest(cwd, hash, branch))
      published = { ...published, prUrl }
    }
    return { progress: progress('completed'), update: persist(turnId, published) }
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === 'ENOENT' && step === 'pr' ? 'missing-gh' : step + '-failed'
    return { progress: { ...progress('failed'), failedStep: step, reason } }
  }
}
