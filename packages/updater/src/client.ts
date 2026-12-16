import { updateSocket } from '@clef/product'
import { join } from 'node:path'
import { PROTOCOL_VERSION, ServiceStatus } from '@clef/contracts'
import { connectUnix, type Clock, type WireSession } from '@clef/wire'

export const controlPath = (directory: string) =>
  join(directory, updateSocket(PROTOCOL_VERSION))

export function watchService(directory: string, listener: (status: ServiceStatus, connected: boolean) => void,
  schedule: Clock['schedule']) {
  let session: WireSession | undefined
  let cancel: (() => void) | undefined
  let closed = false
  async function connect() {
    try {
      let first = true
      const link = await connectUnix(controlPath(directory), {
        onMessage(data) {
          listener(ServiceStatus.parse(data), first)
          first = false
        },
      })
      if (closed) return link.close()
      session = link
      link.send({ type: 'service.watch' })
      await link.closed
    } catch {
      // launchd may still be starting the engine.
    }
    session = undefined
    if (!closed) cancel = schedule(1000, connect)
  }
  void connect()
  return {
    update(source: string) {
      if (!session) throw new Error('引擎未连接')
      session.send({ type: 'service.update', source })
    },
    close() {
      closed = true
      cancel?.()
      session?.close()
    },
  }
}

export type TriggerUpdate = {
  triggerId: string
  mode: import('./sign.ts').InstallMode
  cdHash: string
}

export async function requestInstall(directory: string, source: string, update: TriggerUpdate) {
  const reply = Promise.withResolvers<'accepted' | 'busy'>()
  const link = await connectUnix(controlPath(directory), {
    onMessage(value) {
      if (value === 'accepted' || value === 'busy') reply.resolve(value)
    },
  })
  void link.closed.then(() => reply.reject(Error('更新服务已断开')))
  link.send({ type: 'service.update', source, ...update })
  try { return await reply.promise } finally { link.close() }
}
