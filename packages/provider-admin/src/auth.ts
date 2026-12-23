import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import type { Driver, ProviderAdminCommand } from '@clef/contracts'
import { keychainServices, type KeyRef } from '@clef/keychain'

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
  return { env, secretEnvKey }
}

export function environmentConfigured(driver: Driver, env: Record<string, string>) {
  if (driver === 'gemini') return Boolean(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_APPLICATION_CREDENTIALS ||
    (env.GOOGLE_GENAI_USE_VERTEXAI === 'true' && env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_LOCATION))
  if (driver === 'dsh') return Boolean(env.DEEPSEEK_API_KEY)
  return Object.keys(env).some(name => /KEY|_TOKEN|_URL/.test(name))
}
