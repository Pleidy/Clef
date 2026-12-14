import { randomBytes, timingSafeEqual } from 'node:crypto'
import { bytes, checkCode, hash, receipt, type Role } from './crypto.ts'
import { systemClock, type Clock, type Json } from './ports.ts'

export interface Check {
  code: string
  phoneId: string
  confirm(): void
  cancel(): void
}

type Callbacks = { onCheck(check: Check): void } & (
  | { role: 'mac', activate(phoneId: string, key: Buffer, signal: AbortSignal): Promise<void> }
  | { role: 'phone', save(key: Buffer, signal: AbortSignal): Promise<void> }
)

type PairingOptions = Callbacks & ({ role: 'mac', copied?: boolean } | { role: 'phone', invitationKey: Uint8Array })

interface PairLink {
  send(message: Json): void
  ready(): void
  close(): void
}

const LIFETIME = 120_000

// One instance per invitation. Keep it across retries, never across invitations.
export class Pairing {
  #key: Buffer
  #expires: number
  #cancelTimer: () => void
  #current?: PairAttempt
  #answers = 0
  #misses = 0
  #ended = false

  private options: Callbacks

  private clock: Clock

  constructor(options: PairingOptions, clock: Clock = systemClock) {
    this.clock = clock
    this.options = options.role === 'mac' ? options
      : { role: 'phone', onCheck: options.onCheck, save: options.save }
    this.#key = options.role === 'mac' ? randomBytes(32) : Buffer.from(options.invitationKey)
    if (this.#key.length !== 32) throw new Error('Invalid invitation')
    const lifetime = options.role === 'mac' && options.copied ? 600_000 : LIFETIME
    this.#expires = clock.now() + lifetime
    this.#cancelTimer = clock.schedule(lifetime, () => this.cancel())
  }

  get expiresAt() {
    return this.#expires
  }

  get invitationKey(): Buffer {
    this.assertLive()
    return Buffer.from(this.#key)
  }

  private assertLive() {
    if (this.clock.now() >= this.#expires) this.cancel()
    if (this.#ended) throw new Error('Invitation unavailable')
  }

  cancel() {
    if (this.#ended) return
    this.#ended = true
    this.#cancelTimer()
    this.#key.fill(0)
    this.#current?.abort()
  }

  begin(role: Role, phoneId: string, link: PairLink) {
    this.assertLive()
    if (this.#current || role !== this.options.role) throw new Error('Pairing unavailable')
    if (role === 'mac') this.#answers++
    const attempt: PairAttempt = new PairAttempt(this.options, phoneId, link,
      () => {
        if (this.clock.now() >= this.#expires) this.cancel()
        return this.#current === attempt
      },
      (complete, checked) => {
        this.#current = undefined
        if (role === 'phone') this.#misses = checked ? 0 : this.#misses + 1
        if (complete || this.#answers >= 8 || this.#misses >= 3) this.cancel()
      },
      () => this.cancel(),
    )
    if (this.#expires > this.clock.now() + LIFETIME) {
      this.#cancelTimer()
      this.#expires = this.clock.now() + LIFETIME
      this.#cancelTimer = this.clock.schedule(LIFETIME, () => this.cancel())
    }
    this.#current = attempt
    return attempt
  }
}

class PairAttempt {
  #random?: Buffer
  #pending?: Buffer
  #transcript?: string
  #checked = false
  #approved = false
  #saving = false
  #saved = false
  #controller = new AbortController()

  private options: Callbacks
  private phoneId: string
  private link: PairLink
  private active: () => boolean
  private finish: (complete: boolean, checked: boolean) => void
  private cancel: () => void

  constructor(
    options: Callbacks,
    phoneId: string,
    link: PairLink,
    active: () => boolean,
    finish: (complete: boolean, checked: boolean) => void,
    cancel: () => void,
  ) {
    this.options = options
    this.phoneId = phoneId
    this.link = link
    this.active = active
    this.finish = finish
    this.cancel = cancel
    if (options.role === 'phone') this.#random = randomBytes(32)
  }

  get commitment() {
    return this.#random ? hash(this.#random).toString('base64') : null
  }

  // The phone reveals only after authenticating the Mac's response.
  reveal(transcript: string) {
    this.#transcript = transcript
    return this.#random!.toString('base64')
  }

  verify(transcript: string, commitment: string, reveal: string) {
    if (!this.active() || !timingSafeEqual(bytes(commitment, 32), hash(bytes(reveal, 32)))) {
      throw new Error('Invalid commitment')
    }
    this.#transcript = transcript
    this.link.send(['check'])
    this.showCheck(reveal)
  }

  private showCheck(reveal: string) {
    this.#checked = true
    this.options.onCheck({
      code: checkCode(this.#transcript!, reveal),
      phoneId: this.phoneId,
      confirm: () => {
        if (!this.active() || this.#approved) return
        this.#approved = true
        if (this.options.role === 'mac') {
          this.#pending = randomBytes(32)
          this.link.send(['key', this.#pending.toString('base64')])
        } else if (this.#pending) {
          void this.persist()
        }
      },
      cancel: () => { if (this.active()) this.cancel() },
    })
  }

  receive(value: Json) {
    if (!this.active() || !Array.isArray(value) || !this.#transcript) {
      throw new Error('Unexpected pairing message')
    }
    if (this.options.role === 'phone') {
      if (value[0] === 'check' && value.length === 1 && !this.#checked) {
        this.showCheck(this.#random!.toString('base64'))
        return
      }
      if (value[0] === 'key' && !this.#checked) return
      if (value[0] === 'key' && value.length === 2 && !this.#pending) {
        this.#pending = bytes(value[1], 32)
        if (this.#approved) void this.persist()
        return
      }
      if (value[0] === 'hello' && value.length === 1 && this.#saved) {
        this.complete()
        return
      }
    } else if (value[0] === 'saved' && value.length === 2 && this.#pending && !this.#saving
      && timingSafeEqual(bytes(value[1], 32), receipt(this.#pending, this.#transcript))) {
      void this.persist()
      return
    }
    throw new Error('Unexpected pairing message')
  }

  private async persist() {
    this.#saving = true
    const key = Buffer.from(this.#pending!)
    try {
      if (this.options.role === 'phone') {
        await this.options.save(key, this.#controller.signal)
        if (!this.active()) return
        this.#saved = true
        this.link.send(['saved', receipt(key, this.#transcript!).toString('base64')])
      } else {
        await this.options.activate(this.phoneId, key, this.#controller.signal)
        if (!this.active()) return
        this.link.send(['hello'])
        this.complete()
      }
    } catch {
      if (this.active()) this.cancel()
    }
  }

  private clear(complete: boolean) {
    this.#random?.fill(0)
    this.#pending?.fill(0)
    this.#random = this.#pending = this.#transcript = undefined
    this.finish(complete, this.#checked)
    if (!complete) this.#controller.abort()
  }

  private complete() {
    this.clear(true)
    this.link.ready()
  }

  disconnect() {
    if (this.active()) this.clear(false)
  }

  abort() {
    this.clear(false)
    this.link.close()
  }
}
