import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'

export class WorkflowError extends Error {}

export function workflowClient(directory: string, changed: () => void) {
  const path = join(directory, 'com.clef.workflows.v1.sock')
  let subscription: Socket | undefined
  let retry: NodeJS.Timeout | undefined

  function connect(call: object, receive: (line: string) => void) {
    const socket = createConnection(path)
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', chunk => {
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const line of lines) receive(line)
    })
    socket.write(JSON.stringify(call) + '\n')
    return socket
  }

  function close() {
    clearTimeout(retry)
    subscription?.destroy()
    subscription = undefined
  }

  function subscribe() {
    close()
    const socket = connect({ op: 'subscribe' }, changed)
    subscription = socket
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      if (subscription === socket) retry = setTimeout(subscribe, 1000)
    })
  }

  return {
    subscribe, close,
    request(call: object) {
      return new Promise<unknown>((resolve, reject) => {
        const socket = connect(call, line => {
          socket.end()
          const reply = JSON.parse(line)
          if (reply.error) reject(new WorkflowError(reply.error))
          else resolve(reply.value)
        })
        socket.on('error', reject)
        socket.on('close', () => reject(Error('工作流服务已断开')))
      })
    },
  }
}
