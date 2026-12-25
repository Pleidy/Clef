import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import type { Keychain, SettingsStore } from '../../ports'
import { keychainServices } from '../../resources'

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  await server[Symbol.asyncDispose]()
  return port
}

export async function phonePort(store: SettingsStore, allocate = freePort) {
  const settings = await store.read()
  if (settings.phonePort) return settings.phonePort
  const port = await allocate()
  settings.phonePort = port
  await store.write(settings)
  return port
}

export async function saveRelay(store: SettingsStore, keychain: Keychain, address: string, password: string) {
  const passwordRef = { service: keychainServices.relay, account: 'deployment' }
  await keychain.set(passwordRef, password)
  await store.write({ ...await store.read(), relay: { address, passwordRef } })
}
