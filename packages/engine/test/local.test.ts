import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cli } from '@clef/cli'
import { LocalEngine } from '@clef/client-runtime/local'
import { localFrame, WireFrame } from '@clef/contracts'
import { createServer } from '@clef/mcp'
import { connectUnix, listenUnix, localHost, localSocketPath, localVersions, readLabel } from '@clef/wire'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, it, vi } from 'vitest'
import * as commands from '../src/commands/index.ts'
import { actor } from '../src/decisions/wire.ts'
import { launcher } from '../src/extensions/phone/tasks.ts'
import * as ledgers from '../src/ledger.ts'
import { localFields, localReply } from '../src/local-replies.ts'
import { startEngine } from '../src/server.ts'

it.each([
  [actor('desktop'), 'Clef'], [actor('mobile'), 'Mobile'], [launcher('test'), 'Clef'],
] as const)('delegates from a %j chat through MCP and CLI', async (origin, source) => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-delegate-'))
  using _executor = vi.spyOn(commands, 'batchExecutor').mockReturnValue(async () => {})
  const ledger = await ledgers.openLedger(dir.path)
  using _open = vi.spyOn(ledgers, 'openLedger').mockResolvedValue(ledger)
  const engine = await startEngine(dir.path)
  const server = createServer(new LocalEngine(engine.path, 'mcp'))
  const client = new Client({ name: 'Antigravity', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const call = async (name: string, args = {}) => {
    const reply = await client.callTool({ name, arguments: { cwd: dir.path, master_session_id: 'external', json: true, ...args } })
    return JSON.parse((reply.content as { text: string }[])[0].text)
  }
  try {
    await server.connect(b)
    await client.connect(a)
    vi.stubEnv('CLEF_CALLER', undefined)
    vi.stubEnv('CLEF_PARENT_ATTEMPT', undefined)
    const external = await call('agent_start', { prompt: 'external', run_id: 'external-run' })
    expect(external.run).toBe('external-run')
    expect(readLabel(ledger.desktopState().sessions[external.session].name))
      .toMatchObject({ master_session_id: 'external', master_source: 'Antigravity' })
    vi.stubEnv('CLEF_PARENT_ATTEMPT', external.attempt)
    expect(await call('agent_start', { prompt: 'nested' })).toMatchObject({ code: 'nested-delegation' })

    const root = await ledger.serial(() => ledger.command({ type: 'command', operationId: 'root', body: {
      kind: 'dispatch', runId: 'chat', taskId: 'root', prompt: 'main', projectId: dir.path,
      execution: { routeId: 'codex', permissionMode: 'read-only' },
    } }, origin))
    if (root.type !== 'receipt' || root.result.status !== 'accepted') throw Error('Root rejected')
    const { attemptId, sessionId } = root.result
    expect(readLabel(ledger.desktopState().sessions[sessionId!].name).master_source).toBe(source)
    vi.stubEnv('CLEF_PARENT_ATTEMPT', attemptId)
    const child = await call('agent_start', { prompt: 'start' })
    const review = JSON.parse(await cli(['review', '--background', '--prompt', 'review', '--cwd', dir.path,
      '--master-session-id', 'external', '--master-source', 'Codex', '--json'], new LocalEngine(engine.path)))
    const batch = await call('agent_batch', { tasks: [{ prompt: 'one' }, { prompt: 'two' }] })
    expect([child.run, review.run, batch.run]).toEqual(['chat', 'chat', 'chat'])
    expect(batch.started).toHaveLength(2)
    const state = ledger.desktopState()
    for (const id of [child.attempt, review.attempt, ...batch.started]) {
      const attempt = state.attempts[id]
      const session = state.sessions[attempt.sessionId]
      expect(state.tasks[attempt.taskId].runId).toBe('chat')
      expect(session).toMatchObject({ parentSessionId: sessionId, access: 'read-only' })
      expect(readLabel(session.name)).toMatchObject({ master_session_id: sessionId, master_source: source })
    }
    vi.stubEnv('CLEF_PARENT_ATTEMPT', child.attempt)
    expect(await call('agent_run', { prompt: 'nested', parent_attempt_id: attemptId }))
      .toMatchObject({ code: 'nested-delegation', reason: expect.stringContaining('子会话') })
  } finally {
    vi.unstubAllEnvs()
    await client.close()
    await server.close()
    await engine.close()
  }
})

it('negotiates the highest common local version on legacy names and rejects extra command fields', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-local-'))
  const engine = await startEngine(dir.path)
  try {
    for (const max of [25, 28, 31, 32]) {
      const reply = Promise.withResolvers<unknown>()
      const path = max > 31 ? engine.path : join(dir.path, `com.clef.clefd.v${max}.sock`)
      const link = await connectUnix(path, { onMessage: reply.resolve })
      link.send({ type: 'hello', client: 'mcp', versions: { min: 25, max } })
      expect(await reply.promise).toMatchObject({ type: 'welcome', version: Math.min(max, localVersions.max) })
      link.send({ type: 'command', operationId: 'op', body: { kind: 'stop', target: { sessionId: 's' }, unknown: true } })
      await link.closed
    }
  } finally { await engine.close() }
})

it('keeps the same MCP client across engine replacement and distinguishes offline from incompatible', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'clef-local-'))
  const path = localSocketPath(dir.path)
  vi.stubEnv('CLEF_CALLER', undefined)
  const server = createServer(new LocalEngine(path, 'mcp'))
  const client = new Client({ name: 'Antigravity', version: '1' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const list = async () => {
    const result = await client.callTool({ name: 'agent_list_sessions', arguments: { json: true } })
    return JSON.parse((result.content as { text: string }[])[0].text)
  }
  try {
    await server.connect(b)
    await client.connect(a)
    expect(await list()).toMatchObject({ code: 'engine-offline' })
    const workflow = await client.callTool({ name: 'agent_workflow', arguments: { action: 'list', json: true } })
    expect(JSON.parse((workflow.content as { text: string }[])[0].text)).toEqual({
      state: 'error', code: 'engine-offline', reason: '无法连接 Clef 引擎',
    })
    const old = await listenUnix(path, {
      onSession() {},
      onMessage(_, link) { link.send({ type: 'incompatible', versions: { min: 33, max: 33 } }) },
    })
    try {
      expect(await list()).toMatchObject({ code: 'incompatible', reason: 'Clef 已更新，请退出并重新打开 Antigravity' })
    } finally { await old.close() }
    const next = await listenUnix(path, {
      onSession() {},
      onMessage(data, link) {
        const frame = WireFrame.parse(data)
        if (frame.type === 'hello') return link.send({ type: 'welcome', host: localHost,
          versions: { min: 25, max: 28, extra: true }, version: 28 })
        if (frame.type !== 'agent.query') return
        link.send({ type: 'future.notice' })
        link.send({ type: 'agent.page', requestId: frame.requestId, extra: true, sessions: [
          { session: 's', state: 'running', title: 'Test', provider: 'codex', attempt: 'a', run: 'r', extra: true },
        ] })
      },
    })
    try { expect((await list()).sessions[0]).toEqual({ session: 's', state: 'running', title: 'Test', provider: 'codex', attempt: 'a', run: 'r' }) }
    finally { await next.close() }
  } finally {
    vi.unstubAllEnvs()
    await client.close()
    await server.close()
  }
})

it('strips a new optional field for strict v31 and sends it to tolerant v32', () => {
  const row = { session: 's', state: 'running', title: 'Test', provider: 'codex', attempt: 'a', run: 'r' }
  const page = { type: 'agent.page', requestId: 'id', sessions: [{ ...row, extra: true }] }
  localFields.push({ message: page.type, field: 'sessions.extra', since: 32 })
  try {
    const legacy = localReply(page.type, page, 31)
    expect(WireFrame.parse(legacy)).toEqual({ ...page, sessions: [row] })
    const current = localReply(page.type, page, 32)
    expect(current.sessions[0].extra).toBe(true)
    expect(localFrame(current)).toEqual(legacy)
  } finally { localFields.pop() }
})
