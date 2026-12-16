import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { open, readdir, readFile, stat, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { isHiddenUserEnvelope, parseSystemNotification, ExternalStep, type ExternalImage, type ExternalFileChange, type ExternalLive, type ExternalMessageMeta, type ExternalTool, type AdminResult, type Driver as Cli, type NativeHistorySession, type SessionOwnership } from '@clef/contracts'
import { readConfig } from './auth.ts'
import { AdminError } from './network.ts'

type Driver = NativeHistorySession['driver']
type Row = NativeHistorySession & { file: string }
type Message = Extract<AdminResult, { kind: 'detail' }>['messages'][number]
type Owner = Pick<NativeHistorySession, 'writer' | 'sessionId' | 'ownership'>
const run = promisify(execFile)
const entries = async (dir: string) => readdir(dir, { withFileTypes: true }).catch(error => {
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
async function* transcript(row: Row, result: Detail, recent: boolean) {
  const total: Changes = new Map()
  const tasks = new Map<string, { tool?: ExternalTool; startedAt: number; turn: number }>()
  let turn = 0, completedTurn = -1
  const pending: { tool?: ExternalTool; path?: string; correct?: (plus: number, minus: number) => void }[] = []
  let turnFiles: Changes = new Map()
  let reply: { content: string; meta: ExternalMessageMeta } | undefined
  // Attach the latest steps and files only to the last reply of the turn.
  function* flushReply(endOfTurn: boolean) {
    if (!reply) return
    const { content, meta } = reply
    if (endOfTurn && steps?.length) meta.steps = steps
    if (endOfTurn && turnFiles.size) meta.files = [...turnFiles.values()]
    yield { message: { role: 'assistant', content, ...(Object.keys(meta).length && { meta }) } }
    reply = undefined
  }
  let meta: ExternalMessageMeta = {}
  let steps: ExternalStep[] | undefined, focus: string | undefined
  let startedAt: number | undefined, since: number | undefined
  let phase: ExternalLive['phase']
  for await (const r of transcriptRows(row.file)) {
    const text = typeof r.content === 'string' ? r.content.trim() : ''
    const time = Date.parse(r.created_at)
    const at = time >= 0 ? time : undefined
    if (r.type === 'USER_INPUT' && r.source === 'USER_EXPLICIT') {
      yield* flushReply(true)
      turn++
      phase = 'thinking'
      startedAt = since = at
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
      if (images.length) yield { message: { role: 'user', content, meta: { images } } }
      else if (content) yield { message: { role: 'user', content } }
    } else if (r.type === 'PLANNER_RESPONSE' && r.source === 'MODEL') {
      startedAt ??= at
      since ??= at
      const calls = Array.isArray(r.tool_calls) ? r.tool_calls : []
      phase = calls.length ? 'working' : text ? undefined : 'thinking'
      if (typeof r.thinking === 'string' && r.thinking.trim())
        meta.thinking = [meta.thinking, r.thinking.trim()].filter(Boolean).join('\n').slice(0, recent ? 800 : 2000)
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
          const summary = arg('toolSummary') || (name === 'run_command' ? arg('CommandLine') :
            path ? name + ' · ' + basename(path) : arg('query') || arg('ToolName') || arg('Role') || arg('Prompt'))
          const tool: ExternalTool = { name, summary: (summary || name).split('\n', 1)[0].slice(0, 180), status: 'running' }
          const tools = meta.tools ??= []
          tools.push(tool)
          if (tools.length > (recent ? 12 : 40)) tools.shift()
          const correct = path && editing ? edit(path, args, turnFiles, total, (recent ? 4 : 12) * 1024) : undefined
          pending.push({ tool, path, correct })
        }
      }
      if (text) {
        if (at !== undefined && since !== undefined) meta.durationMs = Math.max(0, at - since)
        yield* flushReply(false)
        reply = { content: text, meta }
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
      if (match) call?.correct?.(+match[2], +match[3])
      const tool = call?.tool
      const start = Date.parse(/Created At:\s*([^\n]+)/.exec(text)?.[1] ?? '')
      if (running) tasks.set(id ?? String(r.step_index), { tool, turn, startedAt: at ?? start })
      if (tool) {
        tool.status = running ? 'running' : ['ERROR', 'FAILED'].includes(r.status) ? 'failed' : 'done'
        const end = Date.parse(/Completed At:\s*([^\n]+)/.exec(text)?.[1] ?? '')
        if (end >= start) tool.durationMs = end - start
      }
      phase = pending.length ? 'working' : 'thinking'
    } else if (r.type === 'SYSTEM_MESSAGE' && r.source === 'SYSTEM') {
      if (at !== undefined && (!meta.tools?.length || (reply && meta.tools.every(tool => tool.status === 'running')))) since = at
      for (const [, id, status] of text.matchAll(/Task id "([^"]+)" (finished|completed|failed|cancelled|killed|stopped|exited)/gi)) {
        const tool = tasks.get(id)?.tool
        if (tool) tool.status = /finished|completed/i.test(status) ? 'done' : 'failed'
        tasks.delete(id)
      }
      phase = 'thinking'
    }
  }
  yield* flushReply(true)
  const now = Date.now()
  for (const [id, task] of tasks) {
    if (task.turn < completedTurn && now - task.startedAt > 2 * 60 * 60 * 1000) tasks.delete(id)
  }
  const active = now - row.updatedAt <= 600000 && (!!tasks.size || !!phase)
  result.live = active ? {
    active, phase: tasks.size ? 'waiting_tasks' : steps?.some(s => s.status === 'in_progress') ? 'working' : phase,
    startedAt, steps, focus, backgroundTasks: tasks.size, tools: meta.tools?.slice(-12), thinking: meta.thinking,
  } : { active }
  if (active) result.session.writer = 'desktop'
  else for (const { meta } of result.messages) {
    for (const step of meta?.steps ?? []) if (step.status === 'in_progress') step.status = 'pending'
    for (const tool of meta?.tools ?? []) if (tool.status === 'running') tool.status = 'done'
  }
  if (total.size) result.files = [...total.values()].slice(recent ? -8 : -20)
}

async function codexRows(root: string, extra: boolean, id?: string): Promise<Row[]> {
  const file = join(root, 'state_5.sqlite')
  if (existsSync(file)) {
    using db = new DatabaseSync(file, { readOnly: true })
    const rows = id ? db.prepare('SELECT * FROM threads WHERE archived = 0 AND id = ?').all(id)
      : db.prepare('SELECT * FROM threads WHERE archived = 0 ORDER BY updated_at DESC').all()
    return rows.filter(r => r.id && r.cwd && r.rollout_path && source(String(r.source)) !== 'unknown').map(r => ({
      driver: 'codex',
      // An archived index still names the original CODEX_HOME.
      file: extra ? String(r.rollout_path).replace(/^.*\/sessions\//, () => join(root, 'sessions/')) : String(r.rollout_path),
      nativeId: String(r.id), cwd: String(r.cwd),
      title: String(r.title ?? r.name ?? ''), updatedAt: Number(r.updated_at_ms ?? Number(r.updated_at) * 1000),
      origin: source(String(r.source)), writer: null,
    }))
  }
  const rows: Row[] = []
  const dir = join(root, 'sessions')
  if (!existsSync(dir)) return rows
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
    const file = join(entry.parentPath, entry.name)
    for await (const { type, payload } of records(file)) {
      if (type !== 'session_meta' || !payload.id || !payload.cwd || (id && id !== payload.id)) break
      rows.push({ driver: 'codex', file, nativeId: payload.id, title: payload.title ?? '', cwd: payload.cwd,
        updatedAt: Math.floor((await stat(file)).mtimeMs), origin: source(payload.source), writer: null })
      break
    }
  }
  return rows
}

async function claudeRows(root: string, id?: string) {
  const rows: Row[] = []
  for (const dir of await entries(join(root, 'projects'))) {
    if (!dir.isDirectory()) continue
    for (const entry of await entries(join(dir.parentPath, dir.name))) {
      if (id && entry.name !== id + '.jsonl') continue
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue
      const file = join(entry.parentPath, entry.name)
      for await (const record of records(file)) {
        if (!record.cwd || !record.sessionId) continue
        if (record.isSidechain || record.sessionId !== basename(file, '.jsonl')) break
        rows.push({ driver: 'claude', file, nativeId: record.sessionId, cwd: record.cwd,
          title: typeof record.message?.content === 'string' ? record.message.content : record.customTitle ?? '',
          updatedAt: Math.floor((await stat(file)).mtimeMs), origin: source(record.entrypoint), writer: null })
        break
      }
    }
  }
  return rows
}

type GeminiMessage = {
  type: string
  content?: string | { text?: string }[]
  thoughts?: { subject?: string; description?: string }[]
  toolCalls?: { name: string; displayName?: string; description?: string; status?: string }[]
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
    if (item.toolCalls?.length) meta.tools = item.toolCalls.map(call => ({
      name: call.name, summary: call.description || call.displayName || call.name,
      status: ['error', 'cancelled', 'failed'].includes(call.status ?? '') ? 'failed' :
        call.status === 'executing' ? 'running' : 'done',
    }))
    yield { message: { role: item.type === 'gemini' ? 'assistant' : 'user', content,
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
  extraRoots: string[] = []) {
  function scan(dir: string, id?: string) {
    switch (driver) {
      case 'codex': return codexRows(dir, dir !== root, id)
      case 'agy': return agyRows(dir, id)
      case 'gemini': return geminiRows(dir, extraRoots, id)
      case 'claude': return claudeRows(dir, id)
    }
  }
  async function rows() {
    const sessions = new Map<string, Row & { root: string }>()
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const items = await scan(dir)
      for (const row of items) {
        const prior = sessions.get(row.nativeId)
        if (!prior || (dir === prior.root && row.updatedAt > prior.updatedAt)) sessions.set(row.nativeId, { ...row, root: dir })
      }
    }
    return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }
  async function describe(row: Row & { root: string }) {
    const { file: _, root, ...session } = row
    if (driver === 'agy') return session
    const current = await owner(session.nativeId, root)
    return { ...session, ...current, writer: session.writer ?? current.writer }
  }
  async function find(nativeId: string) {
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const hits = await scan(dir, nativeId)
      if (hits.length > 1) throw new AdminError('ambiguous-native-session')
      if (hits.length) return { ...hits[0], root: dir }
    }
    throw new AdminError('unknown-native-session')
  }
  return {
    async list(offset = 0, limit = 30) {
      const all = await rows()
      const sessions = await Promise.all(all.slice(offset, offset + limit).map(describe))
      return { kind: 'history' as const, sessions, next: offset + limit < all.length ? offset + limit : null }
    },
    async available(nativeId: string, mode?: 'queue' | 'fork') {
      if (driver === 'agy') throw new AdminError('archive-read-only')
      const row = await find(nativeId)
      const session = await describe(row)
      if (session.writer && !(mode && session.ownership?.holder && session.cwd !== 'unresolved')) throw new AdminError('native-busy')
      const fresh = await find(nativeId)
      if (fresh.file !== row.file || fresh.updatedAt !== row.updatedAt || fresh.cwd !== row.cwd)
        throw new AdminError('stale-session')
      return { ...session, rollout: row.root === root ? undefined : row.file }
    },
    async detail(nativeId: string, offset = 0, limit = 100, recent = false) {
      const row = await find(nativeId)
      const session = await describe(row)
      const messages: Message[] = []
      const result: Detail = { kind: 'detail', session, messages, next: null }
      if (limit === 0) return result
      let index = 0
      let bytes = 0
      for await (const rec of driver === 'agy' ? transcript(row, result, recent) : driver === 'gemini' ? geminiMessages(row.file) : records(row.file)) {
        if (rec.isMeta || rec.isSidechain) continue
        const item = driver === 'codex' ? rec.type === 'response_item' && rec.payload : rec.message
        if (!item) continue
        const role = item.type === 'function_call_output' || (driver === 'claude' && Array.isArray(item.content) &&
          item.content.every((c: { type?: string }) => c.type === 'tool_result')) ? 'tool' : item.role
        if (!['user', 'assistant', 'tool'].includes(role)) continue
        const content = item.content ?? item.output
        let text = typeof content === 'string' ? content : Array.isArray(content)
          ? content.map(c => c.text ?? (role === 'tool' && typeof c.content === 'string' ? c.content : '')).filter(Boolean).join('\n') : ''
        const meta = driver === 'agy' || driver === 'gemini' ? item.meta : undefined
        const hasMeta = (role === 'user' && meta?.images?.length) || meta?.tools?.length || meta?.thinking
        if (role === 'user' && isHiddenUserEnvelope(text)) continue
        if (recent) {
          if (role === 'tool' || (!text.trim() && !hasMeta)) continue
          if (role === 'user' && text.length > 8000) text = truncateNotification(text)
          if (text === '' && hasMeta) {
            index++
            if (!offset || index <= offset) {
              messages.push({ role, text: '', meta })
              if (messages.length > limit) messages.shift()
            }
          }
          for (let at = 0; at < text.length;) {
            let end = Math.min(at + 8000, text.length)
            if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
            index++
            if (!offset || index <= offset) {
              messages.push({ role, text: text.slice(at, end), ...(meta && end === text.length && { meta }) })
              if (messages.length > limit) messages.shift()
            }
            at=end
          }
          if (offset && index >= offset && driver !== 'agy') break
          continue
        }
        if ((!text && !hasMeta) || index++ < offset) continue
        if (result.next !== null) continue
        const size = Buffer.byteLength(text) + (meta ? Buffer.byteLength(JSON.stringify(meta)) : 0)
        if (messages.length === limit || (driver === 'agy' && messages.length && bytes + size > 512 * 1024)) {
          result.next = offset + messages.length
          if (driver !== 'agy') break
          continue
        }
        bytes += size
        messages.push({ role, text, ...(meta && { meta }) })
      }
      if (recent && messages.length) result.next = (offset ? Math.min(index, offset) : index) - messages.length || null
      return result
    },
  }
}
