import { randomUUID } from 'node:crypto'
import { mergeStream, type Stream } from '@clef/orchestrator'
import { requiresExit } from '@clef/provider-admin'
import { agy, dsh, gemini, opencode, buildDriverLaunch, claude, codex, parseNdjson, startDriver, type CodexOptions,
  type DriverLaunch, type ProviderEvent } from '@clef/providers'
import { launchOptions, route, settings } from '../provider-env/settings.ts'
import type { ProviderAdmin } from '../provider-admin/index.ts'
import type { exitMonitor } from '../lifecycle/exits.ts'
import type { connectHost } from '../host.ts'
import type { Message, SessionData } from './state.ts'

type Frame = {
  type?: string; subtype?: string; uuid?: string; user_message_uuid?: string; user_message_uuids?: string[]
  parent_tool_use_id?: string; session_id?: string
  id?: string; method?: string; error?: object; response?: { subtype: string; response?: Init }
  result?: Init & { thread?: { id: string; turns?: { id: string }[] }; turnId?: string }
  params?: { threadId?: string; turnId?: string; turn?: { id: string; status: string }; item?: { type: string } }
}
type Init = { commands?: (string | { name: string })[] }
type Action = { kind: 'fork'; lastTurnId: string } | { kind: 'compact' } | { kind: 'generate'; prompt: string }
type Send = (frame: object) => Promise<void>
type Native = { thread: string; turn: string }

export function forkLaunch(spec: DriverLaunch, session: SessionData) {
  if (spec.bin === 'claude' && session.forkNative) spec.args.push('--fork-session')
  if (spec.bin === 'claude' && session.forkAt) spec.args.push('--fork-session', '--resume-session-at', session.forkAt)
}

export function nativeRuntime(directory: string, hostFor: () => ReturnType<typeof connectHost>, admin: ProviderAdmin,
  release: (id: string) => Promise<void>, exits: ReturnType<typeof exitMonitor>) {
  const live = new Map<string, (message: Message) => Promise<void>>()

  function bind(turnId: string, isCodex: boolean, send: Send, current: () => Native,
    steerPi?: (prompt: string, images: undefined, id: string) => Promise<void>) {
    const pending = new Map<string, PromiseWithResolvers<void>>()
    const users = new Set([turnId])
    let commands: string[] = []
    let messageId: string | undefined
    live.set(turnId, async ({ messageId: id, prompt }) => {
      const { thread, turn } = current()
      const reply = Promise.withResolvers<void>()
      pending.set(id, reply)
      if (steerPi) {
        void steerPi(prompt, undefined, id).catch(error => { pending.delete(id); reply.reject(error) })
        return reply.promise
      }
      if (!isCodex) users.add(id)
      const frame = isCodex ? { method: 'turn/steer', id, params: { threadId: thread, expectedTurnId: turn,
        clientUserMessageId: id, input: [{ type: 'text', text: prompt, text_elements: [] }] } }
        : claude.startTurn(thread, id, prompt)
      void send(frame).catch(error => {
        pending.delete(id)
        users.delete(id)
        reply.reject(error)
      })
      return reply.promise
    })
    return {
      initialize(value: object) {
        const frame = value as Frame
        commands = (frame.result?.commands ?? frame.response?.response?.commands ?? [])
          .map(c => (typeof c === 'string' ? c : c.name).replace(/^\//, ''))
      },
      get commands() { return commands },
      get nativeId() { return isCodex ? current().turn : messageId },
      observe(value: object) {
        const frame = value as Frame
        if (steerPi && frame.type === 'response' && frame.id && pending.has(frame.id)) {
          const reply = pending.get(frame.id)!
          pending.delete(frame.id)
          if ('success' in frame && frame.success) reply.resolve()
          else reply.reject(new Error('steer-rejected'))
          return true
        }
        if (isCodex && frame.id && !frame.method && pending.has(frame.id)) {
          const reply = pending.get(frame.id)!
          pending.delete(frame.id)
          if (frame.error || frame.result?.turnId !== current().turn) {
            reply.reject(new Error('steer-rejected'))
            return true
          }
          reply.resolve()
          return { messageId: frame.id }
        }
        if (frame.type === 'assistant' && !frame.parent_tool_use_id && frame.uuid) messageId = frame.uuid
        if (frame.type === 'result') {
          const ids = frame.user_message_uuids ?? [frame.user_message_uuid ?? users.values().next().value!]
          for (const id of ids) {
            users.delete(id)
            pending.get(id)?.resolve()
            pending.delete(id)
          }
          // One Claude result can acknowledge several UUIDs, or only the first.
          return users.size > 0 && frame.subtype === 'success'
        }
        return false
      },
      close() {
        live.delete(turnId)
        for (const reply of pending.values()) reply.reject(new Error('delivery-unknown'))
      },
    }
  }

  // Use a separate host channel for history RPCs and a single fresh turn for
  // commit text. None of these prompts may enter the user's conversation.
  async function run(session: SessionData, cwd: string, action: Action) {
    const execution = session.execution!
    const id = randomUUID()
    const generate = action.kind === 'generate'
    if (!generate) await release(session.sessionId)
    const resumeSessionId = generate ? undefined : session.providerSessionId
    const { provider, options } = launchOptions(directory, execution, cwd, resumeSessionId,
      admin.keyReference(execution.routeId))
    const cli = provider.driver
    if (!cli || cli === 'pi' || (generate && cli !== 'codex' && cli !== 'claude')) throw new Error('unsupported-provider')
    if (cli === 'gemini') {
      options.geminiAuth = admin.geminiAuth()
      options.acpArgs = (await admin.geminiLaunch()).args
    }
    if (cli === 'opencode') options.version = await admin.openCodeVersion()
    const isCodex = cli === 'codex'
    const driver = isCodex ? codex : claude
    if (generate && isCodex) options.profile!.permissionMode = 'read-only'
    const net = await admin.network(provider)
    if (requiresExit(provider.id, provider.baseUrl, provider.driver)) options.proxyEnv = net
    const spec = buildDriverLaunch(cli, options)
    if (!isCodex && generate) spec.args.push('--tools', '')
    const host = await hostFor()
    const port = await startDriver(spec, { start: async cmd => host.start(id, await admin.launch(cmd, session.sessionId, net)),
      resolveSecret: admin.resolveSecret })
    let exitReason: string | undefined
    const unwatch = options.proxyEnv && exits.watch(provider.id, net, false, reason => {
      exitReason = reason
      void host.stop(id)
    })
    const send = (value: object) => port.writeStdin(JSON.stringify(value) + '\n')
    const parse = driver.createParser({ turnId: id, attemptId: session.attemptId, resumeSessionId }) as
      (frame: object) => ProviderEvent[]
    let stream: Stream = {}
    try {
      const frames = parseNdjson(port.stdout, (value: Frame) => [value])
      if (cli === 'gemini' || cli === 'opencode' || cli === 'agy' || cli === 'dsh') {
        const acp = { opencode, agy, dsh, gemini }[cli].createSession({ ...options, routeId: execution.routeId,
          attemptId: session.attemptId, fork: action.kind === 'fork' }, send)
        await acp.initialize()
        for await (const frame of frames) {
          for (const event of await acp.receive(frame as Parameters<typeof acp.receive>[0])) {
            if (event.type === 'session.started') {
              if (event.sessionId === resumeSessionId) throw new Error('fork-mismatch')
              return event.sessionId
            }
            if (event.type === 'session.resumed') {
              if (event.sessionId !== resumeSessionId) throw new Error('thread-mismatch')
              await acp.compact(id)
            }
            if (event.type === 'turn.completed' && event.status === 'completed') return ''
            if (event.type === 'error' || event.type === 'decision.requested' || event.type === 'turn.completed') {
              throw new Error('provider-rejected')
            }
          }
        }
        throw new Error('provider-exited')
      }
      await send(isCodex ? codex.initialize() : claude.initialize())
      const init = await frames.next()
      if (init.done || init.value.error || init.value.response?.subtype === 'error') throw new Error('provider-init')
      if (isCodex) {
        await send(codex.initialized())
        await send(action.kind === 'fork'
          ? { method: 'thread/fork', id, params: { ...codex.threadParams(options as CodexOptions), lastTurnId: action.lastTurnId } }
          : codex.openThread(options as CodexOptions))
      } else {
        await send(claude.startTurn(resumeSessionId ?? '', id, action.kind === 'generate' ? action.prompt : '/compact'))
      }
      let compacted = false
      let compactTurn: string | undefined
      let accepted = false
      for await (const frame of frames) {
        if (frame.type === 'system' && frame.subtype === 'api_retry') continue
        if (frame.error || frame.response?.subtype === 'error') throw new Error('provider-rejected')
        if (action.kind === 'fork') {
          if (frame.id !== id) continue
          const thread = frame.result?.thread
          if (!thread?.id || thread.id === resumeSessionId ||
            (thread.turns?.length && thread.turns.at(-1)?.id !== action.lastTurnId)) throw new Error('fork-mismatch')
          return thread.id
        }
        if (action.kind === 'compact') {
          const p = frame.params
          if (isCodex && frame.id === 'thread/resume') {
            if (frame.result?.thread?.id !== resumeSessionId) throw new Error('thread-mismatch')
            await send({ id, method: 'thread/compact/start', params: { threadId: resumeSessionId } })
          }
          if (frame.id === id && frame.result) accepted = true
          if (p?.threadId && p.threadId !== resumeSessionId) continue
          if (frame.method === 'turn/started') compactTurn = p?.turn?.id
          if (frame.method === 'thread/compacted' || frame.subtype === 'compact_boundary' ||
            (frame.method === 'item/completed' && p?.item?.type === 'contextCompaction')) compacted = true
          if (frame.method === 'turn/completed' || frame.type === 'result') {
            if (compacted && (isCodex ? accepted && compactTurn && p?.turn?.id === compactTurn &&
              p.turn.status === 'completed' : frame.subtype === 'success')) return ''
            throw new Error('compact-unconfirmed')
          }
          continue
        }
        for (const event of parse(frame)) {
          if (event.type === 'session.started' && isCodex) {
            await send(codex.startTurn(options as CodexOptions, event.sessionId, id, action.prompt))
          } else if ((event.type === 'message.delta' || event.type === 'message.final') && event.kind === 'text') {
            stream = mergeStream(stream, { ...event, kind: event.type === 'message.final' ? 'final' : 'delta' })
          } else if (event.type === 'error' || event.type === 'decision.requested') throw new Error('generation-failed')
          else if (event.type === 'turn.completed') {
            const text = Object.values(stream).map(block => block.text).join('').trim()
            if (event.status !== 'completed' || !text) throw new Error('generation-failed')
            return text
          }
        }
      }
      throw new Error('provider-exited')
    } catch (error) {
      if (exitReason) throw new Error(exitReason)
      throw error
    } finally {
      unwatch?.()
      await host.stop(id)
    }
  }

  const driver = (session: SessionData) => route(settings(directory), session.execution!.routeId)?.driver
  return { bind, run, driver, ownership: admin.sessionOwnership, steer: (id: string) => live.get(id) }
}

export type NativeRuntime = ReturnType<typeof nativeRuntime>
