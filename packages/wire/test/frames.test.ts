import { expect, it } from 'vitest'
import { decodeFrame, encodeFrame, FrameReader, HANDSHAKE_BYTES } from '../src/index.js'

it('reads partial prefixes and bodies, then coalesced frames across the hello boundary', () => {
  const hello = encodeFrame(['hello'])
  const large = { text: '字'.repeat(2000) }
  const second = encodeFrame(large, 8192, true)
  const reader = new FrameReader()
  expect([...reader.read(hello.subarray(0, 1))]).toEqual([])
  expect([...reader.read(hello.subarray(1, 6))]).toEqual([])
  const messages = reader.read(Buffer.concat([hello.subarray(6), second, encodeFrame(null)]))
  expect(messages.next().value).toEqual(['hello'])
  reader.limit = 8192
  reader.allowGzip = true
  expect([...messages]).toEqual([large, null])
})

it('rejects an excessive prefix immediately, counts UTF-8 bytes and bounds inflated JSON', () => {
  const reader = new FrameReader()
  const fits = 'x'.repeat(HANDSHAKE_BYTES - 2)
  expect([...reader.read(encodeFrame(fits))]).toEqual([fits])
  const prefix = encodeFrame(fits + 'x').subarray(0, 4)
  expect(() => [...reader.read(prefix)]).toThrow('length')
  expect(() => encodeFrame('字', 4)).toThrow('length')
  const gzip = encodeFrame('x'.repeat(4000), 5000, true)
  expect(() => [...new FrameReader().read(gzip)]).toThrow('gzip')
  expect(() => decodeFrame(gzip, 512)).toThrow()
  expect(() => decodeFrame(Buffer.from([0, 0, 0, 3, 34, 255, 34]))).toThrow()
  expect(() => decodeFrame(Buffer.concat([encodeFrame(true), encodeFrame(null)]))).toThrow()
})
