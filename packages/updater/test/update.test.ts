import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, rmSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessRegistry } from '@clef/host/ownership'
import { connectUnix, desktopSocketPath, localSocketPath, versions } from '@clef/wire'
import { expect, it, onTestFinished, vi } from 'vitest'
import { requestInstall } from '../src/client.ts'
import { activateUpdate } from '../src/index.ts'
import { verifyPackage } from '../src/sign.ts'
import { rollback } from '../src/transaction.ts'
import { launch, provider, signingIdentity } from './fixtures.ts'

function testDirectory(prefix: string) {
  const cwd = mkdtempSync(join(tmpdir(), prefix))
  // Register before ownership so the registry stops processes first.
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  return cwd
}

function ownership(name: string) {
  const registry = new ProcessRegistry(name)
  onTestFinished(async () => {
    const report = await registry.cleanup()
    console.log(report)
    expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
  })
  return registry
}

it.runIf(process.platform === 'darwin')('drains a structured turn, kills an unresponsive candidate, restores the snapshot and upgrades', async () => {
  const cwd = testDirectory('cf-up-')
  const data = join(cwd, 'data')
  const registry = ownership('isolated-local-update')
  const build = signingIdentity(cwd)
  const app = await build('Installed', '1.0.0')
  const candidate = await build('Candidate', '1.0.1')
  const broken = await build('Broken', '1.0.1', 'writer')
  const incompatible = await build('Incompatible', '1.0.1', 'protocol')
  await expect(verifyPackage(app, incompatible, readFileSync(incompatible + '.sig'))).rejects.toThrow('协议版本不一致')
  provider(cwd)
  const engine = new LocalEngine(localSocketPath(data), 'mcp')
  const receipt = () => engine.request({ type: 'receipt.get', operationId: 'active' })
  let service
  try {
    // Nesting the trial under cwd would exceed the macOS socket path limit after realpath.
    service = await launch(cwd, app, registry, tmpdir())
    expect(await service.wait('ready')).toMatchObject({ version: '1.0.0', tasks: 0 })
    const info = Promise.withResolvers<unknown>()
    const desktop = await connectUnix(desktopSocketPath(data), { onMessage(frame) {
      if (typeof frame !== 'object' || !frame || !('type' in frame)) return
      if (frame.type === 'welcome') desktop.send({ type: 'provider.admin', requestId: 'gemini', command: { kind: 'inspect', driver: 'gemini' } })
      if (frame.type === 'provider.admin.result') info.resolve(frame)
    } })
    desktop.send({ type: 'hello', versions, client: 'desktop' })
    expect(await info.promise).toMatchObject({ result: { environmentConfigured: true } })
    desktop.close()
    const signature = readFileSync(candidate + '.sig')
    writeFileSync(candidate + '.sig', readFileSync(app + '.sig'))
    service.update(candidate)
    expect(await service.wait('rejected')).toMatchObject({ version: '1.0.0' })
    writeFileSync(candidate + '.sig', signature)

    const active = await startTurn(cwd, engine, registry, 'active')
    const originalSettings = { settingsVersion: 2, workspaceConflictPolicy: 'queue', onboarded: true }
    writeFileSync(join(data, 'settings.json'), JSON.stringify(originalSettings))
    service.update(broken)
    expect(await service.wait('waiting')).toMatchObject({ pending: '1.0.1', oldHostDraining: true })
    expect(await requestInstall(data, candidate, { triggerId: 'request1', mode: 'signed', cdHash: 'abc' })).toBe('busy')
    expect(await receipt()).toEqual(active)
    await engine.request({ type: 'command', operationId: 'stop', body: { kind: 'stop', target: { runId: 'active' } } })
    expect(await service.wait('trial')).toMatchObject({ oldHostDraining: false })
    await expect(receipt()).rejects.toThrow()
    expect(await service.wait('rolledBack')).toMatchObject({ version: '1.0.0', tasks: 1 })
    expect(JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8'))).toEqual(originalSettings)
    expect(await receipt()).toEqual(active)
    {
      using db = new DatabaseSync(join(data, 'clef.sqlite'), { readOnly: true })
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
    }
    const socket = createConnection(join(data, 'com.clef.triggers.v1.sock'))
    const lines = createInterface({ input: socket })
    async function call(op: string, fields = {}) {
      socket.write(JSON.stringify({ op, ...fields }) + '\n')
      const [line] = await once(lines, 'line')
      return JSON.parse(line).value
    }
    const config = await call('config.get')
    await call('config.set', { config: { ...config, enabled: true } })
    const root = join(data, 'triggers')
    const result = () => JSON.parse(readFileSync(join(root, 'outbox/install1.result.json'), 'utf8'))
    writeFileSync(join(root, 'inbox/install1.json'), JSON.stringify({
      version: 1, id: 'install1', source: 'test', createdAt: Date.now(),
      action: 'app.install_local', payload: { appPath: candidate },
    }))
    await vi.waitFor(() => expect(result().status).toBe('pending_approval'), { timeout: 5000 })
    expect((await call('events.decide', { triggerId: 'install1', revision: 1, decision: 'approve' })).status).toBe('running')
    socket.end()
    expect(await service.wait('updated')).toMatchObject({ version: '1.0.1', series: 'r2', buildNumber: 10001, tasks: 1, oldHostDraining: false })
    expect(await receipt()).toEqual(active)
    expect(existsSync(join(data, 'pending-update.json'))).toBe(false)
    expect(result()).toMatchObject({ status: 'succeeded', result: { buildNumber: 10001 } })
    expect(existsSync(join(root, 'install-handover.json'))).toBe(false)
    expect(existsSync(join(root, 'staged/install1'))).toBe(false)
  } finally {
    await service?.close()
  }
}, 30000)

async function startTurn(cwd: string, engine: LocalEngine, registry: ProcessRegistry, id: string) {
  const file = join(cwd, 'fixture.pids')
  const prior = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const events = watch(cwd)
  try {
    const result = await engine.request({ type: 'command', operationId: id, body: {
      kind: 'dispatch', sessionId: id, taskId: id, runId: id,
      execution: { routeId: 'codex' }, projectId: cwd, prompt: 'fixture',
    } })
    while (!existsSync(file) || readFileSync(file, 'utf8') === prior) await once(events, 'change')
    const [pid, host] = readFileSync(file, 'utf8').slice(prior.length).trim().split(' ').map(Number)
    registry.registerGroup(pid)
    registry.registerDetached(host)
    return result
  } finally {
    events.close()
  }
}

it.runIf(process.platform === 'darwin')('reports a lost host and reconciles unfinished turns without replay on restart', async () => {
  const cwd = testDirectory('cf-restart-')
  const data = join(cwd, 'data')
  const registry = ownership('isolated-recovery')
  const app = await signingIdentity(cwd)('Local', '1.0.0')
  provider(cwd)
  const engine = new LocalEngine(localSocketPath(data))
  let service
  try {
    service = await launch(cwd, app, registry)
    await service.wait('ready')
    await startTurn(cwd, engine, registry, 'lost')
    const [, host] = readFileSync(join(cwd, 'fixture.pids'), 'utf8').trim().split(' ').map(Number)
    process.kill(host, 'SIGTERM')
    expect((await service.wait('ready', 1)).attention[0]).toMatchObject({
      sessionId: 'lost', reason: 'resumable', providerSessionId: 'native-id',
    })
    await startTurn(cwd, engine, registry, 'unfinished')
    await service.close()
    service = undefined
    // Simulate the durable marker left by a power loss.
    writeFileSync(join(data, 'service.json'), JSON.stringify({ running: true, crashes: 0 }))
    service = await launch(cwd, app, registry)
    const status = await service.wait('ready')
    expect(status.crashes).toBe(1)
    expect(status.attention).toContainEqual(expect.objectContaining({ sessionId: 'unfinished', reason: 'review' }))
    const receipt = await engine.request({ type: 'receipt.get', operationId: 'unfinished' })
    expect(receipt.result.status).toBe('accepted')
    expect(readFileSync(join(cwd, 'fixture.pids'), 'utf8').trim().split('\n')).toHaveLength(2)
  } finally {
    await service?.close()
  }
}, 15000)

it.runIf(process.platform === 'darwin')('rejects a failed trial before promotion', async () => {
  const cwd = testDirectory('cf-try-')
  const build = signingIdentity(cwd)
  const app = await build('Installed', '1.0.0')
  const candidate = await build('Candidate', '1.0.1', 'trial')
  const service = await launch(cwd, app, ownership('failed-trial'))
  try {
    await service.wait('ready')
    service.update(candidate)
    await service.wait('trial')
    expect(await service.wait('rejected')).toMatchObject({ version: '1.0.0', oldHostDraining: false })
  } finally {
    await service.close()
  }
}, 15000)

it('does not activate when commit fails', async () => {
  let activated = false
  await expect(activateUpdate({ async activate() { activated = true } }, {
    async commit() { throw Error('commit') },
  })).rejects.toThrow('commit')
  expect(activated).toBe(false)
})

it.each([false, true])('recovers a crash with committed=%s and removes staging files', async committed => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-crash-'))
  const data = dir.path
  const stage = '.com.clef.app-Ab12Cd'
  const directory = join(data, stage)
  const app = join(data, 'Clef.app')
  const pending = join(data, 'pending-update.json')
  const db = join(data, 'clef.sqlite')
  const file = join(data, 'snapshots', stage + '.sqlite')
  mkdirSync(join(data, 'snapshots'))
  mkdirSync(directory)
  writeFileSync(pending, JSON.stringify({ stage }))
  writeFileSync(join(directory, 'previous.app'), 'old')
  writeFileSync(app, 'new')
  writeFileSync(file, 'old')
  writeFileSync(file + '.settings.json', '{}')
  writeFileSync(db, 'new')
  if (committed) {
    await expect(activateUpdate({
      async activate() {
        expect(existsSync(pending)).toBe(false)
        throw Error('crash')
      },
    }, { async commit() { unlinkSync(pending) } })).rejects.toThrow('crash')
  }
  expect(await rollback(app, data)).toBe(!committed)
  for (const path of [app, db]) expect(readFileSync(path, 'utf8')).toBe(committed ? 'new' : 'old')
  for (const path of [pending, directory, file, file + '.settings.json']) expect(existsSync(path)).toBe(false)
})
