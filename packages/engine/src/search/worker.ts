import { on, once } from 'node:events'
import { constants, lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MessageChannel, parentPort, workerData, type MessagePort } from 'node:worker_threads'
import { initialState, type Event } from '@clef/orchestrator'
import { readLabel } from '@clef/wire'
import { history, type TurnData } from '../session-features/state.ts'
import { indexReader, tokens, type Document, type Group, type Update } from '@clef/search'
import { projectFiles } from '../files/project.ts'
import { toolSteps } from '../files/tools.ts'
import type { Request, Result } from './index.ts'

const port = parentPort!
const journal = new DatabaseSync(workerData.journal, { readOnly: true })
journal.exec('PRAGMA busy_timeout = 5000')
const index = indexReader(workerData.index)
const directory = dirname(workerData.journal)

async function write(update: Update) {
  const { port1, port2 } = new MessageChannel()
  const done = once(port1, 'message')
  port.postMessage({ update, port: port2 }, [port2])
  const [ok] = await done
  port1.close()
  if (!ok) throw new Error('index-write')
}

function batch(scope: string) {
  let groups: Group[] = []
  let size = 0
  async function flush(seq?: number) {
    if (groups.length || seq !== undefined) await write({ groups, seq })
    size = 0
    groups = []
  }
  return {
    flush,
    async replace(key: string, stamp: string, documents: Document[]) {
      const rows = documents.map(doc => ({ ...doc, tokens: tokens(doc.body) }))
      groups.push({ scope, key, stamp, rows })
      for (const row of rows) size += row.tokens.length
      if (size >= 65536 || groups.length === 32) await flush()
    },
  }
}

const projection = journal.prepare('SELECT state FROM projections WHERE key=?')
function current<K extends Event['type']>(key: string) {
  return JSON.parse(String(projection.get(key)!.state)) as Extract<Event, { type: K }>
}

// Read committed changes to a fixed watermark. Replaying an interrupted batch replaces
// the same owners before advancing the cursor, so recovery never duplicates hits.
async function sessions() {
  let seq = index.seq()
  const end = Number(journal.prepare('SELECT max(seq) AS seq FROM events').get()!.seq)
  if (seq >= end) return
  // Projection row order matches recovery, including clones with identical timestamps.
  const state = initialState()
  const decisions = new Map<string, typeof state.decisions[string][]>()
  for (const row of journal.prepare("SELECT state FROM projections WHERE key GLOB 'turn/*' OR key GLOB 'decision/*' ORDER BY rowid").iterate()) {
    const event = JSON.parse(String(row.state)) as Event
    if (event.type === 'turnChanged') state.turns[event.turn.turnId] = event.turn
    if (event.type === 'decisionChanged') {
      const { turnId } = event.decision
      const group = decisions.get(turnId) ?? []
      group.push(event.decision)
      decisions.set(turnId, group)
    }
  }
  const changes = journal.prepare('SELECT seq, type, payload FROM events WHERE seq>? AND seq<=? ORDER BY seq LIMIT 128')
  while (seq < end) {
    const turns = new Set<string>()
    const titles = new Set<string>()
    const updates = batch('sessions')
    for (const row of changes.all(seq, end)) {
      seq = Number(row.seq)
      if (!['turnChanged', 'sessionChanged', 'attemptChanged', 'decisionChanged'].includes(String(row.type))) continue
      const event = JSON.parse(String(row.payload)) as Event
      if (event.type === 'turnChanged') {
        turns.add(event.turn.turnId)
        titles.add(event.turn.sessionId)
      }
      if (event.type === 'sessionChanged') titles.add(event.session.sessionId)
      if (event.type === 'attemptChanged') {
        titles.add(event.attempt.sessionId)
        turns.add(event.attempt.currentTurnId)
      }
      if (event.type === 'decisionChanged') turns.add(event.decision.turnId)
    }
    for (const sessionId of titles) {
      const { session } = current<'sessionChanged'>('session/' + sessionId)
      const turnId = history(state, sessionId).at(-1)?.turnId
      await updates.replace('title/' + sessionId, String(seq), turnId
        ? [{ source: 'title', sessionId, turnId, body: readLabel(session.name).title ?? '' }] : [])
    }
    for (const turnId of turns) {
      const turn: TurnData = state.turns[turnId]
      if (turn.hidden) {
        await updates.replace('turn/' + turnId, String(seq), [])
        continue
      }
      const { attempt } = current<'attemptChanged'>('attempt/' + turn.attemptId)
      const origin = { turnId, sessionId: turn.sessionId }
      const rows: Document[] = [{ ...origin, source: 'prompt', body: turn.input }]
      for (const steer of turn.steers ?? []) rows.push({ ...origin, source: 'prompt', body: steer.prompt })
      for (const { request, resolution } of decisions.get(turnId) ?? []) {
        if (request.kind !== 'question' && request.kind !== 'form') continue
        rows.push({ ...origin, source: 'reply', body: request.prompt })
        const response = resolution?.response
        if (response?.kind === 'answer' || response?.kind === 'form') rows.push({
          ...origin, source: 'prompt', body: response.kind === 'answer' ? response.text : JSON.stringify(response.values),
        })
      }
      if (turn.outcome) rows.push({ ...origin, source: 'reply', body: turn.outcome.summary })
      const paths = new Set(turn.changes?.files.map(file => file.path))
      for (const artifact of attempt.artifacts) {
        if (artifact.turnId === turnId && artifact.kind === 'file') {
          paths.add(isAbsolute(artifact.ref) ? relative(turn.workspaceId, artifact.ref) : artifact.ref)
        }
      }
      for (const path of paths) rows.push({ ...origin, source: 'path', path, body: path })
      if (turn.endedAt !== undefined) {
        for (const tool of await toolSteps(directory, turnId)) {
          rows.push({ ...origin, source: 'tool', body: [tool.name, tool.input, tool.output].filter(Boolean).join('\n') })
        }
      }
      await updates.replace('turn/' + turnId, String(seq), rows)
    }
    await updates.flush(seq)
  }
}

async function files(root: string) {
  const scope = 'project/' + root
  const updates = batch(scope)
  const previous = index.stamps(scope)
  for await (const { path } of projectFiles(root)) {
    const file = join(root, path)
    const info = await lstat(file, { bigint: true }).catch(() => undefined)
    if (!info) continue
    const stamp = [info.ino, info.ctimeNs, info.size].join('/')
    const old = previous.get(path)
    previous.delete(path)
    if (old === stamp) continue
    const rows: Document[] = [{ source: 'path', path, body: path }]
    if (info.isFile() && info.size <= 2 * 1024 * 1024) {
      const content = await readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW }).catch(() => undefined)
      if (content?.length && !content.includes(0)) rows.push({ source: 'file', path, body: content.toString() })
    }
    await updates.replace(path, stamp, rows)
  }
  for (const path of previous.keys()) await updates.replace(path, '', [])
  await updates.flush()
  return scope
}

async function search({ project, query }: Request): Promise<Result> {
  if (project) {
    const scope = await files(await realpath(project.root))
    return { kind: 'search', ...index.find(scope, query, project) }
  }
  await sessions()
  return { kind: 'search', ...index.find('sessions', query) }
}

for await (const [message] of on(port, 'message')) {
  if (!message) break
  const { port: reply } = message as { port: MessagePort }
  try {
    reply.postMessage(await search(message))
  } catch {
    reply.postMessage(null)
  } finally {
    reply.close()
  }
}
index.close()
journal.close()
port.close()
