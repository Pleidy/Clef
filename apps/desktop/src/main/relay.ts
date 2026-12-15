import { RelayRequest, RelayStatus } from '@clef/contracts'
import { connectUnix, desktopSocketPath, versions, type WireSession } from '@clef/wire'
import type { ProbeResult } from '../ports'

export function relaySettings(directory: string) {
  const path = desktopSocketPath(directory)
  async function connect(action: RelayRequest, send: (status: RelayStatus) => void) {
    const link = await connectUnix(path, {
      onMessage(data, session: WireSession) {
        if (data && typeof data === 'object' && 'type' in data && data.type === 'welcome') session.send(action)
        else send(RelayStatus.parse(data))
      },
    })
    link.send({ type: 'hello', versions, client: 'desktop' })
    return link
  }
  async function request(action: RelayRequest) {
    const response = Promise.withResolvers<RelayStatus>()
    const link = await connect(RelayRequest.parse(action), response.resolve)
    try {
      void link.closed.then(() => response.reject(new Error('引擎未连接')))
      return await response.promise
    } finally {
      link.close()
    }
  }
  return {
    async testRelay(): Promise<ProbeResult> {
      const value = await request({ type: 'relay.test' })
      return value.status === 'connected' && value.latencyMs !== undefined
        ? { status: 'connected', latencyMs: value.latencyMs, path: 'relay' }
        : { status: 'unavailable', reason: value.reason }
    },
    reloadRelay: () => request({ type: 'relay.reload' }),
    revokeRelay: (deviceId: string) => request({ type: 'relay.revoke', deviceId }),
    async watchRelay(send: (status: RelayStatus) => void) {
      return connect({ type: 'relay.watch' }, send)
    },
  }
}
