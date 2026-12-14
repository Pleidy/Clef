import { PROTOCOL, VERSION, type Cipher } from './crypto.ts'
import { encodeFrame, FrameReader, MAX_BYTES } from './frames.ts'
import type { Pairing } from './pairing.ts'
import { systemClock, type Endpoint, type Json, type WireSession } from './ports.ts'

let networkHandshakes = 0

export interface Transport {
  write(bytes: Buffer): void
  close(): void
}

export function supports(min: Json | undefined, max: Json | undefined) {
  return typeof min === 'number' && typeof max === 'number'
    && Number.isInteger(min) && Number.isInteger(max) && min <= VERSION && max >= VERSION
}

export class Connection {
  private reader = new FrameReader()
  private state: 'handshake' | 'ready' | 'closed' = 'handshake'
  private resolveClose!: () => void
  private session: WireSession
  private reserved = false
  private cancelDeadline?: () => void
  handshake?: (value: Json) => void
  cipher?: Cipher
  pairing?: ReturnType<Pairing['begin']>
  phoneId?: string

  private transport: Transport
  private options: Endpoint
  private onSession: (session: WireSession) => void
  private reject?: (error: Error) => void

  constructor(
    transport: Transport,
    options: Endpoint,
    onSession: (session: WireSession) => void,
    reject?: (error: Error) => void,
  ) {
    this.transport = transport
    this.options = options
    this.onSession = onSession
    this.reject = reject
    this.session = {
      closed: new Promise(resolve => { this.resolveClose = resolve }),
      send: (value, gzip) => {
        if (this.state !== 'ready') throw new Error('Session closed')
        this.send(['data', value], gzip)
      },
      close: () => this.close(),
    }
  }

  accept(kind: 'local' | 'network', clock = systemClock) {
    if (kind === 'network') {
      if (networkHandshakes >= 16) return this.close()
      this.reserved = true
      networkHandshakes++
    }
    this.cancelDeadline = clock.schedule(6000, this.close)
  }

  release() {
    this.cancelDeadline?.()
    this.cancelDeadline = undefined
    if (this.reserved) networkHandshakes--
    this.reserved = false
  }

  ready = () => {
    if (this.state !== 'handshake') return
    this.state = 'ready'
    this.release()
    this.reader.limit = this.options.maxFrameBytes ?? MAX_BYTES
    this.reader.allowGzip = !this.cipher
    this.handshake = undefined
    this.pairing = undefined
    if (this.phoneId !== undefined) this.session = { ...this.session, phoneId: this.phoneId }
    this.onSession(this.session)
  }

  send = (value: Json, gzip = false) => {
    if (this.state === 'closed') return
    try {
      const limit = this.reader.limit
      const payload = this.cipher ? this.cipher.seal(value, limit, gzip) : value
      this.transport.write(encodeFrame(payload, limit, !this.cipher && gzip))
    } catch (error) {
      this.close(error)
      throw error
    }
  }

  receive = (chunk: Buffer) => {
    try {
      for (const frame of this.reader.read(chunk)) {
        if (this.state === 'closed') return
        const value = this.cipher ? this.cipher.open(frame, this.reader.limit) : frame
        if (this.state === 'handshake') {
          if (Array.isArray(value) && value[0] === 'incompatible') {
            throw new Error('Incompatible Clef Wire version')
          }
          this.handshake!(value)
        } else {
          if (!Array.isArray(value) || value[0] !== 'data' || value.length !== 2) {
            throw new Error('Expected session data')
          }
          this.options.onMessage(value[1]!, this.session)
        }
      }
    } catch (error) {
      this.close(error)
    }
  }

  incompatible() {
    this.send(['incompatible', PROTOCOL, VERSION, VERSION])
    this.close(new Error('Incompatible Clef Wire version'))
  }

  close = (cause?: unknown) => {
    if (this.state === 'closed') return
    const pending = this.state === 'handshake'
    this.state = 'closed'
    this.release()
    this.handshake = undefined
    this.pairing?.disconnect()
    this.pairing = undefined
    this.cipher?.destroy()
    this.transport.close()
    this.resolveClose()
    if (pending) this.reject?.(cause instanceof Error ? cause : new Error('Handshake closed'))
  }
}
