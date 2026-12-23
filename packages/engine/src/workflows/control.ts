import { once } from 'node:events'
import { chmod, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { controlSchema } from './schema.ts'

export async function controlServer(data: string, handle: (call: Exclude<z.infer<typeof controlSchema>,
  { op: 'subscribe' }>) => Promise<unknown>) {
  const path = join(data, 'com.clef.workflows.v1.sock')
  const clients = new Set<Socket>()
  const subscribers = new Set<Socket>()
  const server = createServer(socket => {
    clients.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => { clients.delete(socket); subscribers.delete(socket) })
    const lines = createInterface({ input: socket })
    lines.on('error', () => socket.destroy())
    lines.on('line', async line => {
      try {
        const call = controlSchema.parse(JSON.parse(line))
        if (call.op === 'subscribe') {
          subscribers.add(socket)
          socket.write('{"type":"changed"}\n')
        } else {
          socket.write(JSON.stringify({ value: await handle(call) }) + '\n')
        }
      } catch (error) {
        const message = error instanceof z.ZodError ? error.issues[0].message : (error as Error).message
        socket.write(JSON.stringify({ error: message }) + '\n')
      }
    })
  })
  // The writer already holds the engine socket.
  await rm(path, { force: true })
  server.listen(path)
  await once(server, 'listening')
  await chmod(path, 0o600)
  return {
    publish() {
      for (const socket of subscribers) socket.write('{"type":"changed"}\n')
    },
    async close() {
      const closed = once(server, 'close')
      server.close()
      for (const socket of clients) socket.destroy()
      await closed
    },
  }
}
