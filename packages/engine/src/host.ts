import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { HostMessage, Request } from '@clef/host'
import type { OutputStore } from '@clef/output'
import type { Command, ProcessPort } from '@clef/providers'
import { encodeFrame, FrameReader, MAX_BYTES } from '@clef/wire'
import { terminalPool } from './terminals/pool.ts'
import { providerEnvironment } from './provider-env/index.ts'

export class IncompleteOutput extends Error {
  constructor() { super('incomplete-provider-output') }
}

interface Channel {
  outputId: string
  inputSeq: number
  stopping?: boolean
  stderr: Buffer
  stdoutOffset: number
  archived: number
  stdout: PassThrough
  spawned: PromiseWithResolvers<number>
  inputs: Map<number, PromiseWithResolvers<void>>
  exited: PromiseWithResolvers<number | null>
}

// Host acknowledgement is cumulative. Archive bytes in order before advancing it.
export async function connectHost(output: OutputStore, dataDirectory: string) {
  const directory = await mkdtemp(join(dataDirectory, 'cn-'))
  const entry = import.meta.url.endsWith('.ts') ? new URL(import.meta.resolve('@clef/host/cli'))
    : new URL('./clef-host.js', import.meta.url)
  const { HOME, PATH, TMPDIR } = process.env
  const child = fork(entry, [directory], { env: { HOME, PATH, TMPDIR }, execArgv: [] })
  const closed = once(child, 'exit').then(([code]) => code === 0 ? rmdir(directory) : undefined)
  const [{ path }] = await Promise.race([
    once(child, 'message'), closed.then(() => { throw new Error('Host startup failed') }),
  ])
  return attachHost(output, path, dataDirectory, { closed, close() { if (child.connected) child.send('close') },
    release() { child.unref(); child.disconnect() } })
}

export async function attachHost(output: OutputStore, path: string, dataDirectory: string, owner?: { closed: Promise<void>; close(): void; release(): void },
  restoredOutputs?: Map<string, string>) {
  const socket = createConnection(path)
  const restored = new Map<string, ProcessPort & { stdout: PassThrough; proxyEnv?: Record<string, string> }>()
  const closed = owner?.closed ?? new Promise<void>(resolve => socket.once('close', resolve))
  const reader = new FrameReader()
  reader.limit = MAX_BYTES
  const channels = new Map<string, Channel>()
  const ready = Promise.withResolvers<void>()
  let generation = 0
  function send(request: Request) {
    socket.write(encodeFrame(request))
  }

  const terminals = terminalPool(dataDirectory, path, send, () => generation)
  async function receive(message: HostMessage) {
    if (message.type === 'offer') {
      generation = message.generation
      for (const mark of message.watermarks) {
        if (mark.terminal) terminals.restore(mark)
        else {
          const outputId = restoredOutputs?.get(mark.id) ?? mark.outputId ?? mark.id
          restored.set(mark.id, Object.assign(await start(mark.id, undefined, mark.inputSeq, outputId,
            mark.outputId === outputId ? mark.stdoutOffset : 0, mark.pid), { proxyEnv: mark.proxyEnv }))
        }
      }
      send({ type: 'confirm', generation })
      return
    }
    if (message.type === 'drained' && generation && message.generation === generation) ready.resolve()
    if (message.type === 'error' && !message.id) {
      ready.reject(new Error(message.reason))
      socket.destroy()
      return
    }
    if (!('id' in message) || !message.id) return
    if (terminals.receive(message) || message.type === 'resized') return
    const { id } = message
    const channel = channels.get(id)
    if (!channel) return
    if (message.type === 'spawned') return channel.spawned.resolve(message.pid)
    if (message.type === 'inputAccepted') {
      channel.inputs.get(message.inputSeq)!.resolve()
      channel.inputs.delete(message.inputSeq)
      return
    }
    if (message.type === 'error') {
      const error = new Error(message.reason)
      if (message.reason === 'spawnFailed') {
        channels.delete(id)
        await output.close(channel.outputId)
        channel.spawned.reject(error)
      }
      for (const input of channel.inputs.values()) input.reject(error)
      return
    }
    if (message.type === 'gap') {
      channel.stdout.destroy(new IncompleteOutput())
      return
    }
    let offset = message.offset
    if (message.type === 'data') {
      const bytes = Buffer.from(message.data, 'base64')
      if (message.sensitive) bytes.fill(42)
      offset += bytes.length
      if (message.channel === 'stdout') {
        // A crash can leave the archive ahead of the last ACK received by the host.
        const suffix = bytes.subarray(Math.max(0, channel.archived - channel.stdoutOffset))
        if (suffix.length) await output.append(channel.outputId, suffix)
        channel.stdoutOffset += bytes.length
        if (!channel.stdout.destroyed) channel.stdout.write(bytes)
      } else {
        channel.stderr = Buffer.from(Buffer.concat([channel.stderr, bytes]).subarray(-8192))
      }
    }
    send({ type: 'ack', generation, id, seq: message.seq, offset, outputId: channel.outputId, stdoutOffset: channel.stdoutOffset })
    if (message.type === 'exit') {
      channel.stopping = true
      await output.close(channel.outputId)
      channels.delete(id)
      channel.stdout.end()
      for (const input of channel.inputs.values()) input.reject(new Error('Provider exited'))
      channel.exited.resolve(message.code)
    }
  }

  let pending = Promise.resolve()
  socket.on('data', data => {
    try {
      for (const frame of reader.read(data)) {
        pending = pending.then(() => receive(frame as HostMessage)).catch(() => { socket.destroy() })
      }
    } catch { socket.destroy() }
  })
  socket.on('error', error => ready.reject(error))
  socket.once('close', async () => {
    terminals.disconnect()
    await pending
    const error = new Error('Host disconnected')
    ready.reject(error)
    for (const channel of channels.values()) {
      channel.spawned.reject(error)
      for (const input of channel.inputs.values()) input.reject(error)
      channel.stdout.end()
      void output.close(channel.outputId).finally(() => channel.exited.resolve(null))
    }
    channels.clear()
  })
  send({ type: 'claim' })
  try {
    await ready.promise
  } catch (error) {
    socket.destroy()
    owner?.close()
    await closed
    throw error
  }

  async function start(id: string, command?: Command, inputSeq = 0, outputId = id, stdoutOffset?: number, restoredPid?: number) {
    const launch = command && await providerEnvironment.launch(dataDirectory, command)
    const archived = await output.open(outputId)
    const stdout = new PassThrough().setEncoding('utf8')
    // Replays can report a gap before the provider's async iterator is attached.
    stdout.on('error', () => { void stop(id) })
    const channel: Channel = { outputId, inputSeq, stdout, archived, stdoutOffset: stdoutOffset ?? (command ? archived : 0),
      stderr: Buffer.alloc(0), spawned: Promise.withResolvers(), inputs: new Map(), exited: Promise.withResolvers() }
    channels.set(id, channel)
    if (launch) send({ type: 'spawn', generation, id, mode: 'pipe', ...launch })
    else channel.spawned.resolve(restoredPid!)
    const pid = await channel.spawned.promise
    return {
      pid, stdout, exit: channel.exited.promise,
      get stderr() { return channel.stderr.toString().trim() },
      closeInput() { return input() },
      writeStdin: input,
    }
    function input(line?: string) {
      if (!channels.has(id)) return Promise.reject(new Error('Provider exited'))
      const input = Promise.withResolvers<void>()
      const inputSeq = ++channel.inputSeq
      channel.inputs.set(inputSeq, input)
      send(line === undefined ? { type: 'closeInput', generation, id, inputSeq }
        : { type: 'input', generation, id, inputSeq, data: Buffer.from(line).toString('base64') })
      return input.promise
    }
  }

  async function stop(id: string) {
    const channel = channels.get(id)
    if (!channel) return
    if (!channel.stopping) {
      channel.stopping = true
      send({ type: 'stop', generation, id })
    }
    await channel.exited.promise
  }

  return {
    start, stop, closed, path, restored, terminals, disconnected: () => socket.destroyed, inputSeq: (id: string) => channels.get(id)?.inputSeq,
    switchOutput(id: string, nextOutputId: string) {
      // Serialize rotation with data and exit frames, including in-flight appends.
      const switched = pending.then(async () => {
        const channel = channels.get(id)
        if (!channel || channel.stopping) throw new Error('Provider exited')
        if (channel.outputId === nextOutputId) return
        channel.archived = await output.open(nextOutputId)
        await output.close(channel.outputId)
        channel.stdoutOffset = channel.archived
        channel.stderr = Buffer.alloc(0)
        channel.outputId = nextOutputId
      })
      pending = switched.catch(() => {})
      return switched
    },
    async close(handoff = false) {
      await Promise.all([...channels.keys()].map(stop))
      if (handoff && terminals.live().length) {
        socket.end()
        owner?.release()
        return
      }
      await Promise.all(terminals.live().map(({ info }) => terminals.execute({ kind: 'close', id: info.id }, () => {})))
      socket.end()
      owner?.close()
      await closed
    },
  }
}
