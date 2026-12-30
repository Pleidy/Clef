import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'

const run = promisify(execFile)
export function tailscaleBin(exists = existsSync) {
  return ['/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find(exists)
}

export async function status() {
  const bin = tailscaleBin()
  if (!bin) return { state: 'Missing', dns: '', capable: false }
  const { stdout } = await run(bin, ['status', '--json'])
  const { BackendState, Self } = JSON.parse(stdout)
  const caps = [...(Self?.Capabilities ?? []), ...Object.keys(Self?.CapMap ?? {})]
  return { state: String(BackendState), dns: String(Self?.DNSName ?? '').replace(/\.$/, ''),
    capable: caps.some(key => key === 'funnel' || key.endsWith('/cap/funnel')) }
}

export async function funnel(port: number, localPort?: number) {
  const bin = tailscaleBin()
  if (!bin) throw Error('Missing Tailscale')
  const https = '--https=' + port
  await run(bin, localPort ? ['funnel', '--bg', https, 'http://127.0.0.1:' + localPort] : ['funnel', https, 'off'])
}
