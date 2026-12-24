import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { shellBody, toolUpdates } from '../resources'
import { localSocketPath } from '@clef/wire'
import { normalizeQuestions } from '@clef/contracts'
import type { TurnActivity } from '../ports'

// The engine streams message text and terminal bytes separately. Only extract public activity
// fields from this turn's archive. Never forward handshake, stderr or reasoning frames.
type Step = TurnActivity['steps'][number]
function textContent(parts: { type: string; text: string }[]) {
  return parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
}

type Plan = { step?: string; content?: string; status: string }
const formats: Record<string, string> = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp', '.gif': 'gif' }
async function image(root: string, path: string, id: string) {
  const format = formats[extname(path).toLowerCase()]
  if (!format) return
  const file = await realpath(resolve(root, path))
  const ref = relative(await realpath(root), file)
  if (ref.startsWith('../')) return
  const info = await stat(file)
  if (!info.isFile() || info.size > 64 * 1024 * 1024) return
  const data = await readFile(file, 'base64')
  return { artifactId: id, ref, localPath: ref, summary: basename(ref), src: 'data:image/' + format + ';base64,' + data }
}

const completed = new Map<string, TurnActivity>()
// Only counts are exposed for offline performance checks. No paths or messages.
export const archiveMetrics = { completed: 0, cancelled: 0, compressedBytes: 0, decodedBytes: 0 }
const pendingReads = new Map<string, { listeners: Set<(value: TurnActivity) => void>; cancel(): void }>()
let scans = 0
const queue: Array<() => void> = []

// A completed turn is immutable. Share one index build between visible panes.
// Live sessions keep an independent watcher and never wait behind this queue.
function schedule(run: () => Promise<void>) {
  const start = () => {
    scans++
    void run().finally(() => { scans--; queue.shift()?.() })
  }
  if (scans < 2) start()
  else queue.push(start)
}
export function activity(root: string, turnId: string, live: boolean, publish: (value: TurnActivity) => void, extraImages: string[] = []) {
  const name = createHash('sha256').update(turnId).digest('hex') + '.blocks'
  const path = join(dirname(localSocketPath()), 'outputs', name)
  if (live) return scan(root, path, true, extraImages, publish)
  const key = JSON.stringify([root, path, extraImages])
  const cached = completed.get(key)
  if (cached) {
    let active = true
    queueMicrotask(() => { if (active) publish(cached) })
    return () => { active = false }
  }
  let active = pendingReads.get(key)
  if (!active) {
    const job = { listeners: new Set([publish]), cancel: () => {} }
    active = job
    pendingReads.set(key, job)
    schedule(() => new Promise<void>(resolve => {
      if (!job.listeners.size) return resolve()
      job.cancel = scan(root, path, false, extraImages, value => {
        for (const listener of job.listeners) listener(value)
      }, () => {
        if (pendingReads.get(key) === job) pendingReads.delete(key)
        resolve()
      })
    }))
  }
  active.listeners.add(publish)
  return () => {
    active.listeners.delete(publish)
    if (!active.listeners.size && pendingReads.get(key) === active) {
      pendingReads.delete(key)
      active.cancel()
    }
  }
}

function scan(root: string, path: string, live: boolean, extraImages: string[], publish: (value: TurnActivity) => void, done?: () => void) {
  const tools = toolUpdates()
  const steps = new Map<string, Step>()
  let progress: string | undefined
  const messages = new Map<string, TurnActivity['messages'][number]>()
  const images = new Map<string, TurnActivity['images'][number]>()
  const pendingImages = new Map(extraImages.map(path => [path, 'changes/' + path]))
  function changedImages(step: Step) {
    for (const { path } of step.changes ?? []) {
      if (root && formats[extname(path).toLowerCase()]) pendingImages.set(resolve(root, path), step.id + '/' + path)
    }
  }
  function plan(items: Plan[]) {
    const title = items.map(item => (item.status === 'completed' ? '- [x] ' :
      item.status === 'pending' ? '- [ ] ' : '- **进行中** ') + (item.step ?? item.content)).join('\n')
    const current = items.find(i => i.status === 'in_progress' || i.status === 'inProgress')
    steps.set('plan', { id: 'plan', kind: 'plan', title, status: 'success', current: current?.step ?? current?.content })
  }
  function accept(line: string) {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    const at = frame?.emittedAtMs
    if (!Array.isArray(frame?.message?.content)) {
      const updates = tools(frame)
      const [item] = updates
      if (item?.type === 'subAgentActivity') {
        for (const agent of updates) steps.set(agent.id, { id: agent.id, kind: 'agent', title: agent.title!,
          prompt: agent.prompt, launched: true, status: 'running' })
        return true
      }
      if (item) frame = { method: item.status === 'running' ? 'item/started' : 'item/completed', params: { item } }
    }
    const p = frame?.params
    const child = steps.get(p?.threadId)
    if (child?.kind === 'agent') {
      const item = p.item
      if (frame.method === 'thread/tokenUsage/updated') child.tokens = p.tokenUsage.total.totalTokens
      else if (frame.method === 'item/completed' && item.type === 'agentMessage') child.output = item.text
      else if (frame.method === 'item/completed' && item.type === 'userMessage') {
        child.prompt = textContent(item.content)
      } else if (frame.method === 'item/completed' && item.type === 'commandExecution' && item.aggregatedOutput) {
        const action = item.commandActions?.find((a: { type: string }) => a.type === 'read')
        if (!action) return
        child.reads ??= []
        child.reads.push({ path: action.path, text: item.aggregatedOutput })
      } else return
      return true
    }
    if (p?.item?.type === 'userMessage' || frame?.result?.turnId && frame.id) {
      const last = [...messages.values()].at(-1)
      if (last?.questions) {
        if (p?.item?.type === 'userMessage') last.answered = true
        else last.answerId = frame.id
        return true
      }
    }
    if (frame?.method === 'turn/plan/updated' && Array.isArray(p?.plan)) plan(p.plan)
    else if (['item/started', 'item/completed'].includes(frame?.method) && p?.item) {
      const item = p.item
      const { type, id, startedAtMs, completedAtMs } = item
      const done = frame.method === 'item/completed'
      if (type === 'agentMessage' || type === 'reasoning') {
        const message = messages.get(id) ?? { id, index: steps.size, at: startedAtMs ?? at }
        if (type === 'agentMessage' && item.text) progress = item.text.slice(0,301)
        const questions = type === 'agentMessage' ? normalizeQuestions(item.questions) : []
        messages.set(id, questions.length ? { ...message, questions } : message)
      } else if (type === 'subAgentActivity') {
        if (!done || item.kind === 'interacted') return
        const key = item.agentThreadId
        const status = item.kind === 'started' ? 'running' : item.kind === 'interrupted' ? 'failed' : 'success'
        const prior = steps.get(key)
        steps.set(key, { ...prior, id: key, kind: 'agent', title: item.agentPath?.split('/').filter(Boolean).at(-1) ?? prior?.title ?? '原生代理', status,
          model: typeof item.model === 'string' ? item.model : prior?.model,
          effort: typeof item.reasoningEffort === 'string' ? item.reasoningEffort : prior?.effort,
          startedAt: prior?.startedAt ?? startedAtMs, endedAt: status === 'running' ? undefined : completedAtMs })
      } else if (type === 'imageView' && root && done && item.path) {
        pendingImages.set(resolve(root, item.path), id)
      } else if (type === 'imageGeneration' && root && done && item.result) {
        images.set(id, { artifactId: id, ref: id, summary: '生成图片', src: 'data:image/png;base64,' + item.result })
      } else if (type === 'plan' && done) {
        steps.set(id, { id, kind: 'plan', title: item.text, status: 'success' })
      } else if (['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch'].includes(type)) {
        const agent = type === 'collabAgentToolCall'
        const command = item.command ? shellBody(item.command) : undefined
        const title = item.description || item.arguments?.description || item.title || command ||
          [item.server, item.tool].filter(Boolean).join(' · ') || type
        const failed = item.status === 'failed' || item.status === 'declined'
        const endedAt = completedAtMs ?? undefined
        steps.set(id, { id, title: agent ? '协作工具 · ' + (item.tool ?? '调用') : title, command, kind: 'tool',
          durationMs: item.durationMs, status: !done ? 'running' : failed ? 'failed' : 'success', endedAt,
          startedAt: startedAtMs ?? steps.get(id)?.startedAt ?? at ?? (endedAt && item.durationMs != null ? endedAt - item.durationMs : undefined),
          error: failed ? item.error?.message : undefined, exitCode: item.exitCode,
          prompt: agent ? item.prompt : undefined,
          output: typeof item.result === 'string' ? item.result : type === 'mcpToolCall' && item.result?.content ? textContent(item.result.content) : undefined,
          changes: type === 'fileChange' ? item.changes?.map(({ path, diff }: { path: string; diff?: string }) => ({ path, diff })) : undefined })
        if (type === 'fileChange' && done && !failed) changedImages(steps.get(id)!)
      } else return
    } else if (Array.isArray(frame?.message?.content)) {
      let changed = false
      for (const b of frame.message.content) {
        if (b.type === 'text' && frame.type === 'assistant') {
          progress = b.text.slice(0,301)
          const id = frame.message.id
          if (!messages.has(id)) messages.set(id, { id, index: steps.size, at })
        } else if (b.type === 'tool_use' && b.name === 'TodoWrite') plan(b.input.todos)
        else if (b.type === 'tool_use') {
          const agent = ['Task', 'Agent'].includes(b.name)
          const command = b.input?.command ? shellBody(b.input.command) : undefined
          steps.set(b.id, { id: b.id, startedAt: at, command, title: b.input?.description ?? command ?? b.name,
            changes: ['Write', 'Edit', 'MultiEdit'].includes(b.name) && b.input?.file_path ? [{ path: b.input.file_path }] : undefined,
            kind: agent ? 'agent' : 'tool', model: agent && typeof b.input?.model === 'string' ? b.input.model : undefined, status: 'running', prompt: agent ? b.input?.prompt : undefined })
          if (!live) changedImages(steps.get(b.id)!)
        } else if (b.type === 'tool_result' && steps.has(b.tool_use_id)) {
          const step = steps.get(b.tool_use_id)!
          step.status = b.is_error ? 'failed' : 'success'
          if (live && !b.is_error) changedImages(step)
          if (typeof b.content === 'string') step.output = b.content
          else if (Array.isArray(b.content)) step.output = textContent(b.content)
        } else continue
        changed = true
      }
      if (!changed) return
    } else return
    return true
  }

  // OutputStore appends independent gzip members with two big-endian lengths.
  let position = 0, tail = '', closed = false, decodedBytes = 0
  const decoder = new TextDecoder()
  async function drain() {
    if (closed) return
    let changed = pendingImages.size > 0
    await using file = existsSync(path) ? await open(path, 'r') : undefined
    const header = Buffer.alloc(8)
    while (file && !closed && (await file.read(header, 0, 8, position)).bytesRead === 8) {
      const size = header.readUInt32BE(4)
      const bytes = new Uint8Array(size)
      if ((await file.read(bytes, 0, size, position + 8)).bytesRead !== size) break
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
      const raw = await new Response(stream).arrayBuffer()
      decodedBytes += raw.byteLength
      const lines = (tail + decoder.decode(raw, { stream: true })).split('\n')
      tail = lines.pop()!
      position += 8 + size
      for (const line of lines) if (accept(line)) changed = true
    }
    for (const [path, id] of pendingImages) {
      const value = await image(root, path, id).catch(() => undefined)
      if (value) images.set(value.ref, value)
    }
    pendingImages.clear()
    if ((changed || !live) && !closed) {
      if (!live) for (const step of steps.values()) {
        if (step.kind === 'agent' && !step.launched && step.status === 'running') step.status = 'failed'
      }
      const value = { progress, steps: [...steps.values()], messages: [...messages.values()], images: [...images.values()] }
      if (!live && !images.size && decodedBytes < 2 * 1024 * 1024) {
        completed.set(JSON.stringify([root, path, extraImages]), value)
        if (completed.size > 12) completed.delete(completed.keys().next().value!)
      }
      publish(value)
    }
  }
  let pending = Promise.resolve()
  function update() {
    pending = pending.then(drain).catch(() => {}).finally(() => {
      if (!live) {
        archiveMetrics[closed ? 'cancelled' : 'completed']++
        archiveMetrics.compressedBytes += position
        archiveMetrics.decodedBytes += decodedBytes
      }
      done?.()
    })
  }
  let watcher: FSWatcher | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function attach() {
    if (!existsSync(path)) {
      timer = setTimeout(attach, 100)
      return
    }
    watcher = watch(path, update)
    watcher.on('error', () => watcher?.close())
    update()
  }
  if (live) attach()
  else update()
  return () => { closed = true; clearTimeout(timer); watcher?.close() }
}
