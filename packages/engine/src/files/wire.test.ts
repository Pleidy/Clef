import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { LocalEngine } from '@clef/client-runtime/local'
import { ShellMessage, WireFrame, type Command, type FileQuery, type ShellRequest } from '@clef/contracts'
import { ProcessRegistry } from '@clef/host/ownership'
import { connectUnix, versions } from '@clef/wire'
import { afterEach, expect, it, vi } from 'vitest'
import { startEngine } from '../server.ts'
import * as editors from './editors.ts'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const marker = 'synthetic-' + crypto.randomUUID()
const path = 'src/编曲.ts'
const contents = '第一行\nconst 映射 = x => x?.[0] ?? "空"\n'
const location = { sessionId: 'session' }

function fixture(root: string) {
  const project = join(root, 'project')
  const data = join(root, 'data')
  const driver = join(root, 'codex')
  vi.stubEnv('HOME', root)
  vi.stubEnv('PATH', [root, dirname(process.execPath), '/usr/bin', '/bin'].join(':'))
  vi.stubEnv('CLEF_RELAY_URL', 'wss://example.invalid/' + marker)
  mkdirSync(data)
  mkdirSync(join(project, 'src'), { recursive: true })
  writeFileSync(join(project, path), contents)
  writeFileSync(join(project, '.gitignore'), '*.dat\n')
  writeFileSync(join(project, 'src/.gitignore'), '!public.dat\nprivate.txt\n')
  for (const file of ['public.dat', 'private.txt', 'hidden.dat']) writeFileSync(join(project, 'src', file), file)
  symlinkSync(data, join(project, 'outside'))
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ providerPaths: { codex: driver }, apiKey: marker }))
  const { reply } = JSON.parse(readFileSync(new URL('../../../providers/test/fixtures/codex.json', import.meta.url), 'utf8'))
  reply.splice(4, 0, ...[
    { id: 'cmd', type: 'commandExecution', command: 'unit', status: 'completed', aggregatedOutput: '工具输出' },
    { id: 'file', type: 'fileChange', changes: [{ path }] },
  ].map(item => ({ method: 'item/completed', params: { threadId: 's1', turnId: 't1', item } })))
  writeFileSync(driver, `#!${process.execPath}
const { appendFileSync } = require('node:fs')
appendFileSync(${JSON.stringify(join(root, 'pids'))}, process.pid + ' ' + process.ppid + ' ')
const frames = ${JSON.stringify(reply)}
const send = frame => console.log(JSON.stringify(frame))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { method, id } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: {} })
  if (method === 'thread/start') frames.splice(0,2).forEach(send)
  if (method === 'turn/start') frames.forEach(send)
})
`, { mode: 0o700 })
  return { project, data }
}

async function client(data: string) {
  const engine = await startEngine(data)
  const incoming = new PassThrough({ objectMode: true })
  const wire = await connectUnix(engine.desktopPath, { onMessage: item => { incoming.write(WireFrame.or(ShellMessage).parse(item)) } })
  const stream = incoming[Symbol.asyncIterator]()
  async function send(request: WireFrame | ShellRequest): Promise<WireFrame | ShellMessage> {
    wire.send(request)
    return (await stream.next()).value
  }
  expect((await send({ type: 'hello', versions, client: 'desktop' })).type).toBe('welcome')
  async function command(body: Command['body'], operationId: string = crypto.randomUUID()) {
    const response = await send({ type: 'command', operationId, body })
    if (response.type !== 'receipt') throw new Error(response.type)
    expect(response.operationId).toBe(operationId)
    return response.result
  }
  async function accepted(body: Command['body'], operationId?: string) {
    const result = await command(body, operationId)
    if (result.status !== 'accepted') throw new Error(result.status === 'rejected' ? result.reason : result.status)
    return result
  }
  return {
    command, accepted,
    shell: (action: ShellRequest['action']) => send({ type: 'desktop.shell', requestId: crypto.randomUUID(), action }),
    async query(query: FileQuery['query']) {
      const requestId = crypto.randomUUID()
      const frame = await send({ type: 'files.query', requestId, query })
      if (frame.type !== 'files.page') throw new Error(frame.type)
      expect(frame.requestId).toBe(requestId)
      return frame.result
    },
    async dispatch(projectId: string, attachments?: string[]) {
      const runId = 'run'
      const result = await accepted({ kind: 'dispatch', ...location, runId, projectId, attachments, taskId: 'task',
        label: '原名', execution: { routeId: 'codex', permissionMode: 'read-only' }, prompt: '修复 C++::draw() ' + marker })
      const listener = new LocalEngine(engine.path, 'cli').subscribe({ run_id: runId, consumer: 'test' }, AbortSignal.timeout(8000))
      try {
        expect((await listener.next()).value?.delivery?.summary).toBe('你好')
      } finally {
        await listener.return(undefined)
      }
      return result.turnId!
    },
    async [Symbol.asyncDispose]() {
      wire.close()
      await engine.close()
    },
  }
}

function verify(root: string) {
  const registry = new ProcessRegistry('files')
  const pids = readFileSync(join(root, 'pids'), 'utf8').trim().split(/\s+/).map(Number)
  for (const pid of new Set(pids)) registry.registerDetached(pid)
  const report = registry.sample()
  console.log(JSON.stringify({ registered: new Set(pids).size, ...report }))
  expect(report).toMatchObject({ residualProcesses: 0, unknown: [] })
}

it('searches original turns and project files, respects nested ignores and opens the resolved line over Wire', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-find-'))
  const { project, data } = fixture(root.path)
  const log = join(root.path, 'editor-args')
  for (const name of ['code', 'cursor', 'zed', 'xed', 'idea', 'webstorm', 'clion', 'goland', 'pycharm', 'rider', 'rustrover']) {
    writeFileSync(join(root.path, name), `#!/bin/sh
echo $$ >> "${join(root.path, 'pids')}"
printf '%s\\n' "$@" > "${log}"
`, { mode: 0o700 })
  }
  {
    await using api = await client(data)
    const turnId = await api.dispatch(project)
    const search = (text: string) => api.query({ kind: 'search', text })
    expect(await search('你')).toMatchObject({ hits: [{ ...location, turnId, source: 'reply', match: '你' }] })
    expect(await search('C++::draw()')).toMatchObject({ hits: [{ turnId, source: 'prompt' }] })
    expect(await search('工具输出')).toMatchObject({ hits: [{ turnId, source: 'tool' }] })
    expect(await search(path)).toMatchObject({ hits: expect.arrayContaining([
      expect.objectContaining({ turnId, path, source: 'path' }),
    ]) })
    expect(await search('原名')).toMatchObject({ hits: [{ turnId, source: 'title' }] })
    await api.accepted({ kind: 'nameSession', ...location, title: '新标题' })
    expect(await search('原名')).toMatchObject({ hits: [] })
    expect(await search('新标题')).toMatchObject({ hits: [{ turnId, source: 'title' }] })

    const away = { from: 0, to: Date.now() }
    expect(await api.shell({ kind: 'readActivity', away })).toMatchObject({ items: [{ turnId, kind: 'completed' }] })
    const before = await api.shell({ kind: 'storage', reclaim: false })
    if (before.type !== 'desktop.storage') throw new Error(before.type)
    expect(before.usage.reclaimable).toBeGreaterThan(0)
    expect(await api.shell({ kind: 'storage', reclaim: true })).toMatchObject({ usage: { indexes: 0, reclaimable: 0 } })
    expect(await search('工具输出')).toMatchObject({ hits: [{ turnId, source: 'tool' }] })

    const listing = await api.query({ kind: 'files.list', ...location, path: 'src' })
    if (listing.kind !== 'files.list') throw new Error(listing.kind)
    expect(listing.entries.map(item => item.path).sort()).toEqual(['src/.gitignore', 'src/public.dat', path].sort())
    const read = (path: string) => api.query({ kind: 'files.read', ...location, path })
    expect(await read(path)).toMatchObject({ data: Buffer.from(contents).toString('base64'), nextOffset: null })
    for (const file of ['../data/settings.json', 'outside/settings.json', 'src/private.txt', 'src/hidden.dat']) {
      expect(await read(file)).toMatchObject({ kind: 'error' })
    }
    const find = (text: string) => api.query({ kind: 'files.search', text, ...location })
    expect(await find('映射')).toMatchObject({ hits: [{ path, turnId, source: 'file', line: 2, column: 7 }] })
    expect(await find('?.[')).toMatchObject({ hits: [{ path, line: 2 }] })
    expect(await find('hidden.dat')).toMatchObject({ hits: [] })
    writeFileSync(join(project, path), '改动')
    expect(await find('映射')).toMatchObject({ hits: [] })
    expect(await find('改动')).toMatchObject({ hits: [{ path, line: 1 }] })
    const list = await api.query({ kind: 'editors.list' })
    expect(list).toMatchObject({ editors: expect.arrayContaining(['vscode', 'zed', 'cursor', 'xcode', 'idea'].map(id =>
      expect.objectContaining({ id }))) })
    expect(existsSync(log)).toBe(false)
    await api.accepted({ ...location, kind: 'editor.open', editor: 'vscode', path, line: 2 })
    expect(readFileSync(log, 'utf8')).toBe('--goto\n' + realpathSync(join(project, path)) + ':2\n')
    expect(await api.command({ ...location, kind: 'editor.open', editor: 'zed', path: 'outside/settings.json' }))
      .toEqual({ status: 'rejected', reason: 'outside-project' })
    renameSync(join(project, path), join(project, 'src/removed.dat'))
    expect(await find('改动')).toMatchObject({ hits: [] })
  }
  {
    await using api = await client(data)
    expect(await api.query({ kind: 'search', text: '你好' })).toMatchObject({ hits: [{ ...location, source: 'reply' }] })
  }
  verify(root.path)
}, 15000)

it('exports Markdown, JSON and attachment bytes, reveals a saved export and only emits redacted diagnostics over Wire', async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'clef-save-'))
  const { project, data } = fixture(root.path)
  const reveal = vi.spyOn(editors, 'reveal').mockResolvedValue(undefined)
  const unpack = (archive: string, file?: string) =>
    execFileSync('/usr/bin/unzip', ['-p', archive, ...file ? [file] : []])
  {
    await using api = await client(data)
    const add = async (text: string) => (await api.accepted({
      kind: 'attachment.save', name: 'notes (1).txt', data: Buffer.from(text).toString('base64'),
    })).ref!
    const refs = [await add(marker), await add('附件二')]
    const turnId = await api.dispatch(project, refs)
    const session = { kind: 'session.export', ...location } as const
    const md = (await api.accepted({ ...session, format: 'markdown', includeAttachments: false, includeTools: false })).ref!
    const plain = readFileSync(md, 'utf8')
    expect(plain.includes('你好') && !plain.includes('工具输出') && !plain.includes('attachments/')).toBe(true)
    const zip = (await api.accepted({ ...session, format: 'markdown' })).ref!
    const markdown = unpack(zip, 'session.md').toString()
    expect(markdown.includes('工具输出') && markdown.includes('attachments/1/notes%20%281%29.txt')).toBe(true)
    expect(unpack(zip, 'attachments/1/notes (1).txt').equals(Buffer.from(marker))).toBe(true)
    expect(unpack(zip, 'attachments/2/notes (1).txt').toString()).toBe('附件二')
    const json = (await api.accepted({ ...session, format: 'json', includeTools: false })).ref!
    const record = JSON.parse(readFileSync(json, 'utf8')).turns[0]
    expect(record.turnId).toBe(turnId)
    expect(record.tools).toBeUndefined()
    expect(record.attachments.map((file: { id: string }) => file.id)).toEqual(refs)
    expect(Buffer.from(record.attachments[1].data, 'base64').toString()).toBe('附件二')
    await api.accepted({ kind: 'export.reveal', ref: zip }, 'reveal')
    await api.accepted({ kind: 'export.reveal', ref: zip }, 'reveal')
    expect(reveal).toHaveBeenCalledExactlyOnceWith(zip)
    const report = (await api.accepted({ kind: 'diagnostics.export' })).ref!
    const all = unpack(report).toString()
    expect([marker, root.path, '工具输出', '修复', '你好', Buffer.from(marker).toString('base64')]
      .some(secret => all.includes(secret))).toBe(false)
    expect(JSON.parse(unpack(report, 'diagnostics.json').toString())).toMatchObject({
      redacted: true, turns: [{ status: 'ended', work: 'succeeded' }],
    })
    expect(unpack(report, 'events.jsonl').toString()).toContain('turnChanged')
  }
  verify(root.path)
}, 15000)
