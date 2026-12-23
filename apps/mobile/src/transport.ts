import { socketFailure, type Cause } from './connection'
import { relayChannel } from './relay'
import { strFromU8 } from 'fflate'
import { DirectAddress, DirectInvite, relayOrder, type PhoneCredential } from '@clef/contracts'
import { b64, bytes, frame, handshake, InvalidComputerProof, randomId, reader } from './crypto'

export type Computer = {
  host: string
  name: string
  deviceId: string
  address: string
  alternate?: string
  key: string
  credential?: PhoneCredential
  relay?: string
  remoteSyncedAt?:number
  remotePort?:number
  remoteEnabled?:boolean
  remoteCandidates?:{kind:'lan'|'overlay',address:string}[]
}
export function computerName(computer: Computer, computers: Computer[]) {
  return computers.some(c => c.host !== computer.host && c.name === computer.name)
    ? computer.name + ' · ' + computer.host.slice(0, 6) : computer.name
}

export function phoneName(modelName?: string | null, deviceName?: string | null) {
  const model = modelName?.trim()
  const name = deviceName?.trim()
  if (!model) return name || undefined
  if (!name || /^(iPhone|iPad|iPod touch)$/i.test(name)) return model
  return name.includes(model) ? name : name + ' · ' + model
}

export type Transport = { kind: 'direct', address?: string } | {
  kind: 'relay'
  open(credential: PhoneCredential): WebSocket
}
export function invitation(link: string): Computer & { expiresAt: number, inviteId: string } {
  const prefix = 'clef://pair#'
  if (!link.startsWith(prefix)) throw Error('邀请无效')
  const invite = DirectInvite.parse(JSON.parse(strFromU8(bytes(decodeURIComponent(link.slice(prefix.length))))))
  if (invite.expiresAt <= Date.now()) throw Error('邀请已过期')
  const { host, name, invitationKey: key, expiresAt, inviteId } = invite
  const first = invite.candidates[0]
  const alternate = invite.candidates.find(c => c.kind !== first.kind)?.address
  return { host, name, deviceId: randomId(), address: first.address, alternate, key, expiresAt, inviteId }
}

export type Pairing = {
  expiresAt: number
  check(code: string, confirm: () => void): void
  save(computer: Computer): Promise<void>
}
export interface Events {
  ready(): void
  message(data: unknown): void
  closed(reason?: Cause): void
}

export function connect(computer: Computer, route: Transport, events: Events, pairing?: Pairing) {
  if (route.kind === 'relay' && (pairing || !computer.credential)) throw Error('首次配对需要直连')
  const socket = route.kind === 'direct' ? new WebSocket(DirectAddress.parse(route.address ?? computer.address))
    : route.open(computer.credential!)
  socket.binaryType = 'arraybuffer'
  const { host, deviceId, name, address } = computer
  const key = bytes(computer.key, 32)
  const relay = route.kind === 'relay' ? relayChannel(socket, computer.credential!, key) : undefined
  const init = handshake(relay ? computer.credential!.roomId : host, deviceId, key, !!pairing)
  let channel: ReturnType<typeof init.accept> | undefined
  let opened = false, ready = false, closed = false, checking = false, approved = false, saving = false, saved = false
  let pending: Uint8Array | undefined
  const deadline = pairing && Math.min(pairing.expiresAt, Date.now() + 120_000)
  const handshakeTimer = pairing ? setTimeout(close, 8000) : undefined
  const timer = deadline ? setTimeout(close, deadline - Date.now()) : undefined
  let errorTimer: ReturnType<typeof setTimeout> | undefined
  function close(reason?: Cause) {
    if (closed) return
    closed = true
    clearTimeout(errorTimer)
    clearTimeout(timer)
    clearTimeout(handshakeTimer)
    pending?.fill(0)
    channel?.destroy()
    socket.close()
    events.closed(reason)
  }
  function send(data: unknown, lane: 'control' | 'bulk' = 'control') {
    const packet = frame(channel ? channel.seal(data, ready && lane !== 'bulk' && JSON.stringify(data).length >= 4096) : data)
    for (let i = 0; i < packet.length; i += 1028) {
      const data = packet.slice(i, i + 1028)
      if (relay) relay.send(data, lane)
      else socket.send(data.buffer)
    }
  }
  async function persist() {
    if (!approved || !pending || saving || closed || !pairing) return
    saving = true
    try {
      try { await pairing.save({ host, name, deviceId, address, alternate: computer.alternate, key: b64(pending) }) }
      catch { return close('storage') }
      if (closed || Date.now() >= deadline!) return close()
      saved = true
      send(['saved', channel!.receipt(pending)])
      pending.fill(0)
    } catch { close() }
  }
  const consume = (value: unknown) => {
    if (closed) return
    if (!channel) {
      try { channel = init.accept(value) }
      catch (error) {
        return close(error instanceof InvalidComputerProof ? 'verification' : 'handshake')
      }
      return send(['hello', channel.reveal])
    }
    const message = channel.open(value)
    if (!Array.isArray(message)) return close()
    const [type, payload] = message
    if (ready) {
      if (type !== 'data' || message.length !== 2) return close()
      return events.message(payload)
    }
    if (deadline && Date.now() >= deadline) return close()
    if (type === 'hello' && message.length === 1 && (!pairing || saved)) {
      clearTimeout(timer)
      ready = true
      return events.ready()
    }
    if (!pairing) return close()
    if (type === 'check' && message.length === 1 && !checking) {
      clearTimeout(handshakeTimer)
      checking = true
      return pairing.check(channel.code, () => {
        if (closed || Date.now() >= deadline!) return close()
        approved = true
        void persist()
      })
    }
    if (type === 'key' && !checking) return
    if (type !== 'key' || message.length !== 2 || pending) return close()
    pending = bytes(payload, 32)
    void persist()
  }
  const ordered = relay ? relayOrder(consume) : consume
  const receive = reader(ordered)
  const bulk = reader(ordered)
  socket.onopen = () => {
    opened = true
    if (!closed && !relay) send(init.offer)
  }
  socket.onmessage = event => {
    try {
      if (!relay) return receive(new Uint8Array(event.data), ready)
      const data = relay.receive(event.data, () => send(init.offer))
      if (data) (data.bulk ? bulk : receive)(data.bytes, ready)
    } catch { close(ready ? 'interrupted' : 'handshake') }
  }
  socket.onerror = () => {
    if (!closed && !errorTimer) errorTimer = setTimeout(() => close(socketFailure('', opened, ready)), 100)
  }
  socket.onclose = event => close(socketFailure(event?.reason ?? '', opened, ready))
  return {
    close,
    send(data: unknown) {
      if (!ready || closed) return false
      const upload = data && typeof data === 'object' && 'type' in data && data.type === 'phone.upload'
      try { send(['data', data], upload ? 'bulk' : 'control'); return true } catch { close(); return false }
    },
  }
}
