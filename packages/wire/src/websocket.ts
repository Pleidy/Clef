import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import WebSocket, { WebSocketServer } from 'ws'
import { Connection, supports } from './connection.ts'
import {
  agree, bytes, Cipher, derive, ephemeral, hash, PROTOCOL, VERSION, verifyProof,
  type Answer, type Offer,
} from './crypto.ts'
import { HANDSHAKE_BYTES } from './frames.ts'
import type { Pairing } from './pairing.ts'
import type { Endpoint, Listener, WireSession } from './ports.ts'

export interface MacOptions extends Listener {
  host: string
  port: number
  macId: string
  keyFor(phoneId: string): Uint8Array | undefined
  pairing?: Pairing
}

export type PhoneOptions = Endpoint & { macId: string, phoneId: string }
  & ({ key: Uint8Array, pairing?: never } | { pairing: Pairing, key?: never })

// ws buffers a whole WebSocket message before delivery. Use bounded binary
// chunks so that a claimed Wire length cannot bypass the pre-hello ceiling.
const CHUNK = HANDSHAKE_BYTES + 4
const transportOptions = { maxPayload: CHUNK, perMessageDeflate: false }

function attach(socket: WebSocket, options: Endpoint, ready: (s: WireSession) => void,
  reject?: (error: Error) => void) {
  const link = new Connection({
    write(frame) {
      for (let offset = 0; offset < frame.length; offset += CHUNK) {
        socket.send(frame.subarray(offset, offset + CHUNK))
      }
    },
    close: () => socket.terminate(),
  }, options, ready, reject)
  socket.on('message', (data, binary) => {
    if (!binary || !Buffer.isBuffer(data)) return link.close()
    link.receive(data)
  })
  socket.on('error', () => link.close())
  socket.once('close', () => link.close())
  return link
}

function acceptPhone(link: Connection, options: MacOptions) {
  link.accept('network')
  link.handshake = value => {
    if (!Array.isArray(value) || value[0] !== 'connect' || value.length !== 8
      || value[4] !== options.macId || typeof value[5] !== 'string'
      || typeof value[6] !== 'string' || (value[7] !== null && typeof value[7] !== 'string')) {
      throw new Error('Expected phone handshake')
    }
    if (value[1] !== PROTOCOL || !supports(value[2], value[3])) return link.incompatible()
    const offer = value as Offer
    const [, , , , , phoneId, remote, commitment] = offer
    link.phoneId = phoneId
    if (commitment !== null) bytes(commitment, 32)
    const pair = commitment !== null ? options.pairing : undefined
    const salt = commitment !== null ? pair?.invitationKey : options.keyFor(phoneId)
    if (!salt) throw new Error('Unknown pairing')
    const key = ephemeral()
    const answer: Answer = ['accept', PROTOCOL, VERSION, key.publicKey]
    const shared = agree(key.privateKey, remote)
    link.pairing = pair?.begin('mac', phoneId, link)
    const keys = derive(shared, salt, offer, answer)
    const fingerprint = hash(Buffer.from(salt))
    shared.fill(0)
    link.send([...answer, keys.proof.toString('base64')])
    link.cipher = new Cipher('mac', keys)
    link.handshake = hello => {
      if (!Array.isArray(hello) || hello[0] !== 'hello' || hello.length !== 2) {
        throw new Error('Expected encrypted hello')
      }
      if (link.pairing && commitment !== null && typeof hello[1] === 'string') {
        link.handshake = message => link.pairing!.receive(message)
        link.pairing.verify(keys.transcript, commitment, hello[1])
        link.release()
        return
      }
      const current = options.keyFor(phoneId)
      if (commitment !== null || hello[1] !== null || !current
        || !timingSafeEqual(fingerprint, hash(Buffer.from(current)))) {
        throw new Error('Invalid or revoked pairing')
      }
      link.send(['hello'])
      link.ready()
    }
  }
}

export async function listenWebSocket(options: MacOptions) {
  const server = new WebSocketServer({
    ...transportOptions, host: options.host, port: options.port,
  })
  server.on('connection', socket => acceptPhone(attach(socket, options, options.onSession), options))
  await once(server, 'listening')
  const { port } = server.address() as { port: number }
  return {
    port,
    async close() {
      const stopped = once(server, 'close')
      server.close()
      for (const socket of server.clients) socket.terminate()
      await stopped
    },
  }
}

export function connectWebSocket(url: string, options: PhoneOptions): Promise<WireSession> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, transportOptions)
    const link = attach(socket, options, resolve, reject)
    link.phoneId = options.phoneId
    try {
      link.pairing = options.pairing?.begin('phone', options.phoneId, link)
    } catch (error) {
      link.close(error)
      return
    }
    socket.once('open', () => {
      try {
        const key = ephemeral()
        const offer: Offer = ['connect', PROTOCOL, VERSION, VERSION, options.macId,
          options.phoneId, key.publicKey, link.pairing?.commitment ?? null]
        link.send(offer)
        link.handshake = value => {
          if (!Array.isArray(value) || value.length !== 5 || value[0] !== 'accept'
            || value[1] !== PROTOCOL || value[2] !== VERSION || typeof value[3] !== 'string') {
            throw new Error('Invalid Mac handshake')
          }
          const answer: Answer = ['accept', PROTOCOL, VERSION, value[3]]
          const shared = agree(key.privateKey, answer[3])
          const keys = derive(shared, options.key ?? options.pairing.invitationKey, offer, answer)
          shared.fill(0)
          link.cipher = new Cipher('phone', keys)
          verifyProof(keys.proof, value[4])
          link.send(['hello', link.pairing?.reveal(keys.transcript) ?? null])
          link.handshake = message => {
            if (link.pairing) return link.pairing.receive(message)
            if (!Array.isArray(message) || message.length !== 1 || message[0] !== 'hello') {
              throw new Error('Expected encrypted hello')
            }
            link.ready()
          }
        }
      } catch (error) {
        link.close(error)
      }
    })
  })
}
