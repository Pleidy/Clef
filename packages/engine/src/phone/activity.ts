import { ChildThreads, type ChildListener } from '../projections/children.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { normalizeQuestions, type PhoneActivity, type PhoneFrame } from '@clef/contracts'
import type { Turn } from '@clef/orchestrator'
import { thumbnail } from './thumbnail.ts'
import { frames } from '../files/tools.ts'

const labels: Record<string, string> = {
  commandExecution: '运行命令', fileChange: '修改文件', mcpToolCall: '调用工具', dynamicToolCall: '调用工具',
  imageGeneration: '生成图片', imageView: '查看图片', webSearch: '搜索网页', subAgentActivity: '子任务',
  collabAgentToolCall: '协作任务', plan: '执行计划', reasoning: '思考摘要',
}
const limit = 64 * 1024 * 1024
type Step = PhoneActivity['steps'][number]
type Read = (offset: number, length: number) => Promise<Buffer>
type Source = { size: number, read: Read }
type PublicItem = { questions?: unknown, type: string, id: string, exitCode?: number, status?: string, tool?: string, kind?: string, agentThreadId?: string,
  summary?: string[], text?: string, result?: unknown, path?: string, changes?: { path: string }[] }

// Handles live only for one authenticated subscription. Neither a path nor a raw
// provider frame ever travels back from the phone to select a local file.
export function activity(directory: string, subscriptionId: string, send: (value: PhoneFrame) => void, dispatch = false, cacheable = false) {
  const sources = new Map<string, Source>()
  const turns = new Map<string, PhoneActivity>()
  let retained = 0
  function current(t: Turn) {
    let value = turns.get(t.turnId)
    if (!value) {
      value = { type: 'phone.activity', subscriptionId, turnId: t.turnId, steps: [], assets: [] }
      turns.set(t.turnId, value)
    }
    value.startedAt = t.startedAt
    value.endedAt = t.endedAt
    return value
  }
  function step(value: PhoneActivity, entry: Step) {
    const old = value.steps.find(s => s.id === entry.id)
    if (old) Object.assign(old, entry)
    else {
      value.steps.push(entry)
      if (value.steps.length > 80) value.steps.shift()
    }
  }
  function accept(value: PhoneActivity, item: PublicItem, done: boolean) {
    if (done && item.type === 'agentMessage' && typeof item.id === 'string' && item.id) {
      const items = normalizeQuestions(item.questions)
      if (!items.length) return false
      const groups = value.questions ??= []
      const old = groups.find(group => group.id === item.id)
      if (old) old.items = items
      else groups.push({ id: item.id, items })
      return true
    }
    if (dispatch && (item.type === 'subAgentActivity' || item.type === 'collabAgentToolCall')) return false
    const title = Object.hasOwn(labels, item.type) && labels[item.type]
    if (!title || !item.id) return false
    const detail = item.type === 'commandExecution' && item.status === 'failed' && item.exitCode != null
      ? 'exit ' + item.exitCode : item.type === 'reasoning' ? (Array.isArray(item.summary) ? item.summary.filter(s => typeof s === 'string').join('\n') : '')
      : item.type === 'plan' ? item.text : item.type === 'fileChange' && Array.isArray(item.changes)
        ? item.changes.map(c => basename(String(c.path))).join(', ') : item.tool
    if (item.type === 'reasoning' && !detail) return false
    const state = ['failed', 'declined'].includes(item.status ?? '') || item.kind === 'interrupted' ? 'failed'
      : !done || item.kind === 'started' ? 'running' : 'done'
    step(value, { id: String(item.agentThreadId || item.id), title, state, detail: typeof detail === 'string' ? detail.slice(0, 800) : undefined })
    return true
  }
  async function add(value: PhoneActivity, name: string, input: boolean, size: number, version: string | Buffer, read: Read) {
    if (size > limit || !size || value.assets.length >= 24) return
    const id = randomUUID()
    sources.set(id, { size, read })
    const asset: PhoneActivity['assets'][number] = { id, name, input, size }
    if (cacheable) {
      asset.revision = createHash('sha256').update(version).digest('hex')
      if (/\.(png|jpe?g|webp|heic|gif)$/i.test(name)) {
        const info = await thumbnail(asset.revision, () => Buffer.isBuffer(version) ? Promise.resolve(version) : read(0, size)).catch(() => undefined)
        if (info) {
          const { width, height, jpeg } = info
          asset.image = { width, height }
          if (jpeg && retained + jpeg.length <= limit) {
            retained += jpeg.length
            const key = randomUUID()
            sources.set(key, { size: jpeg.length, read: async (o, n) => jpeg.subarray(o, o + n) })
            asset.image.preview = { id: key, size: jpeg.length }
          }
        }
      }
    }
    value.assets.push(asset)
  }
  async function file(value: PhoneActivity, root: string, path: string, input = false) {
    if (!root || typeof path !== 'string' || !path || !/\.(png|jpe?g|heic|gif|webp|pdf|docx?|xlsx?|pptx?|csv|md|txt|json|zip|mp[34]|m4a|mov|wav|rtf)$/i.test(path)) return
    const base = await realpath(root)
    const target = await realpath(resolve(base, path))
    if (base === '/' || relative(base, target).split('/').some(part => part.startsWith('.')) ||
        /^(?:credentials|secrets?|auth|tokens?|settings|service[-_]account)\.json$/i.test(basename(target))) return
    const meta = await stat(target)
    if (!meta.isFile() || meta.nlink !== 1) return
    const version = JSON.stringify([target, meta.dev, meta.ino, meta.size, meta.mtimeMs, meta.ctimeMs])
    await add(value, basename(target), input, meta.size, version, async (offset, length) => {
      const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const now = await handle.stat()
        if (now.dev !== meta.dev || now.ino !== meta.ino || now.mtimeMs !== meta.mtimeMs || now.ctimeMs !== meta.ctimeMs || now.size !== meta.size) throw Error('changed')
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        return buffer.subarray(0, bytesRead)
      } finally { await handle.close() }
    })
  }
  async function generated(value: PhoneActivity, t: Turn, item: PublicItem, threadId?: string) {
    if (item.type === 'imageGeneration' && typeof item.result === 'string') {
      const data = Buffer.from(item.result, 'base64')
      if (retained + data.length <= limit) {
        retained += data.length
        await add(value, '生成图片.png', false, data.length, data, async (o, n) => data.subarray(o, o + n))
      } else if (data.length <= limit) {
        const itemId = item.id
        await add(value, '生成图片.png', false, data.length, data, async (offset, length) => {
          for await (const entry of frames(directory, t.turnId)) {
            const candidate = entry?.params?.item
            if (entry?.method === 'item/completed' && entry?.params?.threadId === threadId && candidate?.id === itemId && candidate.type === 'imageGeneration') {
              return Buffer.from(candidate.result, 'base64').subarray(offset, offset + length)
            }
          }
          throw Error('missing-image')
        })
      }
    }
  }
  type ChildAssets = { value: PhoneActivity, files: Set<string>, seen: Set<string>, loading: boolean, again: boolean }
  const childrenById = new Map<string, ChildAssets>()
  function links(text: string, files: Set<string>) {
    for (const link of text.matchAll(/\]\(([^)\n]+)\)/g)) {
      try { files.add(decodeURIComponent(link[1]!)) } catch { /* malformed URL */ }
    }
  }
  function child(turnId: string): ChildListener {
    return (row, line) => {
      const key = JSON.stringify([turnId, row.childId])
      let child = childrenById.get(key)
      if (!child) {
        child = { value: { type: 'phone.activity', subscriptionId, turnId, childId: row.childId, steps: [], assets: [] },
          files: new Set(), seen: new Set(), loading: false, again: false }
        childrenById.set(key, child)
      }
      if (line?.kind === 'text') links(line.text, child.files)
      send({ type: 'phone.child', subscriptionId, turnId, ...row, line })
    }
  }
  // Only child IDs announced on this subscription are addressable. Resolve
  // files from the recorded worker output, never from a phone-supplied path.
  async function childAssets(t: Turn, id: string, alive: () => boolean) {
    const state = childrenById.get(JSON.stringify([t.turnId, id]))
    if (!state || !alive()) return
    if (state.loading) { state.again = true; return }
    state.loading = true
    const { value, files, seen } = state
    try {
      do {
        state.again = false
        for await (const frame of frames(directory, t.turnId)) {
          if (!alive()) return
          if (frame?.params?.threadId === id && frame.method === 'item/completed') {
            const item = frame.params.item as PublicItem | undefined
            if (!item?.id || seen.has('item/' + item.id)) continue
            if (item.type === 'imageGeneration') await generated(value, t, item, id)
            if (item.type === 'imageView' && item.path) files.add(item.path)
            if (item.type === 'fileChange' && Array.isArray(item.changes)) {
              for (const change of item.changes) if (change.path) files.add(change.path)
            }
            if (item.type === 'agentMessage' && typeof item.text === 'string') links(item.text, files)
            seen.add('item/' + item.id)
          }
          if (frame?.parent_tool_use_id === id && Array.isArray(frame.message?.content)) {
            for (const block of frame.message.content) {
              if (block?.type === 'tool_use' && ['Write', 'Edit'].includes(block.name) &&
                typeof block.input?.file_path === 'string') files.add(block.input.file_path)
            }
          }
        }
        for (const path of files) {
          if (!alive()) return
          if (seen.has('file/' + path)) continue
          const before = value.assets.length
          await file(value, t.workspaceId, path).catch(() => {})
          if (value.assets.length > before) seen.add('file/' + path)
        }
        if (alive()) send(value)
      } while (state.again && alive())
    } finally { state.loading = false }
  }
  async function history(t: Turn, artifacts: string[], alive: () => boolean, inputs: string[] = []) {
    const value = current(t)
    // Desktop uploads are UUID/name pairs. Mobile photos are UUID.ext.
    // Consult the durable association, never infer access from text in a prompt.
    for (const ref of inputs) {
      if (!alive()) return
      if (/^[a-f0-9-]{36}(?:\/[^/]+|\.[a-z0-9]+)$/i.test(ref)) {
        await file(value, join(directory, 'attachments'), ref, true).catch(() => {})
      }
    }
    const files = new Set(artifacts)
    const children = dispatch ? new ChildThreads(t.startedAt) : undefined
    for await (const frame of frames(directory, t.turnId)) {
      if (!alive()) return
      if (children?.observe(frame)) continue
      const item = frame?.params?.item as PublicItem | undefined
      if (frame?.method === 'item/completed' && item) {
        accept(value, item, true)
        await generated(value, t, item, frame.params.threadId)
        if (item.type === 'imageView' && item.path) files.add(item.path)
        if (item.type === 'fileChange' && Array.isArray(item.changes)) for (const c of item.changes) files.add(c.path)
      }
      if (Array.isArray(frame?.message?.content)) for (const b of frame.message.content) {
        if (dispatch && b?.type === 'tool_use' && ['Task', 'Agent'].includes(b.name)) continue
        if (b?.type === 'tool_use' && ['Write', 'Edit'].includes(b.name) &&
          typeof b.input?.file_path === 'string') files.add(b.input.file_path)
        if (b?.type === 'tool_use' && b.id) step(value, { id: String(b.id), title: String(b.name || '调用工具'), state: 'running' })
        if (b?.type === 'tool_result') {
          const prior = value.steps.find(s => s.id === b.tool_use_id)
          if (prior) prior.state = b.is_error ? 'failed' : 'done'
        }
      }
    }
    links(t.outcome?.summary ?? '', files)
    const seen = new Set<string>()
    for (const path of files) {
      if (!alive()) return
      if (!t.workspaceId || typeof path !== 'string' || !path) continue
      const target = await realpath(resolve(t.workspaceId, path)).catch(() => undefined)
      if (!target || seen.has(target)) continue
      seen.add(target)
      await file(value, t.workspaceId, target).catch(() => {})
    }
    if (alive()) {
      if (children) {
        children.finish(t.endedAt)
        children.follow(child(t.turnId))()
      }
      send(value)
    }
  }
  return {
    history, child, childAssets,
    start(t: Turn) { send(current(t)) },
    live(t: Turn, item: PublicItem, done: boolean, silent = false) {
      const value = current(t)
      if (accept(value, item, done) && !silent) send(value)
    },
    async download(id: string, offset: number) {
      const source = sources.get(id)
      const length = Math.min(48 * 1024, (source?.size ?? 0) - offset)
      const block = source && length > 0 ? await source.read(offset, length).catch(() => undefined) : undefined
      send({ type: 'phone.chunk', subscriptionId, id, offset, data: block?.toString('base64') ?? '',
        failed: !block || block.length !== length, done: !block || offset + length === source?.size })
    },
  }
}
