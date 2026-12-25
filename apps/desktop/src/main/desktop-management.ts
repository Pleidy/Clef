import { PhoneNotice, type PhoneAdmin, type ListPatch } from '@clef/contracts'
import { connectUnix, desktopSocketPath, versions } from '@clef/wire'

export async function openManagement(directory:string, action: PhoneAdmin['action'], receive: (notice: PhoneNotice) => void) {
  const link = await connectUnix(desktopSocketPath(directory), {
    onMessage(raw, source) {
      if (raw && typeof raw === 'object' && 'type' in raw && raw.type === 'welcome') {
        source.send({ type: 'phone.manage', action })
      } else receive(PhoneNotice.parse(raw))
    },
  })
  link.send({ type: 'hello', versions, client: 'desktop' })
  return link
}

export async function listPreferences(directory:string, patch: ListPatch, seed: boolean) {
  const result = Promise.withResolvers<ListPatch>()
  const link = await openManagement(directory, { kind: 'preferences', patch, seed }, notice => {
    if (notice.type === 'phone.preferences') result.resolve(notice.value)
  })
  void link.closed.then(() => result.reject(Error('引擎已断开')))
  return result.promise.finally(() => link.close())
}
