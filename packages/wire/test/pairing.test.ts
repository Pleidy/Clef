import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import vectors from '../fixtures/crypto-test-vectors.json' with { type: 'json' }
import { bytes, receipt } from '../src/crypto.js'
import { Pairing, type Check, type Clock, type Json } from '../src/index.js'

const clock: Clock = {
  now: () => Date.now(),
  schedule(ms, action) {
    const id = setTimeout(action, ms)
    return () => clearTimeout(id)
  },
}

const v = vectors.pair
const reveal = v.packets[0]!.message[1] as string
const commitment = v.offer[7] as string
const update = v.packets[vectors.interruptedPairing.throughPacketIndex]!.message as Json
const channel = () => ({ send: vi.fn<(value: Json) => void>(), ready: vi.fn(), close: vi.fn() })

function phone(save = vi.fn(async (_key: Buffer, _signal: AbortSignal) => {})) {
  const checks: Check[] = []
  const invite = new Pairing({
    role: 'phone', invitationKey: bytes(v.salt), onCheck: c => checks.push(c), save,
  }, clock)
  const link = channel()
  const attempt = invite.begin('phone', 'phone-01', link)
  attempt.reveal(v.transcript)
  return { invite, link, attempt, checks, save }
}

function mac() {
  const checks: Check[] = []
  const activate = vi.fn(async () => {})
  const invite = new Pairing({ role: 'mac', onCheck: c => checks.push(c), activate }, clock)
  const link = channel()
  const attempt = invite.begin('mac', 'phone-01', link)
  return { invite, link, attempt, checks, activate }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('discards a premature key and waits for the phone save to finish before acknowledging', async () => {
  const stored = Promise.withResolvers<void>()
  const { attempt, link, checks, save } = phone(vi.fn(async () => stored.promise))
  attempt.receive(update)
  attempt.receive(['check'])
  checks[0]!.confirm()
  expect(save).not.toHaveBeenCalled()
  attempt.receive(update)
  expect(save).toHaveBeenCalledTimes(1)
  expect(link.send).not.toHaveBeenCalled()
  stored.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(link.send).toHaveBeenCalledWith(['saved', receipt(bytes(v.newKey), v.transcript).toString('base64')])
  expect(link.ready).not.toHaveBeenCalled()
  attempt.receive(['hello'])
  expect(link.ready).toHaveBeenCalledOnce()
})

it('drops the interrupted vector and ignores its confirmation on the replacement connection', () => {
  const { attempt, invite, save, checks, link } = phone()
  attempt.receive(['check'])
  attempt.receive(update)
  attempt.disconnect()
  const next = invite.begin('phone', 'phone-01', link)
  next.reveal(vectors.reconnect.transcript)
  next.receive(['check'])
  next.receive(update)
  checks[0]!.confirm()
  checks[0]!.cancel()
  expect(save.mock.calls.length > 0).toBe(vectors.interruptedPairing.expect.saved)
  expect(link.send.mock.calls.length > 0).toBe(vectors.interruptedPairing.expect.receipt)
  expect(link.close).not.toHaveBeenCalled()
  checks[1]!.cancel()
  expect(link.close).toHaveBeenCalledOnce()
  expect(() => invite.invitationKey).toThrow('unavailable')
})

it('expires after two minutes even with a pending save and suppresses its late receipt', async () => {
  const stored = Promise.withResolvers<void>()
  const { attempt, invite, link, checks, save } = phone(vi.fn(async () => stored.promise))
  attempt.receive(['check'])
  attempt.receive(update)
  checks[0]!.confirm()
  vi.advanceTimersByTime(119_999)
  expect(link.close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(save.mock.calls[0]![1].aborted).toBe(true)
  expect(link.close).toHaveBeenCalledOnce()
  stored.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(link.send).not.toHaveBeenCalled()
  expect(() => invite.invitationKey).toThrow()
})

it('rejects a false reveal and never activates on an interrupted or stale receipt', () => {
  const { activate, invite, link, attempt, checks } = mac()
  expect(invite.invitationKey.length).toBe(32)
  expect(() => attempt.verify(v.transcript, commitment, v.newKey)).toThrow('commitment')
  expect(checks).toHaveLength(0)
  attempt.verify(v.transcript, commitment, reveal)
  expect(checks[0]!.code).toBe(v.checkCode)
  expect(link.send).toHaveBeenCalledExactlyOnceWith(['check'])
  checks[0]!.confirm()
  checks[0]!.confirm()
  expect(link.send).toHaveBeenCalledTimes(2)
  expect(() => attempt.receive(v.packets[3]!.message as Json)).toThrow()
  attempt.disconnect()
  const next = invite.begin('mac', 'phone-01', link)
  next.verify(v.transcript, commitment, reveal)
  checks[0]!.confirm()
  expect(link.send).toHaveBeenCalledTimes(3)
  expect(activate.mock.calls.length > 0).toBe(vectors.interruptedPairing.expect.activated)
})

it('allows one pending phone and at most eight Mac answers per invitation', () => {
  const { invite, attempt, link } = mac()
  expect(() => invite.begin('mac', 'phone-02', link)).toThrow()
  attempt.disconnect()
  for (let n = 2; n <= 8; n++) invite.begin('mac', 'phone-01', link).disconnect()
  expect(() => invite.begin('mac', 'phone-01', link)).toThrow()
})

it('abandons a code after three consecutive misses, resetting the streak at check', () => {
  const { invite, attempt, link } = phone()
  attempt.disconnect()
  invite.begin('phone', 'phone-01', link).disconnect()
  const checked = invite.begin('phone', 'phone-01', link)
  checked.reveal(v.transcript)
  checked.receive(['check'])
  checked.disconnect()
  for (let n = 1; n <= 3; n++) invite.begin('phone', 'phone-01', link).disconnect()
  expect(() => invite.begin('phone', 'phone-01', link)).toThrow()
})
