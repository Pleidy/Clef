import { it, expect, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { listenWebSocket, Pairing, versions } from '@clef/wire'
import { Client } from '../src/client'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async (key: string) => store.get(key),
  setItemAsync: async (key: string, value: string) => { store.set(key, value) },
  deleteItemAsync: async (key: string) => { store.delete(key) },
}))

it('retains pairing across a manual disconnect, app launch and unexpected encrypted socket drop', async () => {
  await ready
  const macCheck = Promise.withResolvers<import('@clef/wire').Check>()
  let saved: Buffer | undefined
  let active: import('@clef/wire').WireSession | undefined
  let logins = 0
  const pairing = new Pairing({ role: 'mac', onCheck: macCheck.resolve,
    async activate(_id, key) { saved = key } })
  const host = 'host'
  const server = await listenWebSocket({ macId: host, host: '127.0.0.1', port: 0,
    keyFor: () => saved, pairing, onSession() {},
    onMessage(msg, link) {
      if (!msg || typeof msg !== 'object' || !('type' in msg)) return
      if (msg.type === 'phone.organize' && 'request' in msg && typeof msg.request === 'string') return link.send({type:'phone.preferences',value:{},ack:msg.request})
      if (msg.type !== 'hello') return
      active = link
      logins++
      const deviceId = link.phoneId!
      link.send({ type: 'welcome', host, versions, version: versions.max })
      link.send({ type: 'phone.access', device: { host, deviceId, name: 'phone', status: 'active',
        access: 'control', generation: 1 }, credential: { deviceId, role: 'phone', generation: 1, deploymentId: host,
        roomId: host, expiresAt: Date.now() + 1000, ticket: 'test', deviceKey: 'test' } })
      link.send({ type: 'phone.summary', sessions: [], decisions: [], more: false })
    },
  })
  const checked = Promise.withResolvers<void>(), online = Promise.withResolvers<void>()
  const first: Client = new Client(() => {
    if (first.check) checked.resolve()
    if (first.online) online.resolve()
  })
  const restored = Promise.withResolvers<void>()
  const second: Client = new Client(() => { if (second.online) restored.resolve() })
  try {
    const info = { host, inviteId: 'invite', name: 'Mac', expiresAt: Date.now() + 120_000,
      candidates: [{ kind: 'lan', address: 'ws://127.0.0.1:' + server.port }], invitationKey: pairing.invitationKey.toString('base64') }
    first.pair('clef://pair#' + encodeURIComponent(Buffer.from(JSON.stringify(info)).toString('base64')))
    const mac = await macCheck.promise
    await checked.promise
    expect(mac.code === first.check!.code).toBe(true)
    mac.confirm()
    first.check!.confirm()
    await online.promise
    first.disconnect()
    await second.load()
    await restored.promise
    expect(second.current?.host).toBe(host)
    const id = second.current!.deviceId
    expect(logins).toBe(2)
    active!.close()
    await vi.waitFor(() => {
      expect(logins).toBe(3)
      expect(second.online).toBe(true)
    }, { timeout: 4000 })
    expect(second.current?.deviceId).toBe(id)
    expect(second.cause).toBeUndefined()
    expect(second.check).toBeUndefined()
  } finally {
    first.disconnect()
    second.disconnect()
    pairing.cancel()
    await server.close()
  }
})
