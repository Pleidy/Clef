import { expect, it, vi } from 'vitest'
import { remoteBridge, tailscale } from '../src/index.ts'

vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('node:child_process', async original => {
  const { spawn } = await original<typeof import('node:child_process')>()
  return {
    spawn: (path: string, args: string[], options: import('node:child_process').SpawnOptions) =>
      path === '/opt/homebrew/bin/tailscale'
        ? spawn(process.execPath, ['-e', 'console.log(JSON.stringify({ BackendState: "Running", TailscaleIPs: null }))'], options)
        : spawn(path, args, options),
  }
})

it('stops immediately after launching a missing permission probe and host', async () => {
  const bridge = remoteBridge('/missing/clef-remote-host', () => {})
  bridge.permissions()
  bridge.start({})
  await bridge.stop()
}, 2000)

it('reports a running Tailscale backend with a null address list', async () => {
  expect(await tailscale()).toEqual({ ips: [], state: 'running' })
})
