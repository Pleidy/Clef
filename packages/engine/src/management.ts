import { PhoneAdmin, ShellRequest, WireFrame, type PhoneNotice } from '@clef/contracts'
import { versions, type Json, type WireSession } from '@clef/wire'
import type { preferences } from './preferences.ts'
import type { phoneServer } from './phone/index.ts'
import type { relayClient } from './relay-client/index.ts'

export function managementPeer(prefs: ReturnType<typeof preferences>, link: WireSession,
  handle: (frame: WireFrame | ShellRequest) => Promise<void>, phones?: Awaited<ReturnType<typeof phoneServer>>, manage?: ReturnType<typeof relayClient>['manage']) {
  let desktop = false, closed = false
  const notify = (notice: PhoneNotice) => { if (!closed) link.send(notice) }
  void link.closed.then(() => { closed = true; phones?.detach(notify) })
  return async (raw: Json) => {
    if (desktop && manage?.(raw, link)) return
    if (desktop && raw && typeof raw === 'object' && 'type' in raw && raw.type === 'phone.manage') {
      const message = PhoneAdmin.parse(raw)
      const { action } = message
      if (action.kind === 'preferences') {
        return notify({ type: 'phone.preferences', value: prefs.apply(action.patch, action.seed) })
      }
      return phones?.manage(message, notify)
    }
    if (desktop && raw && typeof raw === 'object' && 'type' in raw && raw.type === 'desktop.shell') {
      return handle(ShellRequest.parse(raw))
    }
    const frame = WireFrame.parse(raw)
    await handle(frame)
    if (frame.type === 'hello') desktop = frame.client === 'desktop' &&
      frame.versions.min <= versions.max && frame.versions.max >= versions.min
  }
}
