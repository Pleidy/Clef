import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import type { TriggerItem } from '../ports'

type Push = { type: 'changed' } | { type: 'pending'; event: TriggerItem } | { type: 'notify'; title: string; body: string }

export function triggerClient(directory: string, receive: (push: Push) => void) {
  let subscription: Socket | undefined
  function connect<T>(call: object, handle: (message: T) => void) {
    const socket = createConnection(join(directory, 'com.clef.triggers.v1.sock'))
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      for (const line of lines) handle(JSON.parse(line))
    })
    socket.write(JSON.stringify(call) + '\n')
    return socket
  }

  return {
    request(call: object) {
      return new Promise<unknown>((resolve, reject) => {
        const socket = connect<{ value: unknown; error?: string }>(call, reply => {
          socket.end()
          if (reply.error) reject(Error(reply.error))
          else resolve(reply.value)
        })
        socket.on('error', reject)
        socket.on('close', () => reject(Error('事件监听服务已断开')))
      })
    },
    subscribe() {
      subscription?.destroy()
      const socket = connect({ op: 'events.subscribe' }, receive)
      socket.on('error', () => socket.destroy())
      subscription = socket
    },
    close() { subscription?.destroy() },
  }
}
