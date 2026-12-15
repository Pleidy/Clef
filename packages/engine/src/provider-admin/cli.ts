import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { type Driver, type ProviderInspection, type QuotaWindow } from '@clef/contracts'
import { claude, codex } from '@clef/providers'
import {
  AdminError, authEnvironment, launchAuth, cliCatalog, endpointCatalog, environmentConfigured, gatewayGrant, installSource,
  nativeRoot, providerNetwork, readConfig, type AuthMode,
} from '@clef/provider-admin'
import { agyQuota } from '@clef/usage'
import { createProviderEnvironment } from '../provider-env/index.ts'
import type { adminSettings } from './settings.ts'

// Capture the gateway key before writer startup removes it from the child environment.
const agyGatewayKey = process.env.AGY_LLM_GATEWAY_API_KEY
const statuses: Record<Driver, string[]> = {
  codex: ['login', 'status'], claude: ['auth', 'status'], agy: ['usage'], opencode: ['auth', 'list'],
  pi: ['--list-models'], dsh: ['--profile', 'headless', '--dump-config'],
}
const logins: Record<Driver, string[]> = {
  codex: ['login'], claude: ['auth', 'login'], opencode: ['auth', 'login'], agy: [], pi: [], dsh: ['--profile', 'tui'],
}
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'"

export function cliAdmin(directory: string, home: string, settings: ReturnType<typeof adminSettings>) {
  const cli = createProviderEnvironment()
  const agyEnv = { ...process.env, AGY_LLM_GATEWAY_API_KEY: agyGatewayKey }
  let openCodeVersion: string | undefined
  const quotas = new Map<Driver, QuotaWindow[]>()
  function root(driver: Driver, mode: AuthMode, native = false) {
    return native || mode === 'native_env' || !['codex', 'claude'].includes(driver)
      ? nativeRoot(driver, home) : join(directory, 'providers', driver)
  }
  async function launch(driver: Driver, native = false) {
    const { network, authMode } = settings.profile(driver)
    const stateDir = root(driver, authMode, native)
    const net = await providerNetwork(network ?? { mode: 'system' })
    const { env, secretEnvKey } = await launchAuth(driver, authMode, stateDir, home, driver === 'agy' ? agyEnv : process.env)
    return { env: { ...net, ...env }, stateDir, authMode, secretEnvKey }
  }
  async function run(file: string, args: string[], env: Record<string, string>) {
    const output = await cli.probe(file, args, env)
    if (!output || output.exitCode !== 0) throw new AdminError('probe-failed')
    return output.stdout
  }
  async function installEnv(driver: Driver) {
    const resolved = await cli.resolve(directory, driver, true)
    const network = settings.profile(driver).network ?? { mode: 'system' }
    const base = resolved?.env ?? (await cli.search(directory, driver)).env
    const env = { ...base, ...await providerNetwork(network) }
    const source = resolved ? await installSource(resolved.file) : null
    return { env, source, run: (file: string, args: string[]) => run(file, args, env) }
  }
  async function versionOf(resolved: { file: string; env: Record<string, string> }) {
    const version = await cli.probe(resolved.file, ['--version'], resolved.env)
    return version?.stdout.match(/\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?/)?.[0]
  }
  async function inspect(driver: Driver, refresh = true): Promise<ProviderInspection> {
    const { authMode, network } = settings.profile(driver)
    const resolved = await cli.resolve(directory, driver, refresh)
    const stateDir = root(driver, authMode)
    const status: ProviderInspection = { driver, installed: !!resolved, version: null, source: null, environmentConfigured: false,
      authorized: null, modelUsable: null, updatedAt: Date.now() }
    if (resolved) {
      status.source = await installSource(resolved.file)
      status.version = await versionOf(resolved) ?? null
    }
    if (driver === 'opencode') openCodeVersion = status.version ?? undefined
    if (authMode === 'gateway') {
      const grant = await gatewayGrant(home)
      status.environmentConfigured = !!grant
      status.authorized = grant ? (await endpointCatalog(driver, { ...grant, protocol: 'anthropic', credentialType: 'bearer' },
        grant.token, {})).authorized : false
      return status
    }
    const auth = await authEnvironment(driver, authMode, stateDir, home, driver === 'agy' ? agyEnv : process.env)
    status.environmentConfigured = environmentConfigured(driver, auth)
    if (authMode === 'native_env' && driver === 'claude') {
      const config = await readConfig(join(stateDir, 'settings.json'))
      status.environmentConfigured ||= !!(config.apiKeyHelper || config.env?.ANTHROPIC_BASE_URL ||
        config.env?.ANTHROPIC_AUTH_TOKEN || config.env?.ANTHROPIC_API_KEY)
    }
    if (!resolved) return status
    if (driver === 'dsh') return { ...status, authorized: null }
    const env = { ...resolved.env, ...await providerNetwork(network ?? { mode: 'system' }), ...auth }
    const result = await cli.probe(resolved.file, statuses[driver], env)
    if (!result) return status
    if (driver === 'codex') status.authorized = codex.login(result)
    if (driver === 'claude') status.authorized = claude.login(result)
    if (driver === 'agy') {
      const records = agyQuota(result.stdout, status.updatedAt)
      if (records.length) quotas.set(driver, records)
      if (records.length && result.exitCode === 0) status.authorized = true
      else if (/authentication required|unauthenticated|login required|not logged in/i.test(result.stderr + result.stdout)) status.authorized = false
    }
    if (driver === 'opencode') status.environmentConfigured ||= /[1-9]\d* credentials?|●|✓/.test(result.stdout)
    if (driver === 'pi') status.environmentConfigured ||= /^\S+\s+\S+\s+\d/m.test(result.stdout)
    return status
  }
  return {
    launch, inspect, installEnv, quotas,
    async openCodeVersion() {
      if (!openCodeVersion) {
        const resolved = await cli.resolve(directory, 'opencode')
        if (resolved) openCodeVersion = await versionOf(resolved)
      }
      return openCodeVersion
    },
    async login(driver: Driver) {
      const resolved = await cli.resolve(directory, driver)
      if (!resolved) throw new AdminError('missing-cli')
      const { authMode, network } = settings.profile(driver)
      const dir = root(driver, authMode)
      const env = await authEnvironment(driver, 'oauth', dir, home)
      const proxy = await providerNetwork(network ?? { mode: 'system' })
      if (network && network.mode !== 'system') Object.assign(env, proxy)
      await mkdir(dir, { recursive: true })
      const command = ['env', '-i', ...Object.entries({ ...resolved.env, ...env }).map(([name, value]) => name + '=' + value),
        resolved.file, ...logins[driver]]
      const script = 'tell application "Terminal" to do script ' + JSON.stringify(command.map(quote).join(' '))
      await promisify(execFile)('/usr/bin/osascript', ['-e', script])
    },
    async catalog(driver: Driver, model?: string) {
      const { authMode, stateDir, env } = await launch(driver)
      if (authMode === 'gateway') return endpointCatalog(driver, { baseUrl: env.ANTHROPIC_BASE_URL,
        protocol: 'anthropic', credentialType: 'bearer' }, env.ANTHROPIC_AUTH_TOKEN, {}, model)
      const catalog = await cliCatalog(driver, stateDir, env, async args => {
        const resolved = await cli.resolve(directory, driver)
        if (!resolved) throw new AdminError('missing-cli')
        return run(resolved.file, args, { ...resolved.env, ...env })
      })
      if (model) catalog.modelListed = catalog.models.some(m => m.id === model)
      return catalog
    },
  }
}
