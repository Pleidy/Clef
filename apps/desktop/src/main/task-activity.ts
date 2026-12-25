import { createHash } from 'node:crypto'
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { open, readFile, realpath, stat, type FileHandle } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { shellBody, toolUpdates } from '../resources'
import { localSocketPath } from '@clef/wire'
import { normalizeQuestions, parseSystemNotification } from '@clef/contracts'
import { previewBuffer, previewToolImage } from './attachment-preview'
import { bookkeeping, claudeChecklist, planSteps, operation, type Checklist, type TurnActivity } from '../ports'

// The engine streams message text and terminal bytes separately. Only extract public activity
// fields from this turn's archive. Never forward handshake, stderr or reasoning frames.
type Step = TurnActivity['steps'][number]
function textContent(parts: { type: string; text: string }[]) {
  return parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
}

const formats: Record<string, string> = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp', '.gif': 'gif' }
type Picture = TurnActivity['images'][number]
type Source = { file: string; format: string; limit: number; range?: { position: number; skip: number; size: number } }
const sources = new Map<string, Source>()
async function block(file: FileHandle, position: number) {
  const header = Buffer.alloc(8)
  if ((await file.read(header,0,8,position)).bytesRead !== 8) return
  const size = header.readUInt32BE(4)
  const bytes = Buffer.allocUnsafe(size)
  if ((await file.read(bytes,0,size,position+8)).bytesRead !== size) return
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return { raw: Buffer.from(await new Response(stream).arrayBuffer()), next: position+8+size }
}

async function image(root: string, path: string, id: string) {
  const format = formats[extname(path).toLowerCase()]
  if (!format) return
  const file = await realpath(resolve(root, path))
  const ref = relative(await realpath(root), file)
  if (ref.startsWith('../')) return
  const info = await stat(file)
  if (!info.isFile() || info.size > 64 * 1024 * 1024) return
  return { file, format, picture: { artifactId: id, ref, localPath: ref, summary: basename(ref) } }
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
function archivePath(turnId: string) {
  const name = createHash('sha256').update(turnId).digest('hex') + '.blocks'
  return join(dirname(localSocketPath()), 'outputs', name)
}

// Reopen the source on demand. The page supplies an artifact ID, never a local file path.
export function activityImage(root: string, turnId: string, artifactId: string, original: boolean, extraImages: string[] = []) {
  const path = archivePath(turnId)
  const key = JSON.stringify([root,path,artifactId])
  return previewToolImage(key, original, async () => {
    // Only an evicted source needs the archive index rebuilt.
    if (!sources.has(key)) await new Promise<void>(resolve => scan(root,path,false,extraImages,()=>{},resolve))
    const source = sources.get(key)
    if (!source) throw Error('image-not-in-turn')
    const {file,format,limit,range} = source
    if (!range) return previewBuffer(await readFile(file),original,format,limit)
    await using archive = await open(file,'r')
    let {position,skip,size} = range
    const data = Buffer.allocUnsafe(size)
    while (size) {
      const part = await block(archive,position)
      if (!part) throw Error('image-not-in-turn')
      size -= part.raw.copy(data,data.length-size,skip)
      position = part.next
      skip = 0
    }
    return previewBuffer(Buffer.from(data.toString('ascii'),'base64'),original,format,limit)
  })
}

type EarlierTurns = () => Promise<string[]>

// A Clef archive covers one turn. Only a relative first edit needs the earlier
// receipts. Stop at the last turn containing an acknowledged replacement.
async function previousPlan(earlier:EarlierTurns, checklist:ReturnType<typeof claudeChecklist>) {
  type Edit = Parameters<typeof checklist.call>[2]
  const updates:Edit[]=[]
  for (const turn of (await earlier()).reverse()) {
    const path=archivePath(turn)
    if (!existsSync(path)) continue
    await using file=await open(path,'r')
    const pending=new Map<string,Edit>()
    const edits:Edit[]=[]
    const decoder=new TextDecoder()
    let offset=0, tail=''
    for (;;) {
      const part=await block(file,offset)
      if (!part) break
      offset=part.next
      const lines=(tail+decoder.decode(part.raw,{stream:true})).split('\n')
      tail=lines.pop()!
      for (const line of lines) {
        if (!line.includes('mcp__ccd_turn__update_plan') && !pending.size) continue
        let frame
        try { frame=JSON.parse(line) } catch { continue }
        if (frame.parent_tool_use_id || !Array.isArray(frame.message?.content)) continue
        for (const b of frame.message.content) {
          if (b.type==='tool_use' && b.name==='mcp__ccd_turn__update_plan') pending.set(b.id,b.input)
          if (b.type==='tool_result' && pending.has(b.tool_use_id)) {
            if (!b.is_error) edits.push(pending.get(b.tool_use_id)!)
            pending.delete(b.tool_use_id)
          }
        }
      }
    }
    updates.unshift(...edits)
    if (edits.some(edit=>edit.items)) break
  }
  for (const edit of updates) checklist.apply(edit)
}

export function activity(root: string, turnId: string, live: boolean, publish: (value: TurnActivity) => void, extraImages: string[] = [], earlier?:EarlierTurns) {
  const path = archivePath(turnId)
  if (live) return scan(root, path, true, extraImages, publish, undefined, earlier)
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
      }, earlier)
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

function scan(root: string, path: string, live: boolean, extraImages: string[], publish: (value: TurnActivity) => void, done?: () => void, earlier?:EarlierTurns) {
  const tools = toolUpdates()
  let piMessage = 0
  const steps = new Map<string, Step>()
  let progress: string | undefined
  const messages = new Map<string, TurnActivity['messages'][number]>()
  const images = new Map<string, Picture>()
  const pendingImages = new Map(extraImages.map(path => [path, 'changes/' + path]))
  const viewed = new Map<string, string>()
  function remember(id:string, source:Source) {
    sources.set(JSON.stringify([root,path,id]),source)
    if (sources.size>4096) sources.delete(sources.keys().next().value!)
  }
  const inline: Array<{ id: string; data: string; format: string; stepId?: string }> = []
  function collectImages(parts: { type: string; source?: { data?: string; base64?: string; media_type?: string }; data?: string; mimeType?: string }[], stepId: string) {
    for (const [index, part] of parts.entries()) {
      const data = part.source?.data ?? part.source?.base64 ?? part.data
      if (part.type !== 'image' || !data) continue
      const format = (part.source?.media_type ?? part.mimeType ?? 'image/png').split('/')[1]
      inline.push({ id: stepId + '/' + index, data, format, stepId })
    }
  }
  function changedImages(step: Step) {
    for (const { path } of step.changes ?? []) {
      if (root && formats[extname(path).toLowerCase()]) pendingImages.set(resolve(root, path), step.id + '/' + path)
    }
  }
  const checklist=claudeChecklist()
  let plan:Checklist | undefined
  function finishBackground(id: string, status: string, at?: number) {
    const step = steps.get(id)
    if (step?.category !== 'background') return
    step.status = status === 'completed' ? 'success' : 'failed'
    step.endedAt = at
    return true
  }
  async function accept(line: string) {
    let frame
    try { frame = JSON.parse(line) } catch { return }
    if (frame?.parent_tool_use_id) return
    const at = typeof frame?.timestamp === 'string' ? Date.parse(frame.timestamp) : frame?.timestamp ?? frame?.emittedAtMs
    if (frame?.type === 'system') {
      if (frame.subtype === 'task_notification') return finishBackground(frame.tool_use_id, frame.status, at)
      const step = steps.get(frame.tool_use_id)
      if (frame.subtype === 'task_started' && frame.is_backgrounded && step?.tool === 'Bash') {
        step.category = 'background'
        return true
      }
    }
    if (frame?.type === 'message_start' && frame.message?.role === 'assistant') {
      const id = 'pi-' + ++piMessage
      messages.set(id, { id, index: steps.size, at })
      return true
    }
    if (frame?.type === 'user' && typeof frame.message?.content === 'string') {
      const note = parseSystemNotification(frame.message.content)
      if (note?.toolUseId && note.status) return finishBackground(note.toolUseId, note.status, at)
    }
    if (!Array.isArray(frame?.message?.content)) {
      const updates = tools(frame)
      const [item] = updates
      if (item?.type === 'subAgentActivity') {
        for (const agent of updates) steps.set(agent.id, { id: agent.id, kind: 'agent', title: agent.title!,
          prompt: agent.prompt, launched: true, status: 'running' })
        return true
      }
      if (item) {
        const parts = frame.params?.update?.content
        if (Array.isArray(parts)) collectImages(parts.flatMap(b => b.type === 'content' ? [b.content] : []), item.id)
        frame = { method: item.status === 'running' ? 'item/started' : 'item/completed', params: { item } }
      }
    }
    const p = frame?.params
    if (p?.update?.sessionUpdate === 'agent_message_chunk' && p.update.messageId) {
      const id = p.update.messageId
      if (!messages.has(id)) messages.set(id, { id, index: steps.size, at })
      return true
    }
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
    if (frame?.method === 'turn/plan/updated' && Array.isArray(p?.plan)) plan={steps:planSteps(p.plan)}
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
      } else if (type === 'imageView' && done && item.path) {
        viewed.set(id, item.path)
        steps.set(id, { id, kind: 'tool', title: item.path, category: 'read', paths: [item.path], tool: type,
          status: 'success', startedAt: startedAtMs, endedAt: completedAtMs })
      } else if (type === 'imageGeneration' && done && item.result) {
        inline.push({ id, data: item.result, format: 'png' })
        steps.set(id, { id, kind: 'tool', title: '生成图片', category: 'image', tool: type,
          status: 'success', startedAt: startedAtMs, endedAt: completedAtMs })
      } else if (type === 'plan' && done) {
        steps.set(id, { id, kind: 'plan', category: 'planText', title: item.text, status: 'success' })
      } else if (['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch'].includes(type)) {
        const agent = type === 'collabAgentToolCall'
        const command = item.command ? shellBody(item.command) : undefined
        const title = item.description || item.arguments?.description || item.title || command ||
          [item.server, item.tool].filter(Boolean).join(' · ') || type
        const failed = item.status === 'failed' || item.status === 'declined' || !!item.exitCode || item.result?.isError
        const endedAt = completedAtMs ?? at
        const tool = item.tool ?? type
        const fields = operation(type === 'commandExecution' ? type : tool, item.arguments, item.kind, item.paths, item.commandActions)
        if (item.query) fields.query = item.query
        if (done && Array.isArray(item.result?.content)) collectImages(item.result.content, id)
        steps.set(id, { id, title: agent ? '协作工具 · ' + (item.tool ?? '调用') : title, command, kind: 'tool', tool, ...fields,
          paths: item.changes?.map((c: { path: string }) => c.path) ?? fields.paths,
          durationMs: item.durationMs, status: !done ? 'running' : failed ? 'failed' : 'success', endedAt: done ? endedAt : undefined,
          startedAt: startedAtMs ?? steps.get(id)?.startedAt ?? (endedAt != null && item.durationMs != null ? endedAt - item.durationMs : at),
          error: failed ? item.error?.message : undefined, exitCode: item.exitCode,
          prompt: agent ? item.prompt : undefined,
          output: typeof item.result === 'string' ? item.result : Array.isArray(item.result?.content) ? textContent(item.result.content) : undefined,
          changes: type === 'fileChange' ? item.changes?.map(({ path, diff }: { path: string; diff?: string }) => ({ path, diff })) : undefined })
        if (type === 'fileChange' && done && !failed) changedImages(steps.get(id)!)
      } else return
    } else if (Array.isArray(frame?.message?.content)) {
      let changed = false
      for (const b of frame.message.content) {
        if ((b.type === 'text' || b.type === 'thinking') && frame.type === 'assistant') {
          if (b.type === 'text') progress = b.text.slice(0,301)
          const id = frame.message.id
          if (!messages.has(id)) messages.set(id, { id, index: steps.size, at })
        } else if (b.type === 'text' && frame.type === 'user') {
          const note = parseSystemNotification(b.text)
          if (!note?.toolUseId || !note.status || !finishBackground(note.toolUseId, note.status, at)) continue
        } else if (b.type === 'tool_use' && bookkeeping(b.name)) {
          if (earlier && !plan && b.name==='mcp__ccd_turn__update_plan' && !b.input.items) {
            await previousPlan(earlier,checklist)
            earlier=undefined
          }
          checklist.call(b.id,b.name,b.input)
          continue
        } else if (b.type === 'tool_result' && !steps.has(b.tool_use_id)) {
          const update=checklist.result(b.tool_use_id,b.is_error,!!plan)
          if (!update) continue
          plan=update
        } else if (b.type === 'tool_use' && (b.name === 'TodoWrite' || b.name === 'update_plan')) {
          plan={steps:planSteps(b.input.todos ?? b.input.plan)}
        } else if (b.type === 'tool_use') {
          const agent = ['Task', 'Agent'].includes(b.name)
          const command = b.input?.command ? shellBody(b.input.command) : undefined
          steps.set(b.id, { id: b.id, startedAt: at, command, title: b.input?.description ?? command ?? b.name,
            tool: b.name, ...operation(b.name, b.input),
            changes: ['Write', 'Edit', 'MultiEdit'].includes(b.name) && b.input?.file_path ? [{ path: b.input.file_path }] : undefined,
            kind: agent ? 'agent' : 'tool', model: agent && typeof b.input?.model === 'string' ? b.input.model : undefined, status: 'running', prompt: agent ? b.input?.prompt : undefined })
          if (!live) changedImages(steps.get(b.id)!)
        } else if (b.type === 'tool_result' && steps.has(b.tool_use_id)) {
          const step = steps.get(b.tool_use_id)!
          const result = frame.tool_use_result ?? frame.toolUseResult
          if (step.tool === 'Bash' && result?.backgroundTaskId) step.category = 'background'
          if (step.category !== 'background' || b.is_error) {
            step.status = b.is_error ? 'failed' : 'success'
            step.endedAt = at
          }
          if (live && !b.is_error) changedImages(step)
          if (typeof b.content === 'string') step.output = b.content
          else if (Array.isArray(b.content)) {
            step.output = textContent(b.content)
            collectImages(b.content, step.id)
          }
          if (step.kind === 'agent') step.nativeId = result?.agentId ?? /\bagentId:\s*([\w-]+)/.exec(step.output ?? '')?.[1]
        } else continue
        changed = true
      }
      if (!changed) return
    } else return
    return true
  }

  // OutputStore appends independent gzip members with two big-endian lengths.
  let position = 0, tail = '', closed = false, decodedBytes = 0, imageBytes = 0, lineOffset = 0
  const blocks: {position:number; offset:number}[] = []
  const decoder = new TextDecoder()
  async function drain() {
    if (closed) return
    let changed = pendingImages.size > 0
    await using file = existsSync(path) ? await open(path, 'r') : undefined
    while (file && !closed) {
      const part = await block(file,position)
      if (!part) break
      blocks.push({position,offset:decodedBytes})
      position = part.next
      decodedBytes += part.raw.length
      const lines = (tail + decoder.decode(part.raw, {stream:true})).split('\n')
      tail = lines.pop()!
      for (const line of lines) {
        if (await accept(line)) changed = true
        for (const {id,stepId,data,format} of inline) {
          const at = line.indexOf(data)
          const offset = lineOffset + Buffer.byteLength(line.slice(0,at))
          const start = blocks.findLast(b=>b.offset<=offset)!
          remember(id,{file:path,format,limit:stepId ? 260 : 420,
            range:{position:start.position,skip:offset-start.offset,size:data.length}})
          imageBytes += data.length
          const summary = stepId ? basename(steps.get(stepId)?.paths?.[0] ?? '截图') : '生成图片'
          images.set(id,{artifactId:id,ref:id,stepId,summary})
        }
        inline.length = 0
        lineOffset += Buffer.byteLength(line)+1
      }
      if (lines.length) blocks.splice(0,blocks.length-1)
    }
    for (const [file,id] of pendingImages) {
      const value = await image(root,file,id).catch(()=>undefined)
      if (!value) continue
      remember(id,{file:value.file,format:value.format,limit:420})
      images.set(value.picture.ref,value.picture)
    }
    for (const [id,file] of viewed) {
      const value = await image(root,file,id).catch(()=>undefined)
      if (!value) continue
      remember(id,{file:value.file,format:value.format,limit:260})
      images.set(id,{...value.picture,stepId:id})
    }
    viewed.clear()
    pendingImages.clear()
    if ((changed || !live) && !closed) {
      if (!live) for (const step of steps.values()) {
        if (step.kind === 'agent' && !step.launched && step.status === 'running') step.status = 'failed'
      }
      const value = { progress, plan, steps: [...steps.values()], messages: [...messages.values()], images: [...images.values()] }
      if (!live && decodedBytes-imageBytes < 2 * 1024 * 1024) {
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
