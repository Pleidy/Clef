import { execFile } from 'node:child_process'
import { accessSync, existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { copyLegacyKeys } from '@clef/keychain'
import type { Event } from '@clef/orchestrator'
import { namespace, normalizeProviderSettings, productName } from '@clef/product'

const run = promisify(execFile)
const paths = new Set(['workspaceId', 'checkoutRoot', 'shadow', 'projectId', 'project', 'path', 'cwd', 'ref'])

// The preview may have finished a running turn between the live backup and archival.
function recoverResults(file: string, archive: string, legacy: string, data: string) {
  using source = new DatabaseSync(archive, { readOnly: true })
  using db = new DatabaseSync(file)
  db.exec('BEGIN IMMEDIATE')
  const candidates = db.prepare(`
    SELECT p.key, p.state, e.run_id, e.parent_id, e.session_id
    FROM projections p JOIN events e ON e.seq=p.seq
    WHERE p.key GLOB 'turn/*' AND json_extract(p.state,'$.turn.status') IN ('running','interrupted')
      AND NOT EXISTS (SELECT 1 FROM events later WHERE later.session_id=e.session_id AND later.seq>p.seq)
  `).all()
  const projection = source.prepare('SELECT state FROM projections WHERE key=?')
  const append = db.prepare('INSERT INTO events(run_id,parent_id,session_id,type,payload) VALUES (?,?,?,?,?)')
  const save = db.prepare(`INSERT INTO projections(key,state,seq) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET state=excluded.state,seq=excluded.seq`)
  for (const row of candidates) {
    const local = JSON.parse(String(row.state))
    const final = projection.get(row.key)
    if (!final) continue
    const result = JSON.parse(String(final.state), movePaths(legacy, data))
    const { turnId, attemptId, status, endedAt, checkpoint } = result.turn
    if (status !== 'ended' || checkpoint === 'pending' || endedAt <= local.at) continue
    const record = (key: string, event: Event) => {
      const json = JSON.stringify(event)
      const { lastInsertRowid } = append.run(row.run_id, row.parent_id, row.session_id, event.type, json)
      save.run(key, json, lastInsertRowid)
    }
    record(String(row.key), result)

    const key = 'attempt/' + attemptId
    const archived: Extract<Event, { type: 'attemptChanged' }> =
      JSON.parse(String(projection.get(key)!.state), movePaths(legacy, data))
    const artifacts = archived.attempt.artifacts.filter(a => a.turnId === turnId && a.kind !== 'workspace')
    if (artifacts.length) {
      const { attempt } = JSON.parse(String(db.prepare('SELECT state FROM projections WHERE key=?').get(key)!.state))
      attempt.artifacts.push(...artifacts)
      record(key, { ...archived, attempt })
    }

    // Preserve local result references, acknowledgements and inbox order.
    const delivered = source.prepare(`SELECT p.state, d.payload FROM projections p
      JOIN deliveries d ON p.key='delivery/'||d.id WHERE json_extract(p.state,'$.delivery.turnId')=?
      AND json_extract(p.state,'$.delivery.kind')='completion'`).get(turnId)!
    const event = JSON.parse(String(delivered.state))
    const payload = JSON.parse(String(delivered.payload))
    if (local.turn.status === 'interrupted') {
      const id = local.operationId
      event.operationId = event.delivery.deliveryId = id
      const json = JSON.stringify(event)
      db.prepare("UPDATE events SET payload=? WHERE type='delivered' AND json_extract(payload,'$.delivery.deliveryId')=?").run(json, id)
      db.prepare('UPDATE projections SET state=? WHERE key=?').run(json, 'delivery/' + id)
      db.prepare("UPDATE deliveries SET payload=json_set(payload,'$.summary',?,'$.payload',json(?)) WHERE id=?")
        .run(payload.summary, JSON.stringify(payload.payload), id)
    } else {
      record('delivery/' + event.delivery.deliveryId, event)
      payload.seq = db.prepare('SELECT coalesce(max(seq),0)+1 AS next FROM deliveries').get()!.next
      db.prepare('INSERT INTO deliveries(id,inbox,payload) VALUES (?,?,?)')
        .run(event.delivery.deliveryId, row.run_id, JSON.stringify(payload))
    }
  }
  db.exec('COMMIT')
}

function movePaths(legacy: string, data: string) {
  return (key: string, item: unknown) => paths.has(key) && typeof item === 'string' && item.startsWith(legacy + '/')
    ? data + item.slice(legacy.length) : item
}

function relocate(file: string, legacy: string, data: string) {
  using db = new DatabaseSync(file)
  const rebase = movePaths(legacy, data)
  db.exec('BEGIN IMMEDIATE')
  for (const [table, column] of [['events', 'payload'], ['projections', 'state'], ['outbox', 'payload'],
    ['receipts', 'result'], ['deliveries', 'payload']]) {
    const projection = table === 'projections' ? 'key' : 'NULL'
    const rows = db.prepare(`SELECT rowid AS rid, ${projection} AS key, ${column} AS json
      FROM ${table} WHERE instr(${column}, ?)`).all(legacy + '/')
    const update = db.prepare(`UPDATE ${table} SET ${column}=? WHERE rowid=?`)
    for (const row of rows) {
      // Rebase typed references, never text in prompts, reports or command output.
      const value = JSON.parse(String(row.json), rebase)
      // Old events can predate a scratch conversion. Check the current task and turn only.
      if (typeof row.key === 'string') {
        const workspace = value.task?.workspaceId
        if (workspace?.startsWith(data + '/') && !value.task.worktree) accessSync(workspace)
        if (value.turn?.shadow?.startsWith(data + '/')) accessSync(value.turn.shadow)
      }
      if (row.key === 'projects') {
        for (const key of Object.keys(value)) {
          const moved = rebase('projectId', key) as string
          if (moved === key) continue
          value[moved] = value[key]
          delete value[key]
        }
      }
      update.run(JSON.stringify(value), row.rid)
    }
  }
  db.exec('COMMIT')
}

// Run before the first writer. Never replace state already owned by this installation.
export async function migrateLegacy(data: string, keychain?: string) {
  if (basename(data) !== productName) return
  const marker = join(data, '.migrated-v4')
  const version = existsSync(marker) && await readFile(marker, 'utf8')
  if (version === '4.2\n') return
  const legacy = join(dirname(data), 'Clef Next')
  const home = join(data, '../../..')
  const archives = (await readdir(home)).filter(name => /^Clef-1\.x-archive-\d{4}-?\d{2}-?\d{2}$/.test(name))
    .sort().reverse().map(name => join(home, name))
  const roots = version === '4.1\n' ? [] : archives.map(dir => join(dir, '.clef/codex-home')).filter(existsSync)
  const sourceDir = existsSync(legacy) ? legacy : archives.map(dir => join(dir, 'Clef Next')).find(existsSync)
  if (!sourceDir && !roots.length) return
  await mkdir(data, { recursive: true, mode: 0o700 })
  if (sourceDir && !version) {
    if (sourceDir === legacy) await copyLegacyKeys(keychain)
    for (const name of ['settings.json', 'phones.json', 'relay-devices.json', 'providers', 'Local Storage',
      'notification-cursor', 'attachments', 'outputs', 'indexes', 'clef.sqlite']) {
      const source = join(sourceDir, name === 'clef.sqlite' ? 'clef-next.sqlite' : name)
      const dest = join(data, name)
      if (!existsSync(source) || existsSync(dest)) continue
      const stage = dest + '.migrating'
      if (name === 'clef.sqlite') {
        using db = new DatabaseSync(source, { readOnly: true })
        await backup(db, stage)
      } else if (name.endsWith('.json')) {
        const value = JSON.parse(await readFile(source, 'utf8'), (key, item) =>
          key === 'service' && typeof item === 'string' ? item.replace(/^com\.clef\.next\./, namespace + '.') : item)
        await writeFile(stage, JSON.stringify(value), { mode: 0o600 })
      } else {
        await cp(source, stage, { recursive: true, verbatimSymlinks: true,
          filter: file => basename(file) !== 'LOCK' })
      }
      await rename(stage, dest)
    }
  }
  if (sourceDir && version !== '4.1\n') {
    // 2.0.0 already created some of these directories. Merge missing entries without replacing newer data.
    for (const name of ['scratch', 'projects', 'checkpoints', 'commands', 'exports', 'diagnostics', 'snapshots', 'worktrees']) {
      const source = join(sourceDir, name)
      if (!existsSync(source)) continue
      const dest = join(data, name)
      await cp(source, dest, { recursive: true, force: false, verbatimSymlinks: true })
      if (name !== 'worktrees') continue
      for (const entry of await readdir(source)) {
        const path = join(dest, entry)
        const link = join(path, '.git')
        if (!existsSync(link)) continue
        const pointer = await readFile(link, 'utf8')
        if (pointer.startsWith('gitdir: ' + legacy + '/')) await writeFile(link, pointer.replace(legacy, () => data))
        await run('git', ['-C', path, 'worktree', 'repair', path])
      }
    }
    const db = join(data, 'clef.sqlite')
    if (existsSync(db)) relocate(db, legacy, data)
  }
  const archive = sourceDir && sourceDir !== legacy && join(sourceDir, 'clef-next.sqlite')
  const archived = archive && existsSync(archive)
  const db = join(data, 'clef.sqlite')
  if (archived && existsSync(db)) recoverResults(db, archive, legacy, data)
  const file = join(data, 'settings.json')
  const settings = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : {}
  const movedProject = settings.project?.startsWith(legacy + '/')
  if (normalizeProviderSettings(settings) || roots.length || movedProject) {
    if (movedProject) settings.project = data + settings.project.slice(legacy.length)
    if (roots.length) settings.codexHistoryRoots = [...new Set([...(settings.codexHistoryRoots ?? []), ...roots])]
    await writeFile(file + '.migrating', JSON.stringify(settings), { mode: 0o600 })
    await rename(file + '.migrating', file)
  }
  if (archived || version !== '4.1\n') await writeFile(marker, archived ? '4.2\n' : '4.1\n', { mode: 0o600 })
}
