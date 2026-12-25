import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { relayOrder } from '@clef/contracts'
import { encodeFrame, FrameReader, MAX_BYTES, listenWebSocket, type Json, type Listener } from '@clef/wire'

export function proof(root: string, ...fields: (string | number)[]) {
  return createHmac('sha256', Buffer.from(root, 'hex'))
    .update(JSON.stringify(['clef-relay/v1', ...fields])).digest('hex')
}

export function grant(root: string, address: string, deploymentId: string, roomId: string, deviceId: string, generation: number) {
  const scope = [deploymentId, roomId, deviceId, 'phone', generation]
  const expiresAt = Date.now() + 15 * 60_000
  return {
    type: 'relay.grant' as const, address,
    credential: {
      deploymentId, roomId, deviceId, role: 'phone' as const, generation, expiresAt,
      ticket: proof(root, 'ticket', ...scope, expiresAt), deviceKey: proof(root, 'device', ...scope),
    },
  }
}

// The first Wire message in each direction contains the public X25519 offer
// or answer. Hide even these from the relay. Subsequent Wire chunks are sealed.
export function protectHandshake(key: Buffer, sessionId: string, role: 'phone' | 'mac') {
  const secret = createHmac('sha256', key)
    .update(JSON.stringify(['clef-relay/v1', 'handshake', sessionId, role])).digest()
  return {
    seal(data: Buffer) {
      const nonce = randomBytes(12)
      const cipher = createCipheriv('chacha20-poly1305', secret, nonce)
      return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()])
    },
    open(data: Buffer) {
      const cipher = createDecipheriv('chacha20-poly1305', secret, data.subarray(0, 12))
      cipher.setAuthTag(data.subarray(-16))
      return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()])
    },
  }
}

// Keep the same Wire endpoint, handshake checks, keys and frame counters as LAN.
// The public Wire API accepts WebSockets. This per-peer loopback socket carries
// only Wire bytes and exists only while the authenticated phone is attached.
type Lane = 'control' | 'bulk'
export function openChannel(
  sessionId: string, macId: string, phoneId: string, key: Buffer, listener: Listener,
  write: (ciphertext: string, lane: Lane) => void, failed: () => void,
) {
  const host = Object.values(networkInterfaces()).flat()
    .find(item => item?.internal && item.family === 'IPv4')!.address
  let stopped = false
  let incomingHello = true
  let outgoingHello = true
  let local: WebSocket | undefined
  const pending: Buffer<ArrayBuffer>[] = []
  // Wire sends the encrypted hello first, then one packet per session.send.
  const lanes: Lane[] = ['control']
  let remaining = 0
  const readers = { control: new FrameReader(), bulk: new FrameReader() }
  const ordered = relayOrder<Json>(packet => {
    const data = encodeFrame(packet) as Buffer<ArrayBuffer>
    for (let i = 0; i < data.length; i += 1028) {
      const chunk = data.subarray(i, i + 1028)
      if (local?.readyState === WebSocket.OPEN) local.send(chunk)
      else pending.push(chunk)
    }
  })
  const server = listenWebSocket({
    host, port: 0, macId, keyFor: id => !stopped && id === phoneId ? key : undefined,
    onSession(session) {
      if (stopped) return session.close()
      readers.control.limit = readers.bulk.limit = MAX_BYTES
      const send = session.send
      session.send = (message, gzip) => {
        const type = message && typeof message === 'object' && 'type' in message && message.type
        lanes.push(type === 'phone.chunk' || type === 'phone.blocks' || type === 'phone.item' ? 'bulk' : 'control')
        send(message, gzip)
      }
      listener.onSession(session)
    },
    onMessage: (data, session) => { if (!stopped) listener.onMessage(data, session) },
  })
  const fail = () => { if (!stopped) failed() }
  void server.then(({ port }) => {
    if (stopped) return
    const socket = local = new WebSocket('ws://' + host + ':' + port)
    socket.binaryType = 'arraybuffer'
    socket.onopen = () => {
      if (!stopped) for (const data of pending.splice(0)) socket.send(data)
    }
    socket.onmessage = ({ data }) => {
      if (stopped) return
      const bytes = Buffer.from(data)
      if (outgoingHello) {
        outgoingHello = false
        return write(protectHandshake(key, sessionId, 'mac').seal(bytes).toString('base64url'), 'control')
      }
      if (!remaining) remaining = bytes.readUInt32BE() + 4
      write(bytes.toString('base64url'), lanes[0])
      remaining -= bytes.length
      if (!remaining) lanes.shift()
    }
    socket.onclose = fail
    socket.onerror = fail
  }).catch(fail)
  return {
    receive(ciphertext: string, lane: Lane) {
      const bytes = Buffer.from(ciphertext, 'base64url')
      if (!incomingHello) {
        for (const packet of readers[lane].read(bytes)) ordered(packet)
        return
      }
      const data = protectHandshake(key, sessionId, 'phone').open(bytes)
      incomingHello = false
      if (local?.readyState === WebSocket.OPEN) local.send(data)
      else pending.push(data)
    },
    async close() {
      stopped = true
      local?.close()
      await server.then(link => link.close(), () => {})
    },
  }
}
