import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { networkInterfaces } from 'node:os'
import { isIP } from 'node:net'
import { existsSync } from 'node:fs'

type Probe = { ips: string[]; state: 'running' | 'stopped' | 'missing' | 'denied' | 'failed' | 'timeout' }
export function tailscale(): Promise<Probe> {
  const path = [
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ].find((p) => existsSync(p))
  if (!path) return Promise.resolve({ ips: [], state: 'missing' })
  return new Promise((resolve) => {
    const child = spawn(path, ['status', '--json'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '',
      denied = false
    function signal(sig: NodeJS.Signals) {
      if (child.pid)
        try {
          process.kill(-child.pid, sig)
        } catch {
          /* already exited */
        }
    }
    const timeout = setTimeout(() => {
      resolve({ ips: [], state: 'timeout' })
      signal('SIGTERM')
      setTimeout(() => signal('SIGKILL'), 500).unref()
    }, 3500)
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      if (output.length < 8 * 1024 * 1024) output += chunk
      else signal('SIGKILL')
    })
    child.stderr.on('data', (chunk) => {
      denied ||= /permission|denied/i.test(String(chunk))
    })
    child.once('error', () => {
      clearTimeout(timeout)
      resolve({ ips: [], state: 'failed' })
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (!code)
        try {
          const status = JSON.parse(output)
          if (status.BackendState !== 'Running' || status.Self?.Online === false)
            return resolve({ ips: [], state: 'stopped' })
          return resolve({
            ips: Array.isArray(status.TailscaleIPs)
              ? status.TailscaleIPs.filter((a: unknown) => typeof a === 'string' && tailAddress(a))
              : [],
            state: 'running',
          })
        } catch {
          /* invalid status */
        }
      resolve({ ips: [], state: denied ? 'denied' : 'failed' })
    })
  })
}
function tailAddress(a: string) {
  return isIP(a) && (/^fd7a:115c:a1e0:/i.test(a) || /^100\.(6[4-9]|[789]\d|1[01]\d|12[0-7])\./.test(a))
}
export function candidates(probe: Probe, interfaces = networkInterfaces()) {
  const addresses = new Map<string, 'lan' | 'overlay'>()
  for (const [name, entries] of Object.entries(interfaces)) {
    const tail = /^tailscale/i.test(name) || entries?.some((e) => /^fd7a:115c:a1e0:/i.test(e.address))
    for (const { address, internal } of entries ?? []) {
      if (internal || !isIP(address)) continue
      if (tailAddress(address)) {
        if (tail && probe.state === 'missing') addresses.set(address, 'overlay')
        continue
      }
      if (/^(bridge\d|utun|ipsec|ppp|tun|tap|wg|docker|br-|veth|virbr|vmnet|vboxnet|tailscale)/i.test(name))
        continue
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) addresses.set(address, 'lan')
    }
  }
  for (const address of probe.ips) if (tailAddress(address)) addresses.set(address, 'overlay')
  return Array.from(addresses, ([address, kind]) => ({ address, kind }))
}

type Event =
  | { type: 'listening'; port: number }
  | { type: 'session'; active: boolean; deviceId?: string; features?: string[] }
  | { type: 'permissions'; screen: boolean; speech: boolean; accessibility: boolean }
  | { type: 'relayAuthRequest'; requestId: string; deviceId: string; deploymentId: string; nonce: string }
  | { type: 'offline'; fused: boolean }
  | { type: 'audit'; action: string }
  | {
      type: 'telemetry'
      stage?: string
      codec?: string
      fps?: number
      rtt?: number
      relayed?: boolean
      udp?: boolean
      transferBytes?: number
      transferSize?: number
    }

function settleExit(child: ReturnType<typeof spawn>, graceful: boolean) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise<void>(resolve => {
    const terminate = () => {
      try { child.kill('SIGKILL') } catch { /* already exited */ }
    }
    const finish = () => {
      child.off('close', finish)
      child.off('error', finish)
      clearTimeout(kill)
      clearTimeout(deadline)
      resolve()
    }
    const kill = graceful ? setTimeout(terminate, 700) : undefined
    const deadline = setTimeout(finish, graceful ? 1500 : 500)
    child.once('close', finish)
    child.once('error', finish)
    if (graceful) {
      try { child.stdin?.end('{"type":"shutdown"}\n') } catch { terminate() }
    } else terminate()
  })
}

export function remoteBridge(path: string, event: (value: Event) => void) {
  let current: ReturnType<typeof launch> | undefined
  let timer: NodeJS.Timeout | undefined
  let configuration: object | undefined
  let failures = 0
  const env = { ...process.env }
  delete env.CLEF_RELAY_SECRET
  const probes = new Set<ReturnType<typeof spawn>>()
  function launch() {
    const child = spawn(path, [], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    const started = Date.now()
    child.stdin.on('error', () => child.kill())
    child.on('error', () => child.kill())
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (child !== current) return
      try {
        event(JSON.parse(line))
      } catch {
        child.kill()
      }
    })
    child.once('close', () => {
      if (current !== child) return
      current = undefined
      if (Date.now() - started > 60000) failures = 0
      const fused = ++failures >= 5
      if (!fused && configuration)
        timer = setTimeout(
          () => {
            timer = undefined
            if (configuration) start(configuration)
          },
          Math.min(8000, 400 * 2 ** (failures - 1)),
        )
      event({ type: 'offline', fused })
    })
    return child
  }
  function send(command: object) {
    current?.stdin.write(JSON.stringify(command) + '\n')
  }
  function start(config: object) {
    configuration = config
    if (timer || failures >= 5) return
    current ??= launch()
    send(config)
    send({ type: 'checkPermissions' })
  }
  async function stop() {
    clearTimeout(timer)
    timer = undefined
    configuration = undefined
    failures = 0
    const child = current
    current = undefined
    const stopping = Array.from(probes, probe => settleExit(probe, false))
    if (child) stopping.push(settleExit(child, true))
    await Promise.all(stopping)
  }
  return {
    start,
    send,
    stop,
    permissions(permission?: string) {
      const command = { type: permission ? 'requestPermissions' : 'checkPermissions', permission }
      if (current) return send(command)
      const child = spawn(path, [], { env, stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000 })
      probes.add(child)
      child.once('close', () => probes.delete(child))
      child.on('error', () => {
        probes.delete(child)
        event({ type: 'offline', fused: true })
      })
      child.stdin.on('error', () => child.kill())
      createInterface({ input: child.stdout }).on('line', (line) => {
        try {
          const value = JSON.parse(line)
          if (value.type === 'permissions') event(value)
        } catch {
          child.kill()
        }
      })
      child.stdin.end(JSON.stringify(command) + '\n')
    },
  }
}
