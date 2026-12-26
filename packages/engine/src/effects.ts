import { launchOptions } from './provider-env/settings.ts'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForRepository } from '@clef/workspace'
import { MissingKey } from '@clef/keychain'
import type { Execution } from '@clef/contracts'
import { mergeStream, type Effect, type State, type Stream } from '@clef/orchestrator'
import { OutputStore } from '@clef/output'
import {
  agy, claude, codex, dsh, gemini, opencode, pi, buildDriverLaunch, startDriver, direct, exec, parseNdjson,
  type Command, type HistoryMessage, type CodexOptions, type ProviderEvent,
} from '@clef/providers'
import { AdminError, providerFetch, requiresExit, type ProviderRequest } from '@clef/provider-admin'
import { readLabel, systemClock, type Clock } from '@clef/wire'
import { exitMonitor } from './lifecycle/exits.ts'
import { idleSessions, type Resident } from './lifecycle/idle.ts'
import { providerHistory, type SessionData, type TurnData } from './session-features/state.ts'
import type { Workspace } from './commands/workspace.ts'
import { checkoutPaths, evidence, type ProviderAction } from './commands/provider.ts'
import { connectHost, IncompleteOutput } from './host.ts'
import { applyWorktree, capture, prepare } from './checkpoints/index.ts'
import { interactions } from './decisions/runtime.ts'
import { reconcileWorktree, recover, type Reconnected } from './decisions/recovery.ts'
import type { projections } from './projections/index.ts'
import { forkLaunch, nativeRuntime } from './session-features/native.ts'
import { hostLoss } from './lifecycle/recovery.ts'
import type { ProviderAdmin } from './provider-admin/index.ts'

const codexUpgrade = '当前 Codex CLI 读不了压缩的会话记录，请升级后再继续'
const agyLogin = '请先在终端运行 agy 完成登录，再重试'
const handshakeMs = 60_000
const authentication = /authentication required|unauthenticated|not logged in|login required/i

type Submit = (action: ProviderAction) => Promise<boolean>

export function upstream(state: State, turnId: string) {
  const turn = state.turns[turnId]
  if (!turn.includeUpstream) return ''
  const task = state.tasks[state.attempts[turn.attemptId].taskId]
  return task.dependsOn.map(id => {
    const source = state.turns[state.attempts[state.tasks[id].currentAttemptId].currentTurnId]
    const name = readLabel(state.sessions[source.sessionId].name).title
    const status = [source.outcome?.work === 'failed' && '失败', turn.skippedDependencies?.includes(id) && '已跳过'].filter(Boolean)
    const paths = source.changes?.files.map(f => f.path) ?? state.attempts[source.attemptId].artifacts
      .filter(a => a.turnId === source.turnId && a.kind === 'file').map(a => a.ref)
    const body = [source.outcome?.summary, paths.length && '改动文件：' + paths.join('、')].filter(Boolean).join('\n')
    return ['上游任务 · ' + [name, id, ...status].filter(Boolean).join(' · '),
      body.length > 4000 ? body.slice(0, 4000) + '\n… 查看全文：agent_view detail=item ref=outcome/' + source.turnId + '，改动 ref=changes/' + source.turnId : body].join('\n')
  }).join('\n\n')
}

export function effects(directory: string, submit: Submit, read: () => State, workspace: Workspace, desktop: ReturnType<typeof projections>,
  admin: ProviderAdmin, clock: Clock | undefined, track: (job: Promise<unknown>,sessionId?:string) => void) {
  const live = desktop.output
  const decisions = interactions(read, submit)
  const output = new OutputStore(join(directory, 'outputs'), 4 * 1024 * 1024)
  const interrupts = new Map<string, () => Promise<void>>()
  let closing = false
  let connection: ReturnType<typeof connectHost> | undefined

  function bindHost(next: ReturnType<typeof connectHost>) {
    connection = next
    const clear = () => { if (connection === next) connection = undefined }
    void next.then(host => host.closed).then(clear, clear)
    return next
  }

  const idle = idleSessions(directory, read, clock, entry => {
    const { sessionId } = read().turns[entry.turnId]
    track(submit({ type: 'processDied', endedTurnId: entry.turnId, sessionId, reason: 'provider-exited' }))
  })
  const exits = exitMonitor(admin.exitNetwork, clock)
  const native = nativeRuntime(directory, () => connection ?? bindHost(connectHost(output, directory)), admin, idle.stop, exits)

  async function start(effect: Effect, execution: Execution, launched: PromiseWithResolvers<void>, resumeSessionId?: string, resumed?: Reconnected) {
    if (effect.intent.kind !== 'start') return
    const { sessionId, turnId, attemptId, effectId } = effect
    const { provider, options, target } = launchOptions(directory, execution, effect.workspaceId, resumeSessionId,
      admin.keyReference(execution.routeId))
    if (effect.intent.access === 'read-only') options.profile!.permissionMode = 'read-only'
    const rules = provider.profiles.find(p => p.id === execution.profile)?.guardrails
    const input = [rules?.enabled && rules.text, upstream(read(), turnId), effect.intent.input].filter(Boolean).join('\n\n')
    const cli = provider.driver!
    if (cli === 'gemini') options.geminiAuth = admin.geminiAuth()
    const sessionData: SessionData = read().sessions[sessionId]
    const fork = sessionData.forkNative
    // A continuation from the external master view borrows the native writer
    // for one turn only. Never park its transport, even if the window closes.
    const borrowed = sessionData.nativeHistory && read().tasks[read().attempts[attemptId].taskId].runId.startsWith('clef-external/')
    let channelId = resumed?.channelId ?? turnId
    let resident: Resident | undefined
    let parked = false
    // Set before handing any prompt bytes to the host, including failed writes.
    let deliveryAttempted = !!resumed
    const controller = new AbortController()
    const { signal } = controller
    let host: Awaited<ReturnType<typeof connectHost>> | undefined
    let interrupt: (() => Promise<void>) | undefined
    interrupts.set(turnId, async () => {
      controller.abort()
      await launched.promise
      // The host's exit notice settles the stop even if the RPC pipe already closed.
      await interrupt?.().catch(() => {})
      await host?.stop(channelId)
    })
    await mkdir(options.stateDir, { recursive: true })
    const snapshot = resumed ? undefined : await prepare(read(), effect, directory)
    if (signal.aborted || closing) return
    const prior = resumed?.requests[0].provider
    let thread = prior?.sessionId ?? resumeSessionId ?? sessionId
    let nativeTurn = prior?.turnId ?? turnId
    let gap = false
    let stream: Stream = {}
    const report = evidence()
    async function recordFiles(frame: object) {
      const paths = report.observe(frame)
      if (!paths) return
      await submit({ type: 'filesWritten', turnId, attemptId, paths: await checkoutPaths(read(), turnId, paths),
        title: desktop.sessionSummary(sessionId)?.title })
    }
    let started = !!resumed
    let cancelHandshake: (() => void) | undefined
    let timedOut = false
    let exitReason: string | undefined
    let unwatchExit: (() => void) | undefined
    const guarded = requiresExit(provider.id, provider.baseUrl, provider.driver)
    function watchExit(env: Record<string, string>) {
      unwatchExit = exits.watch(provider.id, env, false, reason => {
        exitReason = reason
        if (host) void host.stop(channelId)
        else controller.abort()
      })
    }
    let channel: ReturnType<typeof native.bind> | undefined
    let requests: ReturnType<typeof decisions.bind> | undefined
    let commands: string[] | undefined
    let acpFork = false
    let geminiAccount: string | undefined
    async function failExit(summary: string) {
      channel?.close()
      await submit({ type: 'finish', turnId, attemptId, completed: false, providerExited: true,
        ...report.result(false, ''), summary })
      started = false
    }
    async function* events(): AsyncGenerator<ProviderEvent> {
      if (target?.kind === 'direct') {
        await idle.stop(sessionId, false)
        const env = await admin.network(provider)
        if (guarded) watchExit(env)
        const prior: HistoryMessage[] = providerHistory(read(), sessionData).flatMap(t =>
          t.outcome?.work === 'succeeded' ? [{ role: 'user', content: t.input },
            { role: 'assistant', content: t.outcome.summary }] : [])
        launched.resolve()
        yield* direct.run(target, { turn: { sessionId, turnId, attemptId }, history: prior, prompt: input,
          signal, effort: execution.effort }, {
          resolveSecret: admin.resolveSecret, fetch: (url, init) => providerFetch(url, init as ProviderRequest, env),
        })
        return
      }
      if (resumed && guarded) {
        if (!resumed.port.proxyEnv) {
          host = resumed.host
          exitReason = 'exit-lost'
          return
        }
        options.proxyEnv = resumed.port.proxyEnv
      }
      if (!resumed && guarded) {
        options.proxyEnv = await admin.network(provider).catch(async error => {
          await idle.stop(sessionId, false)
          throw error
        })
      }
      const executionKey = JSON.stringify([execution.routeId, execution.profile, execution.transport,
        execution.model, execution.effort, execution.fast, execution.permissionMode, options.proxyEnv])
      if (resumeSessionId && !fork && !sessionData.forkAt) await idle.releaseOther(cli, resumeSessionId, sessionId)
      const warm = idle.take(sessionId)
      if (warm) {
        if (warm.executionKey === executionKey && warm.thread === resumeSessionId && warm.cwd === effect.workspaceId &&
          warm.attemptId === attemptId && warm.driver === cli && !sessionData.forkAt) {
          resident = warm
          channelId = warm.id
          thread = warm.thread
          commands = sessionData.commands
        } else await warm.host.stop(warm.id)
      }
      host = resident?.host ?? resumed?.host ?? await (connection ?? bindHost(connectHost(output, directory)))
      if (resident) {
        try { await host.switchOutput(channelId, turnId) }
        catch {
          await host.stop(channelId)
          resident = undefined
          commands = undefined
          channelId = turnId
          host = host.disconnected() ? await bindHost(connectHost(output, directory)) : host
        }
      }
      if (!resident && !resumed && cli === 'opencode') options.version = await admin.openCodeVersion()
      if (signal.aborted || closing) return
      const launch = async (command: Command) => host!.start(turnId, await admin.launch(command, sessionId, options.proxyEnv ?? await admin.network(provider)))
      // One-shot CLIs cannot carry approval replies. Keep the chat policy and
      // use the driver's interactive channel even for an older exec session.
      const needsApprovals = options.profile?.permissionMode === 'ask'
      if (fork || cli === 'gemini' || execution.transport !== 'exec' || needsApprovals) {
        const reuse = !!resident
        if (!resident) {
          if (cli === 'gemini') {
            const { args, account } = await admin.geminiLaunch()
            options.acpArgs = args
            geminiAccount = account
          }
          const spec = buildDriverLaunch(cli, options)
          forkLaunch(spec, sessionData)
          const port = resumed?.port ?? await startDriver(spec, { start: launch, resolveSecret: admin.resolveSecret })
          resident = { host, executionKey, id: channelId, driver: cli, cwd: effect.workspaceId, attemptId, thread, turnId, port, children: new Set(),
            frames: parseNdjson(port.stdout, (frame: object) => [frame]) }
          const entry = resident
          if (!resumed) cancelHandshake = (clock ?? systemClock).schedule(handshakeMs, () => {
            timedOut = true
            void entry.host.stop(entry.id)
          })
          if (port.pid) admin.managed.add(port.pid)
          void port.exit?.then(() => {
            if (port.pid) admin.managed.delete(port.pid)
            idle.exited(sessionId, entry)
          })
        }
        launched.resolve()
        if (signal.aborted || closing) return
        if (guarded) watchExit(options.proxyEnv!)
        try {
          yield* residentEvents(resident, reuse)
          return
        } catch (error) {
          unwatchExit?.()
          if (exitReason || timedOut || (error as Error).message === 'Provider exited') return
          // From the first prompt write onwards even an unacknowledged delivery
          // may have run. Never replay that write or downgrade an approval mode.
          if (cli === 'agy' && authentication.test((error as Error).message)) { admin.agyResult(false); throw new Error(agyLogin) }
          if ((error as Error).message === codexUpgrade) throw error
          if (cli === 'gemini' || needsApprovals || error instanceof IncompleteOutput || deliveryAttempted || signal.aborted || closing || sessionData.forkAt || fork ||
            !exec.capabilities(execution.routeId, cli, options).permissionModes?.includes(options.profile?.permissionMode ?? 'full-access')) throw error
          channel?.close()
          requests?.close()
          channel = undefined
          requests = undefined
          interrupt = undefined
          cancelHandshake?.()
          resident = undefined
          commands = undefined
          await host.stop(channelId)
          if (signal.aborted || closing) return
          channelId = turnId
        }
      }
      yield* exec.run(cli, { ...options, attemptId, turnId }, input, {
        resolveSecret: admin.resolveSecret,
        async observe(frame) {
          desktop.received(turnId)
          await recordFiles(frame)
          if (!signal.aborted) await live.command(effect, frame, (read().turns[turnId] as TurnData).steers)
        },
        async start(command, stdin) {
          const port = await launch(command)
          if (guarded) watchExit(options.proxyEnv!)
          launched.resolve()
          if (signal.aborted || closing) await host!.stop(turnId)
          else {
            deliveryAttempted = true
            await port.writeStdin(stdin)
            await port.closeInput()
          }
          return port
        },
      }, signal)
    }

    async function* residentEvents(entry: Resident, reuse: boolean): AsyncGenerator<ProviderEvent> {
      const { port, host, frames } = entry
      const send = (value: object) => port.writeStdin(JSON.stringify(value) + '\n')
      if (cli !== 'codex' && cli !== 'claude') {
        const session = entry.session ??= { agy, gemini, opencode, pi, dsh }[cli].createSession(
          { ...options, fork, attemptId, routeId: execution.routeId }, send)
        requests = decisions.bind(turnId, host, cli, send, (id, response) => {
          const choice = response.kind === 'approve' ? response.scope ?? 'once' : 'deny'
          return 'approve' in session ? session.approve(id, choice)
            : session.answer(String(id), response.kind === 'answer' ? response.text : response.kind === 'approve' ? choice : undefined)
        }, channelId)
        interrupt = session.interrupt
        if (resumed) {
          const active = { attemptId, sessionId: thread, turnId: nativeTurn }
          for (const request of resumed.requests) {
            const { id, method } = request.provider!
            if ('approve' in session) session.restore(active, id, JSON.parse(request.prompt).input.options)
            else session.restore(active, String(id), request.kind === 'approval', method)
          }
        } else if (reuse) {
          deliveryAttempted = true
          await session.startTurn(turnId, input)
        } else await session.initialize()
        type Frame = Parameters<typeof session.receive>[0]
        const receive = session.receive as (frame: Frame) => Promise<ProviderEvent[]>
        for (;;) {
          const next = await frames.next()
          if (next.done || timedOut) return
          desktop.received(turnId)
          const frame = next.value as Frame
          if (deliveryAttempted || cli !== 'gemini') admin.observe(turnId, frame)
          if (channel?.observe(frame)) continue
          const events = await receive(frame)
          const caps = session.capabilities()
          commands = caps.commands
          if ('approve' in session) {
            acpFork = caps.features.includes('fork')
            if (caps.features.includes('compact') && !commands?.includes('compact')) commands = [...commands ?? [], 'compact']
          } else if (!channel && caps.features.includes('steer')) {
            channel = native.bind(turnId, false, send, () => ({ thread, turn: nativeTurn }), session.steer)
          }
          for (const event of events) {
            yield event
            if (!deliveryAttempted && (event.type === 'session.started' || event.type === 'session.resumed')) {
              deliveryAttempted = true
              await session.startTurn(turnId, input)
            }
          }
          if (started && !signal.aborted) {
            await recordFiles(frame)
            await live.command(effect, frame, (read().turns[turnId] as TurnData).steers)
          }
        }
      }
      const isCodex = cli === 'codex'
      const parse = (isCodex ? codex : claude).createParser({
        attemptId, turnId: nativeTurn, resumeSessionId: prior?.sessionId ?? resumeSessionId,
      })
      type Frame = Parameters<typeof parse>[0]
      const parser = parse as (frame: Frame) => ProviderEvent[]
      channel = native.bind(turnId, isCodex, send, () => ({ thread, turn: nativeTurn }))
      requests = decisions.bind(turnId, host, cli, send, undefined, channelId)
      interrupt = async () => {
        if (started) await send(isCodex ? codex.interrupt(thread, nativeTurn) : claude.interrupt(turnId))
      }
      const messages = frames as AsyncGenerator<Frame>
      if (reuse) {
        deliveryAttempted = true
        await send(isCodex ? codex.startTurn(options as CodexOptions, thread, turnId, input)
          : claude.startTurn(thread, turnId, input))
      } else if (!resumed) {
        await send(isCodex ? codex.initialize() : claude.initialize())
        let init = await messages.next()
        while (!init.done && !timedOut) {
          const frame = init.value
          if (isCodex ? 'id' in frame && frame.id === 'initialize'
            : 'response' in frame && frame.response.request_id === 'initialize') break
          init = await messages.next()
        }
        if (init.done || timedOut) return
        if ('error' in init.value || ('response' in init.value && init.value.response.subtype === 'error')) {
          throw new Error('Provider initialization failed')
        }
        channel.initialize(init.value)
        commands = channel.commands
        if (isCodex) {
          await send(codex.initialized())
          const source = sessionData.nativeHistory
          // Fork the archived rollout once. Confirmation journals the new native thread for later resumes.
          const archive = typeof source === 'object' && source.nativeId === resumeSessionId ? source.path : undefined
          await send(archive || fork
            ? { method: 'thread/fork', id: 'thread/fork', params: { ...codex.threadParams(options as CodexOptions), path: archive, excludeTurns: true } }
            : codex.openThread(options as CodexOptions))
        } else {
          cancelHandshake?.()
          deliveryAttempted = true
          await send(claude.startTurn(resumeSessionId ?? '', turnId, input))
        }
      }
      // Do not close the NDJSON iterator when this turn returns.
      for (;;) {
        const next = await messages.next()
        if (next.done || timedOut) return
        desktop.received(turnId)
        const frame = next.value
        // Project public child events before isolating the main parser and terminal.
        if (started && !signal.aborted) live.children(turnId).observe(frame as object, Date.now())
        // Child output must not become parent report evidence, terminal bytes or usage.
        if (isCodex && 'params' in frame && !('id' in frame) && frame.method !== 'serverRequest/resolved') {
          const id = frame.method === 'thread/started' ? frame.params.thread.id : frame.params?.threadId
          if (id && (deliveryAttempted || resumeSessionId) && id !== thread) continue
        }
        const receipt = channel.observe(frame)
        if (receipt) {
          // The ledger commits after this ack. Codex may echo a different userMessage id.
          if (receipt !== true && started && !signal.aborted) await live.command(effect, frame, [receipt])
          continue
        }
        await recordFiles(frame)
        if (started && !signal.aborted) await live.command(effect, frame, (read().turns[turnId] as TurnData).steers)
        admin.observe(turnId, frame)
        for (const event of parser(frame)) {
          if (event.type === 'request.unsupported') {
            await send(event.response)
            if (started) await submit({ type: 'escalate', turnId, attemptId, message: event.message })
            continue
          }
          if (!deliveryAttempted && event.type === 'error' && !event.retryable) {
            if (isCodex && resumeSessionId && event.message.includes('stream did not contain valid UTF-8')) throw new Error(codexUpgrade)
            throw new Error('provider-init')
          }
          yield event
          if (isCodex && !deliveryAttempted && (event.type === 'session.started' || event.type === 'session.resumed')) {
            deliveryAttempted = true
            await send(codex.startTurn(options as CodexOptions, thread, turnId, input))
          }
        }
      }
    }
    try {
      for await (const event of events()) {
        if (exitReason) break
        if (signal.aborted) return
        if (target?.kind === 'direct') desktop.received(turnId)
        if (event.type === 'message.delta' || event.type === 'message.final') {
          await live.message(effect, event)
          if (event.kind === 'text') {
            stream = mergeStream(stream, { ...event, kind: event.type === 'message.final' ? 'final' : 'delta' })
          }
        } else if (event.type === 'session.started' || event.type === 'session.resumed') {
          cancelHandshake?.()
          thread = event.sessionId
          if (resident?.session) await admin.recordOwnership(cli, resident.session.capabilities().features.includes('fork'))
        } else if (event.type === 'turn.started') {
          nativeTurn = event.turnId
          started = await submit({ type: 'confirmed', effectId, ...snapshot, providerSessionId: thread, commands })
          if (!started) return
        } else if (event.type === 'usage' && event.scope === 'turn' && !channel) {
          admin.observe(turnId, { usage: event })
        } else if (event.type === 'subagent') {
          await live.agent(turnId, event)
          if (event.status === 'started') resident?.children.add(event.id)
          else resident?.children.delete(event.id)
        } else if (event.type === 'decision.requested' || event.type === 'decision.closed') {
          await requests?.handle(event)
        } else if (event.type === 'error' && event.retryable) {
          live.retry(turnId, cli === 'claude' ? event.message : '正在重试 · ' + event.message)
        } else if (event.type === 'turn.completed' || event.type === 'error') {
          if (cli === 'agy' && event.type === 'turn.completed') admin.agyResult(true)
          if (cli === 'agy' && event.type === 'error' && authentication.test(event.message)) {
            admin.agyResult(false)
            if (!started) throw new Error(agyLogin)
            event.message = agyLogin
          }
          if (event.type === 'error' && !resident && target?.kind !== 'direct' && !host?.disconnected()) {
            await failExit(event.message)
            return
          }
          if (!started) {
            if (event.type === 'error') {
              await submit({ type: 'unknown', effectId })
              await submit({ type: 'processDied', endedTurnId: turnId, sessionId, reason: event.message })
              return
            }
            throw new Error('Provider did not accept turn')
          }
          unwatchExit?.()
          const ended = event.type === 'turn.completed' && event.status === 'completed'
          const text = Object.values(stream).map(block => block.text).join('')
          const assessment = ended && cli === 'agy' && resident ? agy.checkEndTurn(text, resident.port.stderr) : undefined
          const completed = ended && !assessment
          if (geminiAccount && completed) await admin.geminiResult(geminiAccount, resident?.session?.capabilities().models ?? [])
          if (ended) await requests?.completed()
          if (completed && !borrowed && resident && !resumed && !closing && !signal.aborted && thread &&
            resident.host.inputSeq(channelId) !== undefined) {
            resident.thread = thread
            resident.turnId = turnId
            if (guarded) resident.unwatchExit = exits.watch(provider.id, options.proxyEnv!, true, () => { void idle.stop(sessionId, false) })
            idle.park(sessionId, resident)
            parked = true
          }
          // Settle outstanding steers before the ledger advances the queue.
          channel?.close()
          const finished = await submit({ type: 'finish', nativeId: acpFork ? thread : channel?.nativeId, commands, turnId, attemptId, completed,
            ...report.result(completed, text, event.type === 'error' ? event.message : undefined),
            ...cli === 'claude' && event.type === 'error' && { summary: event.message }, ...assessment })
          if (!finished && parked) await idle.stop(sessionId)
          return
        }
      }
      if (exitReason) return await failExit(exitReason)
      // The host drains stdout before EOF. A terminal event in the last chunk wins over exit.
      if (!signal.aborted && resident && !resident.host.disconnected()) {
        const code = await resident.port.exit!
        const stderr = resident.port.stderr
        await failExit(timedOut
          ? '执行端启动后 60 秒内未完成握手' + (stderr ? '：' + stderr.slice(0, 240) : '')
          : exec.exitMessage(code, stderr))
        return
      }
      if (!started && !signal.aborted) throw new Error('provider-exited')
    } catch (error) {
      if (exitReason) return await failExit(exitReason)
      if (error instanceof IncompleteOutput) {
        gap = true
        return
      }
      if (!started && deliveryAttempted && !signal.aborted && (error as Error).message !== agyLogin) throw new Error('review')
      throw error
    } finally {
      unwatchExit?.()
      cancelHandshake?.()
      channel?.close()
      requests?.close()
      interrupts.delete(turnId)
      if (!parked) await host?.stop(channelId)
      await live.finish(effect)
      const reason = gap ? 'incomplete-provider-output'
        : host?.disconnected() ? hostLoss(thread !== sessionId ? thread : undefined) : 'provider-exited'
      if (!parked && (started || gap) && !signal.aborted) await submit({ type: 'processDied', endedTurnId: turnId, sessionId, reason })
    }
  }

  async function run(effect: Effect, execution: Execution, resumeSessionId?: string) {
    const { effectId, intent, turnId } = effect
    if ((intent.kind === 'start' && intent.access === 'full') || intent.kind === 'checkpoint' ||
        (intent.kind === 'respond' && intent.response.kind === 'approve')) {
      const state = read()
      const task = state.tasks[state.attempts[effect.attemptId].taskId]
      await waitForRepository(task.worktree?.project ?? effect.workspaceId)
    }
    if (intent.kind === 'respond' && !('preview' in intent.response)) return decisions.respond(effect)
    if (effect.status === 'unclaimed' && !await submit({ type: 'sent', effectId })) return
    try {
      switch (intent.kind) {
        case 'start': {
          const launched = Promise.withResolvers<void>()
          try {
            return await start(effect, execution, launched, resumeSessionId)
          } finally {
            launched.resolve()
            interrupts.delete(turnId)
          }
        }
        case 'stop':
          await idle.stop(effect.sessionId, false)
          await interrupts.get(turnId)?.()
          break
        case 'checkpoint':
          // A completed resident can serve the next turn after this checkpoint.
          if (!idle.has(effect.sessionId)) await (await connection)?.stop(turnId)
          return await capture(read(), effect, submit)
        case 'respond': {
          if (!('preview' in intent.response)) return
          if (effect.status === 'unclaimed') {
            try {
              return await applyWorktree(read(), effect, intent.response, submit, workspace)
            } catch {
              // Even an exception can follow a successful Git write. Inspect before settling.
            }
          }
          const result = await reconcileWorktree(read(), effect, intent.response, workspace)
          return await submit({ type: 'confirmed', effectId, ...result })
        }
      }
      return await submit({ type: 'confirmed', effectId })
    } catch (error) {
      await submit({ type: 'unknown', effectId })
      if (intent.kind === 'start') {
        const message = (error as Error).message
        const reason = error instanceof MissingKey ? 'missingKey' :
          error instanceof AdminError && message.startsWith('exit-') || message === agyLogin || message === codexUpgrade || message === gemini.upgrade || message === gemini.authError || message === gemini.unsupported || message === 'review' ? message : 'provider-unavailable'
        await submit({ type: 'processDied', endedTurnId: turnId, sessionId: effect.sessionId, reason })
      }
    }
  }

  return {
    run, native: { ...native, clearQuick: (turnId: string) => live.clearQuick(turnId) }, idle,
    async terminals(create: boolean) {
      return (await (connection ?? (create ? bindHost(connectHost(output, directory)) : undefined)))?.terminals
    },
    async recover(track: (job: Promise<unknown>,sessionId?:string) => void) {
      await recover(read(), directory, output, submit, host => bindHost(Promise.resolve(host)), async (effect, process) => {
        const launched = Promise.withResolvers<void>()
        track(start(effect, read().sessions[effect.sessionId].execution!, launched, undefined, process).catch(async () => {
          await process.host.stop(process.channelId)
          await submit({ type: 'processDied', sessionId: effect.sessionId, endedTurnId: effect.turnId, reason: 'review' })
        }).finally(launched.resolve),effect.sessionId)
        await launched.promise
      }, effect => run(effect, read().sessions[effect.sessionId].execution!), track)
    },
    async close(handoff: boolean) {
      closing = true
      exits.close()
      await idle.close()
      await Promise.all([...interrupts.values()].map(stop => stop()))
      await (await connection)?.close(handoff)
    },
  }
}
