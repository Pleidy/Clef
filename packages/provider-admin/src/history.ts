import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, stat, realpath } from 'node:fs/promises'
import { missingBase, rolloutFile, rolloutFiles, rolloutHeader, rolloutId, rolloutPath } from './codex.ts'
import { claudeMessage, dialogueCache, dispatch, photos, photoSource, phoneOutputs, desktopTools, desktopCommentary, desktopImages } from './dialogue.ts'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { claudeUser, userText, summary as operationSummary, textOf } from './content.ts'
import { parseSystemNotification, ExternalStep, type ExternalImage, type ExternalFileChange, type ExternalLive, type ExternalMessageMeta, type ExternalTool, type AdminResult, type Driver as Cli, type NativeHistorySession, type SessionOwnership } from '@clef/contracts'
import { readConfig } from './auth.ts'
import { AdminError } from './network.ts'

type Driver = NativeHistorySession['driver']
type Row = NativeHistorySession & { file: string }
type Message = Extract<AdminResult, { kind: 'detail' }>['messages'][number]
type Owner = Pick<NativeHistorySession, 'writer' | 'sessionId' | 'ownership'>
const run = promisify(execFile)
export const entries = async (dir: string) => readdir(dir, { withFileTypes: true }).catch(error => {
  if (error.code === 'ENOENT') return []
  throw error
})

function source(value: string): Row['origin'] {
  if (['cli', 'tui', 'interactive'].includes(value)) return 'tui'
  if (['exec', 'sdk', 'headless', 'sdk-cli', 'app-server'].includes(value)) return 'headless'
  if (['vscode', 'desktop', 'claude-desktop'].includes(value)) return 'desktop'
  return 'unknown'
}

function truncateNotification(text: string) {
  const note = parseSystemNotification(text)
  if (!note) return text
  const tag = note.kind === 'task' ? 'task-notification' : 'subagent_notification'
  const close = '</' + tag + '>'
  const head = text.trimStart().slice(0, 8000 - close.length)
  // Keep the original details when only the trailing output is cut.
  if (head.includes('</summary>') && (!note.status || head.includes('</status>')) &&
    (!note.outputFile || head.includes('</output-file>'))) return head + close

  // A long summary or JSON agent result needs a closed, readable envelope.
  const start = '<' + tag + '>' + (note.status ? '<status>' + note.status + '</status>' : '') +
    (note.outputFile ? '<output-file>' + note.outputFile + '</output-file>' : '') + '<summary>'
  const end = '</summary>' + close
  return start + (note.summary ?? '').slice(0, 8000 - start.length - end.length) + end
}

async function* records(file: string) {
  await using fd = await open(file, 'r')
  for await (const line of fd.readLines({ autoClose: false })) {
    try { yield JSON.parse(line) } catch { /* Native writers can be appending the final row. */ }
  }
}

export async function readRecords(file: string) {
  const rows = []
  for await (const row of records(file)) rows.push(row)
  return rows
}

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
async function agyRows(root: string, id?: string) {
  const ids = id === undefined ? (await entries(root)).filter(d => d.isDirectory()).map(d => d.name) : [id]
  const rows: Row[] = []
  for (const nativeId of ids) {
    if (!uuid.test(nativeId)) continue
    for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const relative = join(nativeId, '.system_generated', 'logs', name)
      const file = join(root, relative)
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile() || !info.size || await realpath(file) !== join(await realpath(root), relative)) continue
      rows.push({ driver:'agy', nativeId, file, cwd:join(root,nativeId), title:'Antigravity',
        updatedAt:Math.floor(info.mtimeMs), origin:'desktop', writer:null })
      break
    }
  }
  return rows
}

// Skip oversized tool/thinking records before allocating a JSON string.
async function* transcriptRows(file: string) {
  await using fd = await open(file, 'r')
  const line = Buffer.allocUnsafe(4 * 1024 * 1024)
  let size = 0
  function parse() {
    if (!size || size > line.length) return
    try {
      return JSON.parse(line.toString('utf8',0,size))
    } catch { /* The host may still be appending the last line. */ }
  }
  for await (const chunk of fd.createReadStream({autoClose:false})) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10,start)
      const stop = end < 0 ? chunk.length : end
      if (size + stop-start <= line.length) chunk.copy(line,size,start,stop)
      size += stop-start
      if (end < 0) break
      const row = parse()
      if (row) yield row
      size = 0
      start = end+1
    }
  }
  const last = parse()
  if (last) yield last
}

function parseArg(value: unknown) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function clip(text: string, bytes: number) {
  const buffer = Buffer.from(text)
  if (buffer.length <= bytes) return text
  while ((buffer[bytes] & 0xc0) === 0x80) bytes--
  return buffer.toString('utf8', 0, bytes)
}

type Changes = Map<string, ExternalFileChange>
function edit(path: string, args: Record<string, unknown>, turnFiles: Changes, total: Changes, max: number) {
  const edits = parseArg(args.Edits)
  let additions = 0, deletions = 0, patch = ''
  for (const part of Array.isArray(edits) ? edits : [args]) {
    const before = parseArg(part.Target)
    const after = parseArg(part.Replacement ?? part.Content)
    const lines = (value: unknown) => typeof value === 'string' && value ? value.replace(/\n$/, '').split('\n') : []
    const removed = lines(before), added = lines(after)
    additions += added.length
    deletions += removed.length
    patch += '@@ -1,' + removed.length + ' +1,' + added.length + ' @@\n'
    if (removed.length) patch += '-' + removed.join('\n-') + '\n'
    if (added.length) patch += '+' + added.join('\n+') + '\n'
  }
  const changes = [turnFiles, total].map(map => {
    const file = map.get(path) ?? { path, additions: 0, deletions: 0 }
    file.patch = clip((file.patch ?? '--- ' + path + '\n+++ ' + path + '\n') + patch, max)
    file.additions += additions
    file.deletions += deletions
    map.delete(path)
    map.set(path, file)
    return file
  })
  return (plus: number, minus: number) => {
    for (const file of changes) {
      file.additions += plus - additions
      file.deletions += minus - deletions
    }
  }
}

type Detail = Extract<AdminResult, { kind: 'detail' }>
export async function* transcript(row: Row, result: Detail, recent: boolean | 'content', lines: AsyncIterable<any> | Iterable<any> = transcriptRows(row.file)) {
  const total: Changes = new Map()
  const tasks = new Map<string, { tool?: ExternalTool; startedAt: number; turn: number }>()
  let turn = 0, completedTurn = -1
  const outputs = new Map<object, string>()
  const pending: { tool?: ExternalTool; path?: string; correct?: (plus?: number, minus?: number) => void }[] = []
  let turnFiles: Changes = new Map()
  let reply: { at?:number; content: string; commentary: boolean; meta: ExternalMessageMeta } | undefined
  function* flushReply() {
    if (!reply) return
    const { content, meta } = reply
    yield { message: { role: 'assistant', at:reply.at, content, commentary: reply.commentary, ...(Object.keys(meta).length && { meta }) } }
    reply = undefined
  }
  let meta: ExternalMessageMeta = {}
  let steps: ExternalStep[] | undefined, focus: string | undefined
  let startedAt: number | undefined, since: number | undefined
  let phase: ExternalLive['phase']
  let lastAt: number | undefined
  function* finishTurn(eof: boolean) {
    const trailing = !recent && (meta.tools?.length || meta.thinking || (!reply && steps?.length))
    const tail = trailing ? meta : reply?.meta
    if (tail && steps?.length) tail.steps = steps
    if (tail && turnFiles.size) tail.files = [...turnFiles.values()]
    yield* flushReply()
    if (!trailing) return
    if (lastAt != null && since != null) meta.durationMs = Math.max(0, lastAt - since)
    // Keep the existing EOF process row. At a new prompt reuse the last
    // message of the previous turn so later message offsets stay stable.
    const last = result.messages.at(-1)
    if (eof || !last) {
      yield { message: { role: 'assistant', at:lastAt ?? since, content: '', meta } }
    } else {
      const prior = last.meta
      if (prior?.thinking) meta.thinking = [prior.thinking, meta.thinking].filter(Boolean).join('\n')
      if (prior?.durationMs != null) meta.durationMs = prior.durationMs + (meta.durationMs ?? 0)
      last.meta = { ...prior, ...meta }
      if (prior?.tools) last.meta.tools = [...prior.tools, ...(meta.tools ?? [])]
      last.endedAt = lastAt
    }
  }
  for await (const r of lines) {
    const text = typeof r.content === 'string' ? r.content.trim() : ''
    const time = Date.parse(r.created_at)
    const at = time >= 0 ? time : undefined
    if (r.type === 'USER_INPUT' && r.source === 'USER_EXPLICIT') {
      yield* finishTurn(false)
      turn++
      phase = 'thinking'
      startedAt = since = lastAt = at
      steps = focus = undefined
      meta = {}
      pending.length = 0
      turnFiles = new Map()
      const content = text.split('<ADDITIONAL_METADATA>', 1)[0].trim().replace(/^<USER_REQUEST>|<\/USER_REQUEST>$/g, '').trim()
      const images: ExternalImage[] = []
      const prefix = join(row.cwd, '.user_uploaded') + '/'
      if (Array.isArray(r.media)) for (const media of r.media) {
        if (typeof media?.uri !== 'string' || !media.uri.startsWith(prefix)) continue
        const file = media.uri.slice(prefix.length)
        if (!file || file === '.' || /[/\\]|\.\./.test(file)) continue
        if ((typeof media.mime_type === 'string' && media.mime_type.startsWith('image/')) || /\.(png|jpe?g|gif|webp)$/i.test(file))
          images.push({ name: file, file })
      }
      if (images.length) yield { message: { role: 'user', at, content, meta: { images } } }
      else if (content) yield { message: { role: 'user', at, content } }
    } else if (r.type === 'PLANNER_RESPONSE' && r.source === 'MODEL') {
      startedAt ??= at
      since ??= at
      const calls = Array.isArray(r.tool_calls) ? r.tool_calls : []
      phase = calls.length ? 'working' : text ? undefined : 'thinking'
      if (typeof r.thinking === 'string' && r.thinking.trim()) {
        meta.thinking = [meta.thinking, r.thinking.trim()].filter(Boolean).join('\n')
        if (recent) meta.thinking=meta.thinking.slice(0,800)
      }
      pending.length = 0
      for (const { name, args = {} } of calls) {
        if (!name) continue
        const arg = (key: string) => {
          const value = parseArg(args[key])
          return typeof value === 'string' ? value.trim() : ''
        }
        if (name === 'update_steps') {
          const list = parseArg(args.steps)
          if (Array.isArray(list)) steps = list.flatMap(item => {
            const parsed = ExternalStep.safeParse({ title: item?.title, status: item?.status })
            return parsed.success ? [parsed.data] : []
          })
          pending.push({})
        } else if (name === 'update_focus') {
          focus = arg('focus')
          pending.push({})
        } else {
          if (name === 'manage_task' && arg('Action') === 'kill') {
            const id = arg('TaskId')
            const task = tasks.get(id)
            if (task?.tool) task.tool.status = 'failed'
            tasks.delete(id)
          }
          const path = arg('Path')
          const editing = name === 'edit_file' || name === 'write_file'
          if (editing && path.startsWith(row.cwd + '/')) {
            pending.push({ path })
            continue
          }
          const summary = operationSummary(name,{...Object.fromEntries(Object.keys(args).map(key=>[key,parseArg(args[key])])),
            description:arg('toolSummary') || arg('ToolName') || arg('Role') || arg('Prompt')})
          const tool: ExternalTool = { name, summary: recent ? summary.split('\n', 1)[0].slice(0, 180) : summary, status: 'running' }
          const tools = meta.tools ??= []
          tools.push(tool)
          if (recent && tools.length > (recent==='content'?80:12)) tools.shift()
          const files=turnFiles
          const correct = path && editing ? (plus?:number,minus?:number)=>{
            const adjust=edit(path,args,files,total,(recent?4:12)*1024)
            if (plus!=null && minus!=null) adjust(plus,minus)
          } : undefined
          pending.push({ tool, path, correct })
        }
      }
      if (text) {
        if (at !== undefined && since !== undefined) meta.durationMs = Math.max(0, at - since)
        yield* flushReply()
        reply = { at, content: text, commentary: calls.length > 0, meta }
        if (!calls.length) completedTurn = turn
        meta = {}
        since = at
      }
    } else if (r.type === 'GENERIC' && r.source === 'MODEL') {
      const match = /Made \d+ replacements? in (.+?)(?: starting at line \d+)? \(\+(\d+)\/-(\d+) lines\)/.exec(text)
      const id = /task id:\s*([^\s"]+)/i.exec(text)?.[1] ?? r.task_id
      const running = r.status === 'RUNNING'
      const index = match ? pending.findIndex(p => p.path === match[1])
        : running ? pending.findIndex(p => p.tool) : pending.length ? 0 : -1
      const call = index >= 0 ? pending.splice(index, 1)[0] : undefined
      if (!running && !['ERROR','FAILED','CANCELLED'].includes(r.status)) call?.correct?.(match?+match[2]:undefined,match?+match[3]:undefined)
      const tool = call?.tool
      const start = Date.parse(/Created At:\s*([^\n]+)/.exec(text)?.[1] ?? '')
      if (running) {
        tasks.set(id ?? String(r.step_index), { tool, turn, startedAt: at ?? start })
        if (tool?.name==='run_command') desktopTools.set(tool,{name:'background_command',status:'running'})
      }
      if (tool) {
        tool.status = running ? 'running' : ['ERROR', 'FAILED'].includes(r.status) ? 'failed' : 'done'
        if (text && !recent && (tool.status === 'failed' || dispatch(tool))) outputs.set(tool,text)
        if (text && (recent==='content' || !recent && !outputs.has(tool))) outputs.set(tool,text.slice(-2048))
        const end = Date.parse(/Completed At:\s*([^\n]+)/.exec(text)?.[1] ?? '')
        if (end >= start) tool.durationMs = end - start
      }
      phase = pending.length ? 'working' : 'thinking'
    } else if (r.type === 'SYSTEM_MESSAGE' && r.source === 'SYSTEM') {
      if (at !== undefined && (!meta.tools?.length || (reply && meta.tools.every(tool => tool.status === 'running')))) since = at
      for (const [, id, status] of text.matchAll(/Task id "([^"]+)" (finished|completed|failed|cancelled|killed|stopped|exited)/gi)) {
        const tool = tasks.get(id)?.tool
        if (tool?.name==='run_command') desktopTools.set(tool,{name:'background_command'})
        if (tool) tool.status = /finished|completed/i.test(status) ? 'done' : 'failed'
        tasks.delete(id)
      }
      phase = 'thinking'
    }
    if (at != null) lastAt = at
  }
  yield* finishTurn(true)
  const now = Date.now()
  for (const [id, task] of tasks) {
    if (task.turn < completedTurn && now - task.startedAt > 2 * 60 * 60 * 1000) tasks.delete(id)
  }
  const active = now - row.updatedAt <= 600000 && (!!tasks.size || !!phase)
  result.live = active ? {
    active, phase: tasks.size ? 'waiting_tasks' : steps?.some(s => s.status === 'in_progress') ? 'working' : phase,
    startedAt, steps, focus, backgroundTasks: tasks.size, tools: meta.tools?.slice(-12), thinking: meta.thinking,
  } : { active }
  if (outputs.size) for (const message of result.messages) {
    for (const [slot, tool] of (message.meta?.tools ?? []).entries()) {
      const output = outputs.get(tool)
      if (!output) continue
      if (recent==='content' || tool.status!=='failed' && !dispatch(tool)) {
        const tails=phoneOutputs.get(message) ?? {}
        tails[slot]=output
        phoneOutputs.set(message,tails)
      } else (message.outputs ??= {})[slot] = output
    }
  }
  if (active) result.session.writer = 'desktop'
  else for (const { meta } of result.messages) {
    for (const step of meta?.steps ?? []) if (step.status === 'in_progress') step.status = 'pending'
    for (const tool of meta?.tools ?? []) if (tool.status === 'running') tool.status = 'done'
  }
  if (total.size) result.files = recent==='content' ? [...total.values()] : [...total.values()].slice(recent ? -8 : -20)
}

async function codexRows(root: string, extra: boolean, id?: string): Promise<Row[]> {
  const file = join(root, 'state_5.sqlite')
  if (existsSync(file)) {
    using db = new DatabaseSync(file, { readOnly: true })
    const rows = id ? db.prepare('SELECT * FROM threads WHERE archived = 0 AND id = ?').all(id)
      : db.prepare('SELECT * FROM threads WHERE archived = 0 ORDER BY updated_at DESC').all()
    const sessions:Row[]=[]
    for (const r of rows) {
      if (!r.id || !r.cwd || !r.rollout_path || source(String(r.source)) === 'unknown') continue
      const file = rolloutPath(root, String(r.rollout_path), extra)
      const path = rolloutFile(file)
      if (!path) continue
      sessions.push({ driver:'codex', file, nativeId:String(r.id), cwd:String(r.cwd),
        title:String(r.title ?? r.name ?? ''), updatedAt:Number(r.updated_at_ms ?? Number(r.updated_at)*1000),
        origin:source(String(r.source)), writer:null,
        ...(extra && path.endsWith('.zst') && {loadSession:false}) })
    }
    return sessions
  }
  const dir = join(root, 'sessions')
  if (!existsSync(dir)) return []
  const rows = new Map<string,Row>()
  const compressed:string[]=[]
  async function add(file:string, path:string, meta?:Record<string,any>) {
    const nativeId=meta?.id ?? rolloutId(file)
    if (id && id!==nativeId) return
    const updatedAt=Math.floor((await stat(path)).mtimeMs)
    if ((rows.get(nativeId)?.updatedAt ?? -1)>=updatedAt) return
    rows.set(nativeId,{driver:'codex', file, nativeId, title:meta?.title ?? '', cwd:meta?.cwd ?? 'unresolved',
      updatedAt, origin:source(meta?.source), writer:null, ...(extra && (path!==file || meta?.history_base) ? {loadSession:false} : {})})
  }
  for (const file of await rolloutFiles(dir)) {
    const path=rolloutFile(file)!
    if (path!==file) {
      // Without an index, listing a compressed rollout can only use its filename.
      if (!id || rolloutId(file)===id) await add(file,path)
      else compressed.push(file)
    } else {
      const meta=await rolloutHeader(file)
      if (meta?.id && meta.cwd) await add(file,path,meta)
    }
  }
  // A segment's UUID can differ from the thread ID requested by a master.
  if (id && !rows.size) for (const file of compressed) {
    const path=rolloutFile(file)!
    const meta=await rolloutHeader(path).catch(()=>undefined)
    if (meta?.id===id) await add(file,path,meta)
  }
  return [...rows.values()]
}

// Read backwards so polling a long conversation only touches its last records.
async function claudeRow(file: string, desktop: () => Promise<DesktopSession[]>): Promise<Row | undefined> {
  const nativeId = basename(file, '.jsonl')
  await using fd = await open(file)
  const { size, mtimeMs } = await fd.stat()
  let end = size, lower = 0
  let latest: Row | undefined, custom: string | undefined
  const tail: Buffer[] = []
  while (end > lower) {
    const length = Math.min(end - lower, 65536)
    end -= length
    const chunk = Buffer.allocUnsafe(length)
    const { bytesRead } = await fd.read(chunk, 0, length, end)
    let stop = bytesRead
    while (stop > 0) {
      const start = chunk.lastIndexOf(10, stop - 1) + 1
      const part = chunk.subarray(start, stop)
      if (!start && end) { tail.push(part); break }
      stop = start - 1
      const line = tail.length ? Buffer.concat([part, ...tail.reverse()]).toString() : part.toString()
      tail.length = 0
      if (!line || latest && !line.includes('"custom-title"')) continue
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (row.type === 'custom-title') {
        custom ??= row.customTitle?.trim()
        if (latest && custom) return { ...latest, title: custom }
        continue
      }
      if (latest || !claudeMessage(row) || row.isSidechain || !row.cwd) continue
      if (/^<bash-(stdout|stderr)>/.test(textOf(row.message?.content))) continue
      latest = { driver: 'claude', file, nativeId, cwd: row.cwd, title: custom || '', updatedAt: Math.floor(mtimeMs),
        origin: source(row.entrypoint), writer: null }
      if (custom) return latest
      lower = Math.max(0, end + start - 256 * 1024)
    }
  }
  if (!latest) return
  latest.title = (await desktop()).find(info => info.cliSessionId === nativeId)?.title?.trim() || ''
  if (!latest.title) {
    const head = Buffer.allocUnsafe(Math.min(size, 256 * 1024))
    const { bytesRead } = await fd.read(head, 0, head.length, 0)
    for (const line of head.toString('utf8', 0, bytesRead).split('\n')) {
      if (!line.includes('"user"')) continue
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (row.type !== 'user' || row.isSidechain || row.sessionId && row.sessionId !== nativeId) continue
      latest.title = claudeUser(row).trim().split('\n', 1)[0].slice(0, 120)
      if (latest.title) break
    }
  }
  return latest
}

type DesktopSession = { sessionId?: string; cliSessionId?: string; priorCliSessionIds?: string[]; title?: string
  rewindEdges?: {parent:string; child:string; forkPoint:string}[] }

export function desktopSessions(root: string) {
  let batch: Promise<DesktopSession[]> | undefined
  async function read() {
    const path = join(dirname(root), 'Library/Application Support/Claude/claude-code-sessions')
    if (!existsSync(path)) return []
    const files = await readdir(path, { recursive: true, withFileTypes: true })
    const sessions: DesktopSession[] = []
    for (const entry of files) {
      if (!entry.isFile() || !/^local_.*\.json$/.test(entry.name)) continue
      const info = await readConfig(join(entry.parentPath, entry.name)).catch(() => undefined)
      if (info) sessions.push(info)
    }
    return sessions
  }
  return () => batch ??= read()
}

async function claudeFiles(root:string, include:(id:string)=>boolean) {
  const files:string[]=[]
  for (const dir of await entries(join(root, 'projects'))) {
    if (!dir.isDirectory()) continue
    for (const entry of await entries(join(dir.parentPath, dir.name))) {
      if (entry.isFile() && entry.name.endsWith('.jsonl') && include(basename(entry.name,'.jsonl')))
        files.push(join(entry.parentPath,entry.name))
    }
  }
  return files
}

async function claudeRows(root: string, id?: string, desktop = desktopSessions(root)) {
  const rows: Row[] = []
  const sessions = id ? [] : await desktop()
  const prior = new Set(sessions.flatMap(s=>s.priorCliSessionIds ?? []))
  for (const session of sessions) if (session.cliSessionId) prior.delete(session.cliSessionId)
  const files = await claudeFiles(root,key=>id ? key===id : !prior.has(key))
  for (let i = 0; i < files.length; i += 8) {
    const batch = await Promise.all(files.slice(i, i + 8).map(file => claudeRow(file, desktop)))
    for (const row of batch) if (row) rows.push(row)
  }
  return rows
}

type GeminiMessage = {
  type: string
  timestamp?:string
  content?: string | { text?: string }[]
  thoughts?: { subject?: string; description?: string }[]
  toolCalls?: { name: string; args?:Record<string,string>; duration?:number; resultDisplay?:string|{fileDiff?:string,fileName?:string}; displayName?: string; description?: string; status?: string }[]
}

function geminiText(message?: GeminiMessage) {
  const content = message?.content
  return typeof content === 'string' ? content : content?.map(part => part.text).filter(Boolean).join('\n') ?? ''
}

async function geminiRows(root: string, projects: string[], id?: string) {
  const registry = await readConfig(join(root, 'projects.json'))
  const paths = new Map<string, Set<string>>()
  function register(key: string, cwd: string) {
    if (!isAbsolute(cwd)) return
    if (!paths.has(key)) paths.set(key, new Set())
    paths.get(key)!.add(cwd)
  }
  for (const [cwd, slug] of Object.entries<string>(registry.projects ?? {})) register(slug, cwd)
  for (const cwd of new Set([...projects, ...Object.keys(registry.projects ?? {})]))
    register(createHash('sha256').update(cwd).digest('hex'), cwd)

  const rows: Row[] = []
  for (const dir of await entries(join(root, 'tmp'))) {
    if (!dir.isDirectory()) continue
    const project = join(dir.parentPath, dir.name)
    const marker = join(project, '.project_root')
    if (existsSync(marker)) register(dir.name, (await readFile(marker, 'utf8')).trim())
    const matches = paths.get(dir.name)
    const cwd = matches?.size === 1 ? [...matches][0] : 'unresolved'
    for (const entry of await entries(join(project, 'chats'))) {
      if (!entry.isFile() || !/^session-.*\.jsonl?$/.test(entry.name)) continue
      const file = join(entry.parentPath, entry.name)
      let header, first
      if (file.endsWith('.jsonl')) {
        for await (const record of records(file)) {
          if (!header) {
            header = record
            if ((id && id !== header.sessionId) || header.summary) break
          } else if (record.type === 'user') {
            first = record
            break
          }
        }
      } else {
        header = await readConfig(file)
        first = header.messages?.find((m: GeminiMessage) => m.type === 'user')
      }
      const nativeId = header?.sessionId
      if (!nativeId || (id && nativeId !== id) || header.kind === 'subagent' || header.subagentMetadata) continue
      rows.push({ driver: 'gemini', file, nativeId, cwd, title: header.summary || geminiText(first),
        updatedAt: Math.floor((await stat(file)).mtimeMs), origin: 'unknown', writer: cwd === 'unresolved' ? 'unknown' : null })
    }
  }
  // A migrated session is appended to the new JSONL file. Keep unrelated ID collisions ambiguous.
  const migrated = new Map(rows.filter(r => r.file.endsWith('.jsonl')).map(r => [r.nativeId, r]))
  return rows.filter(row => {
    const next = migrated.get(row.nativeId)
    if (!next || row.file.endsWith('.jsonl')) return true
    return next.file !== row.file + 'l' && (row.cwd === 'unresolved' || next.cwd !== row.cwd)
  })
}

async function* geminiMessages(file: string) {
  const messages = new Map<string | number, GeminiMessage>()
  if (file.endsWith('.json')) {
    for (const message of (await readConfig(file)).messages) messages.set(messages.size, message)
  } else for await (const record of records(file)) {
    if (record.$rewindTo) {
      const ids = [...messages.keys()]
      for (const id of ids.slice(Math.max(0, ids.indexOf(record.$rewindTo)))) messages.delete(id)
    } else if (record.$patch) {
      const patch = record.$patch
      for (const update of patch.updates ?? [patch]) {
        const message = messages.get(update.id)
        if (message && update.content !== undefined) message.content = update.content
      }
      for (const id of patch.removeIds ?? []) messages.delete(id)
    } else if (record.type === 'user' || record.type === 'gemini') {
      messages.set(record.id ?? messages.size, record)
    }
  }
  for (const item of messages.values()) {
    if (item.type !== 'user' && item.type !== 'gemini') continue
    const content = geminiText(item)
    const meta: ExternalMessageMeta = {}
    if (item.thoughts?.length) meta.thinking = item.thoughts.map(t => [t.subject, t.description].filter(Boolean).join('\n')).join('\n')
    const outputs:Record<string,string>={}
    if (item.toolCalls?.length) meta.tools = item.toolCalls.map((call,slot) => {
      const status = ['error','cancelled','failed'].includes(call.status ?? '') ? 'failed' :
        call.status==='executing' ? 'running' : 'done'
      const display=call.resultDisplay
      if (typeof display==='string') outputs[slot]=display.slice(-2048)
      else if (display?.fileDiff && status==='done') {
        const patch=display.fileDiff
        const path=call.args?.file_path ?? display.fileName
        if (path) (meta.files ??= []).push({path,patch,additions:patch.match(/^\+(?!\+\+ )/gm)?.length ?? 0,
          deletions:patch.match(/^-(?!-- )/gm)?.length ?? 0})
      }
      return {name:call.name,summary:operationSummary(call.name,{...call.args,description:call.description || call.displayName || call.args?.description}),
        status,durationMs:call.duration}
    })
    yield { message: { ...(Object.keys(outputs).length && {outputs}), at:item.timestamp?Date.parse(item.timestamp):undefined, role: item.type === 'gemini' ? 'assistant' : 'user', content,
      ...(meta.thinking || meta.tools ? { meta } : {}) } }
  }
}

export const ownershipEvidence = {
  codex: 'thread-writer-locks/<id>.lock',
  claude: 'sessions/<pid>.json',
  agy: ['--conversation', '--resume', '-r'],
  opencode: ['--session', '-s'],
  pi: ['--session', '--session-id'],
  dsh: ['--session-id', '--resume'],
  gemini: ['--resume', '-r', '--session-id'],
} satisfies Record<Cli, string | string[]>

export async function externalOwner(driver: Cli, root: string, nativeId: string, managed: ReadonlySet<number>,
  evidence: typeof ownershipEvidence[Cli]): Promise<SessionOwnership['holder']> {
  if (evidence === 'sessions/<pid>.json') {
    for (const file of await entries(join(root, 'sessions'))) {
      if (!/^\d+\.json$/.test(file.name)) continue
      const pid = Number(basename(file.name, '.json'))
      if (managed.has(pid)) continue
      const record = await readConfig(join(file.parentPath, file.name))
      if (record.sessionId !== nativeId) continue
      try { process.kill(pid, 0) } catch { continue }
      return { kind: 'external', pid, name: driver }
    }
  } else if (evidence === 'thread-writer-locks/<id>.lock') {
    const file = join(root, 'thread-writer-locks', nativeId + '.lock')
    if (!existsSync(file)) return
    const { stdout } = await run('/usr/sbin/lsof', ['-Fpgca', '--', file]).catch(error => {
      if (error.code === 1) return { stdout: '' }
      throw error
    })
    for (const group of stdout.split(/^p/m)) {
      if (!/^a[wu]/m.test(group) || managed.has(Number(group.match(/^g(\d+)/m)?.[1]))) continue
      return { kind: 'external', pid: Number.parseInt(group), name: group.match(/^c(.+)/m)![1] }
    }
  } else if (Array.isArray(evidence)) {
    const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,pgid=,command='])
    for (const line of stdout.trim().split('\n')) {
      const [pid, group, program, ...args] = line.trim().split(/\s+/)
      if (managed.has(Number(group))) continue
      const bin = basename(program) === 'node' ? args.shift() : program
      if (!bin || !(basename(bin, '.js') === driver || driver === 'dsh' && bin.includes('/@deepseek-ai/dsh/') ||
        driver === 'pi' && bin.includes('/pi-coding-agent/'))) continue
      if (args.includes('--fork')) continue
      if (args.some((arg, i) => evidence.some(flag => arg === flag && args[i+1] === nativeId || arg === flag + '=' + nativeId))) {
        return { kind: 'external', pid: Number(pid), name: driver }
      }
    }
  }
}

export function nativeHistory(root: string, driver: Driver, owner: (id: string, root: string) => Owner | Promise<Owner>,
  extraRoots: string[] = [], cached = dialogueCache()) {
  function scan(dir: string, id?: string, desktop?: ReturnType<typeof desktopSessions>) {
    switch (driver) {
      case 'codex': return codexRows(dir, dir !== root, id)
      case 'agy': return Promise.all([dir, ...extraRoots].map(d => agyRows(d, id))).then(groups => groups.flat())
      case 'gemini': return geminiRows(dir, extraRoots, id)
      case 'claude': return claudeRows(dir, id, desktop)
    }
  }
  async function rows() {
    const sessions = new Map<string, Row & { root: string }>()
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const items = await scan(dir)
      for (const row of items) {
        const prior = sessions.get(row.nativeId)
        if (prior && driver === 'agy') throw new AdminError('ambiguous-native-session')
        if (!prior || (dir === prior.root && row.updatedAt > prior.updatedAt)) sessions.set(row.nativeId, { ...row, root: dir })
      }
    }
    return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }
  async function describe(row: Row & { root: string }, check=false) {
    const { file: _, root:dir, ...session } = row
    if (driver!=='claude') session.title=userText(session.title)
    if (driver === 'agy') return session
    if (driver==='codex' && (check || dir!==root && session.loadSession!==false)) {
      const path=rolloutFile(row.file)!
      const meta=await rolloutHeader(path)
      if (session.cwd==='unresolved' && meta?.cwd) session.cwd=meta.cwd
      if (meta?.history_base && (dir!==root || await missingBase(row.file,meta.history_base))) session.loadSession=false
    }
    const current = await owner(session.nativeId, dir)
    return { ...session, ...current, writer: session.writer ?? current.writer }
  }
  async function find(nativeId: string, desktop: ReturnType<typeof desktopSessions>) {
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const hits = await scan(dir, nativeId, desktop)
      if (hits.length > 1) throw new AdminError('ambiguous-native-session')
      if (hits.length) return { ...hits[0], root: dir }
    }
    throw new AdminError('unknown-native-session')
  }
  async function resolve(nativeId:string) {
    const desktop = desktopSessions(root)
    const chain = driver === 'claude' ? await segments(desktop,nativeId) : undefined
    const row = await find(chain?.ids.at(-1) ?? nativeId, desktop)
    return {row, chain}
  }
  return {
    async list(offset = 0, limit = 30) {
      const all = await rows()
      const sessions = await Promise.all(all.slice(offset, offset + limit).map(row=>describe(row)))
      return { kind: 'history' as const, sessions, next: offset + limit < all.length ? offset + limit : null }
    },
    async available(nativeId: string, mode?: 'queue' | 'fork') {
      if (driver === 'agy') throw new AdminError('archive-read-only')
      const { row, chain } = await resolve(nativeId)
      const session = await describe(row,true)
      if (driver==='codex' && session.loadSession===false) throw new AdminError(row.root===root ? 'codex-history-missing' : 'archive-read-only')
      if (session.writer && !(mode && session.ownership?.holder && session.cwd !== 'unresolved')) throw new AdminError('native-busy')
      const { row:fresh } = await resolve(nativeId)
      if (fresh.file !== row.file || fresh.updatedAt !== row.updatedAt || fresh.cwd !== row.cwd)
        throw new AdminError('stale-session')
      return { ...session, revision:chain?.revision, rollout: row.root === root ? undefined : row.file }
    },
    async detail(nativeId: string, offset = 0, limit = 100, recent: boolean | 'content' = false, revision?: string) {
      const { row, chain } = await resolve(nativeId)
      const session = await describe(row,true)
      // The request ID is the stable UI key. Ownership and launch use the current file.
      session.nativeId = nativeId
      const result: Detail = { kind: 'detail', session, messages: [], next: null }
      const prior = chain?.ids.slice(0,-1) ?? []
      if (prior.length) result.priorIds = prior
      if (!limit) {
        if (chain) result.revision = chain.revision
        return result
      }
      if (driver === 'claude' || driver === 'codex') {
        const files = prior.length ? await claudeFiles(root,id=>prior.includes(id)) : []
        const prefix = prior.map((id,i)=>{
          const hits = files.filter(file=>basename(file,'.jsonl')===id)
          if (hits.length !== 1) throw new AdminError(hits.length ? 'ambiguous-native-session' : 'unknown-native-session')
          return {path:hits[0],forkPoint:chain!.forks[i]}
        })
        const { detail, previous, changed } = await cached(row.file, session, false, prefix)
        result.revision = detail.revision
        if (revision && revision === previous) result.replaceFrom = changed
        result.messages = detail.messages
        result.clearedAt = detail.clearedAt
        result.files = detail.files
        result.tokens = detail.tokens
        result.live = !session.writer && Date.now() - session.updatedAt > 600000 ? { active: false } : detail.live
      } else await readDialogue(row, result, recent)
      if (driver==='gemini') {
        const tools=result.messages.at(-1)?.meta?.tools
        if (tools?.some(t=>t.status==='running')) result.live={active:true,tools:tools.filter(t=>t.status==='running') as ExternalTool[]}
      }
      return historyPage(result, result.replaceFrom ?? offset, limit, recent)
    },
  }
}

function matches(sessions:DesktopSession[], id:string) {
  const direct = sessions.filter(s=>s.cliSessionId===id || s.sessionId===id)
  return direct.length ? direct : sessions.filter(s=>s.priorCliSessionIds?.includes(id))
}

// Keep the first Clef master key for a desktop session, including its list preferences.
export async function claudeMasters(root:string, ids:Set<string>) {
  const aliases = new Map<string,string>()
  if (ids.size < 2) return aliases
  const sessions = await desktopSessions(root)()
  const first = new Map<DesktopSession,string>()
  for (const id of ids) {
    const hits = matches(sessions,id)
    if (hits.length !== 1) continue
    const master = first.get(hits[0])
    if (master) aliases.set(id,master)
    else first.set(hits[0],id)
  }
  return aliases
}

export async function segments(desktop: ReturnType<typeof desktopSessions>, id: string) {
  const hits = uuid.test(id) || id.startsWith('local_') ? matches(await desktop(),id) : []
  if (hits.length > 1) throw new AdminError('ambiguous-native-session')
  const info = hits[0]
  if (info && !info.cliSessionId) throw new AdminError('empty-native-session')
  if (!info && id.startsWith('local_')) throw new AdminError('unknown-native-session')
  const ids = info ? [...(info.priorCliSessionIds ?? []), info.cliSessionId!] : [id]
  const forks = ids.slice(0,-1).map((parent,i)=>info.rewindEdges?.find(e=>e.parent===parent && e.child===ids[i+1])?.forkPoint)
  const revision = createHash('sha256').update(JSON.stringify([ids,forks])).digest('hex')
  return {ids,forks,revision}
}

async function readDialogue(row: Row, result: Detail, recent: boolean | 'content') {
  for await (const { message } of row.driver === 'agy' ? transcript(row, result, recent) : geminiMessages(row.file)) {
    const { content, meta } = message
    const role = message.role as Message['role']
    const text=role==='user'?userText(content):content
    if (text || meta) {
      const item:Message={role,text,...(message.at!=null && {at:message.at}),...(meta && {meta})}
      if ('commentary' in message) item.commentary = message.commentary
      if ('outputs' in message && message.outputs) phoneOutputs.set(item,message.outputs as Record<string,string>)
      result.messages.push(item)
    }
  }
}

export function withContent(message:Message):Message {
  const images=photos.get(message)
  const tails=phoneOutputs.get(message)
  const result={...message,...(images && {meta:{...message.meta,images}}),...(tails && {outputs:{...tails,...message.outputs}})}
  if (desktopCommentary.has(message)) desktopCommentary.add(result)
  return result
}

export function desktopContent(message:Message):Message {
  const result=withContent(message)
  const ranges=desktopImages.get(message)
  if (ranges) result.meta={...result.meta,images:ranges.map(image=>({...image}))}
  if (desktopCommentary.has(message)) result.commentary=true
  if (!result.meta?.tools?.some(t=>desktopTools.has(t)||desktopImages.has(t))) return result
  const images:ExternalImage[]=[]
  const tools=result.meta.tools.map((tool,slot)=>{
    for (const image of desktopImages.get(tool) ?? []) {
      const tagged={name:slot+'.'+image.name,file:image.file}
      photoSource.set(tagged,photoSource.get(image)!)
      images.push(tagged)
    }
    const detail=desktopTools.get(tool)
    if (!detail) return tool
    if (detail.name==='read_file') {
      const output=[tool.summary,result.outputs?.[slot]].filter(Boolean).join('\n')
      result.outputs={...result.outputs,[slot]:output}
    }
    return {...tool,...detail}
  })
  return {...result,meta:{...result.meta,tools,...(images.length && {images})}}
}

export function historyPage(result: Detail, offset = 0, limit = 100, recent: boolean | 'content' = false) {
  if (!limit) return { ...result, messages: [], next: null }
  if (limit === Infinity) return result
  const messages: Message[] = []
  let index = 0, bytes = 0
  for (let i = recent ? 0 : offset; i < result.messages.length; i++) {
    const item = result.messages[i]
    if (!recent) {
      const size = Buffer.byteLength(item.text) + (item.meta ? Buffer.byteLength(JSON.stringify(item.meta)) : 0)
      if (messages.length === limit || (messages.length && bytes + size > 512 * 1024))
        return { ...result, messages, next: offset + messages.length }
      bytes += size
      messages.push(item)
      continue
    }
    const { role } = item
    const {meta,outputs} = recent==='content' ? withContent(item) : item
    if (role === 'tool' || (!item.text.trim() && !meta)) continue
    const text = item.text.length > 8000 ? truncateNotification(item.text) : item.text
    let at = 0
    do {
      let end = Math.min(at + (recent==='content' ? 65536 : 8000), text.length)
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
      index++
      messages.push({ role, text: text.slice(at, end), ...(item.steer && {steer:true}), ...(meta && end === text.length && { meta }),
        ...(recent==='content' && outputs && end===text.length && {outputs}) })
      if (messages.length > limit) messages.shift()
      at = end
    } while (at < text.length && (!offset || index < offset))
    if (offset && index >= offset) break
  }
  return { ...result, messages, next: recent && messages.length ? index - messages.length || null : null }
}
