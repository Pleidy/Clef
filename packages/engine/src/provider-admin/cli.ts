import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { type Driver, type ProviderInspection } from '@clef/contracts'
import { geminiEnvironment } from '@clef/product'
import { claude, codex, gemini, parseNdjson, type ProviderKeys } from '@clef/providers'
import {
  AdminError, authEnvironment, launchAuth, cliCatalog, environmentConfigured, geminiModels,
  installSource, nativeRoot, ownershipEvidence, providerNetwork, readConfig, repairCommand, type AuthMode,
} from '@clef/provider-admin'
import { createProviderEnvironment } from '../provider-env/index.ts'
import type { adminSettings } from './settings.ts'

// Capture the gateway key before writer startup removes it from the child environment.
const agyGatewayKey = process.env.AGY_LLM_GATEWAY_API_KEY
const geminiEnv: NodeJS.ProcessEnv = {}
export function isolateGemini() {
  for (const key of geminiEnvironment) {
    geminiEnv[key] = process.env[key]
    delete process.env[key]
  }
}

const statuses: Record<Driver, string[]> = {
  codex: ['login', 'status'], claude: ['auth', 'status'], agy: [], gemini: [], opencode: ['auth', 'list'],
  pi: ['--list-models'], dsh: ['--profile', 'headless', '--dump-config'],
}
const logins: Record<Driver, string[]> = {
  codex: ['login'], claude: ['auth', 'login'], opencode: ['auth', 'login'], agy: [], gemini: [], pi: [], dsh: ['--profile', 'tui'],
}
const quote = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'"

function ownership(driver: Driver, fork?: boolean) {
  const evidence = ownershipEvidence[driver]
  return { detectable: !!evidence, evidence, fork: fork ?? (driver === 'codex' || driver === 'claude'),
    forkSource: driver === 'codex' ? 'thread/fork' : driver === 'claude' ? '--fork-session' : driver === 'pi' ? 'RPC' : 'ACP',
    updatedAt: Date.now() }
}

const fileEvents = {
  codex: 'item/completed fileChange.changes, item.completed file_change',
  claude: 'Edit, MultiEdit, Write · tool_use.input.file_path + tool_result',
  pi: 'edit, write · tool_execution_start.args.path + tool_execution_end',
  gemini: 'ACP tool_call.locations, content.diff',
  opencode: 'ACP tool_call.locations, content.diff, rawInput.filePath',
  agy: 'ACP tool_call.locations, rawInput.Path, rawInput.TargetFile',
  dsh: 'ACP write/edit rawInput.file_path, str_replace_editor rawInput.path',
}

export type Declaration = {
  fileChanges?: { supported: boolean; source: string; updatedAt: number }
  ownership: ReturnType<typeof ownership>
  file?: string
  modified?: number
  versionSource: '--version'
  inspection: ProviderInspection
  authChecked?: boolean
  acp?: { source: '--help'; args: string[]; loadSession?: boolean; providesModels?: boolean }
  account?: string
  models?: { source: string; ids: string[]; updatedAt: number }
}

export function cliAdmin(directory: string, home: string, settings: ReturnType<typeof adminSettings>, keys: ProviderKeys) {
  const cli = createProviderEnvironment()
  const parent = (driver: Driver): NodeJS.ProcessEnv => driver === 'gemini' ? { ...process.env, ...geminiEnv } : driver === 'agy' ? agyEnv : process.env
  const agyEnv = { ...process.env, AGY_LLM_GATEWAY_API_KEY: agyGatewayKey }
  const statePath = (driver: Driver) => join(directory, 'providers', driver, 'capabilities.json')
  function save(state: Partial<Declaration>, driver = state.inspection!.driver) {
    const file = statePath(driver)
    state.fileChanges ??= { supported: true, source: fileEvents[driver], updatedAt: Date.now() }
    mkdirSync(join(directory, 'providers', driver), { recursive: true })
    writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  let agyAuth: boolean | null = null
  function root(driver: Driver, mode: AuthMode, native = false) {
    return native || mode === 'native_env' || driver !== 'codex'
      ? nativeRoot(driver, home, parent(driver)) : join(directory, 'providers', driver)
  }
  async function launch(driver: Driver, net: Record<string, string>, native = false) {
    const { authMode } = settings.profile(driver)
    const stateDir = root(driver, authMode, native)
    const { env, secretEnvKey } = await launchAuth(driver, authMode, stateDir, home, parent(driver))
    return { env: { ...net, ...env }, stateDir, secretEnvKey }
  }
  async function run(file: string, args: string[], env: Record<string, string>) {
    const output = await cli.probe(file, args, env)
    if (output.failure) throw new AdminError('probe-failed')
    return output.stdout
  }
  async function installEnv(driver: Driver) {
    const resolved = await cli.resolve(directory, driver, true)
    const network = settings.profile(driver).network ?? { mode: 'system' }
    const env = { ...resolved.env, ...await providerNetwork(network, driver === 'claude') }
    const source = resolved.file ? await installSource(resolved.file) : null
    return { env, source, run: (file: string, args: string[]) => run(file, args, env) }
  }
  async function probeGemini(state: Declaration, env: Record<string, string>) {
    const status = state.inspection
    const acp = state.acp!
    const cwd = join(directory, 'providers', 'gemini')
    await mkdir(cwd, { recursive: true })
    const result = await cli.probe(state.file!, acp.args, env, async (lines, send) => {
      const session = gemini.createSession({ home, cwd, stateDir: cwd, routeId: 'gemini', attemptId: 'probe' }, send)
      await session.initialize()
      try {
        for await (const frame of parseNdjson(lines, (value: object) => [value])) {
          const events = await session.receive(frame)
          const caps = session.capabilities()
          acp.loadSession = caps.features.includes('takeover')
          state.ownership.fork = caps.features.includes('fork')
          if (events.some(event => event.type === 'session.started')) {
            state.models = { ...geminiModels(caps.models ?? []), updatedAt: Date.now() }
            acp.providesModels = state.models.source === 'acp'
            return
          }
        }
      } catch (error) {
        const authError = (error as { code?: number }).code === -32000
        if (authError) status.authorized = false
        status.reason = (authError ? gemini.authError : 'ACP') + ' · ' + (error as Error).message.split('\n')[0]
      }
    })
    if (acp.providesModels === undefined && !status.reason) status.reason = 'ACP · ' + (result.reason ?? '未返回会话 ID')
  }

  async function detectBinary(driver: Driver, resolved: Awaited<ReturnType<typeof cli.resolve>>) {
    const { file, modified, env } = resolved
    const status: ProviderInspection = { driver, installed: !!file, runnable: false, version: null, source: null,
      environmentConfigured: false, authorized: null, modelUsable: null, updatedAt: Date.now() }
    const state: Declaration = { file, modified, versionSource: '--version', inspection: status, ownership: ownership(driver) }
    if (file) {
      status.source = await installSource(file)
      if (driver === 'claude') Object.assign(env, await authEnvironment(driver, undefined, root(driver, 'native_env'), home, parent(driver)))
      const version = await cli.probe(file, ['--version'], env)
      if (!version.failure) status.version = version.stdout.match(/\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?/)?.[0] ?? null
      if (!status.version) status.reason = '--version · ' + (version.reason ??
        '未返回版本号 · ' + (version.stderr.trim().split('\n')[0] || '退出码 0'))
      else if (driver === 'gemini') {
        const help = await cli.probe(file, ['--help'], env)
        const args = gemini.acpArgs(help.stdout)
        if (help.failure) status.reason = '--help · ' + help.reason
        else if (!args.length) status.reason = gemini.unsupported
        else state.acp = { source: '--help', args }
      }
      status.runnable = !status.reason
    }
    if (!status.runnable) status.repairCommand = repairCommand(driver, status.source)
    return state
  }

  async function discover(driver: Driver, refresh: boolean, proxy?: Record<string, string>) {
    const resolved = await cli.resolve(directory, driver, refresh)
    Object.assign(resolved.env, proxy)
    const previous: Declaration = await readConfig(statePath(driver))
    const changed = refresh || !previous.inspection || !previous.ownership || previous.file !== resolved.file || previous.modified !== resolved.modified
    const state = changed ? { ...await detectBinary(driver, resolved), models: previous.models, account: previous.account } : previous
    if (previous.ownership && (!previous.inspection || previous.file === resolved.file && previous.modified === resolved.modified)) state.ownership = previous.ownership
    const status = state.inspection
    if (driver === 'gemini' && status.runnable) {
      const { authMode, network } = settings.profile(driver)
      const stateDir = root(driver, authMode)
      const auth = await authEnvironment(driver, authMode, stateDir, home, parent(driver))
      const config = await readConfig(join(stateDir, 'settings.json'))
      const selected = config.security?.auth?.selectedType || config.selectedAuthType
      const ref = !authMode && keys.reference(driver)
      if (ref) auth.GEMINI_API_KEY = await keys.resolveSecret(ref)
      // Compare identities across restarts without persisting keys or account names.
      const account = createHash('sha256').update(JSON.stringify([authMode, stateDir, selected,
        auth.GEMINI_API_KEY || auth.GOOGLE_API_KEY, auth.GOOGLE_GENAI_USE_VERTEXAI, auth.GOOGLE_CLOUD_PROJECT,
        auth.GOOGLE_APPLICATION_CREDENTIALS, (await readConfig(join(stateDir, 'google_accounts.json'))).active])).digest('hex')
      if (!changed && account === state.account) return { state, resolved }
      if (account !== state.account) state.models = undefined
      // A session ID alone does not establish authorization (Gemini 0.20).
      status.authorized = account === state.account && previous.inspection?.authorized ? true : null
      state.account = account
      status.environmentConfigured = environmentConfigured(driver, auth) || Boolean(selected ||
        existsSync(join(stateDir, 'oauth_creds.json')))
      status.reason = undefined
      status.updatedAt = Date.now()
      state.acp!.providesModels = undefined
      await probeGemini(state, { ...resolved.env, ...await providerNetwork(network ?? { mode: 'system' }), ...auth })
      state.authChecked = true
    } else if (!changed) return { state, resolved }
    save(state)
    return { state, resolved }
  }
  const pending = new Map<Driver, ReturnType<typeof discover>>()
  function capabilities(driver: Driver, refresh = false, proxy?: Record<string, string>) {
    const active = pending.get(driver)
    if (active) return active
    const work = discover(driver, refresh, proxy).finally(() => pending.delete(driver))
    pending.set(driver, work)
    return work
  }
  async function inspect(driver: Driver, refresh = true): Promise<ProviderInspection> {
    let proxy
    if (driver === 'claude') {
      try {
        proxy = await providerNetwork(settings.profile(driver).network, true)
      } catch (error) {
        if (!(error instanceof AdminError)) throw error
        const { file, modified } = await cli.resolve(directory, driver, refresh)
        const previous: Declaration = await readConfig(statePath(driver))
        const cached = file && file === previous.file && modified === previous.modified ? previous.inspection : undefined
        return { driver, installed: !!file, runnable: false, version: cached?.version ?? null, source: cached?.source ?? null, authorized: null,
          environmentConfigured: false, modelUsable: null, updatedAt: Date.now(), reason: error.message }
      }
    }
    const { state, resolved } = await capabilities(driver, refresh, proxy)
    const status = { ...state.inspection }
    if (status.runnable && driver !== 'gemini') status.reason = undefined
    if (resolved.loginError && !status.reason?.includes(resolved.loginError)) {
      status.reason = [status.reason, resolved.loginError].filter(Boolean).join(' · ')
    }
    if (resolved.file && status.runnable && driver !== 'gemini') await checkAuth(driver, status, resolved.file, resolved.env, proxy)
    save({ ...await readConfig(statePath(driver)), inspection: status, authChecked: status.runnable && (driver !== 'agy' || status.authorized !== null) })
    return status
  }
  async function checkAuth(driver: Driver, status: ProviderInspection, file: string, environment: Record<string, string>, checked?: Record<string, string>) {
    status.updatedAt = Date.now()
    status.authorized = null
    const { authMode, network } = settings.profile(driver)
    const stateDir = root(driver, authMode)
    const auth = await authEnvironment(driver, authMode, stateDir, home, parent(driver))
    status.environmentConfigured = environmentConfigured(driver, auth)
    if (driver === 'claude') {
      const config = await readConfig(join(stateDir, 'settings.json'))
      status.environmentConfigured ||= !!(config.apiKeyHelper || config.env?.ANTHROPIC_BASE_URL ||
        config.env?.ANTHROPIC_AUTH_TOKEN || config.env?.ANTHROPIC_API_KEY)
    }
    // Never use an allowance request as a login probe. A genuine turn can confirm auth.
    if (driver === 'agy') {
      status.authorized = agyAuth
      return
    }
    if (driver === 'dsh') return
    const proxy = checked ?? await providerNetwork(network)
    const args = driver === 'claude' ? [...claude.settings(proxy), ...statuses[driver]] : statuses[driver]
    const result = await cli.probe(file, args, { ...environment, ...proxy, ...auth })
    if (driver === 'codex') status.authorized = codex.login(result)
    if (driver === 'claude') status.authorized = claude.login(result)
    if (driver === 'opencode') status.environmentConfigured ||= /[1-9]\d* credentials?|●|✓/.test(result.stdout)
    if (driver === 'pi') status.environmentConfigured ||= /^\S+\s+\S+\s+\d/m.test(result.stdout)
    if (result.failure && status.authorized !== false) status.reason = [status.reason, result.reason].filter(Boolean).join(' · ')
  }
  return {
    launch, inspect, installEnv, root,
    agyResult(valid: boolean) { agyAuth = valid },
    async ownership(driver: Driver, fork?: boolean) {
      const state: Partial<Declaration> = await readConfig(statePath(driver))
      if (!state.ownership || !state.fileChanges || fork !== undefined && state.ownership.fork !== fork) {
        state.ownership = ownership(driver, fork ?? state.ownership?.fork)
        save(state, driver)
      }
      return state.ownership
    },
    async geminiLoadSession() { return (await capabilities('gemini')).state.acp?.loadSession === true },
    async geminiLaunch() {
      const { state } = await capabilities('gemini')
      if (!state.acp) throw new Error(state.inspection.reason ?? 'missing-cli')
      return { args: state.acp.args, account: state.account! }
    },
    geminiAuth() {
      if (settings.profile('gemini').authMode !== 'native_env') return
      const env = parent('gemini')
      if (env.GOOGLE_GENAI_USE_VERTEXAI === 'true') return 'vertex-ai' as const
      if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return 'gemini-api-key' as const
    },
    async geminiResult(account: string, models: string[]) {
      const state: Declaration = await readConfig(statePath('gemini'))
      if (state.account !== account || !state.acp) return
      state.inspection.authorized = true
      state.inspection.reason = undefined
      if (models.length) {
        state.models = { ...geminiModels(models), updatedAt: Date.now() }
        state.acp.providesModels = true
      }
      save(state)
    },
    async openCodeVersion() { return (await capabilities('opencode')).state.inspection.version ?? undefined },
    async login(driver: Driver) {
      const resolved = await cli.resolve(directory, driver)
      if (!resolved.file) throw new AdminError('missing-cli')
      const { authMode, network } = settings.profile(driver)
      const dir = root(driver, authMode)
      const env = await authEnvironment(driver, undefined, dir, home, parent(driver))
      const proxy = await providerNetwork(network, driver === 'claude')
      if (driver === 'claude' || network && network.mode !== 'system') Object.assign(env, proxy)
      await mkdir(dir, { recursive: true })
      const command = ['env', '-i', ...Object.entries({ ...resolved.env, ...env }).map(([name, value]) => name + '=' + value),
        resolved.file, ...(driver === 'claude' ? claude.settings(proxy) : []), ...logins[driver]]
      const script = 'tell application "Terminal" to do script ' + JSON.stringify(command.map(quote).join(' '))
      await promisify(execFile)('/usr/bin/osascript', ['-e', script])
    },
    async catalog(driver: Driver, model?: string) {
      const net = await providerNetwork(settings.profile(driver).network, driver === 'claude')
      const { stateDir, env } = await launch(driver, net)
      const { state, resolved } = await capabilities(driver, false, driver === 'claude' ? net : undefined)
      const catalog = await cliCatalog(driver, stateDir, env, async args => {
        if (!resolved.file) throw new AdminError('missing-cli')
        return run(resolved.file, args, { ...resolved.env, ...env })
      }, state.models?.source === 'settings.json' ? undefined : state.models)
      if (driver === 'gemini') {
        catalog.authorized = state.inspection.authorized
        catalog.acpProvidesModels = state.acp?.providesModels
      }
      if (state.models && (catalog.source === 'acp' || catalog.source === 'builtin')) {
        catalog.updatedAt = state.models.updatedAt
      } else if (catalog.models.length) {
        state.models = { source: catalog.source, ids: catalog.models.map(m => m.id), updatedAt: catalog.updatedAt }
        save(state)
      }
      if (model) catalog.modelListed = catalog.models.some(m => m.id === model)
      return catalog
    },
  }
}
