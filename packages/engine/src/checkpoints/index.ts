import { mkdir } from 'node:fs/promises'
import { temporary } from '../projects/index.ts'
import type { TurnData } from '../session-features/state.ts'
import type { WorktreeDecision } from '@clef/contracts'
import type { Action, Dispatch, Effect, State, Turn } from '@clef/orchestrator'
import { beginTurn, checkpoint, mergeReview, openWorktree, preview, shadowRepository, turnDiff } from '@clef/workspace'
import type { Workspace } from '../commands/workspace.ts'

type Submit = (action: Action) => Promise<boolean>

function tree(state: State, turn: Pick<Turn, 'attemptId'>): Dispatch['worktree'] {
  return state.tasks[state.attempts[turn.attemptId].taskId].worktree
}

export async function prepare(state: State, effect: Effect, directory: string) {
  const worktree = tree(state, effect)
  if (worktree) await openWorktree(worktree)
  const cwd = effect.workspaceId
  if (temporary(directory, cwd)) await mkdir(cwd, { recursive: true, mode: 0o700 })
  const session = state.sessions[effect.sessionId]
  if (session.access === 'full' && !session.analysis) {
    const shadow = await shadowRepository(cwd, directory)
    return { shadow, base: await beginTurn(cwd, effect.turnId, shadow) }
  }
}

export async function mergeReady(state: State, turn: Turn, submit: Submit) {
  const worktree = tree(state, turn)
  if (!worktree) return
  const { turnId, attemptId } = turn
  await submit({ type: 'mergeReady', turnId, attemptId, preview: await preview(worktree, turnId) })
}

export async function capture(state: State, effect: Effect, submit: Submit) {
  const { effectId, attemptId, turnId, workspaceId } = effect
  const turn: TurnData = state.turns[turnId]
  const { base } = turn
  if (!base) return submit({ type: 'confirmed', effectId, checkpoint: 'none' })
  const changes = await checkpoint(workspaceId, { attemptId, turnId, base }, tree(state, turn), turn.shadow).catch(() => null)
  if (!changes) return submit({ type: 'confirmed', effectId, checkpoint: 'failed' })
  if (await submit({ type: 'confirmed', effectId, changes })) await mergeReady(state, turn, submit)
}

export async function applyWorktree(state: State, effect: Effect, choice: WorktreeDecision, submit: Submit, workspace: Workspace) {
  const { attemptId, workspaceId, turnId, effectId } = effect
  const result = await workspace[choice.kind]({ attemptId, workspaceId, turnId, worktree: tree(state, effect)!,
    operationId: effectId, preview: choice.preview })
  await submit({ type: 'confirmed', effectId: effect.effectId, merge: result.status, preview: result.preview })
}

export function changeItem(state: State, ref: string) {
  const [kind, id, targetHead, head] = ref.split('/')
  const turn: TurnData = state.turns[id]
  if (!turn) return
  if (kind === 'changes') {
    return JSON.stringify({ checkpoint: turn.checkpoint, merge: turn.merge, providerEndedAt: turn.endedAt, changes: turn.changes })
  }
  if (kind === 'diff' && turn.changes) return turnDiff(tree(state, turn)?.project ?? turn.workspaceId, turn.changes, turn.shadow)
  if (kind === 'merge-review') {
    const detail = Object.values(state.decisions).findLast(d => d.turnId === id && d.request.detail?.kind === 'worktree' &&
      d.request.detail.preview.targetHead === targetHead && d.request.detail.preview.head === head)?.request.detail
    if (detail?.kind === 'worktree') return mergeReview(tree(state, turn)!, detail.preview, turn.merge === 'conflict').then(value => JSON.stringify(value))
  }
}
