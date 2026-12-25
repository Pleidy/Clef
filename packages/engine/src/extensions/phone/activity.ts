import { viewedImage } from '../../files/preview.ts'
import { imageData, processes } from './process.ts'
import { TurnRecorder } from '../../projections/process.ts'
import { boundedStep, clip, operationDetails } from '../../projections/operation.ts'
import type { TurnData } from '../../session-features/state.ts'
import { toolUpdates } from '@clef/product'
import { ChildThreads, type ChildListener } from '../../projections/children.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { PHONE_CHECKLIST_VERSION, normalizeQuestions, type PhoneActivity, type PhoneFrame } from '@clef/contracts'
import type { Turn } from '@clef/orchestrator'
import { inputKey, inputRevision } from './uploads.ts'
import { thumbnail } from './thumbnail.ts'
import { answerMessages } from './steers.ts'
import { frames } from '../../files/tools.ts'

const labels: Record<string, string> = {
  webSearchCall: '搜索', commandExecution: '运行命令', fileChange: '修改文件', mcpToolCall: '调用工具', dynamicToolCall: '调用工具',
  imageGeneration: '生成图片', imageView: '查看图片', webSearch: '搜索网页', subAgentActivity: '子任务',
  collabAgentToolCall: '协作任务', plan: '执行计划', reasoning: '思考摘要',
}
const limit = 64 * 1024 * 1024
type Purpose = NonNullable<PhoneActivity['assets'][number]['purpose']>
type Step = PhoneActivity['steps'][number]
type Read = (offset: number, length: number) => Promise<Buffer>
type Source = { size: number, read: Read }
type PublicItem = Parameters<typeof operationDetails>[0] & { details?: Partial<Step>, startedAtMs?:number, questions?: unknown, type: string, id: string, exitCode?: number, status?: string, tool?: string, kind?: string, agentThreadId?: string,
  summary?: string[], text?: string, result?: unknown, path?: string }

// Handles live only for one authenticated subscription. Neither a path nor a raw
// provider frame ever travels back from the phone to select a local file.
export function activity(directory: string, subscriptionId: string, send: (value: PhoneFrame) => void, dispatch = false, cacheable = false, protocol = 27) {
  const process = processes(subscriptionId, send, protocol >= PHONE_CHECKLIST_VERSION)
  function publish(value:PhoneActivity) {
    if (!process.enabled) return send(value)
    send({...value,steps:[],omittedSteps:undefined,stepCount:undefined})
  }
  const modern = protocol >= 28
  const sources = new Map<string, Source>()
  const turns = new Map<string, PhoneActivity>()
  const prior = new Map<string,Map<string,Step>>()
  let retained = 0
  function current(t: Turn) {
    let value = turns.get(t.turnId)
    if (!value) {
      value = { type: 'phone.activity', subscriptionId, turnId: t.turnId, steps: [], assets: [] }
      turns.set(t.turnId, value)
    }
    value.startedAt = t.startedAt
    value.endedAt = t.endedAt
    const files = (t as TurnData).changes?.files
    if (modern && files && !value.files) {
      value.files = []
      let remaining = 32 * 1024
      for (const file of files) {
        remaining -= Buffer.byteLength(JSON.stringify(file)) + 1
        if (remaining < 0) { value.fileCount = files.length; break }
        value.files.push(file)
      }
    }
    return value
  }
  function step(value: PhoneActivity, entry: Step) {
    const earlier=prior.get(value.turnId)
    const old = value.steps.find(s => s.id === entry.id) ?? earlier?.get(entry.id)
    if (old) {
      Object.assign(old, entry)
      if (modern) boundedStep(old)
    }
    else {
      value.steps.push(entry)
      if (value.steps.length > 80) {
        const removed=value.steps.shift()!
        if (protocol>=30) {
          const map=earlier ?? new Map<string,Step>()
          map.set(removed.id,removed)
          prior.set(value.turnId,map)
        }
      }
      if (protocol>=30) {
        value.omittedSteps=prior.get(value.turnId)?.size ?? 0
        value.stepCount=value.steps.length+value.omittedSteps
      }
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
    if (dispatch && (item.tool === 'Agent' || item.tool === 'Task' || item.type === 'subAgentActivity' || item.type === 'collabAgentToolCall')) return false
    if (process.enabled) return false
    const title = Object.hasOwn(labels, item.type) && labels[item.type]
    if (!title || !item.id) return false
    const detail = item.type === 'commandExecution' && item.status === 'failed' && item.exitCode != null
      ? 'exit ' + item.exitCode : item.type === 'reasoning' ? (Array.isArray(item.summary) ? item.summary.filter(s => typeof s === 'string').join('\n') : '')
      : item.type === 'plan' ? item.text : item.type === 'fileChange' && Array.isArray(item.changes)
        ? item.changes.map(c => basename(String(c.path))).join(', ') : item.tool
    if (item.type === 'reasoning' && !detail) return false
    const state = ['failed', 'declined'].includes(item.status ?? '') || item.kind === 'interrupted' ? 'failed'
      : !done || item.kind === 'started' ? 'running' : 'done'
    const entry:Step = { id: String(item.agentThreadId || item.id), title, state, detail: typeof detail === 'string' ? detail.slice(0, 800) : undefined }
    if (modern) {
      if (item.type !== 'imageGeneration' && item.type !== 'reasoning' && item.type !== 'plan') {
        delete entry.detail
        Object.assign(entry, item.details ?? operationDetails(item))
        if (item.changes?.length && value.files && entry.additions == null) {
          const files = value.files.filter(f=>item.changes!.some(c=>c.path === f.path || c.path.endsWith('/'+f.path)))
          if (files.length) {
            entry.additions = files.reduce((n,f)=>n+(f.additions??0),0)
            entry.deletions = files.reduce((n,f)=>n+(f.deletions??0),0)
          }
        }
      }
      boundedStep(entry)
    }
    step(value, entry)
    return true
  }
  async function add(value: PhoneActivity, name: string, input: boolean, size: number, version: string | Buffer, read: Read, purpose: Purpose = 'process', small = false) {
    if (size > limit || !size) return
    if (value.assets.length >= 24) {
      const index = value.assets.findLastIndex(a => !a.input && a.purpose === 'process')
      if (purpose !== 'result' || index < 0) return
      const [removed] = value.assets.splice(index, 1)
      sources.delete(removed.id)
      const preview = removed.image?.preview
      if (preview) { sources.delete(preview.id); retained -= preview.size }
    }
    if (small) {
      const revision = createHash('sha256').update(version).update('/small').digest('hex')
      const info = await thumbnail(revision, () => read(0,size), 260)
      const jpeg = info?.jpeg
      if (!jpeg) return
      const id = randomUUID()
      sources.set(id, { size: jpeg.length, read: async (o,n) => jpeg.subarray(o,o+n) })
      return { id, name, input, size: jpeg.length, purpose, revision, image:{width:info.width, height:info.height} }
    }
    const id = randomUUID()
    sources.set(id, { size, read })
    const asset: PhoneActivity['assets'][number] = { id, name, input, size }
    if (protocol >= 29) asset.purpose = purpose
    if (cacheable) {
      asset.revision = input ? await inputRevision(String(version), size, read) : createHash('sha256').update(version).digest('hex')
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
    return asset
  }
  async function file(value: PhoneActivity, root: string, path: string, input = false, purpose: Purpose = 'process', small = false) {
    if (!root || typeof path !== 'string' || !path || !input && !/\.(png|jpe?g|heic|gif|webp|html?|svg|pdf|docx?|xlsx?|pptx?|csv|md|txt|json|zip|mp[34]|m4a|mov|wav|rtf)$/i.test(path)) return
    const base = await realpath(root)
    const target = await realpath(resolve(base, path))
    if (base === '/' || relative(base, target).split('/').some(part => part.startsWith('.')) ||
        /^(?:credentials|secrets?|auth|tokens?|settings|service[-_]account)\.json$/i.test(basename(target))) return
    const meta = await stat(target)
    if (!meta.isFile() || meta.nlink !== 1) return
    const version = inputKey(target, meta)
    const asset = await add(value, basename(target), input, meta.size, version, async (offset, length) => {
      const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const now = await handle.stat()
        if (now.dev !== meta.dev || now.ino !== meta.ino || now.mtimeMs !== meta.mtimeMs || now.ctimeMs !== meta.ctimeMs || now.size !== meta.size) throw Error('changed')
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        return buffer.subarray(0, bytesRead)
      } finally { await handle.close() }
    }, purpose, small)
    if (modern && asset && !input) asset.path = clip(path,1024)
    return asset
  }
  async function generated(value: PhoneActivity, t: Turn, item: PublicItem, threadId?: string) {
    if (item.type === 'imageGeneration' && typeof item.result === 'string') {
      const data = Buffer.from(item.result, 'base64')
      if (retained + data.length <= limit) {
        retained += data.length
        await add(value, '生成图片.png', false, data.length, data, async (o, n) => data.subarray(o, o + n), 'result')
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
        }, 'result')
      }
    }
  }
  type ChildAssets = { value: PhoneActivity, files: Set<string>, answer: string, seen: Set<string>, loading: boolean, again: boolean }
  const childrenById = new Map<string, ChildAssets>()
  function links(text: string, files: Set<string>) {
    for (const link of text.matchAll(/\]\(([^)\n]+)\)/g)) {
      try { files.add(decodeURIComponent(link[1]!.replace(/^file:\/\//,'').split(/[?#]/)[0])) } catch { /* malformed URL */ }
    }
  }
  async function collect(value: PhoneActivity, root: string, files: Set<string>, answer: string, alive: () => boolean, seen = new Set<string>()) {
    const results = new Set<string>()
    links(answer, results)
    if (protocol >= 29) {
      for (const match of answer.matchAll(/`([^`\n]+)`|(?:^|[\s（(“「，：、])([\p{L}\d_./-]+\.[a-z0-9]+)(?=$|[\s，。、；：）)”」!?！？,.])/giu)) {
        results.add(match[1] ?? match[2])
      }
      for (const path of files) {
        if (typeof path === 'string' && path && results.has(basename(path))) results.add(path)
      }
    }
    for (const path of protocol >= 29 ? [...results, ...files] : [...files, ...results]) {
      if (!alive()) return
      if (!root || typeof path !== 'string' || !path) continue
      const target = await realpath(resolve(root, path)).catch(() => undefined)
      if (!target) continue
      const purpose = results.has(path) || process.enabled && /\.(png|jpe?g|heic|gif|webp)$/i.test(path) ? 'result' : 'process'
      if (seen.has(target)) {
        if (protocol >= 29 && purpose === 'result') {
          const existing = value.assets.find(a => a.path === target)
          if (existing) existing.purpose = purpose
        }
        continue
      }
      if (await file(value, root, target, false, purpose).catch(() => {})) seen.add(target)
    }
  }
  function child(turnId: string): ChildListener {
    return (row, line) => {
      const key = JSON.stringify([turnId, row.childId])
      let child = childrenById.get(key)
      if (!child) {
        child = { value: { type: 'phone.activity', subscriptionId, turnId, childId: row.childId, steps: [], assets: [] },
          files: new Set(), answer: '', seen: new Set(), loading: false, again: false }
        childrenById.set(key, child)
      }
      if (line?.kind === 'text') {
        links(line.text, child.files)
        child.answer = line.text
      }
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
        await collect(value, t.workspaceId, files, state.answer, alive, seen)
        if (alive()) send(value)
      } while (state.again && alive())
    } finally { state.loading = false }
  }
  const loaded = new Map<string, Promise<void>>()
  function inputs(turnId: string, refs: string[], alive: () => boolean) {
    let pending = loaded.get(turnId)
    if (!pending) {
      pending = loadInputs(turnId, refs, alive)
      loaded.set(turnId, pending)
    }
    return pending
  }
  async function loadInputs(turnId: string, refs: string[], alive: () => boolean) {
    const value = turns.get(turnId) ?? { type: 'phone.activity', turnId, subscriptionId, assets: [], steps: [] }
    turns.set(turnId, value)
    // Consult the durable association, never infer access from text in a prompt.
    for (const ref of refs) {
      if (!alive()) return
      if (/^[a-f0-9-]{36}(?:\/[^/]+|\.[a-z0-9]+)$/i.test(ref)) {
        await file(value, join(directory, 'attachments'), ref, true).catch(() => {})
      }
    }
    if (value.assets.length && alive()) publish(value)
  }
  async function history(t: Turn, artifacts: string[], alive: () => boolean, refs: string[] = []) {
    const value = current(t)
    await inputs(t.turnId, refs, alive)
    const tools = toolUpdates()
    const files = new Set(artifacts)
    const messages = protocol >= 29 ? answerMessages(t) : undefined
    const children = dispatch ? new ChildThreads(t.startedAt) : undefined
    const recorder = protocol >= 31 ? new TurnRecorder(t.turnId) : undefined
    const cursor = recorder && { offset: 0, length: 0 }
    for await (const frame of frames(directory, t.turnId, cursor)) {
      if (!alive()) return
      const childFrame = children?.observe(frame)
      const type = frame?.params?.item?.type
      if (childFrame && type !== 'collabAgentToolCall' && type !== 'subAgentActivity') continue
      const updates = childFrame ? [] : tools(frame)
      const path = recorder && type === 'imageView' && frame.method === 'item/completed'
        ? await viewedImage(t.workspaceId,frame.params.item.path) : undefined
      recorder?.observe(frame, updates, (t as TurnData).steers, cursor, path)
      if (childFrame) continue
      messages?.observe(frame)
      for (const update of updates) {
        accept(value, update, update.status !== 'running')
        if (update.status === 'completed') for (const change of update.changes ?? []) files.add(change.path)
      }
      const item = frame?.params?.item as PublicItem | undefined
      if (frame?.method === 'item/completed' && item) {
        accept(value, item, true)
        await generated(value, t, item, frame.params.threadId)
        if (item.type === 'imageView' && item.path && !process.enabled) files.add(item.path)
        if (item.type === 'fileChange' && Array.isArray(item.changes)) for (const c of item.changes) files.add(c.path)
      }
    }
    if (messages?.breaks) value.messageBreaks = messages.breaks
    await collect(value, t.workspaceId, files, t.outcome?.summary ?? '', alive)
    if (alive()) {
      if (children) {
        children.finish(t.endedAt)
        children.follow(child(t.turnId))()
      }
      publish(value)
      if (recorder) process.finish(t.turnId, recorder, t.status === 'ended' && t.outcome?.work === 'succeeded')
    }
  }

  async function picture(t: Turn, index: number, original: boolean) {
    const source = process.get(t.turnId)?.pictures[index]
    if (!source) return
    const value: PhoneActivity = { type:'phone.activity', turnId:t.turnId, subscriptionId, steps:[], assets:[] }
    if ('path' in source) {
      if (!/\.(png|jpe?g|heic|gif|webp)$/i.test(source.path)) return
      return file(value, t.workspaceId, source.path, false, 'process', !original)
    }
    const bytes = await imageData(directory, t.turnId, source)
    return add(value, '图片.png', false, bytes.length, bytes, async (o,n) => bytes.subarray(o, o+n), 'process', !original)
  }
  let pending: NodeJS.Timeout | undefined
  return {
    history, inputs, child, childAssets, process, picture,
    earlier(turnId:string) { return JSON.stringify([...(prior.get(turnId)?.values() ?? [])]) },
    async embedded(key:string,source:Source,small=false) {
      const asset=await add({type:'phone.activity',turnId:'preview',subscriptionId,steps:[],assets:[]},
        '图片.'+key.split('.').at(-1),false,source.size,key,source.read,'process',small)
      if(!asset)throw Error('无法预览此图片')
      return asset
    },
    async preview(root:string, path:string,small=false) {
      return file({type:'phone.activity',turnId:'preview',subscriptionId,steps:[],assets:[]},root,path, false, 'process', small)
    },
    stop() { clearTimeout(pending); process.stop() },
    start(t: Turn) { publish(current(t)) },
    live(t: Turn, item: PublicItem, done: boolean, silent = false) {
      const value = current(t)
      if (!accept(value, item, done) || silent) return
      if (!process.enabled) send(value)
      else pending ??= setTimeout(() => {
        pending = undefined
        if (!value.endedAt) publish(value)
      }, 50)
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
