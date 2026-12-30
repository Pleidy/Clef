import { once } from 'node:events'
import { existsSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connectUnix, type Json } from '@clef/wire'
import { expect, it, vi } from 'vitest'
import { engineExtensions, type EngineContext } from '../control.ts'
import { clear, pairing, start } from './index.ts'
import { sessionOwner } from './owner.ts'
import { tailscaleBin } from './tailscale.ts'

const calls = vi.hoisted(() => [] as string[][])
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, existsSync: (path: string) => path === '/opt/homebrew/bin/tailscale' || (path !== '/usr/local/bin/tailscale' && fs.existsSync(path)) }
})
vi.mock('node:child_process', async original => {
  const cp = await original<typeof import('node:child_process')>()
  return { ...cp, execFile(bin: string, args: string[], done: (error: null, result: object) => void) {
    calls.push([bin, ...args])
    done(null, { stdout: JSON.stringify({ BackendState: 'Running', Self: {
      DNSName: 'clef.test.ts.net.', CapMap: { 'https://tailscale.com/cap/funnel': [] },
    } }) })
  } }
})

function context(directory: string): EngineContext {
  return { directory, paused: () => false, ledger: {
    store: { projection: async () => ({ state: { '/project': 'Clef' } }) },
    desktopState: () => ({ tasks: {} }),
  } as unknown as EngineContext['ledger'] }
}

it('stays off on upgrade when no connector flag is saved', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'connector-'))
  writeFileSync(join(dir.path, 'extensions.json'), JSON.stringify({ version: 1, enabled: { phone: false } }))
  const extensions = engineExtensions(context(dir.path))
  await extensions.initialize()
  expect(extensions.active.has('connector')).toBe(false)
  await extensions.close()
})

it('consumes a six-digit code once and invalidates it on the fifth failure', () => {
  const pair = pairing()
  const { code } = pair.create()
  expect(code).toMatch(/^\d{6}$/)
  for (let n = 0; n < 4; n++) expect(pair.consume('bad')).toBe(false)
  expect(pair.consume(code)).toBe(true)
  expect(pair.consume(code)).toBe(false)
  const next = pair.create()
  for (let n = 0; n < 5; n++) pair.consume('bad')
  expect(pair.consume(next.code)).toBe(false)
})

it('uses the actual worktree project and checks the entire run', () => {
  const state = {
    sessions: { s: { attemptId: 'a' } }, attempts: { a: { taskId: 't' }, b: { taskId: 'u' } },
    tasks: { t: { currentAttemptId: 'a', workspaceId: '/tree', worktree: { project: '/project' } },
      u: { currentAttemptId: 'b', workspaceId: '/other' } }, runs: { r: { taskIds: ['t', 'u'] } },
  } as unknown as Parameters<typeof sessionOwner>[0]
  expect(sessionOwner(state, { sessionId: 's' }).project).toBe('/project')
  expect(sessionOwner(state, { attemptId: 'a' }).project).toBe('/project')
  expect(sessionOwner(state, { runId: 'r' }).projects).toEqual(['/project', '/other'])
})

it('detects absolute paths, persists configuration and switches Funnel ports in order', async () => {
  expect(tailscaleBin(() => true)).toBe('/usr/local/bin/tailscale')
  expect(tailscaleBin(path => String(path).startsWith('/Applications/'))).toBe('/Applications/Tailscale.app/Contents/MacOS/Tailscale')
  using dir = mkdtempDisposableSync(join(tmpdir(), 'connector-'))
  const socket = join(dir.path, 'com.clef.connector.v1.sock')
  const file = join(dir.path, 'connector.json')
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const localPort = (probe.address() as AddressInfo).port
  probe.close()
  const runtime = await start(context(dir.path))
  async function ask(method: string, patch: Json = {}) {
    const reply = Promise.withResolvers<Json>()
    const link = await connectUnix(socket, { onMessage: reply.resolve })
    link.send({ method, patch })
    return reply.promise.finally(() => link.close())
  }
  try {
    expect(statSync(socket).mode & 0o777).toBe(0o600)
    expect(await ask('status')).toMatchObject({
      config: { funnelEnabled: false, localPort: 18443, funnelPort: 443, customOrigin: null, accessMode: 'projects' },
      tailscale: { capable: true }, projects: ['/project'],
    })
    expect(await ask('configure', { funnelEnabled: true, localPort })).toMatchObject({ url: 'https://clef.test.ts.net/mcp' })
    const endpoint = 'http://127.0.0.1:' + localPort
    expect((await fetch(endpoint + '/mcp')).status).toBe(401)
    expect(await ask('configure', { funnelPort: 8443, accessMode: 'full' })).toMatchObject({ url: 'https://clef.test.ts.net:8443/mcp' })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ funnelPort: 8443, accessMode: 'full' })
  } finally {
    await runtime.stop()
  }
  const bin = '/opt/homebrew/bin/tailscale'
  const upstream = 'http://127.0.0.1:' + localPort
  expect(calls.filter(c => c[1] === 'funnel')).toEqual([
    [bin, 'funnel', '--bg', '--https=443', upstream], [bin, 'funnel', '--https=443', 'off'],
    [bin, 'funnel', '--bg', '--https=8443', upstream], [bin, 'funnel', '--https=8443', 'off'],
  ])
  await clear(dir.path)
  expect(existsSync(file)).toBe(false)
})
