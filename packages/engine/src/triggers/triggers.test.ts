import fs, { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { buildNumber } from '@clef/product'
import { openStore, type TriggerEvent } from '@clef/store'
import { expect, it, vi } from 'vitest'
import { configSchema, defaults, type TriggerConfig } from './schema.ts'
import { sessionPolicy, type TriggerLedger } from './actions.ts'
import { inboxWatcher, readRequest } from './files.ts'
import { triggerService } from './index.ts'

const notify = (id: string) => ({ version: 1, id, source: 'test', createdAt: Date.now(), action: 'notify', payload: { title: 'A', body: 'B' } })

it('rejects links, oversized requests and mismatched names', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  const file = join(dir.path, 'request1.json')
  writeFileSync(file, JSON.stringify(notify('request2')))
  const link = join(dir.path, 'request2.json')
  symlinkSync(file, link)
  await expect(readRequest(link)).rejects.toThrow()
  await expect(readRequest(file)).rejects.toThrow('ID')
  writeFileSync(file, JSON.stringify(notify('request1')).padEnd(65537))
  await expect(readRequest(file)).rejects.toThrow()
})

it('forbids automatic installs and confines auto dispatch to read-only within canonical roots', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  const config: TriggerConfig = { ...defaults, enabled: true, actions: { ...defaults.actions, 'session.start': 'auto' },
    sessionStart: { ...defaults.sessionStart } }
  expect(configSchema.safeParse({ ...config, actions: { ...config.actions, 'app.install_local': 'auto' } }).success).toBe(false)
  const payload = { cwd: dir.path, provider: 'codex', prompt: 'test', permissionMode: 'read-only' } as const
  await expect(sessionPolicy(payload, config)).rejects.toThrow('工作目录')
  config.sessionStart.allowedCwds = [dir.path]
  symlinkSync('/tmp', join(dir.path, 'outside'))
  await expect(sessionPolicy({ ...payload, cwd: join(dir.path, 'outside') }, config)).rejects.toThrow('工作目录')
  expect((await sessionPolicy(payload, config)).decision).toBe('auto')
  const write = { ...payload, permissionMode: 'full-access' } as const
  await expect(sessionPolicy(write, config)).rejects.toThrow('只读')
  config.sessionStart.maxPermissionMode = 'full-access'
  expect((await sessionPolicy(write, config)).decision).toBe('confirm')
  await expect(sessionPolicy({ ...payload, provider: 'gemini' }, config)).rejects.toThrow('permission-unsupported')
  await expect(sessionPolicy({ ...write, provider: 'gemini' }, config)).rejects.toThrow('未获授权')
  config.sessionStart.allowedProviders = ['gemini']
  expect((await sessionPolicy({ ...write, provider: 'gemini' }, config)).decision).toBe('confirm')
})

async function fixture(data: string) {
  const store = await openStore(data)
  const command = vi.fn<TriggerLedger['command']>()
  const lookup = vi.fn<TriggerLedger['lookup']>()
  const ledger: TriggerLedger = { store, serial: work => work(), command, lookup }
  const root = join(data, 'triggers')
  const socket = join(data, 'com.clef.triggers.v1.sock')
  async function call(op: string, fields = {}) {
    const client = createConnection(socket)
    const lines = createInterface({ input: client })
    client.write(JSON.stringify({ op, ...fields }) + '\n')
    const [line] = await once(lines, 'line')
    client.end()
    const reply = JSON.parse(line)
    if (reply.error) throw Error(reply.error)
    return reply.value
  }
  function deliver<T extends { id: string }>(item: T) {
    const file = join(root, 'inbox', item.id + '.json')
    writeFileSync(file + '.tmp', JSON.stringify(item), { mode: 0o600 })
    renameSync(file + '.tmp', file)
    return file
  }
  const read = (id: string) => JSON.parse(readFileSync(join(root, 'outbox', id + '.result.json'), 'utf8'))
  let service: Awaited<ReturnType<typeof triggerService>>
  return { ledger, lookup, command, root, socket, deliver, read, call,
    start: async () => { service = await triggerService(data, ledger) },
    async [Symbol.asyncDispose]() { await service?.close(); await store.close() },
  }
}

it('wakes for a delivery made during the initial scan', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  let scans = 0
  const watcher = inboxWatcher(dir.path, () => {
    if (++scans === 1) writeFileSync(join(dir.path, 'request1.json'), JSON.stringify(notify('request1')))
  })
  try {
    watcher.start()
    await vi.waitFor(() => expect(scans).toBeGreaterThan(1), { timeout: 3000 })
  } finally { watcher.stop() }
})

it('picks up a delivery without watch notifications and stops polling on stop', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  const silent = fs.watch(dir.path, { persistent: false })
  using _watch = vi.spyOn(fs, 'watch').mockReturnValue(silent)
  const file = join(dir.path, 'request1.json')
  const processed: string[] = []
  const scan = vi.fn(() => {
    if (existsSync(file)) {
      processed.push(JSON.parse(readFileSync(file, 'utf8')).id)
      fs.unlinkSync(file)
    }
  })
  const watcher = inboxWatcher(dir.path, scan)
  vi.useFakeTimers()
  try {
    watcher.start()
    writeFileSync(file, JSON.stringify(notify('request1')))
    await vi.advanceTimersByTimeAsync(2000)
    expect(processed).toEqual(['request1'])
    watcher.stop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(scan).toHaveBeenCalledTimes(2)
  } finally {
    watcher.stop()
    vi.useRealTimers()
  }
})

it('debounces concurrent files, expires, deduplicates, limits and hot stops', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  await using test = await fixture(dir.path)
  await test.start()
  expect(statSync(test.socket).mode & 0o777).toBe(0o600)
  expect(await test.call('config.get')).toEqual(defaults)
  const item = notify('request1')
  test.deliver(item)
  test.deliver({ ...notify('expired1'), createdAt: 0 })
  const enable = () => test.call('config.set', { config: { ...defaults, enabled: true } })
  await enable()
  await vi.waitFor(() => expect(test.read(item.id).status).toBe('succeeded'))
  expect(test.read('expired1').status).toBe('expired')
  const first = test.read(item.id)
  const path = test.deliver({ ...item, payload: { body: 'B', title: 'A' } })
  await vi.waitFor(() => expect(existsSync(path)).toBe(false))
  expect(test.read(item.id)).toEqual(first)
  test.deliver({ ...item, source: 'other' })
  await vi.waitFor(() => expect(test.read(item.id).status).toBe('conflict'))
  for (let i = 0; i < 10; i++) test.deliver(notify('burst000' + i))
  await vi.waitFor(async () => expect((await test.call('events.list')).filter((e: TriggerEvent) => e.status === 'succeeded')).toHaveLength(10))
  expect((await test.call('events.list')).filter((e: TriggerEvent) => e.status === 'denied')).toHaveLength(1)
  await test.call('config.set', { config: defaults })
  const queued = test.deliver(notify('restart1'))
  expect(await test.ledger.store.trigger('restart1')).toBeNull()
  await enable()
  await vi.waitFor(() => expect(existsSync(queued)).toBe(false))
})

it('rechecks policy on approval and only dispatches once with engine-owned IDs', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  await using test = await fixture(dir.path)
  await test.start()
  const config = { ...defaults, enabled: true, sessionStart: { ...defaults.sessionStart, allowedCwds: [dir.path] } }
  await test.call('config.set', { config })
  const request = { ...notify('session1'), action: 'session.start', payload: { cwd: dir.path, provider: 'codex', prompt: 'inspect' } }
  test.deliver(request)
  test.deliver({ ...request, id: 'session2' })
  await vi.waitFor(() => {
    for (const id of ['session1', 'session2']) expect(existsSync(join(test.root, 'outbox', id + '.result.json'))).toBe(true)
  }, { timeout: 5000 })
  expect(test.read('session2').status).toBe('pending_approval')
  test.command.mockResolvedValue({ type: 'receipt', operationId: 'trigger:session1', recordedAt: 1, digest: 'd', result: { status: 'accepted' } })
  const approve = (triggerId: string) => test.call('events.decide', { triggerId, revision: 1, decision: 'approve' })
  await Promise.all([approve('session1'), approve('session1')])
  expect(test.command).toHaveBeenCalledTimes(1)
  expect(test.command.mock.calls[0][0]).toMatchObject({ operationId: 'trigger:session1',
    body: { kind: 'dispatch', runId: expect.any(String), execution: { routeId: 'codex', permissionMode: 'read-only' } } })
  await test.call('config.set', { config: { ...defaults, enabled: true } })
  expect((await approve('session2')).status).toBe('denied')
})

it('reconciles accepted dispatch, install handover and expired approvals without replay', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'triggers-'))
  await using test = await fixture(dir.path)
  const event: TriggerEvent = {
    id: 'session1', source: 'test', requestDigest: 'd', action: 'session.start', payload: {}, status: 'running',
    decision: 'confirm', revision: 1, summary: {}, result: null, error: null, decidedBy: 'desktop', decidedAt: 1,
    createdAt: 0, expiresAt: 1000, updatedAt: 1,
  }
  const staged = join(test.root, 'staged', 'install1')
  mkdirSync(staged, { recursive: true })
  const file = join(test.root, 'install-handover.json')
  writeFileSync(file, JSON.stringify({ triggerId: 'install1' }))
  await test.ledger.store.insertTrigger(event)
  await test.ledger.store.insertTrigger({ ...event, action: 'app.install_local', id: 'install1', summary: { buildNumber } })
  await test.ledger.store.insertTrigger({ ...event, status: 'pending_approval', id: 'expired1' })
  test.lookup.mockResolvedValue({ type: 'receipt', operationId: 'trigger:session1', recordedAt: 1, digest: 'd',
    result: { status: 'accepted', sessionId: 'original' } })
  await test.start()
  expect(test.read('session1').result.sessionId).toBe('original')
  expect(test.command).not.toHaveBeenCalled()
  expect(test.read('install1').status).toBe('succeeded')
  expect(test.read('expired1').status).toBe('expired')
  expect(existsSync(file) || existsSync(staged)).toBe(false)
})
