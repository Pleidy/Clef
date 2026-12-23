import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { WorktreeDecision } from '@clef/contracts'
import { digest, type Action, type Effect, type Request, type State } from '@clef/orchestrator'
import type { OutputStore } from '@clef/output'
import { bundleId } from '@clef/product'
import type { ProcessPort } from '@clef/providers'
import { mergeReady } from '../checkpoints/index.ts'
import type { Workspace } from '../commands/workspace.ts'
import { attachHost, IncompleteOutput } from '../host.ts'
import { reconcile } from '../lifecycle/recovery.ts'
import { recoverTerminals } from '../terminals/pool.ts'

type Host = Awaited<ReturnType<typeof attachHost>>
export type Reconnected = { host: Host; port: ProcessPort & { proxyEnv?: Record<string, string> }; channelId: string; requests: Request[] }

export async function reconcileWorktree(state: State, effect: Effect, choice: WorktreeDecision, workspace: Workspace) {
  const { attemptId, turnId, workspaceId } = effect
  const worktree = state.tasks[state.attempts[attemptId].taskId].worktree!
  const original = choice.preview
  try {
    const preview = await workspace.preview({ attemptId, turnId, workspaceId, worktree, action: choice.kind })
    const unchanged = digest(preview) === digest(original)
    if (choice.kind === 'discard') return { merge: unchanged ? 'discarded' : 'stale', preview } as const
    if (preview.targetBranch !== original.targetBranch) return { merge: 'stale', preview } as const
    const git = promisify(execFile)
    const cwd = worktree.project
    if ((await git('git', ['ls-files', '-u'], { cwd })).stdout) return { merge: 'conflict' } as const
    // Fast-forward and merge commits both contain the two heads the user approved.
    const missing = await git('git', ['rev-list', '-1', original.head, original.targetHead, '^' + preview.targetHead], { cwd })
    if (!missing.stdout) return { merge: 'merged' } as const
    return { merge: unchanged ? 'review' : 'stale', preview } as const
  } catch {
    // Keep the original scope for human review. A new decision still has to match Git.
    return { merge: 'review', preview: original } as const
  }
}

export async function recover(
  state: State, directory: string, output: OutputStore, submit: (action: Action) => Promise<boolean>,
  bind: (host: Host) => void, resume: (start: Effect, process: Reconnected) => Promise<void>,
  run: (effect: Effect) => Promise<unknown>, track: (job: Promise<unknown>,sessionId?:string) => void,
) {
  const pending = Map.groupBy(Object.values(state.decisions).filter(d => d.request.provider &&
    (d.status === 'pending' || d.status === 'decided')), d => d.turnId)
  const effects = Object.values(state.effects)
  const paths = new Set(Array.from(pending.values(), ([d]) => d.request.provider!.host))
  const terminal = await recoverTerminals(directory, async path => path)
  if (terminal) paths.add(terminal)
  // A writer can die before even its first provider has asked a question.
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('cn-')) paths.add(join(directory, entry.name, bundleId + '.host.sock'))
  }
  const reconnect = new Map<string, Reconnected>()
  const interrupted = new Map<string, string>()
  for (const path of paths) {
    // The host can replay unacknowledged bytes before attachHost returns.
    const outputs = new Map<string, string>()
    for (const [turnId, decisions] of pending) {
      const provider = decisions[0].request.provider!
      if (provider.host === path) outputs.set(provider.channelId ?? turnId, turnId)
    }
    const host = await attachHost(output, path, directory, undefined, outputs).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') throw error
    })
    let retained = false
    for (const [turnId, decisions] of pending) {
      const provider = decisions[0].request.provider!
      if (provider.host !== path) continue
      const channelId = provider.channelId ?? turnId
      const port = host?.restored.get(channelId)
      if (!host || !port) interrupted.set(turnId, 'provider-exited')
      else if (port.stdout.errored instanceof IncompleteOutput) interrupted.set(turnId, port.stdout.errored.message)
      else {
        retained = true
        host.restored.delete(channelId)
        reconnect.set(turnId, { host, port, channelId, requests: decisions.map(d => d.request) })
      }
    }
    if (!host) continue
    for (const [id, port] of host.restored) {
      if (port.stdout.errored instanceof IncompleteOutput) interrupted.set(outputs.get(id) ?? id, port.stdout.errored.message)
    }
    await Promise.all([...host.restored.keys()].map(host.stop))
    host.restored.clear()
    if (retained || host.terminals.live().length) bind(host)
    else await host.close()
  }
  // Only release writer locks once the old channels have reported their exits.
  await reconcile(state, submit, reconnect, interrupted)
  for (const [turnId, process] of reconnect) {
    await resume(effects.find(e => e.turnId === turnId && e.intent.kind === 'start')!, process)
  }
  for (const effect of effects) {
    if (effect.status === 'confirmed' || effect.status === 'void') continue
    // A Git checkpoint has its own durable per-turn ref. Only repeat an external merge
    // if it was never claimed. A provider write is reconciled against the host watermark.
    if (effect.intent.kind !== 'start') track(run(effect),effect.sessionId)
  }
  for (const turn of Object.values(state.turns)) {
    const attempt = state.attempts[turn.attemptId]
    if (turn.checkpoint === 'committed' && turn.merge === 'unavailable' && !attempt.archived &&
      attempt.currentTurnId === turn.turnId && state.sessions[turn.sessionId].status === 'open' &&
      state.tasks[attempt.taskId].worktree) track(mergeReady(state, turn, submit),turn.sessionId)
  }
}
