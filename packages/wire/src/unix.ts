import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync, lstatSync, readlinkSync, renameSync, symlinkSync, unlinkSync,
} from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import { Connection, supports } from './connection.ts'
import { PROTOCOL, VERSION } from './crypto.ts'
import { systemClock, type Clock, type Endpoint, type Listener, type WireSession } from './ports.ts'

type Status = 'alive' | 'dead' | 'unknown'

export function probeStatus(code: string | undefined): Status {
  return code === 'ECONNREFUSED' || code === 'ENOENT' ? 'dead' : 'unknown'
}

function probe(path: string, clock: Clock): Promise<Status> {
  return new Promise(resolve => {
    const socket = createConnection(path)
    const cancel = clock.schedule(1000, () => finish('unknown'))
    function finish(status: Status) {
      cancel()
      socket.destroy()
      resolve(status)
    }
    socket.once('connect', () => finish('alive'))
    socket.once('error', (error: NodeJS.ErrnoException) => finish(probeStatus(error.code)))
  })
}

function publication(path: string, target: string) {
  const original = lstatSync(path, { bigint: true })
  if (!original.isSymbolicLink() || original.uid !== BigInt(process.getuid!())
    || readlinkSync(path) !== target) throw new Error('Unknown Unix publication')
  return (name: string) => {
    try {
      const current = lstatSync(name, { bigint: true, throwIfNoEntry: false })
      return current?.dev === original.dev && current.ino === original.ino
        && current.birthtimeNs === original.birthtimeNs && readlinkSync(name) === target
    } catch {
      return false // Ownership could not be established.
    }
  }
}

// Never bind Node to the public name. libuv unlinks its bind address on close.
export async function publish(path: string, target: string, check: () => Promise<Status>) {
  try {
    symlinkSync(target, path)
    return publication(path, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const busy = new Error('Unix address in use or ownership unknown')
  if (!lstatSync(path).isSymbolicLink()) throw busy
  const previous = readlinkSync(path)
  if (!/^\.clef-[0-9a-f]{16}$/.test(previous)) throw busy
  const unchanged = publication(path, previous)
  const oldSocket = lstatSync(join(dirname(path), previous), { throwIfNoEntry: false })
  if (oldSocket && (!oldSocket.isSocket() || oldSocket.uid !== process.getuid!())) throw busy

  if (await check() !== 'dead' || !unchanged(path) || await check() !== 'dead') throw busy
  const staged = join(dirname(path), target + '.link')
  symlinkSync(target, staged)
  const own = publication(staged, target)
  try {
    if (!unchanged(path)) throw busy
    renameSync(staged, path)
    if (oldSocket) {
      const socket = join(dirname(path), previous)
      const current = lstatSync(socket, { throwIfNoEntry: false })
      if (current?.dev === oldSocket.dev && current.ino === oldSocket.ino && current.birthtimeMs === oldSocket.birthtimeMs) unlinkSync(socket)
    }
    return own
  } finally {
    if (own(staged)) unlinkSync(staged)
  }
}

function attach(socket: Socket, options: Endpoint, onSession: (s: WireSession) => void,
  reject?: (error: Error) => void, owns?: () => boolean) {
  const link = new Connection({
    write: frame => { socket.write(frame) },
    close: () => socket.destroy(),
  }, options, onSession, reject)
  socket.on('data', data => {
    if (owns && !owns()) return link.close()
    link.receive(data)
  })
  socket.once('error', link.close)
  socket.once('close', () => link.close())
  return link
}

export async function listenUnix(path: string, options: Listener & { aliases?: string[] }, clock: Clock = systemClock) {
  const target = '.clef-' + randomBytes(8).toString('hex')
  const privatePath = join(dirname(path), target)
  const sockets = new Set<Socket>()
  const published = new Map<string, (name: string) => boolean>()
  const owns = () => published.get(path)?.(path) === true
  const server = createServer(socket => {
    if (!owns()) return socket.destroy()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const link = attach(socket, options, options.onSession, undefined, owns)
    link.accept('local', clock)
    link.handshake = value => {
      if (!Array.isArray(value) || value.length !== 4 || value[0] !== 'hello') {
        throw new Error('Expected local hello')
      }
      if (value[1] !== PROTOCOL || !supports(value[2], value[3])) return link.incompatible()
      link.send(['hello', PROTOCOL, VERSION])
      link.ready()
    }
  })
  server.listen(privatePath)
  await once(server, 'listening')
  const close = async () => {
    try {
      for (const [name, own] of published) if (own(name)) unlinkSync(name)
    } finally {
      const stopped = once(server, 'close')
      server.close()
      for (const socket of sockets) socket.destroy()
      await stopped
    }
  }
  try {
    chmodSync(privatePath, 0o600)
    published.set(path, await publish(path, target, () => probe(path, clock)))
    for (const name of options.aliases ?? []) {
      try {
        published.set(name, await publish(name, target, () => probe(name, clock)))
      } catch {
        // A busy legacy name must not block the fixed address.
      }
    }
    if (!owns()) throw new Error('Lost Unix address')
    return { close }
  } catch (error) {
    await close()
    throw error
  }
}

export function connectUnix(path: string, options: Endpoint): Promise<WireSession> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    const link = attach(socket, options, resolve, reject)
    link.handshake = value => {
      if (!Array.isArray(value) || value.length !== 3 || value[0] !== 'hello'
        || value[1] !== PROTOCOL || value[2] !== VERSION) throw new Error('Invalid local hello')
      link.ready()
    }
    socket.once('connect', () => link.send(['hello', PROTOCOL, VERSION, VERSION]))
  })
}
