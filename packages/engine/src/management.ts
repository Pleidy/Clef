import { ShellRequest, WireFrame } from '@clef/contracts'
import { versions, type Json, type WireSession } from '@clef/wire'
import type { preferences } from './preferences.ts'
import { applyPreferences } from './preferences.ts'
import type { engineExtensions } from './extensions/control.ts'

export function managementPeer(prefs: ReturnType<typeof preferences>, link: WireSession,
  handle: (frame: WireFrame | ShellRequest) => Promise<void>, extensions?:ReturnType<typeof engineExtensions>) {
  let desktop=false
  return async (raw:Json)=>{
    if(desktop&&(applyPreferences(prefs,raw,link)||await extensions?.manage(raw,link)))return
    if (desktop && raw && typeof raw === 'object' && 'type' in raw && raw.type === 'desktop.shell') {
      return handle(ShellRequest.parse(raw))
    }
    const frame = WireFrame.parse(raw)
    await handle(frame)
    if (frame.type === 'hello') desktop = frame.client === 'desktop' &&
      frame.versions.min <= versions.max && frame.versions.max >= versions.min
  }
}
