import { execFile, fork } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { geminiEnvironment } from '@clef/product'
import { z } from 'zod'
import { LifecycleRequest, type ServiceStatus } from '@clef/contracts'
import { listenUnix, legacySockets, localSocketPath, type WireSession } from '@clef/wire'
import { controlPath, type TriggerUpdate } from './client.ts'
import { resources } from './sign.ts'
import { rollback, stageUpdate, takeSnapshot } from './transaction.ts'
import root from '../../../package.json' with { type: 'json' }

export type RuntimeStatus = Pick<ServiceStatus, 'version' | 'series' | 'buildNumber' | 'tasks' | 'attention'>

const triggerUpdate = LifecycleRequest.options[2].extend({
  triggerId: z.string().min(1), mode: z.enum(['signed', 'localVerified']), cdHash: z.string().min(1),
})

function runtime(app: string) {
  return {
    node: join(resources(app), 'node-runtime', 'bin', 'node'),
    entry: join(resources(app), 'clefd', 'index.js'),
  }
}

export async function runtimeVersion(entry: string): Promise<string> {
  if (entry.endsWith('.ts')) return root.version
  return JSON.parse(await readFile(join(entry, '..', 'package.json'), 'utf8')).version
}

function environment(data: string) {
  const { PATH, HOME, TMPDIR, USER, LANG } = process.env
  return { PATH, HOME, TMPDIR, USER, LANG, CLEF_DATA_DIR: data }
}

// The launchd process owns the control socket across both versions. Each writer
// must report its actual version and await activation before accepting work.
async function start(data: string, program: ReturnType<typeof runtime>,
  report: (value: RuntimeStatus) => void, crashed: () => void) {
  const { AGY_LLM_GATEWAY_URL, AGY_LLM_GATEWAY_API_KEY, AGY_LLM_GATEWAY_MODELS, AGY_LLM_GATEWAY_WIRE_PROTOCOL } = process.env
  const child = fork(program.entry, ['--writer'], {
    execPath: program.node, execArgv: ['--max-semi-space-size=2'],
    env: { ...environment(data), MallocSpaceEfficient: '1', ...Object.fromEntries(geminiEnvironment.map(key => [key, process.env[key]])),
      AGY_LLM_GATEWAY_URL, AGY_LLM_GATEWAY_API_KEY, AGY_LLM_GATEWAY_MODELS, AGY_LLM_GATEWAY_WIRE_PROTOCOL },
  })
  const ready = Promise.withResolvers<RuntimeStatus>()
  const activated = Promise.withResolvers<void>()
  let status: RuntimeStatus
  let active = false
  let expected = false
  child.on('message', (value: RuntimeStatus | 'active') => {
    if (value === 'active') return activated.resolve()
    status = value
    if (active) report(value)
    else ready.resolve(value)
  })
  const exited = once(child, 'exit').then(([code]) => {
    ready.reject(new Error('引擎启动失败'))
    if (active && !expected) crashed()
    return code
  })
  void exited.catch(ready.reject)
  await ready.promise
  return {
    handover() { child.send('handover') },
    get status() { return status },
    async activate() {
      const timer = setTimeout(() => activated.reject(Error('引擎激活超时')),15000)
      try {
        child.send('activate')
        await Promise.race([activated.promise, exited.then(() => { throw new Error('引擎未就绪') })])
        active = true
      } finally { clearTimeout(timer) }
    },
    async close(drain = false) {
      expected = true
      const timer = active ? undefined : setTimeout(() => child.kill('SIGKILL'), 1000)
      try {
        if (child.connected) child.send(drain ? 'drain' : 'close')
        if (await exited !== 0) throw new Error('引擎退出异常')
      } finally { clearTimeout(timer) }
    },
  }
}

export async function activateUpdate(candidate: {activate():Promise<void>}, transaction: {commit():Promise<void>}) {
  await transaction.commit()
  await candidate.activate()
}

export async function supervise(data: string, entry: string) {
  await mkdir(data, { recursive: true, mode: 0o700 })
  const app = resolve(entry, '../../../..')
  const packaged = app.endsWith('.app')
  const program = packaged ? runtime(app) : { entry, node: process.execPath }
  const stateFile = join(data, 'service.json')
  const watchers = new Set<WireSession>()
  let status: ServiceStatus
  let updating: Promise<void> | undefined
  let installing: Promise<void> | undefined
  let closing = false
  function publish(change: Partial<ServiceStatus>) {
    status = { ...status, ...change }
    for (const link of watchers) link.send(status)
  }
  const path = controlPath(data)
  const control = await listenUnix(path, {
    aliases: legacySockets(path),
    onSession(link) { void link.closed.then(() => watchers.delete(link)) },
    onMessage(message, link) {
      const trigger = triggerUpdate.safeParse(message).data
      const request = trigger ?? LifecycleRequest.parse(message)
      if (request.type === 'service.watch') {
        watchers.add(link)
        if (status) link.send(status)
      } else if (request.type === 'service.drain') {
        if (!status || updating || installing || closing) return link.close()
        installing = drainForInstall(link).catch(() => link.close()).finally(() => { installing = undefined })
      } else if (status && !updating && !installing && !closing) {
        if (trigger) link.send('accepted')
        updating = update(request.source, trigger).finally(() => { updating = undefined })
      } else if (trigger) link.send('busy')
    },
  })
  const prior = existsSync(stateFile) ? JSON.parse(await readFile(stateFile, 'utf8')) : { crashes: 0 }
  const crashes = prior.crashes + (prior.running ? 1 : 0)
  const mark = (running: boolean) => writeFile(stateFile, JSON.stringify({ running, crashes }), { mode: 0o600 })
  await mark(true)
  const restored = packaged && await rollback(app, data)
  function crashed() {
    process.exitCode = 1
    void control.close()
  }
  const boot = () => start(data, program, publish, crashed)
  let writer = await boot()
  await writer.activate()
  status = { type: 'service.status', crashes, oldHostDraining: false, phase: restored ? 'rolledBack' : 'ready',
    ...writer.status }
  publish({})

  async function drainForInstall(link: WireSession) {
    publish({phase:'waiting',oldHostDraining:true})
    try {
      await writer.close(true)
      link.send({type:'service.drained'})
      await link.closed
    } finally {
      // The installer disconnected before launchd took over. Reopen the writer.
      if (!closing) {
        writer = await boot()
        await writer.activate()
        publish({...writer.status,phase:'ready',oldHostDraining:false})
      }
    }
  }

  async function update(source: string, trigger?: TriggerUpdate) {
    async function handover(error?: string) {
      if (!trigger) return
      const file = join(data, 'triggers', 'install-handover.json')
      await writeFile(file + '.tmp', JSON.stringify({ triggerId: trigger.triggerId, error }), { mode: 0o600 })
      await rename(file + '.tmp', file)
    }
    let transaction: Awaited<ReturnType<typeof stageUpdate>>
    try {
      if (!packaged) throw Error('当前环境不支持安装')
      transaction = await stageUpdate(app, data, source, trigger)
    } catch (error) {
      await handover((error as Error).message)
      if (trigger) writer.handover()
      publish({ phase: 'rejected' })
      return
    }
    const { version, directory, candidate } = transaction
    publish({ phase: 'waiting', pending: version, oldHostDraining: true })
    let candidateWriter
    try {
      await writer.close(true)
      const file = await takeSnapshot(data, directory)
      publish({ phase: 'trial', oldHostDraining: false })
      const trial = runtime(candidate)
      await promisify(execFile)(trial.node, [trial.entry, '--trial', file, version], { env: environment(data) })
      await transaction.promote()
      candidateWriter = await boot()
      if (candidateWriter.status.version !== version || candidateWriter.status.tasks !== status.tasks ||
          candidateWriter.status.buildNumber !== transaction.buildNumber || candidateWriter.status.series !== transaction.series) {
        throw new Error('运行版本或任务数不一致')
      }
      await activateUpdate(candidateWriter, {
        async commit() {
          await transaction.commit()
          await handover()
        },
      })
    } catch (error) {
      await candidateWriter?.close().catch(() => {})
      const restored = await rollback(app, data)
      await handover((error as Error).message)
      writer = await boot()
      await writer.activate()
      publish({ ...writer.status, phase: restored ? 'rolledBack' : 'rejected', pending: undefined, oldHostDraining: false })
      return
    }
    writer = candidateWriter
    await transaction.dispose()
    publish({ ...writer.status, phase: 'updated', pending: undefined })
  }

  return {
    path: localSocketPath(data),
    async close() {
      closing = true
      await updating
      await control.close()
      await installing
      await writer.close()
      await mark(false)
    },
  }
}
