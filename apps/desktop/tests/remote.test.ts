import { expect, it, vi } from 'vitest'
import { hkdfSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { candidates } from '@clef/remote-bridge'
import { remoteController } from '../src/main/remote'
import type { phonePairing } from '../src/main/phone'
import type { Settings } from '../src/ports'

const helper = vi.hoisted(() => ({
  report: (_value: unknown) => {},
  start: vi.fn(),
  send: vi.fn(),
  stop: vi.fn(async () => {}),
  permissions: vi.fn(),
}))
vi.mock('@clef/remote-bridge', async (original) => ({
  ...(await original<typeof import('@clef/remote-bridge')>()),
  remoteBridge: (_path: string, notify: (event: unknown) => void) => {
    helper.report = notify
    return helper
  },
}))

it('matches the Swift device key vector', () => {
  const vectors = JSON.parse(
    readFileSync(new URL('../../../tests/remote-vectors/vectors.json', import.meta.url), 'utf8'),
  )
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i))
  expect(
    Buffer.from(hkdfSync('sha256', key, 'host', 'com.clef.remote.v1/device-key/phone', 32)).toString('base64'),
  ).toBe(vectors.auth)
})

it('filters tunnels, loopback, inactive and unrelated CGNAT addresses', () => {
  const entries = (address: string) => [
    { address, internal: false, family: 'IPv4' as const, netmask: '', mac: '', cidr: null },
  ]
  const network = {
    en0: entries('192.168.4.1'),
    utun1: entries('10.0.0.3'),
    veth9: entries('172.16.0.1'),
    en1: entries('100.64.0.3'),
    lo0: entries('127.0.0.1'),
    tailscale0: entries('100.65.1.1'),
  }
  expect(candidates({ ips: [], state: 'stopped' }, network)).toEqual([{ kind: 'lan', address: '192.168.4.1' }])
  expect(candidates({ ips: ['100.64.0.3'], state: 'running' }, network)).toContainEqual({
    kind: 'overlay',
    address: '100.64.0.3',
  })
})

it('drops stale derived keys after disconnection and filters browser and read-only devices', async () => {
  const config: Settings = {
    providerKeys: {},
    preventSleep: false,
    idleSleep: false,
    remoteControl: {
      enabled: true,
      allowedDevices: ['a', 'b', 'c'],
      stayAwake: false,
      qualityPreset: 'auto',
      port: 0,
    },
  }
  const write = vi.fn().mockRejectedValueOnce(Error('settings-changed')).mockResolvedValue(undefined)
  const devices = ['a', 'b', 'c'].map((deviceId) => ({
    host: 'mac',
    deviceId,
    name: deviceId,
    generation: 1,
    status: 'active' as const,
    access: deviceId === 'b' ? ('readOnly' as const) : ('control' as const),
  }))
  const snapshot = { type: 'desktop.phoneDevicesSnapshot' as const, revision: 0, devices, browserDevices: ['c'] }
  const result = Promise.withResolvers<unknown>()
  const remote = vi.fn(() => result.promise)
  const manager = remoteController(
    '',
    { read: async () => structuredClone(config), write },
    { remote, status: async () => snapshot } as unknown as ReturnType<typeof phonePairing>,
    vi.fn(),
  )
  manager.devices(snapshot)
  await vi.waitFor(() => expect(remote).toHaveBeenCalledWith({ kind: 'remoteSecrets', deviceIds: ['a'] }))
  manager.offline()
  result.resolve({ type: 'phone.remoteSecrets', host: 'mac', devices: [{ deviceId: 'a' }] })
  await result.promise
  await manager.configure({ qualityPreset: 'balanced' })
  expect(write).toHaveBeenCalledTimes(2)
  expect(helper.start).not.toHaveBeenCalled()
  manager.devices(snapshot)
  await vi.waitFor(() => expect(helper.start).toHaveBeenCalledOnce())
  expect(helper.start).toHaveBeenCalledWith(expect.objectContaining({ stayAwake: false, qualityPreset: 'auto' }))
  helper.stop.mockClear()
  const renamed = devices.map(d => d.deviceId === 'a' ? { ...d, name: 'iPhone 13 Pro', lastSeenAt: 123 } : d)
  manager.devices({ ...snapshot, revision: 1, devices: renamed })
  expect(manager.status().devices[0]).toMatchObject({ name: 'iPhone 13 Pro', lastSeenAt: 123 })
  expect(helper.start).toHaveBeenCalledOnce()
  expect(helper.stop).not.toHaveBeenCalled()
  manager.devices({ type: 'desktop.phoneDevicesChanged', reason: 'revoked', revision: 2, deviceId: 'a' })
  expect(helper.stop).toHaveBeenCalledOnce()
  await manager.stop()
})

it('only publishes known redacted audit messages and session telemetry', () => {
  const notify = vi.fn()
  const manager = remoteController(
    '',
    {} as Parameters<typeof remoteController>[1],
    {} as ReturnType<typeof phonePairing>,
    vi.fn(),
    notify,
  )
  helper.report({ type: 'audit', action: 'clipboardRead', content: 'sensitive' })
  helper.report({ type: 'audit', action: 'unknown' })
  expect(notify.mock.calls).toEqual([['手机读取了电脑剪贴板']])
  helper.report({ type: 'session', active: true, deviceId: 'test', features: ['files'] })
  helper.report({ type: 'telemetry', relayed: true, fps: 30, rtt: 45, stage: 'playing', codec: 'hevc' })
  expect(manager.status()).toMatchObject({ canSendFiles: true, telemetry: { route: 'WSS', fps: 30, rtt: 45, stage: 'playing', codec: 'hevc' } })
  helper.report({ type: 'session', active: false })
  expect(manager.status().telemetry).toBeUndefined()
})
