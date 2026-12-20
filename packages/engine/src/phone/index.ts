import { preferences } from './preferences.ts'
import { hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { scheme } from '@clef/product'
import { join } from 'node:path'
import { type ShellMessage, ShellRequest, WireFrame } from '@clef/contracts'
import { keychainServices, macKeychain } from '@clef/keychain'
import { listenWebSocket, Pairing, systemClock, versions, type Check, type Clock, type Json, type WireSession } from '@clef/wire'
import { PhoneAdmin, PhoneFrame, nearby, type LocalCatalog, type PairedDevice, type PhoneNotice } from '@clef/contracts'
import { issuePhoneCredential } from '@clef/relay/auth'
import type { openLedger } from '../ledger.ts'
import type { relayClient } from '../relay-client/index.ts'
import { webPairing } from './web.ts'
import { mobilePeer } from './peer.ts'

type State = { host: string, address: string, port: number, devices: PairedDevice[], catalog?: LocalCatalog,
  remoteVerifiedAt?: Record<string, number>; browsers?: Record<string, string> }
type Notify = (notice: PhoneNotice) => void
type Ledger = Awaited<ReturnType<typeof openLedger>>
type Keys = ReturnType<typeof macKeychain>
type Invite = { pair: Pairing, notify: Notify, check?: Check, connectionId?: string }
type Enrollment = {
  device: PairedDevice, key: Buffer, link?: WireSession, welcomed: boolean,
  stopTimer: () => void, list: () => void,
}

export async function phoneServer(directory: string, ledger: Ledger, paused: () => boolean,
  clock?: Clock, keys: Keys = macKeychain()) {
  const file = join(directory, 'phones.json')
  const state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
    : { host: randomUUID(), address: '', port: 0, devices: [] }
  const ref = (account: string) => ({ service: keychainServices.device, account: state.host + '/' + account })
  const issuer = { service: keychainServices.relay, account: state.host }
  let relay: ReturnType<typeof relayClient> | undefined
  let root: string | undefined
  const secrets = new Map<string, Buffer>()
  const clients = new Map<WireSession, ReturnType<typeof mobilePeer>>()
  let revision = 0
  const watchers = new Set<(message: ShellMessage) => void>()
  const browserDevices = () => Object.keys(state.browsers ?? {})
  let endpoint: Extract<PhoneAdmin['action'], {kind:'remoteEndpoint'}> | undefined
  function eligible(id: string) {
    const d = device(id)
    return d?.status === 'active' && d.access === 'control' && !state.browsers?.[id] && secrets.get(id)?.length === 32
  }
  function remoteFrame(id: string) {
    const enabled = !!endpoint?.enabled && endpoint.allowedDevices.includes(id) && eligible(id)
    return { type: 'phone.remote' as const, enabled, port: enabled ? endpoint!.port : 0,
      candidates: enabled ? endpoint!.candidates : [], relayPath: '/clef-remote' as const }
  }
  function changed(reason: 'activated'|'readOnly'|'revoked', deviceId: string) {
    revision++
    for (const send of watchers) send({ type: 'desktop.phoneDevicesChanged', revision, deviceId, reason })
  }
  function snapshot(send: (message: ShellMessage) => void) {
    send({ type: 'desktop.phoneDevicesSnapshot', revision, devices: state.devices, browserDevices: browserDevices() })
  }
  let web: Awaited<ReturnType<typeof webPairing>>
  async function prepareWeb() {
    if (web && web.address !== state.address) { web.close(); web = undefined }
    web ??= await webPairing(directory, state.address, { ledger, paused, device, revoke,
      catalog: () => state.catalog, digest: id => state.browsers?.[id] }).catch(() => undefined)
  }
  let invitation: Invite | undefined
  let enrolling: Enrollment | undefined
  let listenError: Extract<PhoneNotice, { type: 'phone.devices' }>['listenError']
  let socket: Awaited<ReturnType<typeof listenWebSocket>> | undefined
  function persist() {
    writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 })
    renameSync(file + '.new', file)
  }
  function removeProject(path:string) {
    if (!state.catalog) return
    state.catalog.projects = state.catalog.projects.filter(p=>p.path!==path)
    persist()
    for (const peer of clients.values()) peer.updateCatalog(state.catalog)
  }
  ledger.projectRemoved.add(removeProject)
  function cancel() {
    const current = invitation
    invitation = undefined
    const draft = enrolling
    enrolling = undefined
    draft?.stopTimer()
    draft?.key.fill(0)
    draft?.link?.close()
    web?.cancel()
    current?.pair.cancel()
    current?.notify({ type: 'phone.cancelled' })
  }
  function device(id: string) { return state.devices.find(d => d.deviceId === id) }
  // No reconnectable key, device entry or relay grant until the phone has
  // decoded its initial snapshot. Older clients then sync their list settings.
  async function confirmEnrollment(draft: Enrollment, link: WireSession) {
    const { device: d, key } = draft
    const id = d.deviceId
    const check = () => {
      if (enrolling !== draft || paused()) throw Error('配对已中断')
    }
    try {
      await keys.set(ref(id), key.toString('base64'))
      check()
      await relay?.registerDevice(id, ref(id), d.generation)
      check()
      state.devices.push(d)
      persist()
    } catch (error) {
      state.devices = state.devices.filter(entry => entry !== d)
      relay?.revoke(id)
      await keys.delete?.(ref(id)).catch(() => {})
      throw error
    }
    draft.stopTimer()
    enrolling = undefined
    invitation = undefined
    secrets.set(id, key)
    changed('activated', id)
    draft.list()
    relay?.paired(link)
  }
  function disconnect(id: string) {
    for (const link of clients.keys()) if (link.phoneId === id) link.close()
  }
  function revoke(id: string, requester?: WireSession) {
    const d = device(id)
    if (d?.status !== 'active') return
    d.status = 'revoked'
    d.generation++
    const browser = state.browsers?.[id]
    if (state.browsers) delete state.browsers[id]
    persist()
    changed('revoked', id)
    secrets.get(id)?.fill(0)
    secrets.delete(id)
    requester?.send({ type: 'phone.revoked', deviceId: id })
    disconnect(id)
    relay?.revoke(id)
    if (!browser) return keys.delete?.(ref(id)).catch(() => {})
  }
  const listener = {
    onSession(link: WireSession, remote = false) {
      const draft = !remote && enrolling && enrolling.device.deviceId === link.phoneId ? enrolling : undefined
      const d = draft?.device ?? device(link.phoneId!)
      if (paused() || d?.status !== 'active' || !root) return link.close()
      if (draft) {
        if (draft.link) return link.close()
        draft.link = link
        void link.closed.then(() => { if (enrolling === draft) cancel() })
      }
      const peer = mobilePeer(directory, ledger, link, d, () => {
        // Local deployment. Only the scoped credential crosses the encrypted link.
        return issuePhoneCredential(root!, { deploymentId: state.host, roomId: state.host,
          deviceId: d.deviceId }, d.generation, Date.now())
      }, () => revoke(d.deviceId, link), state.catalog, name => {
        const now = (clock ?? systemClock).now()
        const renamed = name !== undefined && name !== d.name
        if (renamed) d.name = name
        // Only a compatible, authenticated hello counts. Coalesce rapid retries.
        const seen = !d.lastSeenAt || now < d.lastSeenAt || now - d.lastSeenAt >= 60_000
        if (seen || renamed) d.lastSeenAt = now
        if (draft) { draft.welcomed = true; return }
        if (remote) (state.remoteVerifiedAt ??= {})[d.deviceId] = now
        if (renamed || seen || remote) persist()
        if (renamed || seen) {
          revision++
          watchers.forEach(snapshot)
        }
        relay?.paired(link)
      }, (routeId,profiles,previous)=>{
        if(!state.catalog)return
        const items = state.catalog.profiles
        const at = previous ? items.findIndex(p=>p.routeId===routeId && p.profile===previous) : -1
        if (at<0) items.push(...profiles)
        else items.splice(at,1,...profiles)
        if (!items.some(p=>p.routeId===routeId)) items.push({routeId})
        persist()
        for (const peer of clients.values()) peer.updateCatalog(state.catalog)
      }, () => remoteFrame(d.deviceId))
      clients.set(link, peer)
      void link.closed.then(() => clients.delete(link))
    },
    onMessage(message: Json, link: WireSession) {
      void ledger.serial(async () => {
        if (paused()) return link.close()
        const draft = enrolling
        if (draft?.link === link && draft.welcomed) {
          const frame = PhoneFrame.parse(message)
          if (frame.type !== 'phone.probe' && frame.type !== 'phone.organize') return link.close()
          await confirmEnrollment(draft, link)
        }
        await clients.get(link)?.(message)
      }).catch(() => link.close())
    },
  }
  async function listen(address: string, port: number) {
    listenError = undefined
    if (socket && state.address === address) return
    if (!nearby(address)) {
      listenError = { address, port, code: 'invalid-address' }
      return
    }
    let next
    try {
      next = await listenWebSocket({
        host: address, port, macId: state.host,
        keyFor: id => secrets.get(id),
        get pairing() { return invitation?.pair },
        ...listener,
      })
    } catch (error) {
      listenError = { address, port, code: (error as NodeJS.ErrnoException).code! }
      return
    }
    await socket?.close()
    socket = next
    if (state.address !== address || state.port !== socket.port) {
      state.address = address
      state.port = socket.port
      persist()
    }
  }

  const active = state.devices.filter(d => d.status === 'active')
  if (active.length) {
    root = await keys.get(issuer).catch(() => undefined)
    for (const { deviceId } of active) {
      if (state.browsers?.[deviceId]) continue
      const key = await keys.get(ref(deviceId)).catch(() => undefined)
      if (key) secrets.set(deviceId, Buffer.from(key, 'base64'))
    }
    await listen(state.address, state.port)
    if (!paused()) await prepareWeb()
  }

  async function manage({ action }: PhoneAdmin, notify: Notify) {
    const list = () => notify({ type: 'phone.devices', browserDevices: browserDevices(), devices: state.devices,
      address: state.address, port: state.port, listenError, remoteVerifiedAt: state.remoteVerifiedAt ?? {},
      missingKeys: state.devices.filter(d => d.status === 'active' && !state.browsers?.[d.deviceId] && (!root || !secrets.has(d.deviceId))).map(d => d.deviceId),
    })
    switch (action.kind) {
      case 'list': return list()
      case 'remoteEndpoint':
        endpoint = action
        for (const peer of clients.values()) peer.updateRemote()
        return list()
      case 'remoteSecrets':
        return notify({ type: 'phone.remoteSecrets', host: state.host, relay: relay?.remoteSummary,
          devices: [...new Set(action.deviceIds)].filter(eligible).map(deviceId => {
            const key = Buffer.from(hkdfSync('sha256', secrets.get(deviceId)!, state.host, 'com.clef.remote.v1/device-key/' + deviceId, 32))
            try { return { deviceId, authKeyBase64: key.toString('base64'), generation: device(deviceId)!.generation } }
            finally { key.fill(0) }
          }) })
      case 'remoteRelaySign':
        return notify({ type: 'phone.remoteRelaySigned', ... (eligible(action.deviceId) && endpoint?.enabled &&
          endpoint.allowedDevices.includes(action.deviceId) && relay
          ? relay.remoteSign(action.deviceId, action.deploymentId, action.nonce, device(action.deviceId)!.generation)
          : { error: 'not_authorized' }) })
      case 'preferences': return notify({ type: 'phone.preferences', value: preferences(ledger, directory).apply(action.patch, action.seed) })
      case 'listen':
        cancel()
        await listen(action.address, listenError?.code === 'EADDRINUSE' ? 0 : state.port)
        if (!listenError) await prepareWeb()
        return list()
      case 'catalog': {
        const catalog = { projects: action.projects, profiles: action.profiles }
        if (JSON.stringify(catalog) !== JSON.stringify(state.catalog)) {
          state.catalog = catalog
          persist()
          for (const peer of clients.values()) peer.updateCatalog(catalog)
        }
        return list()
      }
      case 'revoke': await revoke(action.deviceId); return list()
      case 'readOnly': {
        const d = device(action.deviceId)
        if (d?.status === 'active') {
          d.access = 'readOnly'
          persist()
          changed('readOnly', d.deviceId)
          for (const [session,peer] of clients) if (session.phoneId === d.deviceId) peer.updateRemote()
          disconnect(d.deviceId)
        }
        return list()
      }
      case 'allow':
      case 'cancel': {
        const current = invitation
        if (!current?.check || action.connectionId !== current.connectionId) return
        if (action.kind === 'cancel' || action.code !== current.check.code) return cancel()
        return current.check.confirm()
      }
      case 'invite': {
        cancel()
        await listen(action.address, state.port)
        if (listenError) return list()
        await prepareWeb()
        const pair = new Pairing({
          role: 'mac', copied: action.copied,
          onCheck(check) {
            if (device(check.phoneId) || !check.phoneId) return cancel()
            const connectionId = randomUUID()
            invitation = { pair, notify, check, connectionId }
            notify({ type: 'phone.check', connectionId, deviceId: check.phoneId, code: check.code })
          },
          async activate(deviceId, key, signal) {
            if (!root) {
              const secret = randomBytes(32).toString('hex')
              await keys.set(issuer, secret)
              root = secret
            }
            signal.throwIfAborted()
            if (invitation?.pair !== pair || enrolling || device(deviceId)) throw Error('配对已中断')
            const draft: Enrollment = {
              device: { deviceId, name: deviceId, host: state.host, status: 'active', access: 'control', generation: 1 },
              key, list, welcomed: false,
              stopTimer: (clock ?? systemClock).schedule(30_000, () => { if (enrolling === draft) cancel() }),
            }
            enrolling = draft
          },
        }, clock)
        invitation = { pair, notify }
        const invite = {
          inviteId: randomUUID(), host: state.host, name: action.name, expiresAt: pair.expiresAt,
          candidates: [{ kind: nearby(state.address), address: 'ws://' + state.address + ':' + state.port }],
          invitationKey: pair.invitationKey.toString('base64'),
        }
        const app = scheme + '://pair#' + encodeURIComponent(Buffer.from(JSON.stringify(invite)).toString('base64'))
        const link = web?.invite({ app, expires: pair.expiresAt, cancel, begin(check) {
          if (invitation?.pair !== pair) throw Error('stale')
          const connectionId = randomUUID()
          pair.cancel()
          invitation = { pair, notify, check, connectionId }
          notify({ type: 'phone.check', connectionId, deviceId: check.phoneId, code: check.code })
        }, save(deviceId, hash) {
          if (invitation?.check?.phoneId !== deviceId) throw Error('stale')
          const entry = { deviceId, name: 'Clef 网页版', host: state.host, status: 'active', access: 'control', generation: 1 } as const
          ;(state.browsers ??= {})[deviceId] = hash
          state.devices.push(entry)
          try { persist() } catch (error) { state.devices.pop(); delete state.browsers[deviceId]; throw error }
          changed('activated', deviceId)
          invitation = undefined
          list()
        } }) ?? app
        notify({ type: 'phone.invite', link })
      }
    }
  }
  return {
    manage, listener, device, revoke, watchers,
    subscribe(send: (message: ShellMessage) => void) {
      watchers.add(send)
      snapshot(send)
    },
    async activate() { if (active.length) await prepareWeb() },
    useRelay(client: ReturnType<typeof relayClient>) { relay = client },
    detach(notify: Notify) { if (invitation?.notify === notify) cancel() },
    async close() {
      ledger.projectRemoved.delete(removeProject)
      cancel()
      web?.close()
      await socket?.close()
      for (const key of secrets.values()) key.fill(0)
      secrets.clear()
    },
  }
}

// Keep local management off the phone WebSocket and the ordinary Wire command path.
export function desktopPeer(phones: Awaited<ReturnType<typeof phoneServer>>, link: WireSession,
  handle: (frame: WireFrame | ShellRequest) => Promise<void>, manage: ReturnType<typeof relayClient>['manage']) {
  let desktop = false, closed = false
  const notify: Notify = notice => { if (!closed) link.send(notice) }
  void link.closed.then(() => { closed = true; phones.detach(notify) })
  return async (raw: Json) => {
    if (desktop && manage(raw, link)) return
    if (desktop && raw && typeof raw === 'object' && 'type' in raw && raw.type === 'phone.manage') {
      return phones.manage(PhoneAdmin.parse(raw), notify)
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
