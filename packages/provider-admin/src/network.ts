import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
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

export function requiresExit(routeId: string | undefined, baseUrl?: string, driver?: string) {
  return driver === 'claude' || routeId === 'claude' || !!baseUrl && /(^|\.)anthropic\.com\.?$/i.test(new URL(baseUrl).hostname)
}

async function trace(host: string, env: Env, request: typeof providerFetch) {
  const response = await request('https://' + host + '/cdn-cgi/trace', { signal: AbortSignal.timeout(15_000) }, env)
  const text = response.ok ? await response.text() : ''
  const region = text.match(/^loc=([A-Z]{2})\s*$/m)?.[1] ?? null
  const address = text.match(/^ip=(\S+)\s*$/m)?.[1]
  return { region, ip: address && isIP(address) ? address : null }
}

export async function queryExits(env: Env, required: boolean, request = providerFetch) {
  const hosts = required ? ['api.anthropic.com', 'claude.ai'] : ['www.cloudflare.com']
  return Promise.allSettled(hosts.map(host => trace(host, env, request)))
}

export function exitRules(network?: ProviderNetwork) {
  const guard = network?.exitCheck
  if (!guard?.enabled || !guard.allowedRegions.length && !guard.allowedIps?.length) throw new AdminError('exit-required')
  return guard
}

export function evaluateExits(guard: NonNullable<ProviderNetwork['exitCheck']>, exits: Awaited<ReturnType<typeof queryExits>>) {
  const ips = guard.allowedIps ?? []
  const results = exits.map(exit => {
    if (exit.status === 'rejected') return
    const { region, ip } = exit.value
    if (!region && (guard.allowedRegions.length || guard.blockedRegions.length || !ips.length) || !ip && ips.length) return
    const matches = (code: string) => code.toUpperCase() === region
    return { region, ip, allowed: !guard.blockedRegions.some(matches) && (!guard.allowedRegions.length || guard.allowedRegions.some(matches))
      && (!ips.length || ips.includes(ip!)) }
  })
  const blocked = results.find(result => result?.allowed === false)
  if (blocked) return blocked
  if (results.includes(undefined)) throw new AdminError('exit-unavailable')
  return results[0]!
}

export async function checkExit(network: ProviderNetwork, env: Env, request = providerFetch, required = false) {
  const guard = required ? exitRules(network) : network.exitCheck
  if (!guard?.enabled) return { region: null, ip: null, allowed: true }
  if (required && !env.https_proxy) env.https_proxy = env.HTTPS_PROXY = env.http_proxy
  return evaluateExits(guard, await queryExits(env, required, request))
}

export async function providerNetwork(network: ProviderNetwork = { mode: 'system' }, required = false, parent = process.env) {
  const env = await networkEnv(network, parent).catch(error => {
    if (required) throw new AdminError('exit-unavailable')
    throw error
  })
  if (!(await checkExit(network, env, providerFetch, required)).allowed) throw new AdminError('exit-blocked')
  return env
}
