import { mkdir } from 'node:fs/promises'
import { temporary } from '../projects/index.ts'
import { turnVerification, type TurnData } from '../session-features/state.ts'
import type { WorktreeDecision } from '@clef/contracts'
import type { Action, Dispatch, Effect, State, Turn } from '@clef/orchestrator'
import { beginTurn, checkpoint, mergeReview, openWorktree, preview, turnDiff, withRepository } from '@clef/workspace'
import { busy } from '../commands/queries.ts'
import type { Workspace } from '../commands/workspace.ts'

type Submit = (action: Action) => Promise<boolean>

function tree(state: State, turn: Pick<Turn, 'attemptId' | 'workspaceId'>): Dispatch['worktree'] {
  const task = state.tasks[state.attempts[turn.attemptId].taskId]
  return turn.workspaceId === task.workspaceId ? task.worktree : undefined
}

export function checkpointProject(state: State, turn: TurnData) {
  if (turn.shadow) return
  const task = state.tasks[state.attempts[turn.attemptId].taskId]
  return task.checkoutRoot ?? task.worktree?.project ?? (turn.base ? turn.workspaceId : undefined)
}

export function checkpointTurns(state: State) {
  const pending = new Set(Object.values(state.decisions)
    .filter(d => d.status === 'pending' || d.status === 'decided').map(d => d.turnId))
  return new Map(Object.values(state.turns).map(t => {
    const unmerged = t.merge === 'ready' || t.merge === 'conflict' || t.merge === 'unavailable' && tree(state, t)
    return [t.turnId, busy(t) || pending.has(t.turnId) || unmerged ? undefined : t.endedAt]
  }))
}

export async function prepare(state: State, effect: Effect, directory: string) {
  const worktree = tree(state, effect)
  if (worktree) await withRepository(worktree.project, () => openWorktree(worktree))
  const cwd = effect.workspaceId
  if (temporary(directory, cwd)) await mkdir(cwd, { recursive: true, mode: 0o700 })
  const session = state.sessions[effect.sessionId]
  if (session.access === 'full') {
    try {
      return await beginTurn(cwd, effect.turnId, directory)
    } catch (error) {
      return { checkpointError: (error as Error).message }
    }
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
  let changes
  try {
    const worktree = tree(state, turn)
    const save = () => checkpoint(workspaceId, { attemptId, turnId, base, baseOversized: turn.baseOversized, concurrent: !!turn.concurrent }, worktree, turn.shadow)
    changes = worktree ? await withRepository(worktree.project, save) : await save()
  } catch (error) {
    return submit({ type: 'confirmed', effectId, checkpoint: 'failed', checkpointError: (error as Error).message })
  }
  const { skipped, ...captured } = changes
  if (await submit({ type: 'confirmed', effectId, changes: captured, skipped })) await mergeReady(state, turn, submit)
}

export async function applyWorktree(state: State, effect: Effect, choice: WorktreeDecision, submit: Submit, workspace: Workspace) {
  const { attemptId, workspaceId, turnId, effectId } = effect
  const worktree = tree(state, effect)!
  const result = await withRepository(worktree.project, () => workspace[choice.kind]({
    attemptId, workspaceId, turnId, worktree, operationId: effectId, preview: choice.preview }))
  await submit({ type: 'confirmed', effectId: effect.effectId, merge: result.status, preview: result.preview })
}

export async function filePatch(state:State, turn:TurnData, path:string, merge=false) {
  const worktree = tree(state, turn)
  if (merge && worktree) {
    const detail = Object.values(state.decisions).findLast(d=>d.turnId===turn.turnId && d.request.detail?.kind==='worktree')?.request.detail
    if (detail?.kind !== 'worktree') return
    const file = detail.preview.files?.find(f=>f.path===path)
    if (!file) return
    const review = await mergeReview(worktree,detail.preview,turn.merge==='conflict',[file])
    return review.patch ?? review.conflicts?.find(f=>f.path===path)?.patch
  }
  const changes = turn.changes
  const file = changes?.files.find(f=>f.path===path)
  if (file && changes) return turnDiff(worktree?.project ?? turn.workspaceId,{...changes,files:[file]},turn.shadow)
}

export function changeItem(state: State, ref: string) {
  const [kind, id, targetHead, head] = ref.split('/')
  const turn: TurnData = state.turns[id]
  if (!turn) return
  if (kind === 'changes') {
    return JSON.stringify({ verification: turnVerification(turn), checkpoint: turn.checkpoint, fileConflicts: turn.fileConflicts, checkpointError: turn.checkpointError, merge: turn.merge, providerEndedAt: turn.endedAt, changes: turn.changes })
  }
  if (kind === 'diff' && turn.checkpointError === '检查点超过 7 天，已清理') return turn.checkpointError
  if (kind === 'diff' && turn.changes) return turnDiff(tree(state, turn)?.project ?? turn.workspaceId, turn.changes, turn.shadow)
  if (kind === 'merge-review') {
    const detail = Object.values(state.decisions).findLast(d => d.turnId === id && d.request.detail?.kind === 'worktree' &&
      d.request.detail.preview.targetHead === targetHead && d.request.detail.preview.head === head)?.request.detail
    if (detail?.kind === 'worktree') return mergeReview(tree(state, turn)!, detail.preview, turn.merge === 'conflict').then(value => JSON.stringify(value))
  }
}
