import { realpath, lstat } from 'node:fs/promises'
import { basename, join, relative, isAbsolute } from 'node:path'
import type { Command, MergePreview, Receipt } from '@clef/contracts'
import { digest, type Action, type State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import type { Clock } from '@clef/wire'
import { settings } from '../provider-env/settings.ts'
import { applyDecision, containsPreview, preview, repository, type Worktree } from '@clef/workspace'

type Target = { attemptId: string; workspaceId: string; worktree: Worktree; turnId: string }
type Apply = Target & { preview: MergePreview; operationId: string }

export interface Workspace {
  allocate(input: { projectId: string; attemptId: string; title?: string }): Promise<string>
  containsPreview?: typeof containsPreview
  preview(input: Target & { action: 'merge' | 'discard' }): Promise<MergePreview>
  merge(input: Apply): ReturnType<typeof applyDecision>
  discard(input: Apply): ReturnType<typeof applyDecision>
}

export async function allocateTree(workspace: Workspace, project: string, attemptId: string, title?: string) {
  const root = await repository(project)
  if (!root) return
  const path = await workspace.allocate({ projectId: root, attemptId, title })
  const tree = { project, path, branch: 'clef/' + basename(path) }
  return { tree, cwd: join(path, relative(root, await realpath(project))) }
}

export function gitWorkspace(directory: string): Workspace {
  return {
    containsPreview,
    // The start effect opens this worktree only after the dispatch has been committed.
    async allocate({ projectId, attemptId, title }) {
      const root = await realpath(projectId)
      const slug = [...(title ?? '').normalize('NFKC').replace(/[^\p{L}\p{N}_-]+/gu, '-')]
        .slice(0, 24).join('').replace(/^-+|-+$/g, '') || 'task'
      const custom = settings(directory).worktreeRoot
      const base = custom ? await realpath(custom) : join(root, '.clef', 'worktrees')
      if (custom) {
        const inside = relative(root, base)
        if (!isAbsolute(custom) || !(await lstat(custom)).isDirectory() ||
            !(inside === '..' || inside.startsWith('../'))) throw new Error('unsafe-worktree-root')
      }
      const path = join(base, slug + '-' + attemptId.slice(0, 12))
      for (const dir of custom ? [base, path] : [join(root, '.clef'), base, path]) {
        const entry = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (entry && (!entry.isDirectory() || dir === path)) throw new Error('unsafe-worktree-root')
      }
      return path
    },
    preview: ({ worktree, turnId }) => preview(worktree, turnId),
    merge: ({ worktree, turnId, preview }) => applyDecision(worktree, turnId, { kind: 'merge', preview }),
    discard: ({ worktree, turnId, preview }) => applyDecision(worktree, turnId, { kind: 'discard', preview }),
  }
}

export interface CommandServices {
  workspace?: Workspace
  gitCheckpointCleanup?: boolean
  clock?: Clock
  checkUpdate?: (force: boolean) => Promise<string | undefined>
}

export async function worktree(state: State, store: Store, workspace: Workspace,
  body: Extract<Command['body'], { kind: 'worktree' }>) {
  const { action, sessionId, confirm, preview } = body
  const reject = (reason: string) => ({ result: { status: 'rejected', reason } as Receipt['result'] })
  const session = state.sessions[sessionId]
  if (!session) return reject('unknown-session')
  const { attemptId } = session
  const attempt = state.attempts[attemptId]
  const turn = state.turns[attempt.currentTurnId]
  const { turnId, workspaceId } = turn
  const tree = state.tasks[attempt.taskId].worktree
  if (!tree || attempt.archived || session.status !== 'open') return reject('workspace-unavailable')
  if (turn.endedAt === undefined || turn.checkpoint === 'pending') return reject('workspace-busy')
  if (turn.merge !== 'ready') return reject(turn.merge === 'unavailable' ? 'workspace-unavailable' : 'already-' + turn.merge)
  const decision = Object.values(state.decisions).find(d => d.turnId === turnId &&
    d.request.kind === 'worktree' && d.status === 'pending')
  if (decision?.request.detail?.kind !== 'worktree') return reject('inactive-request')
  const { requestId, revision } = decision.request
  const key = 'worktree/' + turnId
  const current = await workspace.preview({ attemptId, workspaceId, worktree: tree, turnId, action })
  if (!confirm && await workspace.containsPreview?.(tree, decision.request.detail.preview, current)) {
    const refresh: Action = { type: 'merged', turnId, attemptId }
    return { result: { status: 'accepted', sessionId, attemptId, state: 'merged' } as const,
      refresh, projections: [{ key, state: { action: 'external', preview: current, revision } }] }
  }
  if (confirm) {
    const prior = (await store.projection(key))?.state as { action: string; preview: MergePreview; revision: number } | undefined
    if (!prior || prior.action !== action || prior.revision !== revision || !preview ||
      digest(prior.preview) !== digest(preview) || digest(current) !== digest(preview)) return reject('stale-preview')
    return { decision: { requestId, attemptId, revision } }
  }
  const ref = 'feature/preview-' + digest(current)
  const changed = digest(current) !== digest(decision.request.detail.preview)
  const refresh: Action | undefined = changed ? { type: 'mergeReady', turnId, attemptId, preview: current } : undefined
  return {
    result: { status: 'accepted', sessionId, attemptId, state: 'preview', preview: current, ref } as const,
    projections: [{ key: ref, state: current }, { key, state: { action, revision: changed ? revision + 1 : revision, preview: current } }],
    refresh,
  }
}
