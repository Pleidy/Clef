import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectWebSocket, Pairing, versions, type Check } from '@clef/wire'
import { expect, it, vi } from 'vitest'
import { registerProjectMcp } from '../src/main/integrations'
import { phoneCatalog } from '../src/main/management'
import { fileSettings } from '../src/main/settings'
import { phonePairing } from '../src/main/phone'
import { localFile, parseRoute } from '../src/main/routes'
import { startEngine } from '../../../packages/engine/src/server.ts'
import { DirectInvite, PhoneCatalog } from '@clef/contracts'
import { shellLink } from '../src/main/link'
import { shellActions, shellRequest } from '../src/main/shell'
import { mcpName, scheme } from '../src/resources'
import type { DesktopApi, PairState } from '../src/ports'

it('limits deep links and terminal calls to product routes and named operations', () => {
  for (const href of ['clef://session/s-123', 'file:///tmp/my%20file.ts#L12-L34', 'https://example.com/'])
    expect(shellRequest.safeParse({ method: 'openLink', href }).success).toBe(true)
  expect(localFile('file:///tmp/my%20file.ts#L12-L34')).toBe('/tmp/my file.ts')
  expect(localFile('file://server/tmp/my.ts')).toBeUndefined()
  expect(localFile('file://user:pass@/tmp/a.ts')).toBeUndefined()
  expect(parseRoute(scheme + '://session/s-123')).toEqual({ panel: 'session', sessionId: 's-123' })
  expect(parseRoute(scheme + '://session/s-123?turn=t-1')).toEqual({ panel: 'session', sessionId: 's-123', turnId: 't-1' })
  expect(parseRoute(scheme + '://decision/o_1')).toEqual({ panel: 'inbox', resultId: 'o_1' })
  for (const url of ['other://session/id', scheme + '://session/id?next=file', scheme + '://decision/id/approve']) {
    expect(parseRoute(url)).toBeUndefined()
  }
  const open = { kind: 'open', cols: 132, rows: 42 }
  expect(shellRequest.safeParse({ method: 'terminal', action: open }).success).toBe(true)
  for (const extra of [{ cwd: '/' }, { file: '/bin/sh' }, { env: {} }, { cols: 0 }]) {
    expect(shellRequest.safeParse({ method: 'terminal', action: { ...open, ...extra } }).success).toBe(false)
  }
})

const electron = vi.hoisted(() => ({
  app: { isPackaged: false },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on: vi.fn(), removeListener: vi.fn(), invoke: async () => '{}' },
}))
vi.mock('electron', () => electron)

function actions(directory: string) {
  return shellActions(directory, fileSettings(directory), undefined!, undefined!, undefined!, undefined!,
    vi.fn(), vi.fn(), zh => zh, undefined!, undefined!)
}

it('reveals regular local files without executing them or following symlinks', async () => {
  using dir = mkdtempDisposableSync('/tmp/sh-links-')
  const { dispatch } = actions(dir.path)
  const files = ['a.command', 'b.sh', 'c.ts'].map(name => join(dir.path, name))
  for (const file of files) writeFileSync(file, '', { mode: 0o755 })
  const link = join(dir.path, 'link')
  symlinkSync(files[0], link)
  for (const file of [...files, link]) await dispatch({ method: 'openLink', href: pathToFileURL(file).href })
  expect(electron.shell.showItemInFolder.mock.calls).toEqual(files.map(file => [file]))
  expect(electron.shell.openPath).not.toHaveBeenCalled()
})

it('returns the active data directory and development and packaged integration paths', async () => {
  using dir = mkdtempDisposableSync('/tmp/sh-paths-')
  const { dispatch } = actions(dir.path)
  const request = shellRequest.parse({ method: 'integrationPaths' })
  const dist = join(import.meta.dirname, '../../../packages/engine/dist')
  expect(await dispatch(request)).toEqual({
    resourcesDir: dist, dataDir: dir.path, cliPath: join(dist, 'cli.js'), nodePath: 'node', mcpPath: join(dist, 'mcp.js'),
  })
  const resources = join(dir.path, 'Clef.app/Contents/Resources')
  const original = process.resourcesPath
  try {
    electron.app.isPackaged = true
    Object.assign(process, { resourcesPath: resources })
    expect(await dispatch(request)).toEqual({
      resourcesDir: resources, dataDir: dir.path, cliPath: join(resources, 'clefd/clef'),
      nodePath: join(resources, 'node-runtime/bin/node'), mcpPath: join(resources, 'clefd/mcp.js'),
    })
  } finally {
    electron.app.isPackaged = false
    Object.assign(process, { resourcesPath: original })
  }
})

it('only notifies the watched external session without forwarding the ID', async () => {
  await import('../src/preload/index')
  const api: DesktopApi = electron.contextBridge.exposeInMainWorld.mock.calls[0][1]
  const changed = vi.fn()
  const stop = api.watchExternal('A', changed)
  const [channel, receive] = electron.ipcRenderer.on.mock.calls[0]
  expect(channel).toBe('externalChanged')
  receive({}, JSON.stringify('B'))
  expect(changed).not.toHaveBeenCalled()
  receive({}, JSON.stringify('A'))
  expect(changed.mock.calls).toEqual([[]])
  stop()
})

it('registers MCP once in the selected project and keeps the existing entries', async () => {
  using dir = mkdtempDisposableSync('/tmp/sh-mcp-')
  const file = join(dir.path, '.mcp.json')
  const existing = { command: 'example' }
  writeFileSync(file, JSON.stringify({ mcpServers: { existing } }))
  for (const driver of ['codex', 'claude'] as const) {
    const add = () => registerProjectMcp(dir.path, driver, process.execPath, '/test/mcp.js', dir.path)
    expect(await add()).toBe(true)
    expect(await add()).toBe(false)
  }
  expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers).toMatchObject({ existing, [mcpName]: { args: ['/test/mcp.js'] } })
  expect(readFileSync(join(dir.path, '.codex/config.toml'), 'utf8')).toContain('[mcp_servers.' + mcpName + ']')
})

let invite: DirectInvite
vi.mock('qrcode-generator', () => ({ default: () => ({
  addData(value: string) {
    invite = DirectInvite.parse(JSON.parse(Buffer.from(decodeURIComponent(value.split('#')[1]), 'base64').toString()))
  },
  make() {}, createSvgTag() { return '<svg/>' },
}) }))
vi.mock('node:os', async original => ({
  ...await original<typeof import('node:os')>(),
  networkInterfaces: () => ({ local: [{ address: '127.0.0.1', family: 'IPv4', internal: false }] }),
}))
const saved = vi.hoisted(() => new Map<string, string>())
vi.mock('@clef/keychain', async original => ({
  ...await original<typeof import('@clef/keychain')>(),
  macKeychain: () => ({
    async set(ref: { account: string }, secret: string) { saved.set(ref.account, secret) },
    async get(ref: { account: string }) {
      if (!saved.has(ref.account)) throw Error('missing key')
      return saved.get(ref.account)!
    },
  }),
}))

it('pairs over an isolated encrypted socket after both confirmations and the phone receipt', async () => {
  using dir = mkdtempDisposableSync('/tmp/sh-phone-')
  const mac = Promise.withResolvers<Extract<PairState, { kind: 'verify' }>>()
  const mobile = Promise.withResolvers<Check>()
  const server = await startEngine(dir.path)
  const device = phonePairing(dir.path, event => { if (event.kind === 'verify') mac.resolve(event) })
  const updates:unknown[]=[]
  const shell=shellLink(dir.path,()=>{},()=>{},undefined,undefined,event=>updates.push(event))
  shell.start()
  let receipt: string | undefined
  try {
    await vi.waitFor(()=>expect(updates).toMatchObject([{type:'desktop.phoneDevicesSnapshot',revision:0,devices:[],browserDevices:[]}]))
    expect(await device.devices({ projects: [], profiles: [{ routeId: 'codex' }] })).toEqual([])
    await device.start()
    expect(invite.name).toBe((await import('node:os')).hostname())
    const phone = new Pairing({ role: 'phone', invitationKey: Buffer.from(invite.invitationKey, 'base64'),
      onCheck: mobile.resolve, async save(key) { receipt = key.toString('base64') } })
    const initial = Promise.withResolvers<void>()
    const confirmed = Promise.withResolvers<void>()
    const link = connectWebSocket(invite.candidates[0].address, {
      phoneId: 'phone', macId: invite.host, pairing: phone, onMessage(value) {
        if (!value || typeof value !== 'object' || !('type' in value)) return
        if (value.type === 'phone.summary' && 'more' in value && !value.more) initial.resolve()
        if (value.type === 'phone.probe') confirmed.resolve()
      },
    })
    const [left, right] = await Promise.all([mac.promise, mobile.promise])
    expect(left.code === right.code).toBe(true)
    device.confirm(left.code)
    expect(saved.size).toBe(0)
    right.confirm()
    const session = await link
    session.send({ type: 'hello', client: 'mobile', versions })
    await initial.promise
    expect(saved.has(invite.host + '/phone')).toBe(false)
    session.send({ type: 'phone.probe' })
    await confirmed.promise
    expect(!!receipt && saved.get(invite.host + '/phone') === receipt).toBe(true)
    expect(await device.devices()).toEqual(['phone'])
    expect(await device.manage({ kind: 'readOnly', deviceId: 'phone' })).toMatchObject([{ access: 'readOnly' }])
    await session.closed
    expect(await device.manage({ kind: 'revoke', deviceId: 'phone' })).toEqual([])
    await vi.waitFor(()=>expect(updates.slice(1)).toMatchObject([
      {revision:1,reason:'activated'}, {revision:2,reason:'readOnly'}, {revision:3,reason:'revoked'}
    ]))
  } finally {
    shell.close()
    device.close()
    await server.close()
  }
})

it('reads preview profiles with CLI defaults and publishes both Antigravity choices under agy', async () => {
  using dir = mkdtempDisposableSync('/tmp/profiles-')
  const profile = { id: 'default', alias: '默认' }
  writeFileSync(join(dir.path, 'settings.json'), JSON.stringify({ providers: {
    opencode: { modelProfiles: [{ ...profile, model: '', effort: '' }] },
    antigravity: { modelProfiles: [profile, { id: 'deep', alias: '深度', effort: 'high' }] },
  } }))
  const settings = await fileSettings(dir.path).read()
  expect(settings.providers?.opencode?.modelProfiles).toEqual([profile])
  const { profiles } = PhoneCatalog.parse(phoneCatalog(settings, []))
  expect(profiles.filter(p => p.routeId === 'agy').map(p => p.profile)).toEqual(['默认', '深度'])
})

it('publishes the default and configured conflict policies with the project', () => {
  const settings = { providerKeys: {}, preventSleep: false, idleSleep: false, project: '/demo' }
  expect(phoneCatalog(settings, []).projects[0]).toMatchObject({ isolation: 'auto', conflictPolicy: 'parallel' })
  const projects = [{ projectId: '/demo', name: 'Demo' }]
  expect(phoneCatalog({ ...settings, workspaceConflictPolicy: 'queue' }, projects).projects)
    .toMatchObject([{ isolation: 'auto', conflictPolicy: 'queue', name: 'Demo' }])
})

it('keeps local management and the other phone available after a port collision and a missing key', async () => {
  using dir = mkdtempDisposableSync('/tmp/sh-direct-')
  await using occupied = createServer().listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  const { port } = occupied.address() as import('node:net').AddressInfo
  const host = 'test-mac'
  const key = randomBytes(32)
  saved.set(host, randomBytes(32).toString('hex'))
  saved.set(host + '/good', key.toString('base64'))
  writeFileSync(join(dir.path, 'phones.json'), JSON.stringify({ host, address: '127.0.0.1', port,
    devices: ['bad', 'good'].map(deviceId => ({ host, deviceId, name: deviceId, status: 'active', access: 'control', generation: 1 })),
  }))
  const engine = await startEngine(dir.path)
  const phone = phonePairing(dir.path, () => {})
  try {
    expect(await phone.status()).toMatchObject({ port, listenError: { code: 'EADDRINUSE', port }, missingKeys: ['bad'], browserDevices: [] })
    const repaired = await phone.status({ kind: 'listen', address: '127.0.0.1' })
    expect(repaired.port).not.toBe(port)
    const link = await connectWebSocket('ws://127.0.0.1:' + repaired.port, {
      macId: host, phoneId: 'good', key, onMessage() {},
    })
    link.close()
  } finally {
    await engine.close()
    saved.clear()
  }
})

it('publishes only the custom profile when Gemini is already a route', () => {
  const settings = { providerKeys: {}, preventSleep: false, idleSleep: false, customProviders: [
    { id: 'gemini', name: 'Proxy', protocol: 'openai-chat' as const, baseUrl: 'https://example.invalid', defaultModel: 'custom' },
  ] }
  expect(phoneCatalog(settings, []).profiles.filter(p => p.routeId === 'gemini')).toEqual([{ routeId: 'gemini', model: 'custom' }])
})
