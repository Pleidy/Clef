import { settings } from './settings.ts'
import { spawn } from 'node:child_process'
import { access, constants, readdir, stat } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { Driver, ProviderHealth, ProviderHealthRequest } from '@clef/contracts'
import type { Clock } from '@clef/host'
import { claude, codex, type Command, type ProbeResult } from '@clef/providers'

type Env = Record<string, string>

const systemClock: Clock = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}

// A login shell may be waiting for one of its own startup commands.
function probe(file: string, args: string[], env: Env, clock: Clock): Promise<ProbeResult | null> {
  return new Promise(resolve => {
    const child = spawn(file, args, { cwd: env.HOME, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const cancel = clock.after(10_000, () => {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
      resolve(null)
    })
    child.once('error', () => { cancel(); resolve(null) })
    child.once('close', code => {
      cancel()
      resolve({ stdout, stderr, exitCode: code ?? -1 })
    })
  })
}

async function executable(file: string) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

async function installations(home: string) {
  const nvm = join(home, '.nvm/versions/node')
  const versions = await readdir(nvm).catch(() => [])
  return [
    join(home, '.local/bin'), join(home, '.volta/bin'), join(home, '.npm-global/bin'),
    ...versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map(v => join(nvm, v, 'bin')),
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ]
}

export function createProviderEnvironment(parent = process.env, clock = systemClock) {
  const home = parent.HOME ?? homedir()
  const shell = parent.SHELL || userInfo().shell
  const base: Env = { HOME: home, TMPDIR: parent.TMPDIR ?? tmpdir(), PATH: parent.PATH ?? '/usr/bin:/bin' }
  if (shell) base.SHELL = shell
  for (const key of ['USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM']) {
    if (parent[key]) base[key] = parent[key]
  }

  // Ignore startup banners and export only PATH. Concurrent launches share the probe.
  async function loginPath() {
    if (!shell) return ''
    const result = await probe(shell, ['-ilc', String.raw`printf '\0%s\0' "$PATH"`], base, clock)
    return result?.stdout.match(/\0([^\0]*)\0/)?.[1] ?? ''
  }
  let cached: Promise<string> | undefined

  async function search(directory: string, driver: Driver, refresh = false) {
    if (refresh) cached = undefined
    const path = settings(directory).providerPaths?.[driver]
    const pinned = path && isAbsolute(path) ? path : undefined
    const login = pinned ? '' : await (cached ??= loginPath())
    const dirs = [...new Set([
      ...(pinned ? [dirname(pinned)] : []),
      ...base.PATH.split(delimiter), ...login.split(delimiter), ...await installations(home),
    ].filter(isAbsolute))]
    return { pinned, dirs, env: { ...base, PATH: dirs.join(delimiter) } }
  }

  async function resolve(directory: string, driver: Driver, refresh = false) {
    const { pinned, dirs, env } = await search(directory, driver, refresh)
    for (const file of pinned ? [pinned] : dirs.map(dir => join(dir, driver))) {
      if (await executable(file)) return { file, env }
    }
  }

  async function launch(directory: string, command: Command) {
    const resolved = await resolve(directory, command.bin)
    if (!resolved) throw new Error('Provider executable unavailable')
    return { file: resolved.file, secretEnvKey: command.secretEnvKey, args: command.args, cwd: command.cwd, env: { ...resolved.env, ...command.env } }
  }

  async function health(directory: string, request: ProviderHealthRequest): Promise<ProviderHealth> {
    const { driver, requestId, refresh } = request
    if (refresh) cached = undefined
    const resolved = await resolve(directory, driver)
    const status = await (driver === 'codex' ? codex : claude).health({
      run: async ({ args, env }) => resolved ? probe(resolved.file, args, { ...resolved.env, ...env }, clock) : null,
    }, { home, stateDir: join(directory, 'providers', driver) })
    return { type: 'provider.health', requestId, driver, ...status }
  }

  return { launch, health, resolve, search, probe: (file: string, args: string[], env: Env) => probe(file, args, env, clock) }
}

export const providerEnvironment = createProviderEnvironment()
