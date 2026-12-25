import { settings } from './settings.ts'
import { spawn } from 'node:child_process'
import { access, constants, open, readdir, stat } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { Driver, ProviderHealth, ProviderHealthRequest } from '@clef/contracts'
import type { Clock } from '@clef/host'
import { AdminError, authEnvironment, nativeRoot, providerNetwork } from '@clef/provider-admin'
import { claude, codex, type Command, type ProbeResult } from '@clef/providers'

type Env = Record<string, string>

const systemClock: Clock = {
  after(ms, callback) {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  },
}

type Dialogue = (lines: AsyncIterable<string>, send: (frame: object) => Promise<void>) => Promise<void>
type Probe = ProbeResult & { failure?: 'spawn' | 'timeout' | 'exit'; reason?: string }

// execve reports ENOENT for both a missing file and a missing shebang interpreter.
async function startupError(file: string, error: NodeJS.ErrnoException) {
  if (error.code === 'ENOENT' && isAbsolute(file)) {
    await using handle = await open(file, 'r').catch(() => undefined)
    if (handle) {
      const { buffer } = await handle.read(Buffer.alloc(512))
      const interpreter = buffer.toString().match(/^#!\s*(\S+)/)?.[1]
      if (interpreter) return `${file}: ${interpreter}: bad interpreter: No such file or directory`
    }
  }
  return error.message
}

function probe(file: string, args: string[], env: Env, clock: Clock, dialogue?: Dialogue): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: env.HOME, env, stdio: [dialogue ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true })
    let stdout = ''
    let stderr = ''
    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    function stop() {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
    }
    function finish(exitCode: number, failure?: Probe['failure']) {
      const summary = stderr.trim().split(/\r?\n/, 1)[0]
      const label = failure === 'timeout' ? '超时' : `非零退出（退出码 ${exitCode}）`
      resolve({ stdout, stderr, exitCode, failure, reason: failure && [label, summary].filter(Boolean).join(' · ') })
    }
    const cancel = clock.after(10_000, () => { stop(); finish(-1, 'timeout') })
    child.once('error', error => {
      cancel()
      resolve(startupError(file, error).then(message => ({
        stdout, stderr: message, exitCode: -1, failure: 'spawn' as const, reason: '启动错误 · ' + message,
      })))
    })
    if (dialogue) child.stdin!.on('error', () => {})
    else child.stdout!.on('data', chunk => { stdout += chunk })
    const exchange = dialogue?.(child.stdout!, async frame => { child.stdin!.write(JSON.stringify(frame) + '\n') })
      .finally(() => child.stdin!.end()).catch(reject)
    child.once('close', async code => {
      cancel()
      await exchange
      finish(code ?? -1, code === 0 ? undefined : 'exit')
    })
  })
}

async function executable(file: string) {
  try {
    await access(file, constants.X_OK)
    const info = await stat(file)
    if (info.isFile()) return info.mtimeMs
  } catch { /* Search the next directory. */ }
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
    if (!shell) return { path: '', error: '未找到登录 Shell' }
    const result = await probe(shell, ['-ilc', String.raw`printf '\0%s\0' "$PATH"`], base, clock)
    const path = result.stdout.match(/\0([^\0]*)\0/)?.[1]
    if (result.failure || !path) return { path: '', error: '登录 Shell · ' + (result.reason ?? '未返回 PATH') }
    return { path }
  }
  let cached: ReturnType<typeof loginPath> | undefined

  async function search(directory: string, driver: Driver, refresh = false) {
    if (refresh) cached = undefined
    const path = settings(directory).providerPaths?.[driver]
    const pinned = path && isAbsolute(path) ? path : undefined
    const login = pinned ? { path: '', error: undefined } : await (cached ??= loginPath())
    const dirs = [...new Set([
      ...(pinned ? [dirname(pinned)] : []),
      ...base.PATH.split(delimiter), ...login.path.split(delimiter), ...await installations(home),
    ].filter(isAbsolute))]
    return { pinned, dirs, loginError: login.error, env: { ...base, PATH: dirs.join(delimiter) } }
  }

  async function resolve(directory: string, driver: Driver, refresh = false) {
    const { pinned, dirs, env, loginError } = await search(directory, driver, refresh)
    for (const file of pinned ? [pinned] : dirs.map(dir => join(dir, driver))) {
      const modified = await executable(file)
      if (modified !== undefined) return { file, modified, env, loginError }
    }
    return { file: undefined, modified: undefined, env, loginError }
  }

  async function launch(directory: string, command: Command) {
    const resolved = await resolve(directory, command.bin)
    if (!resolved.file) throw new Error('Provider executable unavailable')
    return { file: resolved.file, secretEnvKey: command.secretEnvKey, args: command.args, cwd: command.cwd, env: { ...resolved.env, ...command.env } }
  }

  async function health(directory: string, request: ProviderHealthRequest): Promise<ProviderHealth> {
    const { driver, requestId, refresh } = request
    if (refresh) cached = undefined
    const resolved = await resolve(directory, driver)
    let proxy: Env | undefined
    if (driver === 'claude' && resolved.file) {
      try {
        proxy = await providerNetwork(settings(directory).providers?.claude?.network, true, parent)
      } catch (error) {
        if (!(error instanceof AdminError)) throw error
        return { type: 'provider.health', requestId, driver, installed: true, version: null, loggedIn: null }
      }
    }
    const stateDir = driver === 'claude' ? nativeRoot(driver, home, parent) : join(directory, 'providers', driver)
    const auth = driver === 'claude' ? await authEnvironment(driver, 'native_env', stateDir, home, parent) : undefined
    const status = await (driver === 'codex' ? codex : claude).health({
      run: async ({ args, env }) => {
        if (!resolved.file) return null
        const command = driver === 'claude' && args[0] === 'auth' ? [...claude.settings(proxy), ...args] : args
        return probe(resolved.file, command, { ...resolved.env, ...proxy, ...(auth ?? env) }, clock)
      },
    }, { home, stateDir })
    return { type: 'provider.health', requestId, driver, ...status }
  }

  return { launch, health, resolve, search, probe: (file: string, args: string[], env: Env, dialogue?: Dialogue) => probe(file, args, env, clock, dialogue) }
}

export const providerEnvironment = createProviderEnvironment()
