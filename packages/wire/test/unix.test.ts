import { once } from 'node:events'
import {
  existsSync, mkdtempSync, readlinkSync, renameSync, rmdirSync, statSync,
  symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readLabel, taskLabel, connectUnix, encodeFrame, listenUnix, PROTOCOL, type Json } from '../src/index.js'
import { probeStatus, publish } from '../src/unix.js'

it('omits blank metadata on both write and historical replay', () => {
  expect(taskLabel({ title: 'title', run_title: ' ', master_title: '' })).toBe('title')
  expect(readLabel('clef:{"title":"","master_session_id":"  ","run_title":"run"}')).toEqual({ run_title: 'run' })
  expect(readLabel('  ')).toEqual({})
})

let dir: string
let path: string
const listeners: Array<{ close(): Promise<void> }> = []
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'com.clef.app-'))
  path = join(dir, 'wire.sock')
})
afterEach(async () => {
  for (const server of listeners.splice(0)) await server.close()
  rmdirSync(dir)
})

async function listen() {
  const onSession = vi.fn()
  const server = await listenUnix(path, {
    onSession,
    onMessage: (message, session) => session.send(message, true),
  })
  listeners.push(server)
  return onSession
}

it('publishes a private 0600 socket exclusively, and keeps the live owner usable', async () => {
  const opened = await listen()
  expect(statSync(path).isSocket()).toBe(true)
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const target = readlinkSync(path)
  await expect(listen()).rejects.toThrow('in use')
  expect(readlinkSync(path)).toBe(target)
  const reply = Promise.withResolvers<Json>()
  const session = await connectUnix(path, { onMessage: reply.resolve })
  const data = { text: 'x'.repeat(4096) }
  session.send(data, true)
  expect(await reply.promise).toEqual(data)
  expect(opened).toHaveBeenCalledOnce()
  session.close()
})

it('accepts 17 simultaneous Unix clients independently of the network handshake limit', async () => {
  const opened = await listen()
  const clients = await Promise.all(Array.from({ length: 17 }, () => connectUnix(path, { onMessage() {} })))
  expect(opened).toHaveBeenCalledTimes(17)
  for (const client of clients) client.close()
})

it('rejects application data and incompatible versions before a local session', async () => {
  const opened = await listen()
  for (const message of [['data', 1], ['hello', PROTOCOL, 2, 4]]) {
    const socket = createConnection(path)
    await once(socket, 'connect')
    const closed = once(socket, 'close')
    socket.resume()
    socket.write(encodeFrame(message))
    await closed
  }
  expect(opened).not.toHaveBeenCalled()
})

it('does not accept work or unlink a successor after losing ownership', async () => {
  await listen()
  const client = await connectUnix(path, { onMessage: vi.fn() })
  const moved = path + '.moved'
  renameSync(path, moved)
  const current = readlinkSync(moved)
  symlinkSync(current, path)
  client.send(1)
  await client.closed
  await listeners.shift()!.close()
  expect(readlinkSync(path)).toBe(current)
  unlinkSync(moved)
  const opened = await listen()
  const next = await connectUnix(path, { onMessage: vi.fn() })
  expect(opened).toHaveBeenCalledOnce()
  next.close()
})

it('keeps foreign files and only replaces a dead publication after a second probe', async () => {
  writeFileSync(path, '')
  await expect(listen()).rejects.toThrow('in use')
  expect(existsSync(path)).toBe(true)
  unlinkSync(path)
  const dead = '.clef-1111111111111111'
  symlinkSync(dead, path)
  const probe = vi.fn<() => Promise<'dead' | 'alive'>>()
    .mockResolvedValueOnce('dead').mockResolvedValueOnce('alive')
  await expect(publish(path, 'unused', probe)).rejects.toThrow()
  expect(probe).toHaveBeenCalledTimes(2)
  expect(readlinkSync(path)).toBe(dead)
  await listen()
  expect(statSync(path).isSocket()).toBe(true)
})

it('treats permission and timeout errors as unknown and rechecks the address identity', async () => {
  const previous = '.clef-2222222222222222'
  symlinkSync(previous, path)
  for (const code of ['ETIMEDOUT', 'EACCES', 'EPERM']) {
    expect(probeStatus(code)).toBe('unknown')
    await expect(publish(path, 'unused', async () => probeStatus(code))).rejects.toThrow()
    expect(readlinkSync(path)).toBe(previous)
  }
  let n = 0
  await expect(publish(path, 'unused', async () => {
    if (++n === 2) {
      unlinkSync(path)
      symlinkSync('successor', path)
    }
    return 'dead'
  })).rejects.toThrow()
  expect(readlinkSync(path)).toBe('successor')
  unlinkSync(path)
})

it('shares the listener across aliases without replacing foreign files or removing a successor', async () => {
  const busy = path + '.busy', alias = path + '.old', replaced = path + '.next'
  writeFileSync(busy, '')
  symlinkSync('.clef-1111111111111111', alias)
  const server = await listenUnix(path, { aliases: [busy, alias, replaced], onSession() {}, onMessage() {} })
  expect(readlinkSync(alias)).toBe(readlinkSync(path))
  expect(statSync(busy).isFile()).toBe(true)
  unlinkSync(replaced)
  symlinkSync('successor', replaced)
  await server.close()
  expect(readlinkSync(replaced)).toBe('successor')
  unlinkSync(replaced)
  unlinkSync(busy)
})
