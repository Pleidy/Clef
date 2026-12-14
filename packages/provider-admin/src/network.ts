import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'
import type { ProviderNetwork } from '@clef/contracts'

type Env = Record<string, string>
export class AdminError extends Error {}

async function macProxies(): Promise<{ http?: string, https?: string }> {
  if (process.platform !== 'darwin') return {}
  const { stdout } = await promisify(execFile)('/usr/sbin/scutil', ['--proxy'], { timeout: 2000 })
  function address(prefix: string) {
    const field = (name: string) => stdout.match(new RegExp('^\\s*' + prefix + name + '\\s*:\\s*(\\S+)', 'm'))?.[1]
    if (field('Enable') === '1' && field('Proxy') && field('Port')) return 'http://' + field('Proxy') + ':' + field('Port')
  }
  return { http: address('HTTP'), https: address('HTTPS') }
}

export async function networkEnv(network: ProviderNetwork, parent = process.env, system = macProxies): Promise<Env> {
  let http = '', https = ''
  if (network.mode === 'proxy') http = https = network.proxyUrl!
  if (network.mode === 'system') {
    const all = parent.all_proxy || parent.ALL_PROXY
    http = parent.http_proxy || parent.HTTP_PROXY || all || ''
    https = parent.https_proxy || parent.HTTPS_PROXY || all || ''
    if (!http && !https) {
      const detected = await system()
      http = detected.http || detected.https || ''
      https = detected.https || http
    }
  }
  const local = ['localhost', '127.0.0.1', '::1', '[::1]']
  if (network.mode === 'system') local.push(parent.no_proxy || parent.NO_PROXY || '')
  const bypass = local.filter(Boolean).join(',')
  return { HTTP_PROXY: http, http_proxy: http, HTTPS_PROXY: https, https_proxy: https,
    NO_PROXY: bypass, no_proxy: bypass, ALL_PROXY: '', all_proxy: '' }
}

export interface ProviderRequest {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  signal?: AbortSignal
}

// Node 24 routes both HTTP and CONNECT through the per-request agent. Never change the global dispatcher.
export function providerFetch(url: string, init: ProviderRequest, env: Env): Promise<Response> {
  const client = new URL(url).protocol === 'https:' ? https : http
  const agent = new client.Agent({ proxyEnv: env })
  return new Promise((resolve, reject) => {
    const request = client.request(url, { agent, method: init.method, headers: init.headers, signal: init.signal }, res => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(res.headers)) if (value) headers.set(name, String(value))
      const status = res.statusCode!
      const empty = [204, 205, 304].includes(status) || init.method === 'HEAD'
      if (empty) res.resume()
      resolve(new Response(empty ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>, { headers, status }))
    })
    request.once('error', reject)
    request.end(init.body)
  })
}

export async function checkExit(network: ProviderNetwork, env: Env, request = providerFetch) {
  const guard = network.exitCheck
  if (!guard?.enabled) return { region: null, allowed: true }
  const response = await request('https://www.cloudflare.com/cdn-cgi/trace', { signal: AbortSignal.timeout(4000) }, env)
  const region = (await response.text()).match(/^loc=([A-Z]{2})\s*$/m)?.[1]
  if (!region || !response.ok) throw new AdminError('exit-unavailable')
  const matches = (code: string) => code.toUpperCase() === region
  return { region, allowed: !guard.blockedRegions.some(matches) && (!guard.allowedRegions.length || guard.allowedRegions.some(matches)) }
}

export async function providerNetwork(network: ProviderNetwork, parent = process.env) {
  const env = await networkEnv(network, parent)
  if (!(await checkExit(network, env)).allowed) throw new AdminError('exit-blocked')
  return env
}
