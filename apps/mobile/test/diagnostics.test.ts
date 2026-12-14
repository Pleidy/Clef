import { expect, it } from 'vitest'
import { socketFailure, failureCause, connectionHint } from '../src/connection'

it.each([
  ['Operation timed out', 'timeout'], ['连接被拒绝', 'refused'], ['Connection refused', 'refused'],
  ['No route to host', 'unreachable'], ['Local network prohibited', 'permission'],
  ['could not connect', 'unavailable'],
])('maps native failure %s without exposing diagnostic payloads', (message, cause) => {
  const code = socketFailure(message + ' private-details', false, false)
  expect(code).toBe(cause)
  expect(connectionHint(code, true).join('')).not.toContain('private-details')
})

it('never infers a lost pairing from a timeout, generic disconnect or failed parallel relay', () => {
  expect(socketFailure('', true, false)).toBe('handshake')
  expect(socketFailure('', true, true)).toBe('interrupted')
  expect(failureCause(new Map([['lan', undefined], ['relay', 'unavailable']]))).toBe('timeout')
  expect(failureCause(new Map([['lan', 'verification']]))).toBe('verification')
  expect(failureCause(new Map([['relay', 'verification'], ['lan', 'timeout']]))).toBe('timeout')
  expect(connectionHint('timeout', false)[1]).toContain('中继')
})
