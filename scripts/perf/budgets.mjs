// Offline PR checks. Keep the limits independent of the product constants.
import assert from 'node:assert/strict'
import { appendFileSync, globSync, readFileSync, statSync } from 'node:fs'
import { test } from 'node:test'
import { ClientRuntime, systemClock } from '../../packages/client-runtime/src/index.ts'
import { createServer } from '../../packages/mcp/src/server.ts'
import { initialState, project, transition } from '../../packages/orchestrator/src/index.ts'
import { replyText } from './replay.mjs'
import { encodeFrame } from '../../packages/wire/src/frames.ts'

const rows = []
function check(metric, value, limit) {
  rows.push({ metric, value, limit })
  assert.ok(value <= limit, `${metric} ${value} > ${limit}`)
}

test('desktop initial assets, shared subscriptions and five virtual minutes of idle', async t => {
  const root = 'apps/desktop/out/renderer/'
  const manifest = JSON.parse(readFileSync(root + '.vite/manifest.json', 'utf8'))
  const initial = new Set(['index.html'])
  function include(key) {
    const chunk = manifest[key]
    if (initial.has(chunk.file)) return
    initial.add(chunk.file)
    for (const css of chunk.css ?? []) initial.add(css)
    for (const dependency of chunk.imports ?? []) include(dependency)
  }
  include('index.html')
  check('renderer bytes', [...initial].reduce((sum, path) => sum + statSync(root + path).size, 0), 576 * 1024)
  for (const path of globSync('**/*.{css,js,mjs}', { cwd: root }).sort()) {
    if (!initial.has(path)) check(path, statSync(root + path).size, (path.endsWith('.css') ? 32 : 96) * 1024)
  }
  for (const [entry, limit] of [['xterm/lib/xterm.mjs', 352], ['addon-webgl/lib/addon-webgl.mjs', 132]]) {
    check(entry, statSync('apps/desktop/node_modules/@xterm/' + entry).size, limit * 1024)
  }

  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const calls = []
  const access = { permissions: 'control', todos: [] }
  let subscriptions = 0, bytes = 0, delivered = 0
  const link = {
    async authenticate() { calls.push('auth') },
    async readyToSync() { calls.push('sync') },
    async permissionsAndTodos() { calls.push('access'); return access },
    async probe() { calls.push('probe'); return true },
    async lookup() { calls.push('lookup') },
    async send() { calls.push('send') },
    onClose() { return () => {} },
    close() {},
    subscribe(request, receive) {
      subscriptions++
      calls.push('subscribe')
      const cursor = { host: 'local', stream: request.stream, generation: 1, seq: 1 }
      const data = { text: replyText }
      const frame = { kind: 'snapshot', cursor, caughtUp: true, data }
      bytes += encodeFrame(request).length + encodeFrame(frame).length
      receive(frame)
      return () => {}
    },
  }
  const client = new ClientRuntime({
    routes: () => ['lan'],
    async connect() { calls.push('connect'); return link },
  }, {}, { ...systemClock, random: () => 0 })
  const host = client.host('local')
  for (let i = 0; i < 2; i++) {
    host.streams.watch('session/1', view => { if (view.fresh) delivered++ })
  }
  host.connect()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(delivered, 2)
  assert.equal(subscriptions, 1)
  check('subscriptions', subscriptions, 1)
  check('detail request + snapshot bytes', bytes, 512)
  const before = calls.length
  t.mock.timers.tick(300_000)
  await new Promise(resolve => setImmediate(resolve))
  check('idle requests', calls.length - before, 0)
  host.suspend()
})

test('redelivery after replay cannot execute the same dispatch twice', () => {
  const command = { type: 'dispatch', operationId: 'op', runId: 'r', taskId: 'task',
    sessionId: 's', attemptId: 'a', turnId: 't', workspaceId: 'w', name: 'codex', input: '合成任务' }
  const first = transition(initialState(), command, 1)
  assert.equal(first.effects.length, 1)
  const replay = transition(first.events.reduce(project, initialState()), command, 2)
  assert.deepEqual(replay.receipt, first.receipt)
  assert.deepEqual(replay.events, [])
  check('duplicate executions', replay.effects.length, 0)
})

test('default MCP text returned by the server', async () => {
  const server = createServer({
    async call(name) {
      if (name === 'agent_batch') return { run: 'r', batch: 'b',
        started: Array.from({ length: 17 }, (_, i) => 'a' + i) }
      return { state: 'started', run: 'r', session: 's', attempt: 'a', turn: 't' }
    },
    async *subscribe() {
      yield { cursor: { host: 'local', stream: 'r', generation: 1, seq: 1 }, pending: 0,
        delivery: { resultId: 'o', attemptId: 'a', kind: 'done', summary: replyText } }
    },
  })
  let result
  const transport = {
    async start() {}, async close() {},
    async send(message) { result.resolve(message) },
  }
  try {
    await server.connect(transport)
    for (const [name, text, limit] of [
      ['agent_start', 'state=started', 512], ['agent_wait', 'state=done', 1024], ['agent_batch', 'started=', 4096],
    ]) {
      result = Promise.withResolvers()
      transport.onmessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
      const reply = (await result.promise).result
      assert.ok(!reply.isError && reply.content[0].text.includes(text))
      check(name + ' bytes', Buffer.byteLength(reply.content.map(item => item.text).join('')), limit)
    }
  } finally {
    await server.close()
  }
  console.table(rows)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '| Metric | Measured | Budget |\n|---|---:|---:|\n' +
      rows.map(r => `| ${r.metric} | ${r.value} | ${r.limit} |\n`).join(''))
  }
})
