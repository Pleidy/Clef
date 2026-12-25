import { openChannel, proof } from './channel.ts'
import type { Listener } from '@clef/wire'

export type Health = { status: 'connected'; latencyMs: number } |
  { status: 'connecting' } | { status: 'error'; reason: 'network' | 'auth' | 'device' }

export interface Registration {
  address: string
  root: string
  roomId: string
  deviceId: string
  pairKey?: Buffer
  revoke?: number
  listener: Listener
  ready(deploymentId: string, revokedThrough: number): void
  revoked(generation: number): void
  status(health: Health): void
}

export function register(options: Registration) {
  const { roomId, deviceId, root } = options
  let stopped = false
  let retry: NodeJS.Timeout | undefined
  let stopSocket: () => void
  let delay = 250
  let channel: ReturnType<typeof openChannel> | undefined
  const closing = new Set<Promise<void>>()

  function detach() {
    if (!channel) return
    const job = channel.close()
    channel = undefined
    closing.add(job)
    void job.then(() => closing.delete(job))
  }

  function connect() {
    const start = performance.now()
    const socket = new WebSocket(options.address)
    let closed = false
    let deploymentId: string | undefined
    let sessionId: string | undefined
    let readyAt: number | undefined
    const timeout = setTimeout(fail, 10_000)
    const send = (value: object) => {
      if (!closed && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value))
    }

    function fail() {
      if (closed) return
      closed = true
      clearTimeout(timeout)
      detach()
      socket.close()
      if (stopped) return
      if (readyAt && performance.now() - readyAt >= 30_000) delay = 250
      options.status({ status: 'error', reason: deploymentId && !readyAt ? 'auth' : 'network' })
      if (stopped) return
      retry = setTimeout(connect, delay * (0.5 + Math.random() / 2))
      delay = Math.min(delay * 2, 30_000)
    }
    stopSocket = fail
    socket.onerror = fail
    const ended=new Promise<void>(resolve=>{
      socket.onclose=()=>{fail();resolve()}
    })
    closing.add(ended)
    void ended.then(()=>closing.delete(ended))
    socket.onmessage = ({ data }) => {
      if (closed) return
      try {
        const msg = JSON.parse(data)
        if (!deploymentId) {
          if (msg.type !== 'challenge' || typeof msg.deploymentId !== 'string' || typeof msg.nonce !== 'string') return fail()
          deploymentId = String(msg.deploymentId)
          send({ type: 'auth', role: 'computer', deploymentId, roomId, deviceId,
            proof: proof(root, 'auth', deploymentId, roomId, deviceId, 'computer', msg.nonce) })
        } else if (!readyAt) {
          if (msg.type !== 'ready' || msg.role !== 'computer' || !Number.isSafeInteger(msg.revokedThrough)) return fail()
          readyAt = performance.now()
          clearTimeout(timeout)
          options.status({ status: 'connected', latencyMs: Math.round(readyAt - start) })
          if (options.revoke !== undefined) send({ type: 'revoke', generation: options.revoke })
          else options.ready(deploymentId, msg.revokedThrough)
        } else if (options.revoke !== undefined) {
          if (msg.type === 'revoked' && Number.isSafeInteger(msg.revokedThrough) && msg.revokedThrough >= options.revoke) {
            options.revoked(msg.revokedThrough)
          }
        } else if (msg.type === 'peer') {
          detach()
          sessionId = msg.online ? msg.sessionId : undefined
          if (!sessionId) return
          if (!options.pairKey) return fail()
          const id = sessionId
          channel = openChannel(id, roomId, deviceId, options.pairKey, options.listener,
            (ciphertext, lane) => send({ type: 'frame', sessionId: id, lane, ciphertext }), fail)
        } else if (msg.type === 'frame' && channel && msg.sessionId === sessionId && (msg.lane === 'control' || msg.lane === 'bulk')) {
          channel.receive(msg.ciphertext, msg.lane)
        } else fail()
      } catch {
        fail()
      }
    }
  }

  connect()
  return {
    async close() {
      stopped = true
      clearTimeout(retry)
      stopSocket()
      await Promise.all(closing)
    },
  }
}
