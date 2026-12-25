import { SNAPSHOT_PAGE_SIZE, type ShellRequest, WireFrame, type Counts, type Receipt, type Subscription } from '@clef/contracts'
import { digest } from '@clef/orchestrator'
import type { ProviderKeys } from '@clef/providers'
import { listenUnix, inboxStream, desktopSocketPath, localHost, localSocketPath, legacySockets, localVersions, versions as desktopVersions, type Listener, type WireSession } from '@clef/wire'
import { localReply } from './local-replies.ts'
import { workflowService } from './workflows/index.ts'
import { triggerService } from './triggers/index.ts'
import { queuedMessages } from './commands/queries.ts'
import type { CommandServices } from './commands/workspace.ts'
import { openLedger, preflightStatus } from './ledger.ts'
import { desktopPeer } from './projections/peer.ts'
import { desktopPeer as shellPeer } from './terminals/desktop.ts'
import { actor } from './decisions/wire.ts'
import { relayClient } from './relay-client/index.ts'
import { managementPeer } from './management.ts'
import { phoneServer } from './phone/index.ts'

type Ledger = Awaited<ReturnType<typeof openLedger>>

function peer(ledger: Ledger, session: WireSession, desktopSocket: boolean, clock?: CommandServices['clock'], phones?: Awaited<ReturnType<typeof phoneServer>>) {
  const versions = desktopSocket ? desktopVersions : localVersions
  let version: number | undefined
  let by: ReturnType<typeof actor> | undefined
  let shell: ReturnType<typeof shellPeer> | undefined
  let closed = false
  const receipts = new Map<string, Receipt>()
  const subscriptions = new Map<string, () => void>()
  void session.closed.then(() => {
    closed = true
    for (const cancel of subscriptions.values()) cancel()
  })
  function send(frame: WireFrame) {
    if (!closed) session.send(localReply(frame.type, frame, version))
  }

  const desktop = desktopPeer(ledger.desktop, send, () => session.close())
  async function subscribe({ subscriptionId, cursor, inbox }: Subscription) {
    const stream = inbox ? inboxStream(inbox.target) : cursor.stream
    // A resume receipt marks the start of new work. Delivery cursors belong to one target.
    const sameScope = cursor.stream === stream || cursor.stream === 'inbox'
    let seq = sameScope && cursor.host === localHost && cursor.generation === 1 ? cursor.seq : 0
    const current = () => ({ host: localHost, stream, generation: 1, seq })
    let cancelTimer: (() => void) | undefined
    let previous: Counts | undefined
    function cancel() {
      cancelTimer?.()
      subscriptions.delete(subscriptionId)
      ledger.listeners.delete(update)
    }
    async function publish() {
      if (closed || !subscriptions.has(subscriptionId)) return
      if (inbox) {
        if (inbox.target && 'turnId' in inbox.target) {
          const turn = inbox.target.turnId
          const state = ledger.desktopState()
          const owner = !Object.hasOwn(state.turns,turn) && Object.values(state.turns).find(
            (t: import('./session-features/state.ts').TurnData) => t.steers?.some(m => m.messageId === turn))
          if (owner) inbox.target = {turnId:owner.turnId}
          else if (!Object.hasOwn(state.turns, turn) && !Object.values(state.sessions).some(s =>
            queuedMessages(state, s).some(m => m.messageId === turn))) {
            cancel()
            send({ type: 'wait.timeout', subscriptionId, cursor: current(), pending: 0, reason: 'withdrawn' })
            return
          }
        }
        const items = await ledger.unread(inbox, seq)
        for (const [i, value] of items.entries()) {
          seq = value.seq
          send({ type: 'event', cursor: current(), subscriptionId, source: 'engine',
            pending: items.length - i - 1, projection: { revision: 1, item: { kind: 'delivery', value } } })
        }
      } else if (stream === 'counts') {
        const value = ledger.counts()
        if (previous?.running === value.running && previous.needsYou === value.needsYou) return
        previous = value
        seq++
        send({ type: 'event', cursor: current(), subscriptionId, source: 'engine',
          projection: { revision: seq, item: { kind: 'counts', value } } })
      } else {
        const rows = ledger.view(stream, seq)
        const page = rows.slice(0, SNAPSHOT_PAGE_SIZE)
        seq = page.at(-1)?.seq ?? seq
        send({ type: 'snapshot', subscriptionId, watermark: current(),
          items: page.map(value => ({ revision: 1, item: { kind: 'delivery', value } })),
          next: rows.length > page.length ? String(seq) : null })
      }
    }
    function update() {
      void ledger.serial(publish).catch(() => session.close())
    }
    subscriptions.get(subscriptionId)?.()
    subscriptions.set(subscriptionId, cancel)
    if (inbox || stream === 'counts') ledger.listeners.add(update)
    await publish()
    if (!closed && subscriptions.has(subscriptionId) && inbox?.timeoutMs !== undefined) {
      const expire = () => {
        cancel()
        send({ type: 'wait.timeout', subscriptionId, cursor: current(), pending: ledger.pending(inbox) })
      }
      if (clock) cancelTimer = clock.schedule(inbox.timeoutMs, expire)
      else {
        const timer = setTimeout(expire, inbox.timeoutMs)
        cancelTimer = () => clearTimeout(timer)
      }
    }
  }

  return async (frame: WireFrame | ShellRequest) => {
    if (closed) return
    if (!by) {
      if (frame.type !== 'hello') return session.close()
      if (frame.versions.min > versions.max || frame.versions.max < versions.min) {
        send({ type: 'incompatible', versions })
        return session.close()
      }
      if (desktopSocket ? frame.client !== 'desktop' : frame.client !== 'cli' && frame.client !== 'mcp') return session.close()
      const selected = Math.min(frame.versions.max, versions.max)
      if (!desktopSocket) version = selected
      by = actor(frame.client, session.phoneId)
      if (frame.client === 'desktop' && !session.phoneId) shell = shellPeer(ledger, session, phones)
      return send({ type: 'welcome', host: localHost, versions, version: selected })
    }
    if (frame.type === 'desktop.shell') return shell ? shell(frame) : session.close()
    if (desktop.receive(frame)) return
    if (frame.type === 'command' || frame.type === 'receipt.get') {
      const prior = receipts.get(frame.operationId)
      if (prior) return send(frame.type === 'receipt.get' || prior.digest === digest(frame.body) ? prior :
        { type: 'receipt.error', operationId: frame.operationId, code: 'conflict' })
    }
    const file = ledger.files.handle(frame, by)
    if (file) {
      ledger.track(file)
      void file.then(send, () => session.close())
      return
    }
    if (frame.type === 'provider.admin') {
      if (by.source !== 'mac' || by.name !== 'desktop') return session.close()
      void ledger.admin.request(frame).then(send, () => session.close())
      return
    }
    if (frame.type === 'provider.health.get') {
      void ledger.admin.health(frame).then(send).catch(() => session.close())
      return
    }
    if (frame.type === 'agent.query') {
      void ledger.query(frame, version).then(send, () => session.close())
      return
    }
    if (frame.type === 'receipt.get') {
      return send(await ledger.lookup(frame.operationId, by) ??
        { type: 'receipt.error', operationId: frame.operationId, code: 'unknown' })
    }
    if (frame.type === 'item.get') {
      const { requestId, offset, maxBytes, ref } = frame
      const monitor = ref === 'metrics/live' || ref === 'metrics/native'
      if (monitor && (by.source !== 'mac' || by.name !== 'desktop')) return session.close()
      const value = ref === 'metrics/live' ? JSON.stringify(ledger.admin.liveMeters()) :
        ref === 'metrics/native' ? JSON.stringify(ledger.admin.nativeMeters()) : ledger.item(ref, version)
      void Promise.resolve(value).then(item => {
        const bytes = Buffer.from(item ?? '')
        const end = offset + maxBytes
        send({ type: 'item.page', requestId, ref, offset, data: bytes.subarray(offset, end).toString('base64'),
          nextOffset: end < bytes.length ? end : null })
      }).catch(() => session.close())
      return
    }
    if (frame.type !== 'command') return session.close()
    const receipt = await ledger.command(frame, by, undefined, false, version)
    send(receipt)
    if (closed || receipt.type !== 'receipt' || receipt.result.status !== 'accepted') return
    if (frame.body.kind === 'subscribe' || frame.body.kind === 'unsubscribe') receipts.set(frame.operationId, receipt)
    if (frame.body.kind === 'subscribe') {
      const { subscriptionId } = frame.body
      subscriptions.get(subscriptionId)?.()
      const cancel = await desktop.subscribe(frame.body, by)
      if (closed) return cancel?.()
      if (cancel) {
        const stream = frame.body.cursor.stream
        const leave = stream.startsWith('session/') ? ledger.watchSession(stream.slice(8)) : undefined
        subscriptions.set(subscriptionId, () => { leave?.(); cancel(); subscriptions.delete(subscriptionId) })
      }
      else await subscribe(frame.body)
    }
    if (frame.body.kind === 'unsubscribe') subscriptions.get(frame.body.subscriptionId)?.()
  }
}

export async function startEngine(directory: string, path = localSocketPath(directory), keys?: ProviderKeys, services: CommandServices = {}, paused = false) {
  let ledger!: Ledger
  let triggers: Awaited<ReturnType<typeof triggerService>> | undefined
  let workflows: Awaited<ReturnType<typeof workflowService>> | undefined
  async function startServices() {
    triggers = await triggerService(directory, ledger)
    workflows = await workflowService(directory)
  }
  let relay!: ReturnType<typeof relayClient>
  const peers = new WeakMap<WireSession, ReturnType<typeof managementPeer>>()
  let socket: Awaited<ReturnType<typeof listenUnix>> | undefined
  const desktopPath = desktopSocketPath(directory)
  let mobile!: Awaited<ReturnType<typeof phoneServer>>
  async function activate() {
    ledger = await openLedger(directory, keys, services)
    ledger.prefs.listeners.add(() => { for (const update of ledger.listeners) update() })
    mobile = await phoneServer(directory, ledger, () => paused, services.clock)
    relay = relayClient(directory, {
      onSession(session) {
        if (mobile.device(session.phoneId!)) return mobile.listener.onSession(session, true)
        session.close()
      },
      onMessage(data, session) {
        if (mobile.device(session.phoneId!)) return mobile.listener.onMessage(data, session)
        session.close()
      },
    }, undefined, mobile.revoke)
    mobile.useRelay(relay)
    if (paused) await mobile.activate()
    if (paused) await startServices()
    paused = false
    void relay.reload()
  }
  try {
    if (!paused) await activate()
    const listener: Listener = {
      onSession(session) {
        if (paused) return session.close()
        const handle = peer(ledger, session, false, services.clock)
        peers.set(session, raw => handle(WireFrame.parse(raw)))
      },
      onMessage(data, session) {
        void ledger.serial(() => peers.get(session)!(data)).catch(() => session.close())
      },
    }
    socket = await listenUnix(path, { ...listener, aliases: legacySockets(path) })
    if (!paused) await startServices()
    const desktop = await listenUnix(desktopPath, {
      onSession(session) {
        if (paused) return session.close()
        peers.set(session, managementPeer(ledger.prefs, session, peer(ledger, session, true, services.clock, mobile), mobile, relay.manage))
      },
      onMessage: listener.onMessage,
    })
    return {
      path, desktopPath, activate,
      get relay() { return relay },
      handover: () => triggers!.handover(),
      async drain() {
        await workflows?.close()
        workflows = undefined
        await triggers?.drain()
        await ledger.drain()
      },
      status: () => ledger?.status() ?? preflightStatus(directory),
      get listeners() { return ledger?.listeners },
      async close() {
        await workflows?.close()
        await triggers?.close()
        await relay?.close()
        await desktop.close()
        await socket!.close()
        await mobile?.close()
        await ledger?.close()
      },
    }
  } catch (error) {
    await workflows?.close()
    await triggers?.close()
    await socket?.close()
    await relay?.close()
    await mobile?.close()
    await ledger?.close()
    throw error
  }
}
