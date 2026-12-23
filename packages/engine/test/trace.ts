import { once } from 'node:events'
import { createServer, request, type IncomingMessage } from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { onTestFinished, vi } from 'vitest'

export const exitNetwork = { mode: 'direct', exitCheck: {
  enabled: true, allowedRegions: ['US'], blockedRegions: [], allowedIps: ['192.0.2.1'],
} } as const

export async function mockExit() {
  const trace = { ip: '192.0.2.1', claudeIp: '', unavailable: false, urls: [] as string[] }
  const server = createServer((req, res) => {
    if (req.url === '/v1/messages') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.flushHeaders()
    }
    if (trace.unavailable) return res.writeHead(503).end()
    const ip = req.url === '/claude.ai' && trace.claudeIp || trace.ip
    res.end('loc=US\nip=' + ip + '\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const spy = vi.spyOn(https, 'request').mockImplementation(((target: string, options: https.RequestOptions, callback: (res: IncomingMessage) => void) => {
    const { pathname, hostname } = new URL(target)
    if (pathname === '/cdn-cgi/trace') trace.urls.push(target)
    return request(url + (pathname === '/cdn-cgi/trace' ? '/' + hostname : pathname), { method: options.method, signal: options.signal }, callback)
  }) as typeof https.request)
  onTestFinished(async () => { spy.mockRestore(); await server[Symbol.asyncDispose]() })
  return { trace, url }
}
