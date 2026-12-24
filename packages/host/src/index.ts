import type { Socket } from 'node:net'
import { Child } from './child.ts'
import { decodeFrames, encodeFrame } from './frame.ts'
import { publish } from './socket.ts'
import type { Clock, HostMessage, Request } from './ports.ts'

export type * from './ports.ts'
export { decodeFrames, encodeFrame } from './frame.ts'

const systemClock: Clock = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}

interface Controller {
  socket: Socket
  generation: number
  phase: 'claiming' | 'offered' | 'active' | 'freezing'
  draining: boolean
}

function send(socket: Socket, message: HostMessage) {
  socket.write(encodeFrame(message))
}

export async function startHost(directory: string, clock = systemClock) {
  const children = new Map<string, Child>()
  const sockets = new Set<Socket>()
  const inputs = new Set<Promise<void>>()
  let generation = 0
  let controller: Controller | undefined
  let cancelIdle: (() => void) | undefined
  const { server, path, owns } = await publish(directory, clock, accept)
  const closed = new Promise<void>(resolve => server.once('close', resolve))

  function close() {
    cancelIdle?.()
    for (const child of children.values()) child.stop(clock)
    server.close()
    for (const socket of sockets) socket.destroy()
    return closed
  }

  function watermarks() {
    return Array.from(children, ([id, child]) => child.watermark(id))
  }

  function flush() {
    const peer = controller
    if (peer?.phase !== 'active') return
    const { socket, generation } = peer
    if (socket.destroyed) return
    for (const [id, child] of children) {
      while (!socket.writableNeedDrain) {
        const event = child.backlog.take(id)
        if (!event) break
        send(socket, { generation, ...event })
      }
      if (socket.writableNeedDrain) return
    }
    if (peer.draining) {
      peer.draining = false
      send(socket, { generation, type: 'drained' })
    }
  }

  // Stop assigning output immediately. Settle previously accepted input before
  // exposing the watermark, including after an unexpected controller disconnect.
  async function transition(peer: Controller, type: 'offer' | 'frozen') {
    await Promise.all(inputs)
    if (controller !== peer) return
    send(peer.socket, { type, generation: peer.generation, watermarks: watermarks() })
    if (type === 'offer') peer.phase = 'offered'
    else controller = undefined
  }

  function receive(socket: Socket, request: Request) {
    const fail = (reason: string) => send(socket, {
      generation, type: 'error', reason, id: 'id' in request ? request.id : undefined,
    })
    if (!owns()) return fail('lostOwnership')
    const peer = controller
    if (request.type === 'claim') {
      if (peer) return fail('busy')
      controller = { socket, generation: ++generation, phase: 'claiming', draining: true }
      void transition(controller, 'offer')
      return
    }
    if (!peer || peer.socket !== socket || request.generation !== peer.generation) return fail('stale')
    if (request.type === 'confirm' && peer.phase === 'offered') {
      for (const child of children.values()) {
        child.backlog.rewind()
        child.flow?.(true)
      }
      peer.phase = 'active'
      send(socket, { generation, type: 'ready' })
      flush()
      return
    }
    if (peer.phase !== 'active') return fail('inactive')
    switch (request.type) {
      case 'freeze':
        peer.phase = 'freezing'
        for (const child of children.values()) child.flow?.(false)
        void transition(peer, 'frozen')
        return
      case 'spawn': {
        if (children.has(request.id)) return fail('duplicate')
        let child: Child
        try {
          child = new Child(request, flush)
        } catch {
          return fail('spawnFailed')
        }
        cancelIdle?.()
        cancelIdle = undefined
        children.set(request.id, child)
        send(socket, { generation, type: 'spawned', id: request.id, pid: child.pid })
        return
      }
      case 'input':
      case 'closeInput': {
        const { id, inputSeq } = request
        const child = children.get(id)
        if (!child) return fail('unknownProcess')
        const pending = child.input(inputSeq, request.type === 'input' ? request.data : undefined)
          .then(() => send(socket, { generation: peer.generation, type: 'inputAccepted', id, inputSeq }),
            () => fail('inputRejected'))
        inputs.add(pending)
        void pending.then(() => inputs.delete(pending))
        return
      }
      case 'resize': {
        const child = children.get(request.id)
        if (!child?.terminal || child.exited) return fail('unknownProcess')
        try {
          child.terminal.resize(request.cols, request.rows)
          send(socket, { generation, type: 'resized', id: request.id })
        } catch { return fail('resizeFailed') }
        return
      }
      case 'stop': {
        const child = children.get(request.id)
        if (!child) return fail('unknownProcess')
        child.stop(clock)
        return
      }
      case 'ack': {
        const child = children.get(request.id)
        if (!child) return fail('unknownProcess')
        child.backlog.acknowledge(request.seq, request.offset, request.outputId, request.stdoutOffset)
        child.flow?.(true)
        if (child.exited && child.backlog.finished) {
          children.delete(request.id)
          if (!children.size) cancelIdle = clock.after(15_000, close)
        }
        return
      }
    }
  }

  function accept(socket: Socket) {
    sockets.add(socket)
    const decode = decodeFrames<Request>(request => receive(socket, request))
    socket.on('data', chunk => {
      try {
        decode(chunk)
      } catch {
        socket.destroy()
      }
    })
    socket.on('drain', flush)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      sockets.delete(socket)
      if (controller?.socket === socket) {
        controller = undefined
        for (const child of children.values()) child.flow?.(false)
      }
    })
  }

  return { path, close, closed }
}
