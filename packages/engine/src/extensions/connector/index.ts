import { fork, type ChildProcess } from 'node:child_process'
import { randomInt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { listenUnix, type Json } from '@clef/wire'
import { z } from 'zod'
import { projects } from '../../projects/index.ts'
import type { EngineContext } from '../control.ts'
import { sessionOwner } from './owner.ts'
import { funnel, status } from './tailscale.ts'

export const id = 'connector'
export const defaultEnabled = false
const settings = z.object({
  localPort: z.int().min(1).max(65535).default(18443),
  funnelEnabled: z.boolean().default(false),
  funnelPort: z.union([z.literal(443), z.literal(8443), z.literal(10000)]).default(443),
  accessMode: z.enum(['projects', 'full']).default('projects'),
  customOrigin: z.string().refine(s => {
    if (!URL.canParse(s)) return false
    const url = new URL(s)
    return url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
  }).transform(s => new URL(s).origin).nullable().default(null),
})
type Client = { clientId: string; name: string; grants: { authorizedAt: number; lastActive: number; refreshUntil: number }[] }
type Request = Parameters<typeof sessionOwner>[1] & {
  method: string; patch?: Partial<z.output<typeof settings>>; code?: string; clientId?: string
}

export function pairing() {
  let current: { code: string; expires: number; failures: number } | undefined
  return {
    create() {
      const code = String(randomInt(1_000_000)).padStart(6, '0')
      const expires = Date.now() + 120_000
      current = { code, expires, failures: 0 }
      return { code, expires }
    },
    consume(code: string) {
      if (!current || current.expires <= Date.now()) return false
      const valid = /^\d{6}$/.test(code) && timingSafeEqual(Buffer.from(current.code), Buffer.from(code))
      if (valid || ++current.failures >= 5) current = undefined
      return valid
    },
    expires() { return current && current.expires > Date.now() ? current.expires : null },
  }
}

export async function start({ directory, ledger }: EngineContext) {
  const file = join(directory, 'connector.json')
  const credentials = join(directory, 'connector-oauth.json')
  let config = settings.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
  const codes = pairing()
  let child: ChildProcess | undefined
  let origin: string | undefined
  let published: number | undefined
  let tailscale: Awaited<ReturnType<typeof status>>
  let error = ''

  function clients(): Client[] {
    return existsSync(credentials) ? JSON.parse(readFileSync(credentials, 'utf8')) : []
  }
  function connections() {
    return clients().flatMap(({ clientId, name, grants }) => {
      const live = grants.filter(g => g.refreshUntil > Date.now())
      return live.length ? [{ clientId, name, authorizedAt: Math.min(...live.map(g => g.authorizedAt)),
        lastActive: Math.max(...live.map(g => g.lastActive)) }] : []
    })
  }
  async function stopChild() {
    if (!child) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
  async function shutdown() {
    try {
      if (published) await funnel(published)
      published = undefined
    } finally {
      await stopChild()
    }
  }
  async function sync() {
    error = ''
    tailscale = await status().catch(() => ({ state: 'Offline', capable: false, dns: '' }))
    const { funnelEnabled, funnelPort, localPort, customOrigin } = config
    const dns = tailscale.state === 'Running' && tailscale.dns
    const external = customOrigin ?? (funnelEnabled && dns ? 'https://' + dns + (funnelPort === 443 ? '' : ':' + funnelPort) : undefined)
    try {
      if (origin !== external || published && (!funnelEnabled || published !== funnelPort)) await shutdown()
      if (!external) {
        if (funnelEnabled) error = 'tailscale'
        return
      }
      if (!child) {
        const built = new URL('./connector-http.js', import.meta.url)
        const entry = existsSync(built) ? built : new URL(import.meta.resolve('@clef/mcp/http'))
        const worker = fork(entry, [directory, external, String(localPort)], {
          execPath: process.execPath, execArgv: [], env: { ...process.env, CLEF_DATA_DIR: directory },
        })
        child = worker
        const exited = once(worker, 'exit').then(() => {
          child = undefined
          origin = undefined
          return false
        })
        if (!await Promise.race([once(worker, 'message'), exited])) throw Error('HTTP')
        origin = external
      }
      if (funnelEnabled && !published) {
        await funnel(funnelPort, localPort)
        published = funnelPort
      }
    } catch {
      error = origin ? 'funnel' : 'http'
      await stopChild()
    }
  }
  async function catalog() {
    const { list } = await projects(ledger.store, ledger.desktopState(), directory)
    return { projects: list.map(p => p.projectId), accessMode: config.accessMode }
  }
  async function handle(request: Request): Promise<Json> {
    const { method, patch, clientId } = request
    switch (method) {
      case 'projects': return catalog()
      case 'sessionOwner': return sessionOwner(ledger.desktopState(), request)
      case 'consumeCode': return codes.consume(request.code!)
      case 'createCode': return codes.create()
      case 'configure': {
        const next = settings.safeParse({ ...config, ...patch })
        if (!next.success) return { error: 'config' }
        const restart = next.data.localPort !== config.localPort
        config = next.data
        writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
        if (restart) await shutdown()
        await sync()
        break
      }
      case 'refresh': await sync(); break
      case 'revokeClient':
      case 'revokeAll': {
        const target = method === 'revokeClient' ? clientId : undefined
        if (child) {
          const done = once(child, 'message')
          child.send({ clientId: target })
          await done
        } else {
          writeFileSync(credentials, JSON.stringify(clients().filter(c => target && c.clientId !== target)), { mode: 0o600 })
        }
        break
      }
    }
    return { config, tailscale, error, running: !!origin, url: origin ? origin + '/mcp' : null,
      clients: connections(), expires: codes.expires(), ...await catalog() }
  }
  let pending = Promise.resolve()
  const socket = await listenUnix(join(directory, 'com.clef.connector.v1.sock'), {
    onSession() {},
    onMessage(data, link) {
      pending = pending.then(async () => { link.send(await handle(data as Request)) }).catch(() => link.close())
    },
  })
  pending = sync()
  return {
    connected: () => connections().length,
    ready() {}, subscribe() {}, unsubscribe() {},
    async manage() { return false },
    async stop() {
      await socket.close()
      await pending
      await shutdown()
    },
  }
}

export async function clear(directory: string) {
  for (const name of ['connector.json', 'connector-oauth.json']) rmSync(join(directory, name), { force: true })
}
