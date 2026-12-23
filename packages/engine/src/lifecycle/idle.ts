import { watch } from 'node:fs'
import type { Driver } from '@clef/contracts'
import type { State } from '@clef/orchestrator'
import type { agy, pi, ProcessPort } from '@clef/providers'
import type { Clock } from '@clef/wire'
import type { connectHost } from '../host.ts'
import { settings } from '../provider-env/settings.ts'
import type { SessionData } from '../session-features/state.ts'

export type Resident = {
  host: Awaited<ReturnType<typeof connectHost>>
  id: string
  executionKey?: string
  driver: Driver
  cwd: string
  attemptId: string
  thread: string
  turnId: string
  port: ProcessPort
  frames: AsyncGenerator<object>
  children: Set<string>
  session?: ReturnType<typeof agy.createSession | typeof pi.createSession>
  unwatchExit?: () => void
  cancel?: () => void
}

const windowMs = 30 * 60_000

// Only idle transports enter this map. A running turn (including a provider
// waiting for an answer) owns its transport exclusively until completion.
export function idleSessions(directory: string, read: () => State, clock: Clock | undefined,
  released: (entry: Resident) => void) {
  const idle = new Map<string, Resident>()
  const viewers = new Map<string, number>()
  let enabled = settings(directory).idleSleep === true

  function take(sessionId: string) {
    const entry = idle.get(sessionId)
    if (entry) {
      idle.delete(sessionId)
      entry.unwatchExit?.()
      entry.unwatchExit = undefined
      entry.cancel?.()
      entry.cancel = undefined
    }
    return entry
  }

  async function stop(sessionId: string, notify = true) {
    const entry = take(sessionId)
    if (entry) {
      await entry.host.stop(entry.id)
      if (notify) released(entry)
    }
  }

  function refresh() {
    if (!idle.size || !enabled) return
    const state = read()
    const blocked = new Set<string>()
    for (const session of Object.values(state.sessions) as SessionData[]) {
      const turn = state.turns[state.attempts[session.attemptId].currentTurnId]
      if ((session.status === 'open' && session.messages?.length) || turn.endedAt === undefined ||
        turn.checkpoint === 'pending' || idle.get(session.sessionId)?.children.size) blocked.add(session.sessionId)
    }
    for (const d of Object.values(state.decisions)) {
      if (d.status === 'pending' || d.status === 'decided') blocked.add(state.turns[d.turnId].sessionId)
    }
    for (const e of Object.values(state.effects)) {
      if (e.status !== 'confirmed' && e.status !== 'void') blocked.add(e.sessionId)
    }
    for (const id of blocked) {
      const parent = state.sessions[id]?.parentSessionId
      if (parent) blocked.add(parent)
    }
    for (const [id, entry] of idle) {
      const resumable = !entry.session || entry.session.capabilities().features.includes('resume')
      if (!resumable || blocked.has(id) || viewers.has(id)) {
        entry.cancel?.()
        entry.cancel = undefined
      } else if (!entry.cancel) {
        const expire = () => {
          if (idle.get(id) === entry && enabled) void stop(id)
        }
        if (clock) entry.cancel = clock.schedule(windowMs, expire)
        else {
          const timer = setTimeout(expire, windowMs)
          entry.cancel = () => clearTimeout(timer)
        }
      }
    }
  }

  // The desktop can replace settings.json while the engine stays running.
  const watcher = watch(directory, (_, file) => {
    if (file !== 'settings.json') return
    let value
    try { value = settings(directory).idleSleep === true }
    catch (error) { if (error instanceof SyntaxError) return; throw error }
    if (enabled === value) return
    enabled = value
    if (enabled) refresh()
    else for (const entry of idle.values()) {
      entry.cancel?.()
      entry.cancel = undefined
    }
  })
  watcher.on('error', () => watcher.close())
  return {
    take, stop, refresh, has: (sessionId: string) => idle.has(sessionId),
    park(sessionId: string, entry: Resident) { idle.set(sessionId, entry) },
    async releaseOther(driver: Driver, thread: string, sessionId: string) {
      for (const [id, entry] of idle) {
        if (id !== sessionId && entry.driver === driver && entry.thread === thread) await stop(id)
      }
    },
    exited(sessionId: string, entry: Resident) {
      if (idle.get(sessionId) === entry) released(take(sessionId)!)
    },
    watch(sessionId: string) {
      viewers.set(sessionId, (viewers.get(sessionId) ?? 0) + 1)
      refresh()
      return () => {
        const n = viewers.get(sessionId)! - 1
        if (n) viewers.set(sessionId, n)
        else viewers.delete(sessionId)
        refresh()
      }
    },
    async close() {
      watcher.close()
      await Promise.all([...idle.keys()].map(id => stop(id)))
    },
  }
}
