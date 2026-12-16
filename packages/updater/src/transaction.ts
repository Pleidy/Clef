import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readdir, readFile, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import type { TriggerUpdate } from './client.ts'
import { verifyInstall } from './sign.ts'

const run = promisify(execFile)
const pending = (data: string) => join(data, 'pending-update.json')
const database = (data: string) => join(data, 'clef.sqlite')
const snapshot = (data: string, stage: string) => join(data, 'snapshots', basename(stage) + '.sqlite')

async function checkSpace(app: string, data: string, source: string) {
  const { stdout } = await run('/usr/bin/du', ['-sk', source])
  const appBytes = parseInt(stdout, 10) * 1024
  const db = database(data)
  const dbBytes = (await stat(db)).size + (existsSync(db + '-wal') ? (await stat(db + '-wal')).size : 0)
  const [apps, store] = await Promise.all([statfs(dirname(app)), statfs(data)])
  const sameVolume = (await stat(app)).dev === (await stat(data)).dev
  if (apps.bavail * apps.bsize < appBytes || store.bavail * store.bsize < 2 * dbBytes + (sameVolume ? appBytes : 0)) {
    throw new Error('更新空间不足')
  }
}

// Only called with the writer stopped. The snapshot includes committed WAL pages.
export async function takeSnapshot(data: string, stage: string) {
  const file = snapshot(data, stage)
  const db = new DatabaseSync(database(data), { readOnly: true })
  try {
    await backup(db, file + '.part')
    for (const name of ['settings.json', 'phones.json', 'phone-https.json']) {
      if (existsSync(join(data, name))) await copyFile(join(data, name), file + '.' + name)
    }
    await rename(file + '.part', file)
    return file
  } finally {
    db.close()
  }
}

async function dispose(data: string, directory: string) {
  await rm(directory, { recursive: true, force: true })
  for (const suffix of ['.part', '-shm', '-wal', '.settings.json', '.phones.json', '.phone-https.json', '']) {
    await rm(snapshot(data, directory) + suffix, { force: true })
  }
}

export async function stageUpdate(app: string, data: string, source: string, trigger?: TriggerUpdate) {
  // A local socket client cannot grant itself approval by selecting localVerified.
  if (trigger) {
    using db = new DatabaseSync(database(data), { readOnly: true })
    const approved = db.prepare(`SELECT id FROM trigger_events WHERE id=? AND action='app.install_local'
      AND status='running' AND decided_by='desktop' AND json_extract(summary_json,'$.mode')=?
      AND json_extract(summary_json,'$.cdHash')=?`).get(trigger.triggerId, trigger.mode, trigger.cdHash)
    if (!approved) throw Error('安装请求未经审批')
  }
  await checkSpace(app, data, source)
  const directory = await mkdtemp(join(dirname(app), '.com.clef.app-'))
  const candidate = join(directory, 'candidate.app')
  try {
    await run('/usr/bin/ditto', [source, candidate])
    const info = await verifyInstall(app, candidate, trigger?.mode ?? 'signed', source)
    if (trigger && info.cdHash !== trigger.cdHash) throw Error('暂存签名已变化')
    const { version, series, buildNumber } = info
    const record = JSON.stringify({ version, series, buildNumber, stage: basename(directory) })
    await writeFile(pending(data) + '.part', record, { mode: 0o600 })
    await rename(pending(data) + '.part', pending(data))
    return {
      version, series, buildNumber, directory, candidate,
      async promote() {
        await rename(app, join(directory, 'previous.app'))
        await rename(candidate, app)
      },
      commit: () => unlink(pending(data)),
      dispose: () => dispose(data, directory),
    }
  } catch (error) {
    await rm(directory, { recursive: true })
    throw error
  }
}

// A launchd restart before commit takes the same rollback path as a failed trial.
export async function rollback(app: string, data: string) {
  if (!existsSync(pending(data))) {
    // A committed update can crash before disposal. Never restore its snapshot.
    const snapshots = join(data, 'snapshots')
    if (existsSync(snapshots)) {
      for (const file of await readdir(snapshots)) {
        const stage = /^(\.com\.clef\.app-[A-Za-z0-9]{6})\.sqlite$/.exec(file)?.[1]
        if (stage) await dispose(data, join(dirname(app), stage))
      }
    }
    return false
  }
  const { stage } = JSON.parse(await readFile(pending(data), 'utf8'))
  if (!/^\.com\.clef\.app-[A-Za-z0-9]{6}$/.test(stage)) throw new Error('无效的更新记录')
  const directory = join(dirname(app), stage)
  const previous = join(directory, 'previous.app')
  const restored = existsSync(previous)
  if (restored) {
    if (existsSync(app)) await rename(app, join(directory, 'candidate.app'))
    await rename(previous, app)
  }
  const file = snapshot(data, stage)
  if (existsSync(file)) {
    const db = database(data)
    for (const suffix of ['-shm', '-wal']) await rm(db + suffix, { force: true })
    for (const name of ['settings.json', 'phones.json', 'phone-https.json']) {
      if (existsSync(file + '.' + name)) await copyFile(file + '.' + name, join(data, name))
    }
    await rename(file, db)
  }
  await dispose(data, directory)
  await unlink(pending(data))
  return restored
}
