import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import type { Driver, ProviderAdminCommand } from '@clef/contracts'
import { keychainServices, type KeyRef } from '@clef/keychain'
import { AdminError } from './network.ts'

export type AuthMode = Extract<ProviderAdminCommand, { kind: 'configure' }>['authMode']
export const credentialRef = (routeId: string): KeyRef => ({ service: keychainServices.provider, account: routeId })

export async function readConfig(file: string) {
  try {
    const data = await readFile(file, 'utf8')
    return file.endsWith('.toml') ? parse(data) : JSON.parse(data)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

export function nativeRoot(driver: Driver, home: string, env = process.env) {
  switch (driver) {
    case 'codex': return env.CODEX_HOME || join(home, '.codex')
    case 'claude': return env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    case 'pi': return env.PI_CODING_AGENT_DIR || join(home, '.pi/agent')
    case 'gemini': return join(env.GEMINI_CLI_HOME || home, '.gemini')
    case 'agy': return join(home, '.antigravity')
    case 'opencode': return env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode')
    case 'dsh': return env.DSH_HOME || join(home, '.dsh')
  }
}

// The issuer binds this grant to the currently applied Desktop listener, including its path.
export async function gatewayGrant(home: string) {
  const support = join(home, 'Library/Application Support')
  const desktop = await readConfig(join(support, 'Claude/claude_desktop_config.json'))
  if (desktop.deploymentMode !== '3p') return
  const library = join(support, 'Claude-3p/configLibrary')
  const { appliedId } = await readConfig(join(library, '_meta.json'))
  if (!/^[\w-]+$/.test(appliedId ?? '')) return
  const profile = await readConfig(join(library, appliedId + '.json'))
  if (profile.inferenceProvider !== 'gateway') return
  const url = new URL(profile.inferenceGatewayBaseUrl)
  const host = url.hostname
  if (url.protocol !== 'http:' || url.search || url.hash || url.username || url.password ||
    !(host === 'localhost' || host === '[::1]' || isIP(host) === 4 && host.startsWith('127.'))) return
  const baseUrl = url.href.replace(/\/+$/, '')
  const dir = join(home, '.cc-switch-clients')
  const file = 'clef-' + createHash('sha256').update(baseUrl).digest('hex') + '.json'
  try {
    const uid = process.geteuid!()
    const info = await lstat(dir)
    if (!info.isDirectory() || info.uid !== uid || info.mode & 0o077) return
    await using fd = await open(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await fd.stat()
    if (!stat.isFile() || stat.uid !== uid || stat.mode & 0o077) return
    const grant = JSON.parse(await fd.readFile('utf8'))
    if (grant.version === 1 && grant.client === 'clef' && grant.scope === 'claude-desktop:inference' &&
      grant.baseUrl === baseUrl && /^ccsl1_[0-9a-f]{64}$/.test(grant.token)) return { baseUrl, token: String(grant.token) }
  } catch (error) {
    if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code!)) throw error
  }
}

const allowed: Record<Driver, string[]> = {
  codex: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  claude: ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_MODEL', 'GOOGLE_GENAI_USE_VERTEXAI',
    'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS'],
  agy: ['AGY_LLM_GATEWAY_API_KEY', 'AGY_LLM_GATEWAY_URL', 'AGY_LLM_GATEWAY_MODELS', 'AGY_LLM_GATEWAY_WIRE_PROTOCOL', 'GEMINI_HOME'],
  opencode: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'OPENCODE_API_KEY'],
  pi: ['PI_CODING_AGENT_DIR', 'PI_API_KEY'],
  dsh: ['DSH_HOME', 'DEEPSEEK_API_KEY'],
}

export async function authEnvironment(driver: Driver, mode: AuthMode, root: string, home: string, parent = process.env) {
  return (await launchAuth(driver, mode, root, home, parent)).env
}

export async function launchAuth(driver: Driver, mode: AuthMode, root: string, home: string, parent = process.env) {
  const env: Record<string, string> = {}
  let secretEnvKey: string | undefined
  if (driver === 'codex') env.CODEX_HOME = root
  // Even an explicit ~/.claude selects a different Claude Code Keychain service.
  if (driver === 'claude' && (parent.CLAUDE_CONFIG_DIR || root !== join(home, '.claude'))) env.CLAUDE_CONFIG_DIR = root
  if (driver === 'gemini' && parent.GEMINI_CLI_HOME) env.GEMINI_CLI_HOME = parent.GEMINI_CLI_HOME
  if (mode === 'native_env') {
    const fields = [...allowed[driver]]
    if (driver === 'codex') {
      const config = await readConfig(join(root, 'config.toml'))
      const active = config.profiles?.[config.profile]?.model_provider ?? config.model_provider
      const key = config.model_providers?.[active]?.env_key
      if (key && parent[key]) {
        fields.push(key)
        secretEnvKey = key
      }
    }
    for (const name of fields) if (parent[name]) env[name] = parent[name]
  }
  if (mode === 'gateway') {
    const grant = driver === 'claude' && await gatewayGrant(home)
    if (!grant) throw new AdminError('missing-grant')
    env.ANTHROPIC_BASE_URL = grant.baseUrl
    env.ANTHROPIC_AUTH_TOKEN = grant.token
    env.NO_PROXY = env.no_proxy = new URL(grant.baseUrl).hostname
  }
  return { env, secretEnvKey }
}

export function environmentConfigured(driver: Driver, env: Record<string, string>) {
  if (driver === 'gemini') return Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_APPLICATION_CREDENTIALS ||
    (env.GOOGLE_GENAI_USE_VERTEXAI === 'true' && env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_LOCATION))
  if (driver === 'dsh') return Boolean(env.DEEPSEEK_API_KEY)
  return Object.keys(env).some(name => /KEY|_TOKEN|_URL/.test(name))
}
