import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir, stat, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import type { AdminResult, NativeHistorySession } from '@clef/contracts'
import { readConfig } from './auth.ts'
import { AdminError } from './network.ts'

type Driver = NativeHistorySession['driver']
type Row = NativeHistorySession & { file: string }
type Message = Extract<AdminResult, { kind: 'detail' }>['messages'][number]
type Owner = Pick<NativeHistorySession, 'writer' | 'sessionId'>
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
async function* transcript(file: string) {
  await using fd = await open(file, 'r')
  const line = Buffer.allocUnsafe(4 * 1024 * 1024)
  let size = 0
  function parse() {
    if (!size || size > line.length) return
    try {
      const r = JSON.parse(line.toString('utf8',0,size))
      if (typeof r?.content !== 'string') return
      if (r.type === 'PLANNER_RESPONSE' && r.source === 'MODEL') return {message:{role:'assistant',content:r.content.trim()}}
      if (r.type !== 'USER_INPUT' || r.source !== 'USER_EXPLICIT') return
      const body = r.content.split('<ADDITIONAL_METADATA>',1)[0].trim()
      return {message:{role:'user',content:body.replace(/^<USER_REQUEST>|<\/USER_REQUEST>$/g,'').trim()}}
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
      if (row?.message.content) yield row
      size = 0
      start = end+1
    }
  }
  const last = parse()
  if (last?.message.content) yield last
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

async function externalWriter(root: string, row: Row): Promise<Row['writer']> {
  if (row.driver === 'claude') {
    for (const file of await entries(join(root, 'sessions'))) {
      if (!file.isFile() || !/^\d+\.json$/.test(file.name)) continue
      const record = await readConfig(join(file.parentPath, file.name))
      if (record.sessionId !== row.nativeId) continue
      try { process.kill(Number(basename(file.name, '.json')), 0) } catch { continue }
      return source(record.entrypoint ?? record.type)
    }
  }
  const file = row.driver === 'codex' ? join(root, 'thread-writer-locks', row.nativeId + '.lock') : row.file
  if (!existsSync(file)) return null
  try {
    const { stdout } = await run('/usr/sbin/lsof', ['-Fpa', '--', file])
    for (const group of stdout.split(/^p/m)) {
      const pid = group.match(/^\d+/)?.[0]
      if (!pid || !/^a[wu]/m.test(group)) continue
      const info = await run('/bin/ps', ['-p', pid, '-o', 'tty=,comm='])
      if (/\.app\//.test(info.stdout)) return 'desktop'
      return info.stdout.trim().startsWith('?') ? 'headless' : 'tui'
    }
    return null
  } catch (error) {
    return (error as { code: number }).code === 1 ? null : 'unknown'
  }
}

export function nativeHistory(root: string, driver: Driver, owner: (id: string) => Owner, writer = externalWriter,
  extraRoots: string[] = []) {
  async function rows() {
    const sessions = new Map<string, Row & { root: string }>()
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const items = driver === 'codex' ? await codexRows(dir, dir !== root) : driver === 'agy' ? await agyRows(dir) : await claudeRows(dir)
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
    const internal = owner(session.nativeId)
    return { ...session, ...internal, writer: internal.writer ?? await writer(root, row) }
  }
  async function find(nativeId: string) {
    // Resolve by exact identity without opening every unrelated JSONL file.
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const hits = driver === 'codex' ? await codexRows(dir, dir !== root, nativeId) : driver === 'agy' ? await agyRows(dir,nativeId) : await claudeRows(dir, nativeId)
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
    async available(nativeId: string) {
      if (driver === 'agy') throw new AdminError('archive-read-only')
      const row = await find(nativeId)
      const session = await describe(row)
      if (session.writer) throw new AdminError('native-busy')
      const fresh = await find(nativeId)
      if (fresh.file !== row.file || fresh.updatedAt !== row.updatedAt || fresh.cwd !== row.cwd)
        throw new AdminError('stale-session')
      return { ...session, rollout: row.root === root ? undefined : row.file }
    },
    async detail(nativeId: string, offset = 0, limit = 100, recent = false) {
      const row = await find(nativeId)
      const session = await describe(row)
      const messages: Message[] = []
      if (limit === 0) return { kind: 'detail' as const, session, messages, next: null }
      let index = 0
      let bytes = 0
      for await (const rec of driver === 'agy' ? transcript(row.file) : records(row.file)) {
        if (rec.isMeta || rec.isSidechain) continue
        const item = driver === 'codex' ? rec.type === 'response_item' && rec.payload : rec.message
        if (!item) continue
        const role = item.type === 'function_call_output' || (driver === 'claude' && Array.isArray(item.content) &&
          item.content.every((c: { type?: string }) => c.type === 'tool_result')) ? 'tool' : item.role
        if (!['user', 'assistant', 'tool'].includes(role)) continue
        const content = item.content ?? item.output
        const text = typeof content === 'string' ? content : Array.isArray(content)
          ? content.map(c => c.text ?? (role === 'tool' && typeof c.content === 'string' ? c.content : '')).filter(Boolean).join('\n') : ''
        if (recent) {
          if (role === 'tool' || typeof text !== 'string' || !text.trim() ||
            (role === 'user' && /^(?:<environment_context>|# AGENTS\.md instructions|<permissions instructions>|<system-reminder>)/.test(text.trimStart()))) continue
          for (let at = 0; at < text.length;) {
            let end = Math.min(at + 8000, text.length)
            if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
            index++
            if (!offset || index <= offset) {
              messages.push({role,text:text.slice(at,end)})
              if (messages.length > limit) messages.shift()
            }
            at=end
          }
          if (offset && index >= offset) break
          continue
        }
        if (!text || index++ < offset) continue
        if (messages.length === limit || (driver === 'agy' && messages.length && bytes + Buffer.byteLength(text) > 512 * 1024))
          return { kind: 'detail' as const, session, messages, next: offset + messages.length }
        bytes += Buffer.byteLength(text)
        messages.push({ role, text })
      }
      return { kind: 'detail' as const, session, messages, next: recent && index > limit ? index - limit : null }
    },
  }
}
