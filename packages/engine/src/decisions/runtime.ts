import type { Driver } from '@clef/contracts'
import { realpathSync, statSync } from 'node:fs'
import { relative, isAbsolute } from 'node:path'
import { decisionId, type Action, type Effect, type State, type Response } from '@clef/orchestrator'
import type { ProviderEvent } from '@clef/providers'
import type { attachHost } from '../host.ts'
import { checkoutPaths } from '../commands/provider.ts'
import { providerRequest, responseFrame } from './provider.ts'

type Host = Awaited<ReturnType<typeof attachHost>>
type Submit = (action: Action) => Promise<boolean>
type Interaction = Extract<ProviderEvent, { type: 'decision.requested' | 'decision.closed' }>

export function assisted(event: Interaction, driver: Driver, workspace: string): boolean {
  if (event.type !== 'decision.requested' || event.kind !== 'approval') return false
  if (driver === 'codex') {
    const { cwd, command, reason } = event.input
    if (event.simpleCommand !== true || event.tool !== 'commandExecution' || command !== '/bin/pwd' ||
        reason || typeof cwd !== 'string' || !isAbsolute(cwd)) return false
    try { return realpathSync(cwd) === realpathSync(workspace) } catch { return false }
  }
  const file = driver === 'claude'
    ? event.tool === 'Read' && Object.keys(event.input).length === 1 && event.input.file_path
    : event.readPath
  if (typeof file !== 'string' || !isAbsolute(file) || !/\.(?:ts|tsx|js|jsx|css|md)$/.test(file)) return false
  try {
    const root = realpathSync(workspace)
    const path = relative(root, file)
    const meta = statSync(file)
    return realpathSync(file) === file && meta.isFile() && meta.nlink === 1 && !!path &&
      !path.split('/').some(part => !part || part.startsWith('.') || /secret|credential|private|token|keychain/i.test(part))
  } catch { return false }
}

export function interactions(read: () => State, submit: Submit) {
  const writers = new Map<string, (effect: Effect) => Promise<void>>()

  function bind(turnId: string, host: Host, driver: Driver, send: (frame: object) => Promise<void>,
    answer?: (id: string | number, response: Response) => Promise<unknown>, channelId = turnId) {
    const isCodex = driver === 'codex'
    // Serialize just this process's writes so that every recorded input sequence identifies one answer.
    let tail = Promise.resolve()
    async function write(effect: Effect) {
      const { effectId, intent } = effect
      if (intent.kind !== 'respond') return
      const decision = read().decisions[decisionId(intent.key)]
      if (decision.status !== 'decided') return
      const last = host.inputSeq(channelId)
      if (last === undefined) return
      if (effect.status === 'unclaimed') {
        if (!await submit({ type: 'sent', effectId, inputSeq: last + 1 })) return
      } else if (effect.inputSeq !== last + 1) {
        // Already written or indeterminate. Wait for provider evidence, never guess from the outbox.
        return
      }
      if (answer) {
        await answer(decision.request.provider!.id, intent.response)
        await submit({ type: 'confirmed', effectId })
      } else await send(responseFrame(isCodex, decision.request, intent.response))
    }
    writers.set(turnId, effect => {
      tail = tail.then(() => write(effect)).catch(async () => {
        await submit({ type: 'unknown', effectId: effect.effectId })
      })
      return tail
    })

    function inFlight() {
      return Object.values(read().effects).filter(effect => effect.turnId === turnId &&
        effect.intent.kind === 'respond' && ['sent', 'pending-reconciliation'].includes(effect.status))
    }

    return {
      close: () => writers.delete(turnId),
      async handle(event: Interaction) {
        const { attemptId, requestId, revision } = event
        if (event.type === 'decision.requested') {
          const request = providerRequest(event, host.path, turnId)
          if (channelId !== turnId) request.provider!.channelId = channelId
          const state = read(), turn = state.turns[turnId], attempt = state.attempts[attemptId]
          const session = turn && state.sessions[turn.sessionId]
          if (event.kind === 'approval' && event.writePaths)
            request.writePaths = await checkoutPaths(state, turnId, event.writePaths)
          const automatic = session?.execution?.permissionMode === 'assisted' && session.attemptId === attemptId &&
            attempt.currentTurnId === turnId && !attempt.archived && session.access !== 'read-only' &&
            assisted(event, driver, state.tasks[attempt.taskId].workspaceId)
          return submit({ type: 'ask', turnId, attemptId, request, ...(automatic && { assisted: true as const }) })
        }
        const decision = Object.values(read().decisions).find(d => d.turnId === turnId &&
          d.request.provider?.id === requestId && d.request.revision === revision)
        if (!decision) return
        const key = decision.request
        const match = inFlight().find(e => e.intent.kind === 'respond' && decisionId(e.intent.key) === decisionId(key))
        // Claude's control_cancel_request revokes. ACP/pi may complete during handoff
        // after the host accepted the answer but before the writer confirmed it.
        if (match && (isCodex || (answer && match.inputSeq !== undefined &&
          match.inputSeq <= host.inputSeq(channelId)!))) return submit({ type: 'confirmed', effectId: match.effectId })
        return submit({ type: 'revoke', key })
      },
      async completed() {
        // Some transports (notably Claude) resume and complete without a separate response ACK.
        for (const effect of inFlight()) await submit({ type: 'confirmed', effectId: effect.effectId })
      },
    }
  }

  return { bind, respond: (effect: Effect) => writers.get(effect.turnId)?.(effect) }
}
