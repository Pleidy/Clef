import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'plist'
import { expect, it, onTestFinished, vi } from 'vitest'
import root from '../../../package.json' with { type: 'json' }
import builder from '../electron-builder.config'
import { desktopHandler } from '../src/main/ipc'
import { clefdPlist } from '../src/main/launchd'
import { fileSettings, phonePort } from '../src/main/settings'
import { startupHint, type Engine, type KeyRef } from '../src/ports'
import {
  bundleId, dataDirectory, isDeepLink, keychainServices, launchAgentLabel,
  productName, protocolVersion, socketName
} from '../src/resources'

it('names product resources and derives bundle metadata from the root', () => {
  expect(productName).toBe('Clef')
  expect(bundleId).toBe('com.clef.app')
  expect(dataDirectory('/home')).toBe('/home/Library/Application Support/Clef')
  expect(launchAgentLabel).toBe(`com.clef.clefd.v${protocolVersion}`)
  expect(socketName).toBe(`${launchAgentLabel}.sock`)
  for (const name of Object.values(keychainServices)) expect(name).toMatch(/^com\.clef\./)
  expect(isDeepLink('clef://settings')).toBe(true)
  expect(isDeepLink('other://settings')).toBe(false)
  expect(builder).toMatchObject({
    appId: bundleId, productName,
    protocols: [{ schemes: ['clef'] }],
    extraMetadata: { version: root.version },
    electronFuses: { runAsNode: false },
    mac: { icon: 'assets/icon.icns', notarize: false }
  })
})

it('describes a standalone bundled Node job without inheriting the Electron environment', () => {
  const resources = '/test & dev/Clef.app/Contents/Resources'
  const data = dataDirectory('/home')
  expect(builder.extraResources).toMatchObject([
    { from: 'out/native/metrics.node', to: 'metrics.node' },
    { from: '../../packages/remote-host/dist/clef-remote-host', to: 'remote/clef-remote-host' },
    { from: 'assets', to: '.', filter: ['tray.png', 'tray@2x.png'] },
    { from: process.execPath, to: 'node-runtime/bin/node' },
    { from: '../../packages/engine/dist', to: 'clefd' },
    { from: '../../packages/engine/dist/node_modules/node-pty', to: 'clefd/node_modules/node-pty' },
    { from: '../../scripts/update.pem', to: 'clefd/update.pem' },
    { from: '../../scripts/install.mjs', to: 'clefd/install.mjs' }
  ])
  const plist = clefdPlist(resources, data)
  expect(parse(plist)).toEqual({
    Label: launchAgentLabel,
    ProgramArguments: [`${resources}/node-runtime/bin/node`, `${resources}/clefd/index.js`],
    WorkingDirectory: data,
    EnvironmentVariables: { CLEF_DATA_DIR: data },
    AssociatedBundleIdentifiers: [bundleId],
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    AbandonProcessGroup: true,
    ProcessType: 'Interactive',
    MaterializeDatalessFiles: true
  })
  expect(plist).not.toMatch(/ELECTRON_RUN_AS_NODE|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|NODE_UNIQUE_ID/)
})

const page = 'file:///test/renderer/index.html'

async function shell() {
  const owner = { mainFrame: { url: page } }
  const event = { sender: owner, senderFrame: owner.mainFrame }
  const directory = await mkdtemp(join(tmpdir(), 'clef-'))
  onTestFinished(async () => {
    await rm(join(directory, 'settings.json'), { force: true })
    await rmdir(directory)
  })
  const store = fileSettings(directory)
  const secrets = new Map<string, string>()
  const keychain = {
    async set(ref: KeyRef, value: string) { secrets.set(ref.service, value) }
  }
  const engine: Engine = {
    testRelay: vi.fn(async () => ({ status: 'connected', path: 'relay', latencyMs: 17 } as const)),
    subscribeCounts: () => () => {}
  }
  const subscribeCounts = vi.fn()
  const sessions = { connect: vi.fn(), showTree: vi.fn(), show: vi.fn(), answer: vi.fn(), worktree: vi.fn(), moreHistory: vi.fn(), readOutput: vi.fn(), diff: vi.fn() }
  const handle = desktopHandler(owner, page, { sessions, store, keychain, engine, subscribeCounts })
  const call = async (body: object) => JSON.parse(await handle(event, JSON.stringify(body)))
  return { directory, owner, event, handle, call, store, secrets, keychain, engine, subscribeCounts }
}

it('blocks Anthropic service discovery without exit rules and explains unsent messages', async () => {
  const { call, store } = await shell()
  await store.write({ ...await store.read(), providers: { claude: { network: { mode: 'direct' } } } })
  using fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ id: 'model' }] }))
  const service = { id: 'svc', name: 'service', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic', models: [] }
  expect(await call({ method: 'testModels', service })).toEqual({ error: 'exit-required' })
  expect(fetch).not.toHaveBeenCalled()
  expect(await call({ method: 'testModels', service: { ...service, baseUrl: 'https://other.invalid' } })).toEqual({ value: ['model'] })
  for (const reason of ['exit-required', 'exit-blocked', 'exit-unavailable']) {
    expect(startupHint(reason, zh => zh)).toContain('消息未发出')
    expect(startupHint(reason, (_, en) => en)).toContain('Settings > Claude > Network')
  }
})

it('accepts only the owning window, its main frame and the exact trusted page', async () => {
  const { owner, event, handle, call, subscribeCounts } = await shell()
  const body = { method: 'subscribeCounts' }
  for (const sender of [
    { ...event, sender: { ...owner } },
    { ...event, senderFrame: { url: page } },
    { ...event, senderFrame: null }
  ]) {
    expect(JSON.parse(await handle(sender, JSON.stringify(body))).error).toBeDefined()
  }
  owner.mainFrame.url = page + '.other'
  expect((await call(body)).error).toBeDefined()
  owner.mainFrame.url = page
  expect(subscribeCounts).not.toHaveBeenCalled()
  await call(body)
  expect(subscribeCounts).toHaveBeenCalledOnce()
})

it('rejects open-ended requests, extra fields and credentials in relay URLs', async () => {
  const { call, secrets } = await shell()
  const password = randomUUID()
  for (const body of [
    { method: 'invoke' },
    { method: 'subscribeCounts', stream: 'private' },
    { method: 'saveRelay', address: 'ws://relay.example.com', password },
    { method: 'saveRelay', address: `wss://${password}@relay.example.com`, password }
  ]) {
    const reply = await call(body)
    expect(Boolean(reply.error)).toBe(true)
    expect(JSON.stringify(reply).includes(password)).toBe(false)
  }
  expect(secrets.size).toBe(0)
})

it('allocates a port once and persists it with sleep policies off', async () => {
  const { directory, store, call } = await shell()
  expect(await store.read()).toEqual({ providerKeys: {}, preventSleep: false, idleSleep: false })
  const allocate = vi.fn().mockResolvedValueOnce(50123)
  expect(await phonePort(store, allocate)).toBe(50123)
  expect(await phonePort(fileSettings(directory), allocate)).toBe(50123)
  expect(allocate).toHaveBeenCalledTimes(1)
  expect((await call({ method: 'preparePairing' })).value).toBe(50123)
})

it('writes only references, forwards the stored relay and keeps secrets out of IPC replies', async () => {
  const { directory, call, secrets, engine, keychain } = await shell()
  const address = 'wss://relay.example.com'
  const password = randomUUID()
  const key = randomUUID()
  const relay = { address, passwordRef: { service: keychainServices.relay, account: 'deployment' } }
  await call({ method: 'saveRelay', address, password })
  await call({ method: 'saveProviderKey', provider: 'custom', key })
  expect(secrets.get(keychainServices.relay) === password).toBe(true)
  expect(secrets.get(keychainServices.provider) === key).toBe(true)

  const file = await readFile(join(directory, 'settings.json'), 'utf8')
  expect(file.includes(password) || file.includes(key)).toBe(false)
  expect(JSON.parse(file)).toMatchObject({
    relay, providerKeys: { custom: { service: keychainServices.provider, account: 'custom' } }
  })
  expect((await call({ method: 'getSettings' })).value).toEqual({ relayAddress: address, phonePort: null })
  expect((await call({ method: 'testRelay' })).value).toEqual({ status: 'connected', path: 'relay', latencyMs: 17 })
  expect(engine.testRelay).toHaveBeenCalledWith(relay)

  keychain.set = async () => { throw new Error(password) }
  const reply = await call({ method: 'saveRelay', address, password })
  expect(Boolean(reply.error)).toBe(true)
  expect(JSON.stringify(reply).includes(password)).toBe(false)
})
