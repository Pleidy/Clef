import { copyFileSync, existsSync, mkdtempDisposableSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AdminResult, ExternalAgent, ProviderAdminCommand } from '@clef/contracts'
import { readConfig } from './auth.ts'
import { userText } from './content.ts'
import { claudeMessage, claudeTimeline, dialogue, dialogueCache, toolImageSource } from './dialogue.ts'
import { rolloutPath, rolloutFile, lines as archiveLines } from './codex.ts'
import { desktopSessions, segments, entries, historyPage, withContent, readRecords, transcript } from './history.ts'
import { AdminError } from './network.ts'

type Detail = Extract<AdminResult, { kind: 'detail' }>
type Tree = Extract<AdminResult, { kind: 'subagents' }>
type Watch = Extract<ProviderAdminCommand, { kind: 'subagents' }>['watch']
type Driver = 'claude' | 'codex' | 'agy'
type Node = Partial<ExternalAgent> & { nativeId: string, file?: string, busy?: boolean, killed?: boolean }
type Line = Record<string, any>

function summaries(file: string) {
  function query(path: string) {
    using db = new DatabaseSync(path, { readOnly: true })
    return db.prepare('SELECT conversation_id, parent_conversation_id, agent_name, status, not_fully_idle, killed, step_count FROM conversation_summaries').all()
  }
  if (!existsSync(file)) return []
  // SQLite needs a writable shared-memory index when the WAL has no readable -shm.
  try {
    if (!existsSync(file + '-wal') || existsSync(file + '-shm')) return query(file)
  } catch (error) {
    if (!existsSync(file + '-wal')) throw error
  }
  using temp = mkdtempDisposableSync(join(tmpdir(), 'clef-wal-'))
  const path = join(temp.path, 'summaries.db')
  copyFileSync(file, path)
  copyFileSync(file + '-wal', path + '-wal')
  return query(path)
}

function agyNodes(roots: string[], id: string, known: Node[], index: Map<string, { stamp: string, rows: ReturnType<typeof summaries> }>) {
  const sources = roots.map(root => {
    const file = join(dirname(root), 'conversation_summaries.db')
    const stamp = [file, file + '-wal'].map(path => {
      const info = statSync(path, { throwIfNoEntry: false })
      return info && info.size + '/' + info.mtimeMs
    }).join(':')
    if (index.get(file)?.stamp !== stamp) index.set(file, { stamp, rows: summaries(file) })
    return { root, rows: index.get(file)!.rows }
  })
  const directories = sources.filter(({ root }) => existsSync(join(root, id)))
  const matches = directories.length ? directories : sources.filter(({ rows }) =>
    rows.some(r => r.conversation_id === id || r.parent_conversation_id === id))
  if (matches.length > 1) throw new AdminError('ambiguous-native-session')
  const nodes = new Map<string, Node>()
  for (const agent of known) nodes.set(agent.nativeId, { ...agent, parentId: id })
  for (const r of matches[0]?.rows ?? []) {
    if (!r.parent_conversation_id) continue
    const nativeId = String(r.conversation_id)
    nodes.set(nativeId, { ...nodes.get(nativeId), nativeId, parentId: String(r.parent_conversation_id),
      name: r.agent_name ? String(r.agent_name) : undefined, operations: Number(r.step_count),
      killed: !!r.killed, busy: !!r.not_fully_idle || r.status === 'CASCADE_RUN_STATUS_RUNNING' ? true :
        r.status === 'CASCADE_RUN_STATUS_IDLE' ? false : undefined })
  }
  for (const node of nodes.values()) {
    const paths = (matches.length ? matches : sources).map(({ root }) =>
      join(root, node.nativeId, '.system_generated/logs/transcript_full.jsonl'))
    node.file = paths.length === 1 ? paths[0] : paths.find(file => existsSync(file))
  }
  return nodes
}

function codexNodes(roots: string[], id: string) {
  const nodes = new Map<string, Node>()
  for (const root of roots) {
    const file = join(root, 'state_5.sqlite')
    if (!existsSync(file)) continue
    using db = new DatabaseSync(file, { readOnly: true })
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='thread_spawn_edges'").get()) continue
    const rows = db.prepare(`WITH RECURSIVE edges AS (
      SELECT * FROM thread_spawn_edges WHERE parent_thread_id = ?
      UNION ALL SELECT e.* FROM thread_spawn_edges e JOIN edges ON edges.child_thread_id = e.parent_thread_id
    ) SELECT t.*, e.parent_thread_id, e.child_thread_id, e.status AS edge_status
      FROM edges e LEFT JOIN threads t ON t.id=e.child_thread_id`).all(id)
    for (const r of rows) {
      const nativeId = String(r.child_thread_id)
      const status = String(r.edge_status).toLowerCase()
      nodes.set(nativeId, { nativeId, parentId: String(r.parent_thread_id), file: r.rollout_path ? rolloutPath(root, String(r.rollout_path), root!==roots[0]) : undefined,
        name: String(r.agent_nickname || userText(String(r.title ?? '')) || nativeId), role: r.agent_role as string || undefined,
        model: r.model as string || undefined, tokens: r.tokens_used == null ? undefined : Number(r.tokens_used),
        startedAt: Number(r.created_at_ms ?? Number(r.created_at) * 1000) || undefined,
        status: /failed|errored/.test(status) ? 'failed' : /stopped|shutdown|interrupted|closed/.test(status) ? 'stopped' :
          status === 'completed' ? 'completed' : undefined })
    }
    if (nodes.size) break
  }
  return nodes
}

async function claudeNodes(root: string, rootId: string, load: (file: string, nativeId: string) => Promise<Summary | undefined>) {
  const nodes = new Map<string, Node>()
  const {ids} = await segments(desktopSessions(root),rootId)
  const projects = (await entries(join(root, 'projects'))).filter(d => d.isDirectory())
  const owners = new Map<string, string>()
  const meta = new Map<string, Line>()
  for (const id of ids) {
    const dirs = projects.map(d=>join(d.parentPath,d.name,id,'subagents')).filter(path=>existsSync(path))
    if (dirs.length > 1) throw new AdminError('ambiguous-native-session')
    if (!dirs.length) continue
    const dir = dirs[0]
    const agents = new Set<string>()
    for (const entry of await entries(dir)) {
      const match = /^agent-(?!acompact)(.+)\.(?:jsonl|meta\.json)$/.exec(entry.name)
      if (match) agents.add(match[1])
    }
    for (const nativeId of agents) {
      const prefix = join(dir, 'agent-' + nativeId)
      const info = await readConfig(prefix + '.meta.json')
      const file = prefix + '.jsonl'
      const log = await load(file, nativeId)
      if (log?.warmup) continue
      meta.set(nativeId, info)
      for (const tool of log?.spawns ?? []) owners.set(tool, nativeId)
      nodes.set(nativeId, { nativeId, file, status: info.finished ? 'completed' : undefined, name: info.description || info.agentType || nativeId, role: info.agentType, model: info.model })
    }
  }
  for (const [key, node] of nodes) {
    const info = meta.get(key)!
    node.parentId = info.parentAgentId ?? owners.get(info.toolUseId) ?? rootId
  }
  return nodes
}

type Log = {
  revision: string, previous?:string, changed?:number, detail: Detail, warmup: boolean, spawns: string[], operations: number,
  model?: string, tokens?: number, first?: number, last: number, status?: ExternalAgent['status']
}

async function parseLog(driver: Driver, file: string, nativeId: string, revision: string, updatedAt: number, cached:ReturnType<typeof dialogueCache>):Promise<Log> {
  const session = { driver, nativeId, origin: 'headless' as const, cwd: driver === 'agy' ? dirname(dirname(dirname(file))) : dirname(file),
    writer: null, loadSession: false, title: basename(file), updatedAt }
  if (driver==='codex') {
    const {detail,previous,changed,model,first,last,terminal}=await cached(file,session,true)
    return {revision:detail.revision!,previous,changed,detail,model,tokens:detail.tokens,spawns:[],warmup:false,
      first,last:last ?? updatedAt,
      status:detail.live?.active ? 'running' : detail.messages.length ? detail.messages.at(-1)?.state : terminal ?? 'stopped',
      operations:detail.messages.reduce((sum,m)=>sum+(m.meta?.tools?.length ?? 0),0)}
  }
  const rows: Line[] = driver==='agy' ? await readRecords(file) : []
  if (driver==='claude') {
    const {ino}=await stat(file)
    for await (const {line,position} of archiveLines(file)) {
      let row
      try {row=JSON.parse(line!.toString())} catch {continue}
      if (row.type==='user') row.recordImage=toolImageSource(line!,file,ino,position)
      rows.push(row)
    }
  }
  const lines = driver === 'agy' ? rows : claudeTimeline(rows)
  const detail: Detail = { kind: 'detail', session, messages: [], next: null }
  if (driver === 'agy') {
    for await (const { message } of transcript({ ...session, file }, detail, false, lines)) {
      const { role, content, ...fields } = message
      detail.messages.push({ role: role as 'user' | 'assistant', text: content, ...fields })
    }
  } else dialogue(lines, detail)
  const log: Log = { revision, detail, spawns: [], operations: 0, last: updatedAt,
    warmup: detail.messages.find(m => m.role === 'user')?.text === 'Warmup' }
  const usage = new Map<string, number>()
  for (const r of lines) {
    if (driver === 'claude' && !claudeMessage(r)) continue
    const time = Date.parse(r.created_at ?? r.timestamp)
    if (time >= 0) { log.first ??= time; log.last = time }
    log.model = r.message?.model ?? r.model ?? log.model
    if (r.message?.usage) {
      const u = r.message.usage
      usage.set(r.message.id ?? r.uuid, (u.input_tokens ?? 0) + (u.output_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))
    }
    log.tokens = r.usage?.total_tokens ?? log.tokens
    if (Array.isArray(r.message?.content)) for (const block of r.message.content) {
      if (block.type === 'tool_use' && ['Agent', 'Task'].includes(block.name)) log.spawns.push(block.id)
    }
    if (driver === 'agy') {
      log.operations += r.tool_calls?.length ?? 0
      if (r.type === 'USER_INPUT' || r.type === 'PLANNER_RESPONSE' || r.type === 'GENERIC')
        log.status = r.type === 'PLANNER_RESPONSE' && r.content && !r.tool_calls?.length ? 'completed' : 'running'
    }
    if (r.status === 'CANCELLED') log.status = 'stopped'
    if (r.isApiErrorMessage || ['FAILED', 'ERROR'].includes(r.status)) log.status = 'failed'
  }
  const terminal=detail.messages.at(-1)?.state
  if (terminal==='failed' || terminal==='stopped') log.status=terminal
  if (usage.size) log.tokens = [...usage.values()].reduce((a, b) => a + b)
  if (driver !== 'agy') log.operations = detail.messages.reduce((sum, m) => sum + (m.meta?.tools?.length ?? 0), 0)
  return log
}

type Summary = Omit<Log,'detail'> & {detail?:Detail}

function state(node: Node, log: Summary | undefined, ended?: number): ExternalAgent['status'] {
  if (!log) return 'missing'
  if (node.killed) return 'stopped'
  if (node.status === 'failed' || log.status === 'failed') return 'failed'
  if (log.status === 'completed' || log.status === 'stopped') return log.status
  if (node.status) return node.status
  if (node.busy === false) return 'completed'
  if (!node.busy && log.status !== 'running' && !log.detail?.live?.active) return 'completed'
  return ended !== undefined && log.last <= ended ? 'stopped' : 'running'
}

export function subagentHistory(cached=dialogueCache()) {
  const index = new Map<string, { stamp: string, rows: ReturnType<typeof summaries> }>()
  const compressed = new Map<string,{stamp:string,summary:Summary}>()
  const cache = new Map<string, { logs: Map<string, Log>, expires: NodeJS.Timeout }>()
  return async (driver: Driver, roots: string[], rootId: string, ended?: number, watch: Watch = [], known: Node[] = []): Promise<Tree> => {
    const key = driver + '/' + rootId
    const previous = cache.get(key)?.logs ?? new Map<string, Log>()
    const next = new Map<string, Log>()
    async function load(file: string, nativeId: string):Promise<Summary|undefined> {
      if (next.has(file)) return next.get(file)
      const path=driver==='codex'?rolloutFile(file):file
      if (!path) return
      const info = await stat(path).catch(() => undefined)
      if (!info?.size) return
      const revision = (driver === 'agy' ? 'agy2/' : '') + info.size + '/' + info.mtimeMs
      const old = previous.get(file)
      const packed=path.endsWith('.zst')
      const saved=packed && compressed.get(path)
      if (saved && saved.stamp===revision && !watch.some(w=>w.nativeId===nativeId)) return saved.summary
      let log:Log
      try {
        log = old?.revision === revision ? old : await parseLog(driver, file, nativeId, revision, Math.floor(info.mtimeMs),cached)
      } catch (error) {
        if (packed && !watch.some(w=>w.nativeId===nativeId)) return
        throw error
      }
      if (packed) {
        if (log.status==='running') log.status='stopped'
        const {detail:_,...summary}=log
        compressed.set(path,{stamp:revision,summary})
      }
      if (driver!=='codex') next.set(file, log)
      return log
    }
    const nodes = driver === 'agy' ? agyNodes(roots, rootId, known, index) : driver === 'codex' ? codexNodes(roots, rootId) :
      await claudeNodes(roots[0], rootId, load)
    const children = new Map<string, Node[]>()
    for (const node of nodes.values()) {
      const list = children.get(node.parentId!) ?? []
      list.push(node)
      children.set(node.parentId!, list)
    }
    const result: Tree = { kind: 'subagents', rootId, agents: [], updates: [] }
    const parents = new Map<string, number | undefined>([[rootId, ended]])
    for (const [parentId, end] of parents) for (const node of children.get(parentId) ?? []) {
      const { nativeId, file } = node
      const log = file ? await load(file, nativeId) : undefined
      const status = state(node,log,end)
      const endedAt = status === 'running' ? undefined : log?.last
      parents.set(nativeId, endedAt ?? (status === 'missing' ? end : undefined))
      result.agents.push({ nativeId, parentId, name: node.name || node.role || nativeId, role: node.role, model: node.model ?? log?.model,
        operations: node.operations ?? log?.operations ?? 0, tokens: node.tokens ?? log?.tokens,
        startedAt: node.startedAt ?? log?.first, endedAt, status })
      const request = watch.find(w => w.nativeId === nativeId)
      if (!request || !log?.detail) continue
      const revision = log.revision + '/' + status
      if (request.revision === revision && request.offset === undefined) continue
      let replaceFrom = request.offset ?? 0
      const old = previous.get(file!)
      if (driver==='codex') {
        if (request.offset===undefined && log.previous && request.revision?.startsWith(log.previous+'/')) replaceFrom=log.changed!
      } else if (old && request.offset === undefined && request.revision?.startsWith(old.revision + '/')) {
        while (replaceFrom < old.detail.messages.length &&
          JSON.stringify(old.detail.messages[replaceFrom]) === JSON.stringify(log.detail.messages[replaceFrom])) replaceFrom++
      }
      const detail = historyPage(log.detail, replaceFrom, request.turns ? Infinity : request.limit)
      const update = {...detail,messages:detail.messages.map(withContent)}
      if (detail.next===null && (status==='stopped' || status==='failed')) {
        const last=update.messages.at(-1)
        if (last) last.state=status
      }
      if (status !== 'running') update.live = { active: false }
      else if (!detail.live?.active) update.live = { active: true, startedAt: log.first }
      result.updates.push({ revision, replaceFrom, detail:update })
    }
    clearTimeout(cache.get(key)?.expires)
    cache.set(key, {logs: next, expires: setTimeout(() => cache.delete(key), 15000).unref()})
    return result
  }
}
