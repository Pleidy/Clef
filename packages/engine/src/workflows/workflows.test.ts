import { once } from 'node:events'
import { existsSync, mkdtempDisposableSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { cli } from '@clef/cli'
import { LocalEngine } from '@clef/client-runtime/local'
import { localSocketPath } from '@clef/wire'
import { expect, it } from 'vitest'
import { workflowService } from './index.ts'
import { readConfig } from './files.ts'
import { builtins, controlSchema, workflowSchema } from './schema.ts'

const step = { id: 'one', actor: 'cli', provider: 'codex', mode: 'review', title: '审查', prompt: '检查改动', readOnly:false }
const preset = { id: 'my-review', name: '我的审查', steps: [step] }

it('keeps legacy read-only choices on disk distinct from defaults for new steps', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'workflows-'))
  const file = join(dir.path, 'config.json')
  const steps = ['analysis', 'review', 'write'].map(mode => ({ ...step, mode, id: mode, readOnly: undefined }))
  const saved = JSON.stringify([{ ...preset, steps: [...steps, step] }])
  writeFileSync(file, saved)
  const [loaded] = await readConfig(file)
  expect(loaded.steps.map(s => s.actor === 'cli' && s.readOnly)).toEqual([true, true, false, false])
  expect(readFileSync(file, 'utf8')).toBe(saved)
  expect(workflowSchema.parse({ ...preset, steps }).steps.every(s => s.actor === 'cli' && !s.readOnly)).toBe(true)
})

it('validates preset fields, steps and read-only driver permissions', () => {
  for (const change of [{ id: 'A' }, { name: '' }, { name: '名'.repeat(65) }, { steps: [] },
    { steps: Array(13).fill(step) }, { steps: [{ ...step, actor: 'master' }] }]) {
    expect(workflowSchema.safeParse({ ...preset, ...change }).success).toBe(false)
  }
  for (const provider of ['gemini', 'agy']) {
    for (const mode of ['analysis', 'review']) {
      expect(workflowSchema.parse({ ...preset, steps: [{ ...step, mode, provider }] }).steps).toHaveLength(1)
      expect(() => workflowSchema.parse({ ...preset, steps: [{ ...step, mode, provider,readOnly:true }] })).toThrow(provider + ' 不支持只读')
    }
    expect(workflowSchema.parse({ ...preset, steps: [{ ...step, mode: 'write', provider }] }).steps).toHaveLength(1)
  }
  for (const workflow of builtins) {
    expect(() => controlSchema.parse({ op: 'save', workflow: { ...workflow, builtin: false } })).toThrow('不可覆盖')
    expect(() => controlSchema.parse({ op: 'delete', id: workflow.id })).toThrow('不可删除')
  }
})

it('serializes atomic writes, publishes changes and serves complete workflows to local clients', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'workflows-'))
  const path = join(dir.path, 'com.clef.workflows.v1.sock')
  const root = join(dir.path, 'workflows')
  const file = join(root, 'config.json')
  const service = await workflowService(dir.path)
  const engine = new LocalEngine(localSocketPath(dir.path))
  const show = async (...args: string[]) => JSON.parse(await cli(['workflow', 'show', ...args, '--json'], engine)).workflow
  async function call(request: object) {
    const socket = createConnection(path)
    const lines = createInterface({ input: socket })
    socket.write(JSON.stringify(request) + '\n')
    const [line] = await once(lines, 'line')
    socket.end()
    return JSON.parse(line)
  }
  const subscriber = createConnection(path)
  const events = createInterface({ input: subscriber })[Symbol.asyncIterator]()
  const changed = async () => expect(JSON.parse((await events.next()).value!)).toEqual({ type: 'changed' })
  const closed = once(subscriber, 'close')
  try {
    expect(statSync(path).mode & 0o777).toBe(0o600)
    subscriber.write('{"op":"subscribe"}\n')
    await changed()
    expect(JSON.parse(await cli(['workflow', 'list', '--json'], engine)).workflows).toEqual(builtins)
    expect(JSON.parse(await cli(['workflow', 'list', '--name', '快速审查', '--json'], engine)).workflows).toEqual([builtins[0]])
    expect(await show('快速审查')).toEqual(builtins[0])
    expect(await show('review-then-fix')).toEqual(builtins[1])
    expect((await call({ op: 'get', name: '快速' })).error).toBe('未找到工作流')
    const workflow = { ...preset, steps: [step, { ...step, id: 'two', modelProfile: 'fast' },
      { ...step, id: 'three', model: 'gpt-5.4', effort: 'high', prompt: '测试'.repeat(500) }] }
    const { value } = await call({ op: 'save', workflow })
    await changed()
    expect(value.steps).toStrictEqual(workflow.steps)
    expect(await show('--id', preset.id)).toEqual(value)
    expect(await show('--name', preset.name)).toEqual(value)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    await Promise.all(['aa', 'bb'].map(id => call({ op: 'save', workflow: { ...preset, id, name: id } })))
    await changed()
    await changed()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(3)
    const before = statSync(file).ino
    await call({ op: 'delete', id: preset.id })
    await changed()
    expect(statSync(file).ino).not.toBe(before)
    expect(JSON.parse(readFileSync(file, 'utf8')).map((w: typeof preset) => w.id).sort()).toEqual(['aa', 'bb'])
    expect(readdirSync(root)).toEqual(['config.json'])
  } finally { await service.close() }
  await closed
  expect(existsSync(path)).toBe(false)
})
