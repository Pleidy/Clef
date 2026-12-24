import { createHash } from 'node:crypto'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import type { AdminResult, NativeHistorySession } from '@clef/contracts'
import { AdminError, historyPage, type nativeHistory } from '@clef/provider-admin'
import type { State, Transition } from '@clef/orchestrator'
import type { SessionData } from '../session-features/state.ts'
import { readLabel } from '@clef/wire'

type Detail = Extract<AdminResult, { kind: 'detail' }>
type Driver = NativeHistorySession['driver']
const compress = promisify(gzip), decompress = promisify(gunzip)
const drivers = { 'Claude Code': 'claude', Codex: 'codex', Antigravity: 'agy', 'Gemini CLI': 'gemini' } as const

export function copyPath(directory: string, id: string) {
  return join(directory, 'master-copies', createHash('sha256').update(id).digest('hex') + '.json.gz')
}

export function masterCopies(directory: string, read: () => State, enabled: () => boolean,
  history: (driver: Driver) => ReturnType<typeof nativeHistory>) {
  const viewed = new Map<string, { at: number, active: boolean }>()
  const pending = new Map<string, Promise<void>>()

  function source(id: string) {
    const state = read()
    if (state.sessions[id]) return
    for (const session of Object.values(state.sessions) as SessionData[]) {
      if (session.providerSessionId === id) return
      const label = readLabel(session.name)
      if (!session.parentSessionId && label.master_session_id === id &&
          label.master_source !== 'Mobile' && label.master_source !== 'Clef') return label.master_source ?? 'CLI'
    }
  }

  async function capture(id: string, provider: string, page?: Detail) {
    let driver = drivers[provider as keyof typeof drivers]
    if (!driver) {
      const hits: Driver[] = []
      for (const candidate of Object.values(drivers)) {
        try {
          await history(candidate).detail(id, 0, 0)
          hits.push(candidate)
        } catch (error) {
          if (!(error instanceof AdminError && error.message === 'unknown-native-session')) throw error
        }
      }
      if (hits.length !== 1) return
      driver = hits[0]
    }
    page ??= await history(driver).detail(id, 0, Infinity)
    if (page.session.driver !== driver) return
    const { messages, files, tokens, clearedAt, priorIds, session: { cwd, title, origin } } = page
    const bytes = await compress(JSON.stringify({ kind: 'detail', messages, files, tokens, clearedAt, priorIds, next: null,
      session: { nativeId: id, driver: page.session.driver, cwd, title, origin, writer: null, loadSession: false } }))
    const path = copyPath(directory, id)
    const old = await readFile(path).catch(() => undefined)
    if (old?.equals(bytes) || !enabled() || !source(id)) return
    await writeFile(path + '.tmp', bytes, { mode: 0o600 })
    await rename(path + '.tmp', path)
  }

  function schedule(id: string, page?: Detail) {
    const provider = source(id)
    if (!provider || !enabled()) return
    const job = (pending.get(id) ?? Promise.resolve()).then(() => new Promise<void>(done => setImmediate(done))).then(() => capture(id, provider, page)).catch(() => {})
    pending.set(id, job)
    void job.then(() => { if (pending.get(id) === job) pending.delete(id) })
    return job
  }

  return {
    changed(previous: State, next: Transition) {
      const masters = new Set<string>()
      for (const event of next.events) {
        if (event.type !== 'turnChanged') continue
        const before = previous.turns[event.turn.turnId]
        if (!before || before.endedAt !== undefined || event.turn.endedAt === undefined) continue
        const id = readLabel(next.state.sessions[event.turn.sessionId].name).master_session_id
        if (id) masters.add(id)
      }
      for (const id of masters) schedule(id)
    },
    async detail(driver: Driver, id: string, offset = 0, limit = 100, recent: boolean | 'content' = false, revision?: string) {
      try {
        const opening = limit && !offset && enabled() && source(id)
        const page = await history(driver).detail(id, offset, opening && !recent ? Infinity : limit, recent, revision)
        if (!opening) return page
        const last = viewed.get(id)
        const active = !!page.live?.active
        const save = !last || Date.now() - last.at >= 60000 || last.active && !active
        viewed.set(id, { at: save ? Date.now() : last.at, active })
        if (save) schedule(id, recent ? undefined : page)
        return recent ? page : historyPage(page, page.replaceFrom ?? offset, limit)
      } catch (error) {
        if (!(error instanceof AdminError && error.message === 'unknown-native-session')) throw error
        await pending.get(id)
        const path = copyPath(directory, id)
        const info = await stat(path).catch(() => undefined)
        if (!info) throw error
        const copy: Detail = JSON.parse((await decompress(await readFile(path))).toString())
        if (copy.session.driver !== driver) throw error
        copy.copyAt = copy.session.updatedAt = Math.floor(info.mtimeMs)
        return historyPage(copy, offset, limit, recent)
      }
    },
    async drain() { await Promise.all(pending.values()) },
  }
}
