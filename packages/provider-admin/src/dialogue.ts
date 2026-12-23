import { createHash } from 'node:crypto'
import { constants, open, stat } from 'node:fs/promises'
import { isHiddenUserEnvelope, type AdminResult, type ExternalFileChange, type ExternalImage, type ExternalMessageMeta, type ExternalTool } from '@clef/contracts'

type Detail = Extract<AdminResult, { kind: 'detail' }>
type RecordLine = Record<string, any>
type Change = ExternalFileChange

// Record byte ranges only. Large inline images must not stay in the dialogue cache.
export type InlinePhoto = {size:number, read(offset:number,length:number):Promise<Buffer>}
export const phoneOutputs = new WeakMap<Detail['messages'][number],Record<string,string>>()
export const photos = new WeakMap<Detail['messages'][number],ExternalImage[]>()
export const photoSource = new WeakMap<ExternalImage,InlinePhoto>()

function source(file:string,ino:number,position:number,size:number):InlinePhoto {
  return {size,async read(offset,length){
    await using fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW)
    if((await fd.stat()).ino!==ino)throw Error('图片不可用')
    const start=Math.floor(offset/3)*4
    const data=Buffer.alloc(Math.ceil((offset+length)/3)*4-start)
    const {bytesRead}=await fd.read(data,0,data.length,position+start)
    return Buffer.from(data.toString('ascii',0,bytesRead),'base64').subarray(offset%3,offset%3+length)
  }}
}
function imageData(part:RecordLine){
  if(part.type==='image' && part.source?.type==='base64')return {mime:part.source.media_type,data:part.source.data}
  if(part.type==='input_image' && typeof part.image_url==='string' && part.image_url.startsWith('data:image/')){
    const at=part.image_url.indexOf(';base64,')
    if(at>0)return {mime:part.image_url.slice(5,at),data:part.image_url.slice(at+8)}
  }
}

export function claudeMessage(row: RecordLine) {
  return row.type === 'user' || row.type === 'assistant'
}

export function timeline(rows: RecordLine[], claude: boolean, agent = false) {
  const main = rows.filter(r => (agent || !r.isSidechain) && (!claude || claudeMessage(r) || r.type === 'system'))
  if (!claude) {
    const kept: RecordLine[] = [], starts: number[] = []
    for (const r of main) {
      const p = r.payload
      if (r.type === 'event_msg' && p?.type === 'thread_rolled_back') {
        const cut = starts.splice(Math.max(0, starts.length - p.num_turns))[0]
        if (cut !== undefined) kept.length = cut
      } else {
        if (r.type === 'response_item' && p?.role === 'user' && !isHiddenUserEnvelope(textOf(p.content))) starts.push(kept.length)
        kept.push(r)
      }
    }
    return kept
  }
  const questions = new Map<string | null, RecordLine>()
  const removed = new Set<RecordLine>()
  for (const row of main) {
    if (!question(row)) continue
    const prior = questions.get(row.parentUuid)
    if (prior) removed.add(prior)
    questions.set(row.parentUuid, row)
  }
  if (!removed.size) return main
  const discarded = new Set<string>()
  return main.filter(row => {
    const drop = removed.has(row) || discarded.has(row.parentUuid ?? row.logicalParentUuid)
    if (row.uuid) {
      if (drop) discarded.add(row.uuid)
      else discarded.delete(row.uuid)
    }
    return !drop
  })
}

function question(row: RecordLine) {
  if (row.type !== 'user' || !('parentUuid' in row) || row.isMeta || row.isCompactSummary || row.message?.role !== 'user') return false
  const content = row.message.content
  if (Array.isArray(content) && content.some(part => part.type === 'tool_result')) return false
  const text = textOf(content)
  return text && !isHiddenUserEnvelope(text)
}

function textOf(content: string | RecordLine[]) {
  return typeof content === 'string' ? content : Array.isArray(content) ? content.map(c => c.text).filter(Boolean).join('\n') : ''
}

function changes(name: string, input: RecordLine): Change[] {
  if (name === 'apply_patch') {
    const patch = String(input.patch ?? input.input)
    return [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)\n([\s\S]*?)(?=^\*\*\* (?:Update|Add|Delete) File:|^\*\*\* End Patch|$(?![\s\S]))/gm)]
      .map(([, path, body]) => ({ path, patch: body, additions: body.match(/^\+/gm)?.length ?? 0, deletions: body.match(/^-/gm)?.length ?? 0 }))
  }
  if (!['Write', 'Edit', 'MultiEdit'].includes(name) || !input.file_path) return []
  const change = { path: input.file_path, additions: 0, deletions: 0, patch: '' }
  for (const part of input.edits ?? [input]) {
    for (const [key, value] of [['deletions', part.old_string], ['additions', part.new_string ?? part.content]] as const) {
      if (!value) continue
      const lines = value.replace(/\n$/, '').split('\n')
      change[key] += lines.length
      for (const line of lines) change.patch += (key === 'additions' ? '+' : '-') + line + '\n'
    }
  }
  return [change]
}

export function dialogue(rows: RecordLine[], result: Detail) {
  appendDialogue(result)(rows)
}

export function appendDialogue(result: Detail) {
  const claude = result.session.driver === 'claude'
  const calls = new Map<string, { tool: ExternalTool, at: number, files: Change[], meta: ExternalMessageMeta, index: number, slot: number }>()
  const total = new Map<string, Change>()
  result.files = undefined
  for (const m of result.messages) for (const file of m.meta?.files ?? []) addFile(file)
  function addFile(file: Change) {
    const prev = total.get(file.path)
    if (!prev) total.set(file.path, { ...file })
    else { prev.additions += file.additions; prev.deletions += file.deletions; prev.patch = (prev.patch ?? '') + file.patch }
  }
  let start: number | undefined, active = false
  const usage = new Map<string, number>()
  let changed = 0
  let last: Detail['messages'][number] | undefined
  let steps: ExternalMessageMeta['steps']
  function finish(at: number, duration?: number) {
    changed = Math.min(changed, Math.max(0, result.messages.length - 1))
    active = false
    for (const { index, slot } of calls.values()) {
      changed = Math.min(changed, index)
      result.messages[index].meta!.tools![slot].status = 'stopped'
    }
    calls.clear()
    if (last && (duration != null || start != null && at >= start)) (last.meta ??= {}).durationMs = duration ?? at - start!
  }
  function complete(id: string, failed: boolean, at: number, output: string) {
    const call = calls.get(id)
    if (!call) return
    changed = Math.min(changed, call.index)
    calls.delete(id)
    if (output) {
      const message = result.messages[call.index]
      if (failed || dispatch(call.tool)) {
        ;(message.outputs ??= {})[call.slot] = output
      } else {
        const tails = phoneOutputs.get(message) ?? {}
        tails[call.slot] = output.slice(-2048)
        phoneOutputs.set(message,tails)
      }
    }
    call.tool.status = failed ? 'failed' : 'done'
    if (at >= call.at) call.tool.durationMs = at - call.at
    if (!failed) for (const file of call.files) {
      ;(call.meta.files ??= []).push(file)
      addFile(file)
    }
  }
  return (rows: RecordLine[]) => {
    changed = result.messages.length
    for (const r of rows) {
      const at = Date.parse(r.timestamp)
      const p = r.payload
      if (r.isMeta || r.isCompactSummary) continue
      if (claude && !claudeMessage(r)) {
        if (r.type === 'system' && r.subtype === 'turn_duration') finish(at, r.durationMs)
        continue
      }
      if (r.type === 'event_msg') {
        if (p.type === 'token_count') result.tokens = p.info?.total_token_usage?.total_tokens ?? result.tokens
        if (p.type === 'task_started') { start = at >= 0 ? at : undefined; active = true; last = steps = undefined }
        if (['task_complete', 'turn_aborted', 'task_failed'].includes(p.type)) finish(at, p.duration_ms)
        continue
      }
      const item = claude ? r.message : r.type === 'response_item' && p
      if (!item) continue
      if (claude && item.usage) {
        const key = item.id ?? r.uuid
        const tokens = (item.usage.input_tokens ?? 0) + (item.usage.output_tokens ?? 0)
        result.tokens = (result.tokens ?? 0) + tokens - (usage.get(key) ?? 0)
        usage.set(key, tokens)
      }
      const parts: RecordLine[] = claude ? Array.isArray(item.content) ? item.content : [] : [item]
      const meta: ExternalMessageMeta = {}
      for (const part of parts) {
        if (['tool_result', 'function_call_output', 'custom_tool_call_output'].includes(part.type)) {
          const output = part.output ?? part.content
          complete(part.tool_use_id ?? part.call_id, claude ? !!part.is_error : !!part.is_error || part.status === 'failed' || !!output?.exit_code ||
            /(?:Process exited with code |Exit code: |"exit_code":\s*)[1-9]/.test(output), at, textOf(output))
        } else if (part.type === 'thinking' || part.type === 'reasoning') {
          const thought = part.thinking || textOf(part.summary) || textOf(part.content)
          if (thought) meta.thinking = [meta.thinking, thought].filter(Boolean).join('\n')
        } else if (['tool_use', 'function_call', 'custom_tool_call'].includes(part.type)) {
          const name = part.name
          let input = part.input ?? part.arguments ?? {}
          if (typeof input === 'string') {
            try { input = JSON.parse(input) } catch { input = { input } }
          }
          const files = changes(name, input)
          const summary = input.command ?? input.cmd ?? input.file_path ?? ([input.pattern, input.path].filter(Boolean).join(' ') || input.query) ??
            input.description ?? files[0]?.path ?? name
          const tool: ExternalTool = { name, summary: String(summary), status: 'running' }
          ;(meta.tools ??= []).push(tool)
          calls.set(part.call_id ?? part.id, { tool, at, files, meta, index: result.messages.length, slot: meta.tools!.length - 1 })
          if (name === 'TodoWrite' || name === 'update_plan') {
            steps = meta.steps = (input.todos ?? input.plan ?? []).map((s: RecordLine) => ({
              title: s.content ?? s.step, status: s.status === 'completed' ? 'done' : s.status,
            }))
          }
        }
      }
      const text = item.role === 'assistant' || item.role === 'user' ? textOf(item.content) : ''
      if (item.role === 'user' && (text || Array.isArray(item.content) && item.content.some(imageData)) && !isHiddenUserEnvelope(text)) {
        if (claude && active) finish(at)
        if (claude) { result.tokens = undefined; usage.clear() }
        if (claude || last || !active || start === undefined) start = at >= 0 ? at : undefined
        active = true
        last = steps = undefined
        result.messages.push({ role: 'user', text })
      } else if (text || meta.thinking || meta.tools) {
        if (item.role === 'user') continue
        last = { role: 'assistant', text, ...(Object.keys(meta).length && { meta }) }
        result.messages.push(last)
        active = true
        if (claude ? ['end_turn', 'stop_sequence'].includes(item.stop_reason) : text && !meta.tools && item.phase !== 'commentary') finish(at)
      }
    }
    if (total.size && result.files?.length !== total.size) result.files = [...total.values()]
    result.live = active ? { active, startedAt: start, phase: calls.size ? 'working' : 'thinking', steps,
      tools: [...calls.values()].map(c => c.tool), thinking: last?.meta?.thinking } : { active }
    return changed
  }
}

export function dispatch(tool: ExternalTool) {
  return /(?:^|__)agent_(start|run|review|batch)$/.test(tool.name) || /\bclef\s+(?:agent[_ -])?(?:start|run|review|batch)\b/.test(tool.summary)
}

export function dialogueCache() {
  const files = new Map<string, ReturnType<typeof startFile>>()
  function startFile(session: Detail['session'], ino: number) {
    const detail: Detail = { kind: 'detail', session, messages: [], next: null }
    return { detail, append: appendDialogue(detail), ino, offset: 0, size: 0, modified: 0,
      links: [] as RecordLine[], questions: new Set<string | null>(), rollback: [] as number[],
      expires: undefined as NodeJS.Timeout | undefined }
  }
  return async (file: string, session: Detail['session']) => {
    const info = await stat(file)
    const claude = session.driver === 'claude'
    let state = files.get(file)
    clearTimeout(state?.expires)
    if (!state || state.ino !== info.ino || info.size < state.size || info.size === state.size && info.mtimeMs !== state.modified)
      state = startFile(session, info.ino)
    const { detail, questions, rollback } = state
    let changed = detail.messages.length
    const previous = detail.revision
    if (info.size !== state.size) {
      await using fd = await open(file)
      const buffer = Buffer.allocUnsafe(Math.min(info.size - state.offset, 1024 * 1024))
      let tail = Buffer.alloc(0), position = state.offset
      while (position < info.size) {
        const { bytesRead } = await fd.read(buffer, 0, Math.min(buffer.length, info.size - position), position)
        if (!bytesRead) break
        position += bytesRead
        const chunk = tail.length ? Buffer.concat([tail, buffer.subarray(0, bytesRead)]) : buffer.subarray(0, bytesRead)
        let from = 0
        while (from < chunk.length) {
          const end = chunk.indexOf(10, from)
          if (end < 0 && position < info.size) break
          const begin=from
          let r
          try { r = JSON.parse(chunk.toString('utf8', from, end < 0 ? chunk.length : end)) }
          catch { if (end < 0) break }
          from = end < 0 ? chunk.length : end + 1
          if (!r || r.isSidechain) continue
          if (claude) {
            if (!claudeMessage(r) && r.type !== 'system') continue
            const ask = question(r)
            const link = { type: r.type, uuid: r.uuid, parentUuid: r.parentUuid, logicalParentUuid: r.logicalParentUuid,
              message: ask ? { role: 'user', content: 'q' } : undefined }
            state.links.push(link)
            if (ask && questions.has(r.parentUuid)) {
              const kept = timeline(state.links, true)
              const surviving = new Set(kept.map(l => l.messageIndex))
              detail.messages = detail.messages.filter((_, i) => surviving.has(i))
              let i = 0
              for (const row of kept) if (row.messageIndex !== undefined) row.messageIndex = i++
              state.links = kept
              state.append = appendDialogue(detail)
              changed = 0
            }
            if (ask) questions.add(r.parentUuid)
          } else if (r.type === 'event_msg' && r.payload.type === 'thread_rolled_back') {
            const cut = rollback.splice(Math.max(0, rollback.length - r.payload.num_turns))[0]
            if (cut !== undefined) detail.messages.length = cut
            state.append = appendDialogue(detail)
            changed = 0
            continue
          }
          const before = detail.messages.length
          changed = Math.min(changed, state.append([r]))
          if (detail.messages.length > before) {
            const message=detail.messages[before]
            const content=claude?r.message?.content:r.payload?.content
            if(message.role==='user' && Array.isArray(content)){
              const images:ExternalImage[]=[]
              for(const part of content){
                const photo=imageData(part)
                if(!photo || !/^image\/(png|jpe?g|webp|gif|heic)$/i.test(photo.mime))continue
                const at=chunk.subarray(begin,from).indexOf(photo.data)
                if(at<0)continue
                const ext=photo.mime.split('/')[1]
                const id=createHash('sha256').update(photo.data).digest('hex')
                const image={name:'图片.'+ext,file:id+'.'+ext}
                photoSource.set(image,source(file,info.ino,position-chunk.length+begin+at,Buffer.byteLength(photo.data,'base64')))
                images.push(image)
              }
              if(images.length)photos.set(message,images)
            }
            if (claude) state.links.at(-1)!.messageIndex = before
            else if (detail.messages[before].role === 'user') rollback.push(before)
          }
        }
        tail = Buffer.from(chunk.subarray(from))
      }
      state.size = info.size
      state.offset = position - tail.length
      state.modified = info.mtimeMs
      detail.revision = [info.ino, info.size, info.mtimeMs].join('/')
    }
    files.set(file, state)
    state.expires = setTimeout(() => files.delete(file), 15000).unref()
    return { detail, previous, changed }
  }
}
