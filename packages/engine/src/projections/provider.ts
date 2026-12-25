import { viewedImage } from '../files/preview.ts'
import { TurnRecorder } from './process.ts'
import { operationDetails } from './operation.ts'
import { ChildThreads } from './children.ts'
import { createHash, type Hash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeQuestions, type QuickQuestion, type QuickNotice, type MessageBlock, type OutputPage, type OutputRequest, type Projection } from '@clef/contracts'
import { blockKey, type Effect } from '@clef/orchestrator'
import { OutputStore } from '@clef/output'
import { toolUpdates } from '@clef/product'
import type { MessageBlock as ProviderBlock, ProviderEvent } from '@clef/providers'
import { cachePath, type Store } from '@clef/store'
import { archivedCommands } from '../files/tools.ts'
import type { ProjectionStream } from './stream.ts'

export type StoredItem = Extract<Projection['item'], { kind: 'artifact' | 'block' }>
type QuickItem = Omit<QuickNotice, 'runId' | 'title' | 'project'> & { messageId: string }
type Operation = {
  details?: ReturnType<typeof operationDetails>
  questions?: QuickQuestion[]
  startedAtMs?: number; type: string; id: string; status?: string; tool?: string; exitCode?: number; command?: string
  changes?: { path: string }[]; summary?: string[]; text?: string; kind?: string; agentThreadId?: string
}
type Activity = (turnId: string, step?: string, failure?: string) => void
type Persist = (session: string, item: StoredItem) => Promise<void>

export class ProviderOutput {
  private quick = new Map<string, QuickItem[]>()
  readonly quickListeners = new Set<() => void>()
  activeQuick() {
    return Array.from(this.quick.values()).flat()
  }
  clearQuick(turnId: string) {
    if (this.quick.delete(turnId)) for (const notify of this.quickListeners) notify()
  }

  private subscribers = new Set<(block: MessageBlock) => void>()
  private directory: string
  private bytes: OutputStore
  private store: Store
  private commands = new Map<string, { length: number; hash?: Hash; reads: Set<Promise<unknown>> }>()
  private completedBlocks = new Map<string, MessageBlock[]>()
  readonly agentLogs = new Map<string, Map<string, string | undefined>>()
  private liveOps = new Map<string, Map<string, { item: Operation; done: boolean }>>()
  private replying = new Set<string>()
  activeStep(turn: string): Pick<Operation, 'type' | 'command' | 'startedAtMs' | 'tool'> | undefined {
    const ops = [...this.liveOps.get(turn)?.values() ?? []]
    return ops.findLast(op => !op.done && op.item.command)?.item ?? ops.findLast(op => !op.done)?.item ??
      (this.replying.has(turn) ? { type: 'agentMessage' } : undefined)
  }
  private lastCommand = new Map<string, { command: string; times: number }>()
  repeatedCommand(turn: string) {
    const last = this.lastCommand.get(turn)
    if (last && last.times >= 8) return last
  }
  private live = new Map<string, Map<string, MessageBlock>>()
  private stream: (session: string) => ProjectionStream | undefined
  private persist: Persist
  private activity: Activity

  agent: (turnId: string, event: Extract<ProviderEvent, { type: 'subagent' }>) => Promise<void>

  constructor(directory: string, store: Store, stream: (session: string) => ProjectionStream | undefined, persist: Persist,
    activity: Activity, agent: ProviderOutput['agent']) {
    this.agent = agent
    this.activity = activity
    this.directory = directory
    this.store = store
    this.bytes = new OutputStore(join(directory, 'commands'), 65536)
    this.stream = stream
    this.persist = persist
  }

  private processes = new Map<string, TurnRecorder>()
  private tools = new Map<string, ReturnType<typeof toolUpdates>>()
  private childTurns = new Map<string, ChildThreads>()
  children(turnId: string) {
    let result = this.childTurns.get(turnId)
    if (!result) this.childTurns.set(turnId, result = new ChildThreads())
    return result
  }

  private recorder(turnId: string) {
    let recorder = this.processes.get(turnId)
    if (!recorder) this.processes.set(turnId, recorder = new TurnRecorder(turnId, true))
    return recorder
  }
  private operations = new Set<(session: string, turn: string, item: Operation, done: boolean) => void>()
  follow(session: string, turn: string, send: (block: MessageBlock) => void,
    progress?: (item: Operation, done: boolean) => void, update?: (log: TurnRecorder) => void) {
    const recorder = this.recorder(turn)
    if (update) {
      recorder.listeners.add(update)
      update(recorder)
    }
    const notify = (sid: string, tid: string, item: Operation, done: boolean) => {
      if (session === sid && turn === tid) progress?.(item, done)
    }
    if (progress) this.operations.add(notify)
    const receive = (block: MessageBlock) => {
      if (block.sessionId === session && block.turnId === turn && (block.kind === 'text' ||
        (progress && block.kind === 'reasoningSummary' && block.blockId.startsWith('summary:')))) send(block)
    }
    for (const block of this.completedBlocks.get(turn) ?? []) receive(block)
    for (const block of this.partial(session)) receive(block)
    if (progress) for (const { item, done } of this.liveOps.get(turn)?.values() ?? []) progress(item, done)
    this.subscribers.add(receive)
    return () => { this.operations.delete(notify); this.subscribers.delete(receive); if (update) recorder.listeners.delete(update) }
  }

  forget(sessions:string[],turns:string[]) {
    for (const id of sessions) this.live.delete(id)
    for (const id of turns) {
      this.clearQuick(id)
      this.childTurns.delete(id)
      this.completedBlocks.delete(id)
      this.liveOps.delete(id)
      this.processes.delete(id)
      this.lastCommand.delete(id)
      this.agentLogs.delete(id)
      this.replying.delete(id)
    }
  }
  partial(session: string) {
    return this.live.get(session)?.values() ?? []
  }

  // The native thread/turn IDs are local to a provider. Bind its message and
  // block IDs to the actual dispatch before sending anything to the desktop.
  private retries = new Set<string>()

  retry(turnId: string, message: string) {
    this.retries.add(turnId)
    this.activity(turnId, message)
  }

  private clearRetry(turnId: string) {
    if (this.retries.delete(turnId)) this.activity(turnId)
  }

  async message({ sessionId, turnId }: Effect, event: ProviderBlock) {
    this.clearRetry(turnId)
    const { messageId, blockId, text, version } = event
    const kind = event.kind === 'thinking' ? 'reasoningSummary' : 'text'
    const identity = { sessionId, turnId, messageId, blockId }
    const key = blockKey(identity)
    const block = { ...identity, version, kind, text } as const
    if (event.type === 'message.final') {
      this.live.get(sessionId)?.delete(key)
      const value = { ...block, mode: 'final' } as const
      await this.persist(sessionId, { kind: 'block', value })
      const completed = this.completedBlocks.get(turnId) ?? []
      completed.push(value)
      this.completedBlocks.set(turnId, completed)
      for (const receive of this.subscribers) receive(value)
      return
    }
    const partial = this.live.get(sessionId) ?? new Map<string, MessageBlock>()
    this.live.set(sessionId, partial)
    partial.set(key, { ...block, mode: 'replace', text: (partial.get(key)?.text ?? '') + text })
    for (const receive of this.subscribers) receive({ ...block, mode: 'delta' })
    this.stream(sessionId)?.live({ type: 'block', block: { ...block, mode: 'delta' } })
  }

  // Only typed command bytes belong in the terminal. The host's raw JSON-RPC
  // archive also contains private protocol traffic and is never exposed here.
  async command(effect: Effect, frame: object, steers?: {messageId:string}[]) {
    if ('step_update' in frame) {
      const step = frame.step_update as { step_type: string; state: string }
      if (step.step_type === 'agent_response' && step.state !== 'DONE') this.replying.add(effect.turnId)
      else this.replying.delete(effect.turnId)
      if (step.step_type === 'agent_response') this.activity(effect.turnId)
    }
    if (!this.tools.has(effect.turnId)) this.tools.set(effect.turnId, toolUpdates())
    const updates = this.tools.get(effect.turnId)!(frame)
    const item = (frame as {method?:string,params?:{item?:{type:string,path:string}}})
    const picture = item.method === 'item/completed' && item.params?.item?.type === 'imageView'
      ? await viewedImage(effect.workspaceId,item.params.item.path) : undefined
    this.recorder(effect.turnId).observe(frame, updates, steers, undefined, picture)
    for (const item of updates) {
      if (item.type === 'subAgentActivity') {
        let logs = this.agentLogs.get(effect.turnId)
        if (!logs) this.agentLogs.set(effect.turnId, logs = new Map())
        logs.set(item.id, item.logUri)
        const { sessionId, attemptId, turnId } = effect
        await this.agent(turnId, { type: 'subagent', sessionId, attemptId, turnId, id: item.id, title: item.title, status: 'started' })
        this.activity(turnId)
        continue
      }
      await this.operation(effect, { method: item.status === 'running' ? 'item/started' : 'item/completed', params: { item } })
    }
    await this.operation(effect, frame)
  }

  private async operation({ sessionId, turnId, attemptId }: Effect, frame: object) {
    if (!('method' in frame && 'params' in frame)) return
    let id: string, text: string
    const final = frame.method === 'item/completed'
    if (frame.method === 'item/started' || final) {
      const { item } = frame.params as { item: Operation & { aggregatedOutput?: string } }
      const { type, id: key, status, tool, exitCode, command, changes, summary, text: body, kind, agentThreadId } = item
      let ops = this.liveOps.get(turnId)
      if (!ops) this.liveOps.set(turnId, ops = new Map())
      const questions = type === 'agentMessage' ? normalizeQuestions(item.questions) : []
      if (final && questions.length) {
        const items = (this.quick.get(turnId) ?? []).filter(q => q.messageId !== key)
        const at = Date.now()
        questions.forEach(({ title, options }, index) => items.push({
          id: JSON.stringify([turnId, key, index]), messageId: key, sessionId, attemptId, turnId,
          heading: title, body: body ?? '', options, at,
        }))
        this.quick.set(turnId, items)
        for (const notify of this.quickListeners) notify()
      }
      const now=Date.now()
      const startedAtMs=item.startedAtMs ?? ops.get(key)?.item.startedAtMs ?? now
      const details=type==='imageGeneration' ? undefined : operationDetails(item,final ? now-startedAtMs : undefined)
      const operation = { type, id: key, status, tool, exitCode, command, changes, summary, text: body, kind, agentThreadId,
        details, startedAtMs,
        ...(questions.length > 0 && { questions }) }
      if (final && changes?.length) this.lastCommand.delete(turnId)
      else if (command) {
        const last = this.lastCommand.get(turnId)
        if (last?.command !== command) this.lastCommand.delete(turnId)
        if (final && !ops.get(key)?.done) {
          const times = (this.lastCommand.get(turnId)?.times ?? 0) + 1
          this.lastCommand.set(turnId, { command, times })
        }
      }
      ops.set(key, { item: operation, done: final })
      if (ops.size > 80) ops.delete(ops.keys().next().value!)
      for (const notify of this.operations) notify(sessionId, turnId, operation, final)
      const step = item.tool || item.type
      const failure = item.status === 'failed' ? step + (item.exitCode != null ? ' · exit ' + item.exitCode : '') : undefined
      this.retries.delete(turnId)
      this.activity(turnId, final ? undefined : step, failure)
      if (!final || item.type !== 'commandExecution' || !item.aggregatedOutput) return
      id = item.id
      text = item.aggregatedOutput
    } else if (frame.method === 'item/commandExecution/outputDelta') {
      const params = (frame as { params: { itemId: string; delta: string } }).params
      id = params.itemId
      text = params.delta
    } else return
    const commandId = JSON.stringify([turnId, id])
    let command = this.commands.get(commandId)
    if (!command) {
      const length = await this.bytes.open(commandId)
      command = { length, hash: length ? undefined : createHash('sha256'), reads: new Set() }
      this.commands.set(commandId, command)
      this.bytes.subscribe(commandId, length, chunk => {
        if (chunk.type !== 'data') return
        const { offset, data } = chunk
        this.stream(sessionId)?.live({ type: 'output', commandId, offset, data })
      })
      await this.persist(sessionId, { kind: 'artifact', value: {
        artifactId: commandId, turnId, attemptId, kind: 'output', ref: commandId,
      } })
    }
    const bytes = Buffer.from(text).subarray(final ? command.length : 0)
    if (!bytes.length) return
    command.hash?.update(bytes)
    command.length += bytes.length
    await this.bytes.append(commandId, bytes)
  }

  async page({ requestId, commandId, offset, maxBytes }: OutputRequest): Promise<OutputPage> {
    const active = this.commands.get(commandId)
    if (!active && !existsSync(cachePath(this.directory, { kind: 'replay', id: 'command/' + commandId }))) {
      const [turnId] = JSON.parse(commandId)
      for await (const entry of archivedCommands(this.directory, turnId)) {
        if (entry.commandId !== commandId) continue
        const data = entry.bytes.subarray(offset, offset + maxBytes)
        const end = offset + data.length
        return { type: 'output.page', requestId, commandId, offset, data: data.toString('base64'),
          nextOffset: end < entry.bytes.length ? end : null }
      }
      throw new Error('missing-command-output')
    }
    const store = active ? this.bytes : new OutputStore(join(this.directory, 'commands'), 1)
    const end = active?.length ?? await store.open(commandId, true)
    const pending = store.read(commandId, offset, maxBytes)
    active?.reads.add(pending)
    try {
      const page = await pending
      return { ...page, type: 'output.page', requestId, nextOffset: page.nextOffset < end ? page.nextOffset : null }
    } finally {
      active?.reads.delete(pending)
      if (!active) await store.close(commandId)
    }
  }

  async finish({ turnId, sessionId }: Effect) {
    this.retries.delete(turnId)
    this.clearQuick(turnId)
    this.tools.delete(turnId)
    this.completedBlocks.delete(turnId)
    this.liveOps.delete(turnId)
    this.processes.delete(turnId)
    this.lastCommand.delete(turnId)
    this.agentLogs.delete(turnId)
    this.replying.delete(turnId)
    this.childTurns.delete(turnId)
    const partial = this.live.get(sessionId)
    if (partial) {
      for (const [key, block] of partial) {
        if (block.turnId !== turnId) continue
        partial.delete(key)
        await this.persist(sessionId, { kind: 'block', value: { ...block, mode: 'replace' } })
      }
      if (!partial.size) this.live.delete(sessionId)
    }
    const closed = new Map<string, string>()
    for (const [id, command] of this.commands) {
      if (JSON.parse(id)[0] !== turnId) continue
      this.commands.delete(id)
      await Promise.allSettled(command.reads)
      await this.bytes.close(id)
      if (command.hash) closed.set(id, command.hash.digest('hex'))
    }
    // Only discard byte-for-byte duplicates of a durable completed tool record.
    // A delta-only command remains history.
    if (!closed.size) return
    for await (const { commandId, bytes } of archivedCommands(this.directory, turnId)) {
      const hash = closed.get(commandId)
      if (!hash) continue
      if (hash === createHash('sha256').update(bytes).digest('hex')) {
        await this.store.registerCache({ kind: 'replay', id: 'command/' + commandId, expiresAt: Date.now() }, [])
      }
      closed.delete(commandId)
      if (!closed.size) break
    }
  }
}
