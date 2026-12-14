import { once } from 'node:events'
import { existsSync, mkdtempDisposableSync, readFileSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LocalEngine } from '@clef/client-runtime/local'
import { ProcessRegistry } from '@clef/host/ownership'
import { localSocketPath } from '@clef/wire'
import { expect, it, onTestFinished } from 'vitest'
import { launch, provider, signingIdentity } from './fixtures.ts'

function ownership(name: string) {
  const registry = new ProcessRegistry(name)
  onTestFinished(async () => {
    const report = await registry.cleanup()
    console.log(report)
    expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
  })
  return registry
}

it.runIf(process.platform === 'darwin')('drains a structured turn, restores the writer and snapshot on failure, then upgrades', async () => {
  using dir = mkdtempDisposableSync('/tmp/clef-update-')
  const cwd = dir.path
  const data = join(cwd, 'data')
  const registry = ownership('isolated-local-update')
  const build = signingIdentity(cwd)
  const app = await build('Installed', '1.0.0')
  const candidate = await build('Candidate', '1.0.1')
  const broken = await build('Broken', '1.0.1', true)
  provider(cwd)
  const engine = new LocalEngine(localSocketPath(data), 'mcp')
  const receipt = () => engine.request({ type: 'receipt.get', operationId: 'active' })
  let service
  try {
    service = await launch(cwd, app, registry)
    expect(await service.wait('ready')).toMatchObject({ version: '1.0.0', tasks: 0 })
    const signature = readFileSync(candidate + '.sig')
    writeFileSync(candidate + '.sig', readFileSync(app + '.sig'))
    service.update(candidate)
    expect(await service.wait('rejected')).toMatchObject({ version: '1.0.0' })
    writeFileSync(candidate + '.sig', signature)

    const active = await startTurn(cwd, engine, registry, 'active')
    writeFileSync(join(data, 'settings.json'), '{"onboarded":true}')
    service.update(broken)
    expect(await service.wait('waiting')).toMatchObject({ pending: '1.0.1', oldHostDraining: true })
    expect(await receipt()).toEqual(active)
    await engine.request({ type: 'command', operationId: 'stop', body: { kind: 'stop', target: { runId: 'active' } } })
    expect(await service.wait('trial')).toMatchObject({ oldHostDraining: false })
    await expect(receipt()).rejects.toThrow()
    expect(await service.wait('rolledBack')).toMatchObject({ version: '1.0.0', tasks: 1 })
    expect(JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8'))).toEqual({ onboarded: true })
    expect(await receipt()).toEqual(active)
    {
      using db = new DatabaseSync(join(data, 'clef.sqlite'), { readOnly: true })
      expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
    }
    service.update(candidate)
    expect(await service.wait('updated')).toMatchObject({ version: '1.0.1', series: 'r2', buildNumber: 10001, tasks: 1, oldHostDraining: false })
    expect(await receipt()).toEqual(active)
    expect(existsSync(join(data, 'pending-update.json'))).toBe(false)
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
  using dir = mkdtempDisposableSync('/tmp/clef-restart-')
  const cwd = dir.path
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

it('keeps rollback available until the candidate acknowledges activation',async()=>{
  const {activateUpdate}=await import('../src/index.ts')
  const steps:string[]=[]
  const tx={async commit(){steps.push('commit')}}
  await expect(activateUpdate({async activate(){throw Error('activation')}},tx)).rejects.toThrow('activation')
  expect(steps).toEqual([])
  await activateUpdate({async activate(){steps.push('active')}},tx)
  expect(steps).toEqual(['active','commit'])
})
