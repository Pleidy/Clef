import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { decodeFrames, encodeFrame, startHost } from '../src/index.js'
import { ProcessRegistry } from '../src/ownership.js'
import type { Clock, HostMessage, Request } from '../src/ports.js'

let dir: string
let registry: ProcessRegistry
let host: Awaited<ReturnType<typeof startHost>> | undefined
const sockets = new Set<Socket>()
const exits: Promise<unknown>[] = []
const clock: Clock = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}
const env = () => ({ HOME: dir, TMPDIR: dir, PATH: '/usr/bin:/bin' })
const base64 = (text: string) => Buffer.from(text).toString('base64')

beforeEach(context => {
  dir = mkdtempSync(join(tmpdir(), 'com.clef.app-'))
  registry = new ProcessRegistry(context.task.name)
})

afterEach(async () => {
  vi.useRealTimers()
  for (const socket of sockets) socket.destroy()
  sockets.clear()
  await host?.close()
  host = undefined
  await registry.cleanup()
  await Promise.all(exits.splice(0))
  const report = registry.sample()
  console.log(JSON.stringify(report))
  rmSync(dir, { recursive: true })
  expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
})

function launch(file: string, args: string[]) {
  const child = spawn(file, args, { cwd: dir, env: env(), detached: true })
  exits.push(once(child, 'exit'))
  registry.registerGroup(child.pid!)
  return child
}

async function claim(path: string) {
  const socket = createConnection(path)
  sockets.add(socket)
  const events = new EventEmitter()
  const messages: HostMessage[] = []
  socket.on('data', decodeFrames<HostMessage>(message => {
    if (message.type === 'spawned') registry.registerGroup(message.pid)
    messages.push(message)
    events.emit('message')
  }))
  let cursor = 0
  async function wait<T extends HostMessage['type']>(type: T) {
    for (;;) {
      while (cursor < messages.length) {
        const event = messages[cursor++]!
        if (event.type === type) return event as HostMessage & { type: T }
        if (event.type === 'error') throw new Error(event.reason)
      }
      await once(events, 'message')
    }
  }
  function send(...requests: Request[]) {
    socket.write(Buffer.concat(requests.map(request => encodeFrame(request))))
  }
  send({ type: 'claim' })
  const offer = await wait('offer')
  const { generation } = offer
  async function confirm() {
    send({ type: 'confirm', generation })
    await wait('ready')
    await wait('drained')
  }
  function shell(id: string, mode: 'pipe' | 'pty', script: string, args: string[] = []) {
    send({ type: 'spawn', id, generation, mode, file: '/bin/sh', args: ['-c', script, 'sh', ...args],
      cwd: dir, env: { ...env(), HTTPS_PROXY: 'http://127.0.0.1:8000', UNLISTED: 'should-be-absent' } })
    return wait('spawned')
  }
  return { socket, offer, generation, messages, wait, send, confirm, shell }
}

function output(messages: HostMessage[], channel: 'stdout' | 'stderr' | 'pty') {
  return Buffer.concat(messages.flatMap(event =>
    event.type === 'data' && event.channel === channel ? [Buffer.from(event.data, 'base64')] : []))
}

it('masks declared credentials before replay and drains inherited pipes after direct exit', async () => {
  host = await startHost(dir)
  const peer = await claim(host.path)
  await peer.confirm()
  const secret = 'custom"credential'
  peer.send({ type: 'spawn', id: 'pipes', generation: peer.generation, mode: 'pipe', file: process.execPath,
    cwd: dir, secretEnvKey: 'CUSTOM_AUTH', env: { ...env(), CUSTOM_AUTH: secret,
      GOOGLE_API_KEY: 'google-key', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'demo' },
    args: ['-e', `
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'],
        { detached: true, stdio: ['ignore', 'inherit', 'inherit'] })
      child.unref()
      console.log(JSON.stringify({ pid: child.pid, secret: process.env.CUSTOM_AUTH, google: process.env.GOOGLE_API_KEY,
        vertex: process.env.GOOGLE_GENAI_USE_VERTEXAI, project: process.env.GOOGLE_CLOUD_PROJECT }))
      process.exitCode = 7
    `] })
  await peer.wait('data')
  await vi.waitFor(() => expect(output(peer.messages, 'stdout').toString()).toContain('}'))
  const row = JSON.parse(output(peer.messages, 'stdout').toString())
  registry.registerDetached(row.pid)
  expect(row).toMatchObject({ google: '*'.repeat('google-key'.length), vertex: 'true', project: 'demo' })
  expect(row.secret).toBe('*'.repeat(secret.length + 1))
  const exit = await peer.wait('exit')
  expect(exit).toMatchObject({ code: 7, signal: null })
  peer.send({ type: 'ack', id: 'pipes', generation: peer.generation, seq: exit.seq, offset: exit.offset })
})

it('runs clef-host separately and relays a real PTY and its final status', async () => {
  const child = launch(process.execPath, [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), dir])
  const [ready] = await once(child.stdout, 'data')
  const peer = await claim(JSON.parse(ready.toString()).path)
  await peer.confirm()
  await peer.shell('tty', 'pty',
    'test -t 0 || exit 1; printf "ready\\n"; IFS= read -r line; printf "tty=%s\\n" "$line"; exit 9')
  await peer.wait('data')
  expect(registry.sample()).toMatchObject({ residualProcesses: 2, unknown: [] })
  peer.send({ type: 'input', generation: peer.generation, id: 'tty', inputSeq: 1, data: base64('hello\n') })
  const exit = await peer.wait('exit')
  expect(exit).toMatchObject({ id: 'tty', code: 9, signal: null })
  expect(output(peer.messages, 'pty').toString()).toContain('tty=hello')
  expect(peer.messages.filter(event => event.type === 'inputClosed')).toHaveLength(1)
  peer.send({ type: 'ack', id: 'tty', generation: peer.generation, seq: exit.seq, offset: exit.offset })
})

it('stops the foreground job in a PTY even when the job ignores SIGHUP', async () => {
  host = await startHost(dir)
  const peer = await claim(host.path)
  await peer.confirm()
  const id = 'pty-job'
  const shell = await peer.shell(id, 'pty', 'set -m; "$1" -e "$2"; wait', [process.execPath,
    'process.on("SIGHUP", () => {}); process.stdout.write("job=" + process.pid); setTimeout(() => {}, 60000)'])
  while (!/job=\d+/.test(output(peer.messages, 'pty').toString())) await peer.wait('data')
  const pid = Number(/job=(\d+)/.exec(output(peer.messages, 'pty').toString())![1])
  registry.registerDetached(pid)
  expect(pid).not.toBe(shell.pid)
  peer.send({ type: 'stop', id, generation: peer.generation })
  const exit = await peer.wait('exit')
  peer.send({ type: 'ack', id, generation: peer.generation, seq: exit.seq, offset: exit.offset })
  await vi.waitFor(() => expect(registry.sample()).toMatchObject({ residualProcesses: 0, unknown: [] }))
})

it('drains both paused pipes on exit before any ACK and masks a split secret', async () => {
  host = await startHost(dir)
  const peer = await claim(host.path)
  await peer.confirm()
  const id = 'exit'
  const size = 3 * 1024 * 1024
  const secret = 'split-credential'
  peer.send({ type: 'spawn', id, generation: peer.generation, mode: 'pipe', file: process.execPath,
    cwd: dir, env: { ...env(), OPENAI_API_KEY: secret }, args: ['-e', `
      const key = process.env.OPENAI_API_KEY
      process.stdout.write('start' + key.slice(0, 5))
      process.stderr.write(Buffer.alloc(${size}, 65))
      process.stdin.once('data', () => {
        process.stdin.destroy()
        process.stdout.end(key.slice(5) + 'end')
        process.stderr.end('tail')
      })
    `] })
  let received = 0
  while (received < size) received += Buffer.byteLength((await peer.wait('data')).data, 'base64')
  peer.send({ type: 'input', id, generation: peer.generation, inputSeq: 1, data: base64('go') })
  const exit = await peer.wait('exit')
  expect(exit.code).toBe(0)
  expect(output(peer.messages, 'stdout').toString()).toBe('start' + '*'.repeat(secret.length) + 'end')
  expect(output(peer.messages, 'stderr').equals(Buffer.concat([Buffer.alloc(size, 65), Buffer.from('tail')]))).toBe(true)
})

it('freezes in-flight pipe input, replays the bounded tail and idles only after exit delivery', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host = await startHost(dir, clock)
  const id = 'pipe'
  const old = await claim(host.path)
  await old.confirm()
  const limit = 4 * 1024 * 1024
  await old.shell(id, 'pipe',
    'IFS= read -r line; printf "got=%s,%s" "$line" "$UNLISTED"; printf err >&2; read end; exec "$1" -e "$2"',
    [process.execPath, `process.stdout.write(Buffer.alloc(${limit + 123}, 254))`])
  const input: Request = { type: 'input', generation: old.generation, id, inputSeq: 1, data: base64('一\n') }
  old.send(input, { type: 'freeze', generation: old.generation })
  const frozen = await old.wait('frozen')
  expect(old.messages.at(-2)).toMatchObject({ type: 'inputAccepted', inputSeq: 1 })
  expect(frozen.watermarks[0]).toMatchObject({ id, inputSeq: 1 })
  expect(frozen.watermarks[0]?.proxyEnv).toEqual({ HTTPS_PROXY: 'http://127.0.0.1:8000' })
  const next = await claim(host.path)
  expect(next.offer.watermarks).toEqual(frozen.watermarks)
  old.send({ ...input, inputSeq: 2 })
  expect(await old.wait('error')).toMatchObject({ reason: 'stale' })
  next.send({ ...input, inputSeq: 2, generation: next.generation })
  expect(await next.wait('error')).toMatchObject({ reason: 'inactive' })
  await next.confirm()
  next.send({ type: 'closeInput', id, inputSeq: 2, generation: next.generation })
  let received = 0
  while (received < 3 * 1024 * 1024) {
    const event = await next.wait('data')
    received = event.offset + Buffer.byteLength(event.data, 'base64')
  }
  expect(output(next.messages, 'stdout').subarray(0, 8).toString()).toBe('got=一,')
  expect(output(next.messages, 'stderr').toString()).toBe('err')
  expect(registry.sample().residualProcesses).toBe(1)
  next.socket.destroy()
  await vi.waitFor(() => expect(registry.sample().residualProcesses).toBe(0))
  vi.advanceTimersByTime(30_000)

  const last = await claim(host.path)
  await last.confirm()
  const exit = last.messages.find(event => event.type === 'exit') ?? await last.wait('exit')
  expect(exit).toMatchObject({ code: 0, offset: limit + 123 + 8 + 3 })
  const dropped = last.messages.reduce((n, event) => n + (event.type === 'gap' ? event.droppedBytes : 0), 0)
  expect(dropped).toBe(exit.offset - limit)
  expect(output(last.messages, 'stdout').equals(Buffer.alloc(limit, 254))).toBe(true)
  expect(last.messages.filter(event => event.type === 'inputClosed')).toHaveLength(1)
  last.send({ type: 'ack', id, generation: last.generation, seq: exit.seq, offset: exit.offset },
    { type: 'freeze', generation: last.generation })
  expect((await last.wait('frozen')).watermarks).toEqual([])
  vi.advanceTimersByTime(14_999)
  expect(existsSync(host.path)).toBe(true)
  vi.advanceTimersByTime(1)
  await host.closed
  expect(existsSync(host.path)).toBe(false)
})

it('sends SIGHUP then stops a surviving group after the 300 ms grace period', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  host = await startHost(dir, clock)
  const first = await claim(host.path)
  await first.confirm()
  await first.shell('stop', 'pipe', 'exec "$1" -e "$2"', [process.execPath,
    'process.on("SIGHUP", () => process.stdout.write("hup")); process.stdin.resume(); process.stdout.write("ready")'])
  await first.wait('data')
  first.send({ type: 'stop', id: 'stop', generation: first.generation })
  expect((await first.wait('data')).data).toBe(base64('hup'))
  first.send({ type: 'freeze', generation: first.generation })
  await first.wait('frozen')
  const second = await claim(host.path)
  await second.confirm()
  vi.advanceTimersByTime(299)
  expect(registry.sample().residualProcesses).toBe(1)
  vi.advanceTimersByTime(1)
  expect(await second.wait('exit')).toMatchObject({ signal: 'SIGKILL' })
})

it('publishes exclusively, rechecks a dead address and leaves a replacement alone', async () => {
  host = await startHost(dir, clock)
  expect(statSync(host.path).mode & 0o777).toBe(0o600)
  await expect(startHost(dir, clock)).rejects.toMatchObject({ code: 'EEXIST' })
  await host.close()
  host = await startHost(dir, clock)
  const peer = await claim(host.path)
  await peer.confirm()
  const replacement = join(dir, 'replacement')
  writeFileSync(replacement, 'foreign')
  renameSync(replacement, host.path)
  peer.send({ type: 'freeze', generation: peer.generation })
  expect(await peer.wait('error')).toMatchObject({ reason: 'lostOwnership' })
  await host.close()
  await expect(startHost(dir, clock)).rejects.toMatchObject({ code: 'EEXIST' })
  expect(readFileSync(host.path, 'utf8')).toBe('foreign')
})

it('rechecks detached identities and reports unknown ownership without signalling', async () => {
  const child = launch('/bin/sh', ['-c', 'printf ready; read line'])
  await once(child.stdout, 'data')
  const detached = new ProcessRegistry('detached')
  const entry = detached.registerDetached(child.pid!)
  expect(entry.startedAt).toBeTruthy()
  const stale = new ProcessRegistry('stale')
  stale.registerDetached(entry.pid, 'different start time')
  expect(await stale.cleanup()).toMatchObject({ status: '未知', unknown: [{ pid: entry.pid }] })
  expect(detached.sample().residualProcesses).toBe(1)
  const exited = once(child, 'exit')
  await detached.cleanup()
  expect(await exited).toEqual([null, 'SIGKILL'])
  expect(detached.sample()).toMatchObject({ residualProcesses: 0, unknown: [] })
})
