import { agentWait } from '@clef/product/process'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { copyFileSync, mkdtempDisposableSync, statSync, existsSync, realpathSync, readdirSync } from 'node:fs'
import { open, readdir, readFile, stat, realpath } from 'node:fs/promises'
import { activityTime, backwards, lastActivity, lastEntry } from './activity.ts'
import { rolloutChain, type RolloutChain, rolloutFile, rolloutFiles, rolloutHeader, rolloutId, rolloutPath } from './codex.ts'
import { claudeMessage, dialogueCache, dispatch, photos, photoSource, phoneOutputs, desktopTools, desktopCommentary, desktopImages } from './dialogue.ts'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { claudeUser, userText, summary as operationSummary, textOf } from './content.ts'
import { parseSystemNotification, ExternalStep, type ExternalImage, type ExternalFileChange, type ExternalLive, type ExternalMessageMeta, type ExternalTool, type AdminResult, type Driver as Cli, type NativeHistorySession, type SessionOwnership } from '@clef/contracts'
import { readConfig } from './auth.ts'
import { projectChange, visibleMessage, missingHistory } from './turns.ts'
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
type Summary = {title?:string,cwd?:string,agent:boolean,from?:string}
const summaries=new Map<string,{stamp:string,at:number,rows:Map<string,Summary>}>()

function forkSource(data:Uint8Array) {
  let i=0
  function integer() {
    let value=0
    for(let shift=0;shift<64 && i<data.length;shift+=7) {
      const byte=data[i++]
      value+=(byte&127)*2**shift
      if(byte<128)return value
    }
    throw Error()
  }
  while(i<data.length) {
    const tag=integer()
    switch(tag%8) {
      case 0: integer();break
      case 1: i+=8;break
      case 2: {
        const length=integer()
        if(tag===24*8+2 && length===36) {
          const id=Buffer.from(data.subarray(i,i+length)).toString()
          if(uuid.test(id))return id
        }
        i+=length
        break
      }
      case 5: i+=4;break
      default:return
    }
  }
}

export function readSummaries<T>(file:string, read:(db:DatabaseSync)=>T) {
  // WAL recovery needs shared memory. Let SQLite build it only in a private directory.
  if(statSync(file+'-wal',{throwIfNoEntry:false})?.size) {
    using temp=mkdtempDisposableSync(join(tmpdir(),'clef-wal-'))
    const path=join(temp.path,'summaries.db')
    copyFileSync(file,path)
    copyFileSync(file+'-wal',path+'-wal')
    using db=new DatabaseSync(path,{readOnly:true})
    return read(db)
  }
  using db=new DatabaseSync(pathToFileURL(file).href+'?immutable=1',{readOnly:true})
  return read(db)
}

export async function agySummary(root:string) {
  const path=join(dirname(root),'conversation_summaries.db')
  try {
    const info=await stat(path,{bigint:true})
    const wal=await stat(path+'-wal',{bigint:true}).catch(()=>undefined)
    const stamp=[info.ino,info.size,info.mtimeNs,info.ctimeNs,wal?.ino,wal?.size,wal?.mtimeNs].join('/')
    const cached=summaries.get(path)
    if(cached && (cached.stamp===stamp || wal?.size && Date.now()-cached.at<1500))return cached.rows
    const rows=new Map<string,Summary>()
    readSummaries(path,db=>{
      const preview=db.prepare("SELECT 1 FROM pragma_table_info('conversation_summaries') WHERE name='preview'").get()
      const columns='conversation_id,title,workspace_uris,parent_conversation_id,raw_summary'+(preview?',preview':'')
      for(const r of db.prepare('SELECT '+columns+' FROM conversation_summaries').iterate()) {
        const title=String(r.title ?? '').trim() || userText(String(r.preview ?? '')).trim().split('\n',1)[0].slice(0,120)
        const item:Summary={title,agent:!!r.parent_conversation_id}
        rows.set(String(r.conversation_id),item)
        try {
          const uri=JSON.parse(String(r.workspace_uris || '[]'))[0]
          if(uri)item.cwd=fileURLToPath(uri)
        } catch { /* No local workspace. */ }
        try {
          if(r.raw_summary instanceof Uint8Array)item.from=forkSource(r.raw_summary)
        } catch { /* Ignore incomplete metadata. */ }
      }
    })
    summaries.set(path,{stamp,rows,at:Date.now()})
    return rows
  } catch { return summaries.get(path)?.rows ?? new Map<string,Summary>() }
}

async function agyRows(root: string, id?: string) {
  const index=await agySummary(root)
  const ids = id === undefined ? (await entries(root)).filter(d => d.isDirectory()).map(d => d.name) : [id]
  const rows: Row[] = []
  for (const nativeId of ids) {
    const summary=index.get(nativeId)
    if (!uuid.test(nativeId) || summary?.agent) continue
    for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
      const relative = join(nativeId, '.system_generated', 'logs', name)
      const file = join(root, relative)
      const info = await stat(file).catch(() => undefined)
      if (!info?.isFile() || !info.size || await realpath(file) !== join(await realpath(root), relative)) continue
      rows.push({ driver:'agy', nativeId, file, cwd:summary?.cwd || join(root,nativeId), title:summary?.title || 'Antigravity',
        updatedAt:await lastActivity('agy', file) || Math.floor(info.mtimeMs), origin:'desktop', writer:null })
      break
    }
  }
  return rows
}

// Only the inactive side of a fork shares a master. History still lists every file.
async function agyForks(roots:string[]) {
  const parents=new Map<string,string>()
  for(const root of roots)for(const [id,row] of await agySummary(root))
    if(row.from && !row.agent && uuid.test(id))parents.set(id,row.from)
  const cyclic=new Set<string>()
  for(const id of parents.keys()) {
    const seen=new Set<string>()
    let key=id
    while(parents.has(key) && !seen.has(key)) {
      seen.add(key)
      key=parents.get(key)!
    }
    if(seen.has(key))cyclic.add(id)
  }
  for(const id of cyclic)parents.delete(id)
  const files=new Map<string,Row>()
  const aliases=new Map<string,string>()
  const latest=new Map<string,Row>()
  const ids=new Set([...parents.keys(),...parents.values()])
  await Promise.all([...ids].map(async id=>{
    const rows=(await Promise.all(roots.map(root=>agyRows(root,id)))).flat()
    if(rows.length===1)files.set(id,rows[0])
  }))
  for(const [id,parent] of parents) {
    const row=files.get(id),source=files.get(parent)
    if(!row || !source) { parents.delete(id);continue }
    const [old,fork]=await Promise.all([stat(source.file),stat(row.file)])
    if(old.mtimeMs>fork.birthtimeMs)parents.delete(id)
  }
  for(const [id,row] of files) {
    let root=id
    while(parents.has(root))root=parents.get(root)!
    if(root===id)continue
    aliases.set(id,root)
    if(!latest.has(root) || latest.get(root)!.updatedAt<row.updatedAt)latest.set(root,row)
  }
  return {aliases,latest}
}

export async function agyMasters(roots:string[]) {
  return (await agyForks(roots).catch(()=>undefined))?.aliases ?? new Map<string,string>()
}

// Skip oversized tool/thinking records before allocating a JSON string.
async function* transcriptRows(file: string, offset=0) {
  await using fd = await open(file, 'r')
  const line = Buffer.allocUnsafe(4 * 1024 * 1024)
  let size = 0
  function parse() {
    if (!size || size > line.length) return
    try {
      return JSON.parse(line.toString('utf8',0,size))
    } catch { /* The host may still be appending the last line. */ }
  }
  for await (const chunk of fd.createReadStream({autoClose:false,start:offset})) {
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
export async function* transcript(row: Row, result: Detail, recent: boolean | 'content', lines: AsyncIterable<any> | Iterable<any> = transcriptRows(row.file), writtenAt = row.updatedAt) {
  yield* transcriptParser(row,result,recent)(lines,writtenAt)
}

function transcriptParser(row:Row,result:Detail,recent:boolean|'content') {
  const storage=dirname(dirname(dirname(row.file)))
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
  let committed=0
  return async function* append(lines:AsyncIterable<any> | Iterable<any>, writtenAt:number) {
  result.messages.length=committed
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
      const prefix = join(storage, '.user_uploaded') + '/'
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
          if (editing && path.startsWith(storage + '/')) {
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
  // EOF rows are provisional until the next prompt commits the turn.
  committed=result.messages.length
  const held=reply
  yield* finishTurn(true)
  reply=held
  const now = Date.now()
  for (const [id, task] of tasks) {
    if (task.turn < completedTurn && now - task.startedAt > 2 * 60 * 60 * 1000) tasks.delete(id)
  }
  const active = now - writtenAt <= 600000 && (!!tasks.size || !!phase)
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
}

const indexes=new Map<string,{stamp:string,titles:Map<string,string>}>()
export async function codexTitles(root:string) {
  const file=join(root,'session_index.jsonl')
  const info=await stat(file).catch(()=>undefined)
  if(!info)return
  const stamp=[info.ino,info.size,info.mtimeMs].join('/')
  const cached=indexes.get(file)
  if(cached?.stamp===stamp)return cached.titles
  const titles=new Map<string,string>()
  for(const line of (await readFile(file,'utf8')).split('\n')){
    if(!line)continue
    try{
      const row=JSON.parse(line)
      const title=userText(row.thread_name ?? '').trim()
      if(title)titles.set(row.id,title)
    }catch{ /* An append can end midway through a line. */ }
  }
  indexes.set(file,{stamp,titles})
  return titles
}

async function codexRows(root: string, extra: boolean, id?: string, recent?:number, page?:number, excluded?:Set<string>): Promise<Row[]> {
  const titles=await codexTitles(root)
  const file = join(root, 'state_5.sqlite')
  if (existsSync(file)) {
    using db = new DatabaseSync(file, { readOnly: true })
    const columns=new Set(db.prepare('PRAGMA table_info(threads)').all().map(r=>r.name))
    const fields=['id','cwd','rollout_path','source','updated_at','updated_at_ms','title','name'].filter(key=>columns.has(key))
    const sql='SELECT '+fields.join(',')+' FROM threads WHERE archived = 0'
    const query=db.prepare(sql+(id ? ' AND id = ?' : ' ORDER BY updated_at DESC LIMIT ? OFFSET ?'))
    const sessions:Row[]=[]
    const seen=new Set<string>()
    const size=page ?? (recent ? recent*4 : -1)
    for(let offset=0;;offset+=size){
      const rows=id ? query.all(id) : query.all(size,offset)
      for (const r of rows) {
        if (!r.id || !r.cwd || !r.rollout_path || source(String(r.source)) === 'unknown' || excluded?.has(String(r.id))) continue
        const file = rolloutPath(root, String(r.rollout_path), extra)
        const path = rolloutFile(file)
        if (!path) continue
        seen.add(String(r.id))
        sessions.push({ driver:'codex', file, nativeId:String(r.id), cwd:String(r.cwd),
          title:titles?.get(String(r.id)) ?? String(r.title ?? r.name ?? ''),
          updatedAt:path.endsWith('.zst') ? Number(r.updated_at_ms ?? Number(r.updated_at)*1000)
            : await lastActivity('codex', path),
          origin:source(String(r.source)), writer:null,
          ...(extra && path.endsWith('.zst') && {loadSession:false}) })
      }
      if(!page || rows.length<size)break
      if(seen.size>=page){
        const cutoff=sessions.map(s=>s.updatedAt).sort((a,b)=>b-a)[page-1]
        if(cutoff && Number(rows.at(-1)!.updated_at)*1000<cutoff)break
        if(!cutoff)break
      }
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
    const updatedAt=path.endsWith('.zst') ? 0 : await lastActivity('codex', path)
    if ((rows.get(nativeId)?.updatedAt ?? -1)>=updatedAt) return
    rows.set(nativeId,{driver:'codex', file, nativeId, title:titles?.get(nativeId) ?? meta?.title ?? '', cwd:meta?.cwd ?? 'unresolved',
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
  const { size } = await fd.stat()
  let latest: Row | undefined, custom: string | undefined
  let lower = 0, updatedAt = 0
  for await (const { line, offset } of backwards(fd, size)) {
    if (offset < lower && updatedAt) break
    if (latest && updatedAt && !line.includes('"custom-title"')) continue
    let row
    try { row = JSON.parse(line.toString()) } catch { continue }
    if (!row) continue
    if (row.type === 'custom-title') {
      custom ??= row.customTitle?.trim()
    } else {
      updatedAt ||= activityTime('claude', row)
      if (!latest && claudeMessage(row) && !row.isSidechain && row.cwd &&
          !/^<bash-(stdout|stderr)>/.test(textOf(row.message?.content))) {
        latest = { driver: 'claude', file, nativeId, cwd: row.cwd, title: '', updatedAt,
          origin: source(row.entrypoint), writer: null }
        lower = Math.max(0, offset - 256 * 1024)
      }
    }
    if (latest && custom && updatedAt) break
  }
  if (!latest) return
  latest.updatedAt = updatedAt
  if (custom) return { ...latest, title: custom }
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

async function claudeRows(root: string, id?: string, desktop = desktopSessions(root), recent?:number) {
  const rows: Row[] = []
  const sessions = id ? [] : await desktop()
  const prior = new Set(sessions.flatMap(s=>s.priorCliSessionIds ?? []))
  for (const session of sessions) if (session.cliSessionId) prior.delete(session.cliSessionId)
  const files = await claudeFiles(root,key=>id ? key===id : !prior.has(key))
  if (recent) {
    const times = new Map<string,number>()
    for (let i=0;i<files.length;i+=32) await Promise.all(files.slice(i,i+32).map(async file=>{
      times.set(file,await lastActivity('claude', file).catch(()=>0))
    }))
    files.sort((a,b)=>times.get(b)!-times.get(a)!).splice(recent)
  }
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
        updatedAt: file.endsWith('.jsonl') ? await lastActivity('gemini', file)
          : activityTime('gemini', header.messages?.findLast((m: GeminiMessage) => activityTime('gemini', m))),
        origin: 'unknown', writer: cwd === 'unresolved' ? 'unknown' : null })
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

type Writer={pid:number,group:number,name:string,file:string}
type LockRead={stamp:string,until:number,holder:Extract<SessionOwnership['holder'],{kind:'external'}>|undefined|'checking'}
const locks=new Map<string,LockRead>()
const scans=new Map<string,Promise<Writer[]>>()

async function writers(files:string[]) {
  const {stdout}=await run('/usr/sbin/lsof',['-Fpgcfan','--',...files]).catch(error=>{
    if(error.code===1 && !error.stderr)return {stdout:error.stdout as string}
    throw error
  })
  const result:Writer[]=[]
  for(const process of stdout.split(/^p/m)){
    const [header,...handles]=process.split(/^f/m)
    for(const handle of handles)if(/^a[wu]/m.test(handle)){
      result.push({pid:parseInt(header),group:Number(header.match(/^g(\d+)/m)?.[1]),
        name:header.match(/^c(.+)/m)![1],file:handle.match(/^n(.+)/m)![1]})
    }
  }
  return result
}

// Only display requests supply a wakeup. Mutations always take their own snapshot.
export async function codexOwner(roots:string[],id:string,managed:ReadonlySet<number>,ready?:()=>void) {
  const dirs=roots.map(root=>join(root,'thread-writer-locks'))
  const key=JSON.stringify([dirs,id])
  const files=dirs.map(dir=>join(dir,id+'.lock')).flatMap(file=>{
    const info=statSync(file,{throwIfNoEntry:false})
    return info ? [{path:realpathSync(file),ino:info.ino}] : []
  })
  if(!files.length){locks.delete(key);return}
  const stamp=JSON.stringify(files)
  function owner(rows:Writer[]){
    const holder=rows.find(row=>files.some(f=>f.path===row.file) && !managed.has(row.group))
    if(holder)return {kind:'external' as const,pid:holder.pid,name:holder.name}
  }
  if(!ready){
    const holder=owner(await writers(files.map(f=>f.path)))
    locks.set(key,{stamp,holder,until:Date.now()+6000})
    return holder
  }
  const old=locks.get(key)
  if(old?.stamp===stamp && old.until>Date.now())return old.holder

  // File identity invalidates only this session. Directory changes only separate in-flight scans.
  const current:LockRead={stamp,until:Infinity,holder:old?.stamp===stamp ? old.holder : 'checking'}
  locks.set(key,current)
  const batch=JSON.stringify(dirs.map(dir=>[dir,statSync(dir,{throwIfNoEntry:false})?.mtimeMs]))
  let pending=scans.get(batch)
  if(!pending){
    pending=writers(dirs.flatMap(dir=>existsSync(dir) ? readdirSync(dir).filter(n=>n.endsWith('.lock')).map(n=>join(dir,n)) : []))
      .finally(()=>scans.delete(batch))
    scans.set(batch,pending)
  }
  void pending.then(rows=>{
    if(locks.get(key)!==current)return
    const previous=current.holder
    const holder=current.holder=owner(rows)
    current.until=Date.now()+6000
    if(previous==='checking' || previous?.pid!==holder?.pid || previous?.name!==holder?.name)ready()
  },()=>{
    current.until=0
    if(locks.get(key)===current && !current.holder){current.holder='checking';ready()}
  })
  return current.holder
}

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
    const holder=await codexOwner([root],nativeId,managed)
    if(holder!=='checking')return holder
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

export function nativeHistory(root: string, driver: Driver, owner: (id: string, root: string, reading?:boolean) => Owner | Promise<Owner>,
  extraRoots: string[] = [], cached = dialogueCache(),
  observe?: (id:string, driver:Driver, file:string, stamp:string, at:number, title?:string, model?:string)=>void) {
  function scan(dir: string, id?: string, desktop?: ReturnType<typeof desktopSessions>) {
    switch (driver) {
      case 'codex': return codexRows(dir, dir !== root, id)
      case 'agy': return Promise.all([dir, ...extraRoots].map(d => agyRows(d, id))).then(groups => groups.flat())
      case 'gemini': return geminiRows(dir, extraRoots, id)
      case 'claude': return claudeRows(dir, id, desktop)
    }
  }
  async function rows(page?:number) {
    const sessions = new Map<string, Row & { root: string }>()
    for (const dir of driver === 'codex' ? [root, ...extraRoots] : [root]) {
      const items = driver==='codex' && page ? await codexRows(dir,dir!==root,undefined,undefined,page,new Set(sessions.keys())) : await scan(dir)
      for (const row of items) {
        const prior = sessions.get(row.nativeId)
        if (prior && driver === 'agy') throw new AdminError('ambiguous-native-session')
        if (!prior || (dir === prior.root && row.updatedAt > prior.updatedAt)) sessions.set(row.nativeId, { ...row, root: dir })
      }
    }
    return [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }
  async function describe(row: Row & { root: string }, check=false, reading=true, chain?:RolloutChain) {
    const { file: _, root:dir, ...session } = row
    if (driver!=='claude') session.title=userText(session.title)
    if (driver === 'agy') return session
    if (driver==='codex' && (check || dir!==root && session.loadSession!==false)) {
      const path=rolloutFile(row.file)!
      const meta=await rolloutHeader(path)
      if (session.cwd==='unresolved' && meta?.cwd) session.cwd=meta.cwd
      if (meta?.history_base) {
        const prefix=await rolloutChain(row.file,meta.history_base)
        if(chain)Object.assign(chain,prefix)
        if(dir!==root || prefix.missing)session.loadSession=false
      }
    }
    const current = await owner(session.nativeId, dir,reading)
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
  async function resolve(nativeId:string, original=false) {
    const desktop = desktopSessions(root)
    const chain = driver === 'claude' ? await segments(desktop,nativeId) : undefined
    const forks=driver==='agy' && !original ? await agyForks([root,...extraRoots]).catch(()=>undefined) : undefined
    const fork=forks?.latest.get(nativeId)
    const parent=forks?.aliases.get(nativeId)
    const row = await find(fork?.nativeId ?? chain?.ids.at(-1) ?? nativeId, desktop)
    const path=driver==='codex' ? rolloutFile(row.file)! : row.file
    const info=await stat(path)
    const stamp=[info.ino,info.size,info.mtimeMs].join('/')
    const prior=chain?.ids.slice(0,-1) ?? []
    const files=prior.length ? await claudeFiles(root,id=>prior.includes(id)) : []
    const prefix=await Promise.all(prior.map(async (id,i)=>{
      const hits=files.filter(file=>basename(file,'.jsonl')===id)
      if (hits.length!==1) throw new AdminError(hits.length ? 'ambiguous-native-session' : 'unknown-native-session')
      const part=await stat(hits[0])
      return {path:hits[0],forkPoint:chain!.forks[i],stamp:[part.ino,part.size,part.mtimeMs].join('/')}
    }))
    // Antigravity may omit timestamps. Its running state expires even without
    // another write, so the phone's cached detail must expire with it.
    const expired = driver === 'agy' && Date.now() - info.mtimeMs > 600000
    const revision=createHash('sha256').update(JSON.stringify([chain?.revision,path,stamp,prefix,expired])).digest('hex')
    // File writes invalidate a read or takeover even if the conversation hasn't advanced.
    if(!original){
      const title=driver==='claude'?row.title:driver==='codex'||driver==='agy' && row.title!=='Antigravity'?userText(row.title):''
      observe?.(nativeId,driver,path,stamp,row.updatedAt,title.trim().slice(0,120)||undefined,
        driver==='agy'?(await lastEntry(driver,path)).model:undefined)
    }
    return {row, chain, prefix, revision,info, fork:fork?.nativeId,parent, writtenAt: info.mtimeMs}
  }
  return {
    async recent(limit:number) {
      if(driver==='agy') {
        const aliases=await agyMasters([root,...extraRoots])
        const seen=new Set<string>()
        return (await rows()).flatMap(row=>{
          const nativeId=aliases.get(row.nativeId) ?? row.nativeId
          if(seen.has(nativeId))return []
          seen.add(nativeId)
          return [{...row,nativeId}]
        }).slice(0,limit)
      }
      const candidates=driver==='claude' ? await claudeRows(root,undefined,desktopSessions(root),limit)
        : driver==='codex' ? await codexRows(root,false,undefined,limit) : []
      return candidates.filter(r=>r.origin!=='headless').sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,limit)
        .map(({nativeId,title,updatedAt})=>({nativeId,title:userText(title).trim().slice(0,120),updatedAt}))
    },
    async locate(nativeId:string) {
      const {row}=await resolve(nativeId)
      return row.updatedAt
    },
    async list(offset = 0, limit = 30) {
      const all = await rows(offset+limit+1)
      const sessions = await Promise.all(all.slice(offset, offset + limit).map(row=>describe(row)))
      return { kind: 'history' as const, sessions, next: offset + limit < all.length ? offset + limit : null }
    },
    async available(nativeId: string, mode?: 'queue' | 'fork') {
      if (driver === 'agy') throw new AdminError('archive-read-only')
      const { row, revision } = await resolve(nativeId)
      const session = await describe(row,true,false)
      if (driver==='codex' && session.loadSession===false) throw new AdminError(row.root===root ? 'codex-history-missing' : 'archive-read-only')
      if (session.writer && !(mode && session.ownership?.holder && session.cwd !== 'unresolved')) throw new AdminError('native-busy')
      const { row:fresh, revision:current } = await resolve(nativeId)
      if (revision!==current || fresh.file !== row.file || fresh.updatedAt !== row.updatedAt || fresh.cwd !== row.cwd)
        throw new AdminError('stale-session')
      return { ...session, revision, rollout: row.root === root ? undefined : row.file }
    },
    async detail(nativeId: string, offset = 0, limit = 100, recent: boolean | 'content' | 'tail' | 'turns' = false, revision?: string, full?:{start:number,end:number}, original=false, fresh=false, target?:number) {
      const { row, chain, prefix, revision:stamp, info, writtenAt, fork, parent } = await resolve(nativeId,original)
      const ancestry:RolloutChain={parts:[],missing:false}
      const session = await describe(row,true,!fresh,ancestry)
      // The request ID is the stable UI key. Ownership and launch use the current file.
      session.nativeId = nativeId
      const result: Detail = { kind: 'detail', session, messages: [], next: null }
      const prior = chain?.ids.slice(0,-1) ?? []
      if (prior.length) result.priorIds = prior
      if (fork || parent) result.priorIds=[parent ?? nativeId,fork ?? nativeId]
      if (!limit) {
        result.revision = stamp
        return result
      }
      if(recent==='turns'){
        if(rolloutFile(row.file)===row.file)recent='tail'
        else {recent=false;limit=Infinity;offset=0}
      }
      const previousRevision=recent==='tail' ? offset ? undefined : revision?.split(':')[0] : revision
      if (driver === 'claude' || driver === 'codex') {
        // A one-shot parser expands only the requested range. The shared cache retains tails.
        const parse=full ? dialogueCache(full) : cached
        if(driver==='codex' && recent==='tail' && limit!==Infinity && rolloutFile(row.file)===row.file){
          const last=ancestry.parts.at(-1)
          ancestry.parts.push({path:row.file,file:row.file,ino:info.ino,base:last ? last.base+last.end : 0,end:info.size,modified:info.mtimeMs})
          const page=await parse.windowPage(ancestry,session,stamp,offset,limit,revision,target)
          if(!session.writer && Date.now()-writtenAt>600000)page.live={active:false}
          const tools=page.live?.tools
          if(page.live?.active && tools?.length && tools.every(tool=>agentWait(tool.name,tool.summary)))page.live={...page.live,active:false}
          if(page.files)page.files=page.files.filter(f=>projectChange(f.path,session.cwd)).map(({path,additions,deletions})=>({path,additions,deletions}))
          return page
        }
        const { detail, previous, changed } = await parse(row.file, session, false, prefix)
        result.revision = detail.revision
        if (previousRevision && previousRevision === previous) result.replaceFrom = changed
        result.messages = detail.messages
        result.clearedAt = detail.clearedAt
        result.files = detail.files
        result.tokens = detail.tokens
        result.live = !session.writer && Date.now() - writtenAt > 600000 ? { active: false } : detail.live
      } else if(driver==='agy') {
        const state=await agyDialogue(cached,row,stamp,writtenAt,recent==='tail'?false:recent)
        result.revision=stamp
        result.messages=state.detail.messages
        result.live=state.detail.live
        result.files=state.detail.files
        if(result.live?.active)session.writer='desktop'
        if(previousRevision && previousRevision===state.previous)result.replaceFrom=state.changed
      } else await readDialogue(result,geminiMessages(row.file))
      if (driver==='gemini') {
        const tools=result.messages.at(-1)?.meta?.tools
        if (tools?.some(t=>t.status==='running')) result.live={active:true,tools:tools.filter(t=>t.status==='running') as ExternalTool[]}
      }
      const running=result.live?.tools?.filter(tool=>tool.status==='running')
      if(result.live?.active && running?.length && running.every(tool=>agentWait(tool.name,tool.summary)))
        result.live={...result.live,active:false}
      return historyPage(result, recent==='tail' ? offset : result.replaceFrom ?? offset, limit, recent, revision)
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

type AgyState={detail:Detail,append:ReturnType<typeof transcriptParser>,ino:number,size:number,hash:string,complete:boolean,previous?:string,changed:number}
const transcripts=new WeakMap<ReturnType<typeof dialogueCache>,Map<string,AgyState>>()
async function agyDialogue(cache:ReturnType<typeof dialogueCache>,row:Row,revision:string,writtenAt:number,recent:boolean|'content') {
  let files=transcripts.get(cache)
  if(!files)transcripts.set(cache,files=new Map())
  const file=row.file
  const key=recent+'/'+file
  let state=files.get(key)
  if(state?.detail.revision===revision)return state
  files.delete(key)
  const {ino,size}=await stat(file)
  if(state && (state.ino!==ino || size<=state.size || !state.complete))state=undefined
  // A longer replacement can reuse the inode. Verify the old prefix before resuming.
  const hash=createHash('sha256')
  let length=0,complete=false
  await using fd=await open(file)
  for await(const chunk of fd.createReadStream({autoClose:false})) {
    if(state && length<state.size && length+chunk.length>=state.size &&
        hash.copy().update(chunk.subarray(0,state.size-length)).digest('hex')!==state.hash)state=undefined
    length+=chunk.length
    hash.update(chunk)
    complete=chunk.at(-1)===10
  }
  if(!state) {
    const detail:Detail={kind:'detail',session:row,messages:[],next:null}
    state={detail,append:transcriptParser(row,detail,recent),ino,size:0,hash:'',complete:false,changed:0}
  }
  const {detail}=state
  state.previous=detail.revision
  const before=detail.messages.map(m=>JSON.stringify(desktopContent(m)))
  await readDialogue(detail,state.append(transcriptRows(file,state.size),writtenAt))
  const changed=before.findIndex((s,i)=>!detail.messages[i] || s!==JSON.stringify(desktopContent(detail.messages[i])))
  state.changed=changed<0 ? before.length : changed
  detail.revision=revision
  Object.assign(state,{size,hash:hash.digest('hex'),complete})
  files.set(key,state)
  let bytes=0
  for(const [key,value] of [...files].reverse())if((bytes+=value.size)>32*1024*1024)files.delete(key)
  return state
}

async function readDialogue(result:Detail, rows:ReturnType<typeof transcript>|ReturnType<typeof geminiMessages>) {
  for await (const { message } of rows) {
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

export function historyPage(result: Detail, offset = 0, limit = 100, recent: boolean | 'content' | 'tail' = false, revision?:string) {
  // Antigravity's history directory is a storage root, not the checkout.
  if (result.session.driver!=='agy' && result.files?.some(file=>!projectChange(file.path,result.session.cwd)))
    result={...result,files:result.files.filter(file=>projectChange(file.path,result.session.cwd))}
  if (!limit) return { ...result, messages: [], next: null }
  if (limit === Infinity) return result
  if (recent==='tail') {
    // Match desktop dialogue filtering before numbering turns. Never split a
    // prompt from its steps, steers, questions or system notifications.
    const cuts=new Set(result.clearedAt)
    const clearedAt:number[]=[]
    const rows:Message[]=[]
    const starts:number[]=[]
    let cut=false, changed=Infinity
    for(const [i,m] of result.messages.entries()) {
      if(i===result.replaceFrom)changed=rows.length
      if(cuts.has(i))cut=true
      if(!visibleMessage(m) && !photos.has(m))continue
      if(cut)clearedAt.push(rows.length)
      if(!rows.length || cut || !(rows.length===1 && rows[0].commentary && rows[0].text===missingHistory) && m.role==='user' && !m.steer && (m.human || !parseSystemNotification(m.text)))starts.push(rows.length)
      cut=false
      rows.push(m)
    }
    const end=offset || rows.length
    const last=starts.findLastIndex(i=>i<end)
    const start=Math.min(changed,starts[Math.max(0,last-limit+1)] ?? 0)
    const {files,tokens,priorIds,...page}=result
    // Tail cursors include the file list the caller actually received, even across cache eviction.
    const [previous,known]=revision?.split(':') ?? []
    const digest=files?.length && page.revision ? (previous===page.revision && known ||
      createHash('sha256').update(JSON.stringify(files)).digest('base64url')) : undefined
    if(digest)page.revision+=':'+digest
    const changes=digest && digest===known ? undefined : files ?? (known ? [] : undefined)
    return {...page,...(!offset && {files:changes,tokens,priorIds}),clearedAt:offset ? undefined : clearedAt,
      messages:rows.slice(start,end),replaceFrom:result.replaceFrom==null ? undefined : start,next:start || null}
  }
  if(offset && result.replaceFrom==null) {
    result={kind:'detail',session:result.session,revision:result.revision,copyAt:result.copyAt,live:result.live,messages:result.messages,next:null}
  }
  const messages: Message[] = []
  let index = 0, bytes = 0
  for (let i = recent ? 0 : offset; i < result.messages.length; i++) {
    const item = result.messages[i]
    if (!recent) {
      const size = Buffer.byteLength(JSON.stringify(item))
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
