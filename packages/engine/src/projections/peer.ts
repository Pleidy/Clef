import type { Subscription, WireFrame } from '@clef/contracts'
import type { Actor } from '@clef/orchestrator'
import type { projections } from './index.ts'

type Hub = ReturnType<typeof projections>

export function desktopPeer(hub: Hub, send: (frame: WireFrame) => void, close: () => void) {
  const active = new Map<string, { session?: string; channel: Awaited<ReturnType<Hub['watch']>> }>()
  async function subscribe(request: Subscription, actor: Actor) {
    const { stream } = request.cursor
    if (request.inbox || actor.source !== 'mac' || actor.name !== 'desktop' ||
        !(stream === 'overview' || stream.startsWith('agents/') || stream.startsWith('session/'))) return
    const id = request.subscriptionId
    const session = stream.startsWith('session/') ? stream.slice('session/'.length) : undefined
    const channel = await hub.watch(request, send)
    active.set(id, { session, channel })
    return () => {
      channel.close()
      active.delete(id)
    }
  }

  function receive(frame: WireFrame) {
    if (frame.type === 'snapshot.next') {
      active.get(frame.subscriptionId)?.channel.next(frame)
      return true
    }
    if (frame.type !== 'output.get') return false
    const owner = [...active].find(([, sub]) => sub.session && hub.owns(sub.session, frame.commandId))
    if (!owner) return false
    void hub.output.page(frame).then(page => {
      if (active.get(owner[0]) === owner[1]) send(page)
    }, close)
    return true
  }
  return { subscribe, receive }
}
