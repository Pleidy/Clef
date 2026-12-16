import { spawn } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import type { Driver, InstallJob, ProviderInspection } from '@clef/contracts'
import { AdminError } from './network.ts'

type Method = InstallJob['method']
type Plan = Pick<InstallJob, 'driver' | 'action' | 'method'>
const methods: Record<Driver, Partial<Record<Method, string>>> = {
  codex: { npm: '@openai/codex', homebrew: '--cask codex', script: 'https://chatgpt.com/codex/install.sh' },
  claude: { npm: '@anthropic-ai/claude-code', homebrew: '--cask claude-code', script: 'https://claude.ai/install.sh' },
  gemini: { npm: '@google/gemini-cli', homebrew: 'gemini-cli' },
  agy: { script: 'https://antigravity.google/cli/install.sh' },
  opencode: { npm: 'opencode-ai', homebrew: 'anomalyco/tap/opencode', script: 'https://opencode.ai/install' },
  pi: { npm: '@earendil-works/pi-coding-agent', script: 'https://pi.dev/install.sh' },
  dsh: { npm: '@deepseek-ai/dsh' },
}
export const installMethods = (driver: Driver) => Object.keys(methods[driver]) as Method[]
export async function installSource(file: string): Promise<Method | null> {
  const path = await realpath(file)
  if (/\/(Cellar|Caskroom)\//.test(path)) return 'homebrew'
  if (path.includes('/node_modules/')) return 'npm'
  if (/\/(\.local|\.opencode|\.antigravity)\//.test(path)) return 'script'
  return null
}

export function installCommand({ driver, action, method }: Plan, source: Method | null) {
  const pkg = methods[driver][method]
  if (!pkg || (action === 'update' && source !== method)) throw new AdminError('install-source-mismatch')
  if (method === 'npm') return ['npm', 'install', '-g', ...(driver === 'pi' ? ['--ignore-scripts'] : []), pkg + '@latest']
  if (method === 'homebrew') return ['brew', action === 'update' ? 'upgrade' : 'install', ...pkg.split(' ')]
  return ['/bin/bash', '-o', 'pipefail', '-c', 'curl -fsSL ' + pkg + ' | ' + (['pi', 'codex'].includes(driver) ? 'sh' : 'bash')]
}

export function repairCommand(driver: Driver, source: Method | null) {
  const method = source && methods[driver][source] ? source : installMethods(driver)[0]
  const command = installCommand({ driver, method, action: 'install' }, source)
  if (source === 'homebrew') command[1] = 'reinstall'
  return method === 'script' ? command.at(-1)! : command.join(' ')
}

export async function installPlan(plan: Plan, source: Method | null,
  run: (file: string, args: string[]) => Promise<string>, home: string) {
  const { driver, method, action } = plan
  const command = installCommand(plan, source).join(' ')
  const pkg = methods[driver][method]!
  let location = home
  let latest: string | null = null
  if (method === 'npm') {
    location = (await run('npm', ['prefix', '-g'])).trim()
    latest = (await run('npm', ['view', pkg, 'version'])).trim() || null
  } else if (method === 'homebrew') {
    location = (await run('brew', ['--prefix'])).trim()
    const info = JSON.parse(await run('brew', ['info', '--json=v2', ...pkg.split(' ')]))
    latest = info.casks?.[0]?.version ?? info.formulae?.[0]?.versions?.stable ?? null
  }
  return { kind: 'plan' as const, driver, method, action, location, latest, command }
}

export function installers(inspect: (driver: Driver) => Promise<ProviderInspection>, enable: (driver: Driver) => void) {
  const jobs = new Map<string, { job: InstallJob, cancel(): void, done: Promise<void> }>()
  function lookup(jobId: string) {
    const record = jobs.get(jobId)
    if (!record) throw new AdminError('unknown-job')
    return record
  }
  function start(jobId: string, plan: Plan & { enableAfter?: boolean }, source: Method | null, env: Record<string, string>) {
    const { driver, action, method, enableAfter } = plan
    const prior = jobs.get(jobId)
    if (prior) {
      if (prior.job.driver !== driver || prior.job.action !== action || prior.job.method !== method) throw new AdminError('job-conflict')
      return { ...prior.job }
    }
    if ([...jobs.values()].some(({ job }) => job.driver === driver && ['running', 'checking'].includes(job.state))) {
      throw new AdminError('install-busy')
    }
    const [file, ...args] = installCommand(plan, source)
    const job: InstallJob = { kind: 'job', jobId, driver, action, method, state: 'running', exitCode: null }
    const child = spawn(file, args, { env, cwd: env.HOME, detached: true, stdio: 'ignore' })
    const done = new Promise<void>(resolve => {
      child.once('error', () => { job.state = 'failed' })
      child.once('close', async code => {
        job.exitCode = code
        if (job.state === 'running') {
          job.state = 'checking'
          try {
            job.inspection = await inspect(driver)
            job.state = code === 0 && job.inspection.runnable ? 'succeeded' : 'failed'
            if (job.state === 'succeeded' && enableAfter) enable(driver)
          } catch { job.state = 'failed' }
        }
        resolve()
      })
    })
    function cancel() {
      if (job.state !== 'running' || !child.pid) return
      job.state = 'cancelled'
      try { process.kill(-child.pid, 'SIGKILL') } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
    jobs.set(jobId, { job, cancel, done })
    return { ...job }
  }
  return {
    start,
    get(jobId: string) { return { ...lookup(jobId).job } },
    async wait(jobId: string) { const record = lookup(jobId); await record.done; return { ...record.job } },
    async cancel(jobId: string) { lookup(jobId).cancel(); return this.wait(jobId) },
    async close() {
      for (const record of jobs.values()) record.cancel()
      await Promise.all([...jobs.values()].map(record => record.done))
    },
  }
}
