import { RelayRequest, RelayStatus } from '@clef/contracts'
import { connectUnix, localSocketPath } from '@clef/wire'
import type { ProbeResult } from '../ports'

export function relaySettings(directory: string) {
  const path = localSocketPath(directory)
  async function request(action: RelayRequest) {
    const response = Promise.withResolvers<RelayStatus>()
    const link = await connectUnix(path, {
      onMessage(data) { response.resolve(RelayStatus.parse(data)) },
    })
    try {
      void link.closed.then(() => response.reject(new Error('引擎未连接')))
      link.send(RelayRequest.parse(action))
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
      const link = await connectUnix(path, {
        onMessage(data) { send(RelayStatus.parse(data)) },
      })
      link.send({ type: 'relay.watch' })
      return link
    },
  }
}
