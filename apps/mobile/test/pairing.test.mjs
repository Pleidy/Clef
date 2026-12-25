import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ready } from 'react-native-libsodium'
import { openLedger } from '../../../packages/engine/src/ledger.ts'
import { phoneServer } from '../../../packages/engine/src/extensions/phone/index.ts'
import { Client } from '../src/client'
import { phoneName } from '../src/transport'

const phoneKeys = vi.hoisted(() => new Map())
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  getItemAsync: async key => phoneKeys.get(key),
  setItemAsync: async (key, value) => { phoneKeys.set(key, value) },
  deleteItemAsync: async key => { phoneKeys.delete(key) },
}))

it('pairs over an encrypted socket, syncs parallel projects and reopens without another authorization', async () => {
  await ready
  using dir = mkdtempDisposableSync(join(tmpdir(), 'phone-enroll-'))
  const ledger = await openLedger(dir.path)
  const keys = new Map()
  const server = await phoneServer(dir.path, ledger, () => false, undefined, {
    async get(ref) { return keys.get(ref.account) },
    async set(ref, key) { keys.set(ref.account, key) },
    async delete(ref) { keys.delete(ref.account) },
  })
  const manage = (action, notify = () => {}) => server.manage({ type: 'phone.manage', action }, notify)
  const phone = new Client(() => {}, undefined, 'iPhone')
  const restored = new Client(() => {}, undefined, phoneName('iPhone 13 Pro', 'iPhone'))
  const activations = []
  server.subscribe(event => { if (event.reason === 'activated') activations.push(event.deviceId) })
  try {
    await manage({ kind: 'catalog', profiles: [], projects: [
      { id: 'p', name: 'Test', path: dir.path, conflictPolicy: 'parallel' },
    ] })
    let check
    await manage({ kind: 'invite', name: 'Mac', address: '127.0.0.1' }, notice => {
      if (notice.type === 'phone.invite') phone.pair(notice.link)
      if (notice.type === 'phone.check') check = notice
    })
    await vi.waitFor(() => expect(Boolean(check && phone.check)).toBe(true))
    expect(check.code === phone.check.code).toBe(true)
    await manage({ kind: 'allow', connectionId: check.connectionId, code: check.code })
    expect(activations).toHaveLength(0)
    phone.check.confirm()
    await vi.waitFor(() => expect(phone.online).toBe(true))
    expect(phone.local.catalog.projects).toEqual([{ id: 'p', name: 'Test', conflictPolicy: 'parallel' }])
    expect(activations).toEqual([phone.current.deviceId])
    const pairedId = phone.current.deviceId
    expect(server.device(pairedId)).toMatchObject({ name: 'iPhone', generation: 1 })
    phone.disconnect()
    await restored.load()
    await vi.waitFor(() => expect(restored.online).toBe(true))
    expect(restored.current.deviceId).toBe(pairedId)
    expect(activations).toEqual([pairedId])
    expect(server.device(pairedId)).toMatchObject({ name: 'iPhone 13 Pro', generation: 1 })
  } finally {
    phone.disconnect()
    restored.disconnect()
    await server.close()
    await ledger.close()
  }
})
