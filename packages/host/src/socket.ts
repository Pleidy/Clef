import { bundleId } from '@clef/product'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import type { Clock } from './ports.ts'

function target(path: string) {
  try {
    return readlinkSync(path)
  } catch {
    return undefined
  }
}

function probe(path: string, clock: Clock) {
  return new Promise<'live' | 'dead' | 'unknown'>(resolve => {
    const socket = createConnection(path)
    const cancel = clock.after(1000, () => finish('unknown'))
    function finish(result: 'live' | 'dead' | 'unknown') {
      cancel()
      socket.destroy()
      resolve(result)
    }
    socket.once('connect', () => finish('live'))
    socket.once('error', error => {
      const code = (error as NodeJS.ErrnoException).code
      finish(code === 'ECONNREFUSED' || code === 'ENOENT' ? 'dead' : 'unknown')
    })
  })
}

// Node unlinks its bind path on close. Only bind a per-instance name.
export async function publish(directory: string, clock: Clock, accept: (socket: Socket) => void) {
  const name = bundleId + '.' + randomBytes(8).toString('hex') + '.sock'
  const privatePath = join(directory, name)
  const path = join(directory, bundleId + '.host.sock')
  const owns = () => target(path) === name
  const server = createServer(socket => owns() ? accept(socket) : socket.destroy())
  server.listen(privatePath)
  await once(server, 'listening')
  try {
    chmodSync(privatePath, 0o600)
    try {
      symlinkSync(name, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const prior = target(path)
      if (!prior || !prior.startsWith(bundleId + '.') || !/^[a-f0-9]{16}\.sock$/.test(prior.slice(bundleId.length + 1))) throw error
      for (let i = 0; i < 2; i++) {
        if (await probe(path, clock) !== 'dead' || target(path) !== prior) throw error
      }
      // Contenders for the same dead target must acquire the same staging name.
      const staged = join(directory, prior + '.link')
      symlinkSync(name, staged)
      try {
        if (target(path) !== prior) throw error
        renameSync(staged, path)
      } catch (failure) {
        if (target(staged) === name) unlinkSync(staged)
        throw failure
      }
    }
    if (!owns()) throw new Error('Lost socket ownership')
    server.once('close', () => { if (owns()) unlinkSync(path) })
    return { server, path, owns }
  } catch (error) {
    server.close()
    throw error
  }
}
