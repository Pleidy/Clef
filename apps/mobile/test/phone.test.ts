import { it, expect } from 'vitest'
import { ready } from 'react-native-libsodium'
import { encodeFrame } from '@clef/wire'
import { DirectAddress } from '../../../packages/contracts/src/phone.ts'
import { frame, reader } from '../src/crypto'
import { Timeline } from '../src/timeline'
import { phoneName } from '../src/transport'
import { verifyVectors } from './vectors'

it('uses hardware models for generic iOS names and preserves custom names', () => {
  expect(phoneName('iPhone 13', 'iPhone')).toBe('iPhone 13')
  expect(phoneName('iPhone 13 Pro', 'iPhone')).toBe('iPhone 13 Pro')
  expect(phoneName('iPhone 13 Pro', '主力机')).toBe('主力机 · iPhone 13 Pro')
  expect(phoneName('iPhone 13', '我的 iPhone 13')).toBe('我的 iPhone 13')
  expect(phoneName(null, 'iPhone')).toBe('iPhone')
  expect(phoneName(null, null)).toBeUndefined()
})

it('matches the existing Node/libsodium handshake, encrypted packets, proof and replay vectors', async () => {
  await ready
  verifyVectors()
})

it('allows private LAN and Tailscale invitations only', () => {
  expect(DirectAddress.safeParse('ws://192.168.3.7:1234').success).toBe(true)
  expect(DirectAddress.safeParse('ws://100.104.8.5:1234').success).toBe(true)
  expect(DirectAddress.safeParse('ws://relay.example.com:1234').success).toBe(false)
})

it('reassembles split headers and payloads independently of WebSocket boundaries', () => {
  const messages: unknown[] = []
  const read = reader(v => messages.push(v))
  const input = '连续'.repeat(700)
  const data = frame(input)
  expect(Buffer.from(data).equals(encodeFrame(input))).toBe(true)
  for (let offset = 0; offset < data.length; offset += 71) read(data.slice(offset, offset + 71), true)
  expect(messages).toEqual([input])
})

it('retains the continuous cursor across disconnects, collapses replay and replaces streamed text on completion', () => {
  const timeline = new Timeline('mac', 's')
  const cursor = (seq: number) => ({ host: 'mac', stream: 'session/s', generation: 1, seq })
  function page(seq: number) {
    const id = 'result' + seq
    timeline.apply({ type: 'phone.view', page: { type: 'agent.page', requestId: 'sub', cursor: cursor(seq),
      events: [{ cursor: cursor(seq), kind: 'result', id, revision: seq, ref: id, state: 'completion' }] },
      results: { [id]: '好好' } })
  }
  page(1)
  page(1)
  const delta = { sessionId: 's', turnId: 't', messageId: 'm', blockId: 'b', kind: 'text', mode: 'delta', text: '好' } as const
  for (const version of [1, 1, 2]) timeline.append({ ...delta, version })
  expect([...timeline.blocks.values()][0].text).toBe('好好')
  timeline.append({ ...delta, mode: 'final', text: '好好', version: 3 })
  expect([...timeline.blocks.values()][0].text).toBe('好好')
  expect(() => page(3)).toThrow()
  expect(timeline.cursor).toEqual(cursor(1))
  page(2)
  expect(timeline.blocks.size).toBe(0)
  expect([...timeline.rows.values()].map(row => row.text)).toEqual(['好好', '好好'])
})

it('resumes over a fresh encrypted WebSocket, with fragmented gzip pages on both sides of the break', async () => {
  await ready
  const { listenWebSocket } = await import('@clef/wire')
  const { connect } = await import('../src/transport')
  const key = crypto.getRandomValues(new Uint8Array(32))
  const timeline = new Timeline('mac', 's')
  const seen: number[] = []
  const text = Array.from({ length: 2500 }, (_, i) => '输出' + i).join('')
  const server = await listenWebSocket({
    macId: 'mac', host: '127.0.0.1', port: 0, keyFor: () => key, onSession() {},
    onMessage(value, link) {
      const seq = Number(value) + 1
      seen.push(seq - 1)
      const cursor = { host: 'mac', stream: 'session/s', generation: 1, seq }
      link.send({ type: 'phone.view', page: { type: 'agent.page', requestId: 'current', cursor,
        events: [{ id: 'r' + seq, revision: 1, kind: 'result', state: 'completion', ref: 'result', cursor }] },
        results: { result: text } }, true)
    },
  })
  const computer = { host: 'mac', name: 'Mac', deviceId: 'phone', address: 'ws://127.0.0.1:' + server.port,
    key: Buffer.from(key).toString('base64') }
  try {
    for (let i = 0; i < 2; i++) {
      await new Promise<void>((resolve, reject) => {
        const link = connect(computer, { kind: 'direct' }, {
          ready() { link.send(timeline.cursor.seq) },
          message(frame) {
            timeline.apply(frame as Parameters<Timeline['apply']>[0])
            resolve()
            link.close()
          },
          closed() { reject(Error('Connection interrupted before page')) },
        })
      })
    }
    expect(seen).toEqual([0, 1])
    expect(timeline.rows.size).toBe(2)
    expect(timeline.rows.get('r2')?.text === text).toBe(true)
  } finally { await server.close() }
})
