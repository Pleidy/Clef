import { computerAuth } from '@clef/relay/auth'
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { keychainServices, macKeychain, type KeyRef } from '@clef/keychain'
import type { Json, Listener, WireSession } from '@clef/wire'
import { grant } from './channel.ts'
import { register, type Health } from './link.ts'

export const relaySaved = new WeakMap<WireSession, (ticket: string) => void>()

type Settings = { address: string; passwordRef: KeyRef }
type Device = {
  deviceId: string
  generation: number
  keyRef?: KeyRef
  pending?: number
}
type Registry = { roomId: string; devices: Device[] }
type Link = ReturnType<typeof register>
type Status = Health | { status: 'unconfigured' } |
  { status: 'error'; reason: 'storage' | 'address' | 'keychain' | 'secret' }

function read<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function endpoint(input: string) {
  const url = new URL(input)
  if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) throw new Error('address')
  if (url.pathname === '/') url.pathname = '/clef'
  return url.href
}

export function relayClient(directory: string, listener: Listener, chain = macKeychain(), onRevoke?: (id: string) => void) {
  const file = join(directory, 'relay-devices.json')
  const watchers = new Set<WireSession>()
  const pairedSessions = new Set<WireSession>()
  const revokedThrough = new Map<string,number>()
  const grants = new Map<string, ReturnType<typeof grant>>()
  const previous = new Map<string, Link>()
  const links = new Map<string, Link>()
  const health = new Map<string, Health>()
  const probeId = randomUUID()
  let registry: Registry = { roomId: randomUUID(), devices: [] }
  let config: { address: string; root: string } | undefined
  let state: Status = { status: 'unconfigured' }
  let stopped = false
  let version = 0
  const probes = new Set<Link>()
  const closing=new Set<Promise<void>>()
  function closeLink(link?:Link){
    if(!link)return
    const task=link.close()
    closing.add(task)
    void task.then(()=>closing.delete(task))
    return task
  }

  function save() {
    writeFileSync(file + '.tmp', JSON.stringify(registry), { mode: 0o600, flush: true })
    renameSync(file + '.tmp', file)
  }

  function status(value = state) {
    const devices = (registry?.devices ?? []).filter(d => d.keyRef || d.pending !== undefined)
      .map(d => ({ deviceId: d.deviceId, pending: d.pending !== undefined,
        ...previous.has(d.deviceId) && { awaitingConfirmation: true } }))
    return { type: 'relay.status', ...value, devices }
  }

  function publish() {
    const values = [...health.values()]
    if (values.length) state = values.find(h => h.status === 'error') ??
      values.find(h => h.status === 'connecting') ?? values[0]
    for (const session of watchers) session.send(status())
  }

  function deliver(session: WireSession) {
    const message = grants.get(session.phoneId!)
    if (message) session.send(message)
  }

  function retire(id: string) {
    const old = previous.get(id)
    previous.delete(id)
    return closeLink(old)
  }

  function disconnect(id: string) {
    const link = links.get(id)
    links.delete(id)
    health.delete(id)
    grants.delete(id)
    return closeLink(link)
  }

  async function start(device: Device, revision: number) {
    if (!config) return
    const { deviceId, keyRef, pending } = device
    health.set(deviceId, { status: 'connecting' })
    publish()
    let pairKey: Buffer | undefined
    if (keyRef && pending === undefined) {
      try {
        if (keyRef.service !== keychainServices.device) throw new Error()
        pairKey = Buffer.from(await chain.get(keyRef), 'base64')
        if (pairKey.length !== 32) throw new Error()
      } catch {
        if (revision === version && device.keyRef === keyRef) {
          health.set(deviceId, { status: 'error', reason: 'device' })
          publish()
        }
        return
      }
      if (revision !== version || device.keyRef !== keyRef) return
    }
    const { root, address } = config
    const { roomId } = registry
    const link = register({
      root, address, roomId, deviceId, listener, pairKey, revoke: pending,
      status(value) {
        if (revision !== version) return
        health.set(deviceId, value)
        publish()
      },
      ready(deploymentId, through) {
        if (!keyRef || revision !== version) return
        revokedThrough.set(deviceId, through)
        if (device.generation <= through) {
          // Restoring an old Mac registry must not re-enable a revoked key.
          delete device.keyRef
          device.generation = through + 1
          onRevoke?.(deviceId)
          void disconnect(deviceId)
          void retire(deviceId)
          for (const session of pairedSessions) if (session.phoneId === deviceId) session.close()
          save()
          ensureRegistration()
          return publish()
        }
        grants.set(deviceId, grant(root, address, deploymentId, roomId, deviceId, device.generation))
        for (const session of pairedSessions) if (session.phoneId === deviceId) deliver(session)
      },
      revoked(through) {
        device.generation = Math.max(device.generation, through + 1)
        delete device.pending
        save()
        void disconnect(deviceId)
        if (device.keyRef) void start(device, version)
        else ensureRegistration()
        publish()
      },
    })
    links.set(deviceId, link)
  }

  // Test the saved deployment even before the first phone pairs. Real devices
  // replace this registration; no permanent extra socket is needed.
  function ensureRegistration() {
    if (!health.size && config) void start({ deviceId: probeId, generation: 0 }, version)
  }

  async function reload() {
    const revision = ++version
    const old = config
    health.clear()
    state = { status: 'unconfigured' }
    let settings: Settings | undefined
    try {
      settings = read<{ relay?: Settings }>(join(directory, 'settings.json'))?.relay
      registry = read<Registry>(file) ?? { roomId: randomUUID(), devices: [] }
    } catch {
      state = { status: 'error', reason: 'storage' }
      return publish()
    }
    if (!settings?.address || !settings.passwordRef) {
      config = undefined
      for (const id of links.keys()) void disconnect(id)
      for (const id of previous.keys()) void retire(id)
      return publish()
    }
    let address: string
    try {
      address = endpoint(settings.address)
    } catch {
      state = { status: 'error', reason: 'address' }
      return publish()
    }
    state = { status: 'connecting' }
    publish()
    try {
      if (settings.passwordRef.service !== keychainServices.relay) throw new Error()
      const root = await chain.get(settings.passwordRef)
      if (revision !== version) return
      if (!/^[a-fA-F0-9]{64}$/.test(root)) {
        state = { status: 'error', reason: 'secret' }
        return publish()
      }
      config = { root, address }
    } catch {
      if (revision !== version) return
      state = { status: 'error', reason: 'keychain' }
      return publish()
    }
    // An address alias can point at the same relay. Registering in the old room
    // would evict its only connection before the phone could acknowledge.
    if (old && old.address !== address && grants.size) {
      registry.roomId = randomUUID()
      save()
    }
    for (const [id, link] of links) {
      // A phone may only be reachable through the old deployment.
      if (old?.address !== address && grants.has(id) && !previous.has(id)) {
        previous.set(id, link)
        links.delete(id)
        grants.delete(id)
      } else void disconnect(id)
    }
    for (const device of registry.devices) {
      if (device.keyRef || device.pending !== undefined) void start(device, revision)
    }
    ensureRegistration()
  }

  function revoke(deviceId: string) {
    const device = registry.devices.find(d => d.deviceId === deviceId)
    if (!device?.keyRef) return
    device.pending = device.generation
    delete device.keyRef
    onRevoke?.(deviceId)
    void disconnect(deviceId)
    void retire(deviceId)
    for (const session of pairedSessions) if (session.phoneId === deviceId) session.close()
    save()
    void start(device, version)
    publish()
  }

  // Pairing.activate is called only after both confirmations and the saved ACK.
  async function activate(deviceId: string, key: Buffer, signal: AbortSignal) {
    const current = version
    const device = registry.devices.find(d => d.deviceId === deviceId) ?? { deviceId, generation: 0 }
    if (device.keyRef) throw new Error('请先撤销原手机')
    const keyRef = { service: keychainServices.device, account: randomUUID() }
    await chain.set(keyRef, key.toString('base64'))
    signal.throwIfAborted()
    if (current !== version) throw new Error('配对已中断')
    await registerDevice(deviceId, keyRef, device.generation)
  }

  async function registerDevice(deviceId: string, keyRef: KeyRef, generation: number) {
    const device = registry.devices.find(d => d.deviceId === deviceId) ?? { deviceId, generation }
    if (!registry.devices.includes(device)) registry.devices.push(device)
    device.keyRef = keyRef
    save()
    void disconnect(probeId)
    if (device.pending === undefined) await start(device, version)
    publish()
  }

  // Both direct and relayed sessions have completed the device handshake.
  function paired(session: WireSession) {
    if (!registry.devices.some(d => d.deviceId === session.phoneId && d.keyRef)) return session.close()
    const id = session.phoneId!
    pairedSessions.add(session)
    relaySaved.set(session, ticket => {
      if (!previous.has(id) || grants.get(id)?.credential.ticket !== ticket) return
      void retire(id)
      publish()
    })
    void session.closed.then(() => {
      pairedSessions.delete(session)
      relaySaved.delete(session)
    })
    deliver(session)
  }

  function test(session: WireSession) {
    if (!config) return session.send(status())
    const check = register({
      ...config, roomId: randomUUID(), deviceId: randomUUID(), listener,
      ready() {}, revoked() {},
      status(value) {
        void closeLink(check)
        session.send(status(value))
      },
    })
    probes.add(check)
    void session.closed.then(() => {
      probes.delete(check)
      return closeLink(check)
    })
  }

  // Only called by the local Unix listener, never by a relayed phone.
  function manage(data: Json, session: WireSession) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false
    switch (data.type) {
      case 'relay.watch':
        watchers.add(session)
        void session.closed.then(() => watchers.delete(session))
        session.send(status())
        break
      case 'relay.test':
        test(session)
        break
      case 'relay.reload':
        void reload().then(() => { if (!stopped) session.send(status()) }).catch(() => session.close())
        break
      case 'relay.revoke':
        if (typeof data.deviceId !== 'string') return false
        revoke(data.deviceId)
        session.send(status())
        break
      default:
        return false
    }
    return true
  }

  return {
    reload, manage, activate, registerDevice, paired, revoke, status,
    get remoteSummary() { return config && { address: config.address, roomId: registry.roomId } },
    remoteSign(deviceId: string, deploymentId: string, nonce: string, generation: number) {
      const entry = registry?.devices.find(d => d.deviceId === deviceId)
      const credential = grants.get(deviceId)?.credential
      if (!config || !entry?.keyRef || entry.pending || entry.generation !== generation ||
          generation <= (revokedThrough.get(deviceId) ?? 0) || credential?.deploymentId !== deploymentId ||
          credential.roomId !== registry.roomId) return { error: 'not_authorized' }
      const roomId = registry.roomId
      return { roomId, proof: computerAuth(config.root, { deviceId, deploymentId, roomId }, nonce).proof }
    },
    get roomId() { return registry.roomId },
    async close() {
      stopped = true
      version++
      config = undefined
      for (const session of watchers) session.close()
      for (const session of pairedSessions) session.close()
      for(const probe of probes)closeLink(probe)
      for(const id of links.keys())disconnect(id)
      for(const id of previous.keys())retire(id)
      await Promise.all(closing)
    },
  }
}
