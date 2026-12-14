import { readFile, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL_VERSION } from '@clef/contracts'
import { save } from '@clef/export'
import type { State } from '@clef/orchestrator'
import type { Store } from '@clef/store'

const product = new URL(import.meta.url.endsWith('.ts') ? '../../../../package.json' : './package.json', import.meta.url)

// Only machine counters, enum states and timestamps cross this boundary.
// Correlate records inside this bundle without copying user-controlled identifiers.
export async function diagnostics(path: string, state: State, store: Store) {
  const { version } = JSON.parse(await readFile(product, 'utf8'))
  const sessions = new Map(Object.keys(state.sessions).map((id, i) => [id, i + 1]))
  const turns = new Map(Object.keys(state.turns).map((id, i) => [id, i + 1]))
  const report = {
    version, protocol: PROTOCOL_VERSION, generatedAt: Date.now(), redacted: true,
    platform: process.platform, os: release(), arch: process.arch,
    node: process.versions.node, sqlite: process.versions.sqlite,
    uptimeSeconds: process.uptime(), memory: process.memoryUsage(),
    store: store.metrics(), runs: Object.keys(state.runs).length, queued: state.queue.length,
    sessions: Object.values(state.sessions).map(s => ({
      session: sessions.get(s.sessionId), parent: sessions.get(s.parentSessionId!), status: s.status, process: s.process,
    })),
    turns: Object.values(state.turns).map(t => ({
      session: sessions.get(t.sessionId), turn: turns.get(t.turnId), status: t.status, work: t.outcome?.work,
      checks: t.outcome?.checks, checkpoint: t.checkpoint, merge: t.merge, startedAt: t.startedAt, endedAt: t.endedAt,
    })),
    decisions: Object.values(state.decisions).map(d => ({
      turn: turns.get(d.turnId), kind: d.request.kind, status: d.status, requestedAt: d.requestedAt, deliveredAt: d.deliveredAt,
    })),
    effects: Object.values(state.effects).map(e => ({
      turn: turns.get(e.turnId), intent: e.intent.kind, status: e.status, recoveries: e.recoveries,
    })),
  }

  return save(path, true, async directory => {
    await writeFile(join(directory, 'diagnostics.json'), JSON.stringify(report, null, 2) + '\n')
    const timeline: string[] = []
    let after = 0
    for (;;) {
      const rows = await store.events({ after, limit: 128 })
      for (const row of rows) {
        after = row.seq
        const { at } = row.payload as { at: number }
        timeline.push(JSON.stringify({ seq: row.seq, at, type: row.type, session: sessions.get(row.sessionId) }))
      }
      if (rows.length < 128) break
    }
    await writeFile(join(directory, 'events.jsonl'), timeline.join('\n') + '\n')
  })
}
