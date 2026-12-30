import { lstat, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { git, rev } from './git.ts'
import { withRepository, withShadow } from './index.ts'

const maxBytes = 512 * 1024 * 1024
export const checkpointMaxAge = 7 * 24 * 60 * 60 * 1000
const batchSize = 32

// All live ids are present. Only completed, unprotected turns have an eviction time.
type ReadLiveTurns = () => Map<string, number | undefined>

export function isShadowPath(directory: string, shadow: string) {
  return dirname(resolve(shadow)) === resolve(directory, 'checkpoints') && /^[a-f0-9]{64}$/.test(basename(shadow))
}

export async function shadowPaths(directory: string) {
  const root = resolve(directory, 'checkpoints')
  if (!(await lstat(root)).isDirectory()) return []
  return (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory())
    .map(entry => join(root, entry.name)).filter(path => isShadowPath(directory, path))
}

async function directoryBytes(path: string): Promise<number> {
  let total = 0
  const entries = await readdir(path, { withFileTypes: true })
  for (const entry of entries) if (entry.isDirectory()) total += await directoryBytes(join(path, entry.name))
  const files = entries.filter(entry => entry.isFile())
  for (let i = 0; i < files.length; i += 128) {
    const stats = await Promise.all(files.slice(i, i + 128).map(entry => lstat(join(path, entry.name))))
    for (const stat of stats) total += stat.size
  }
  return total
}

async function refsOf(shadow: string) {
  const root = dirname(shadow)
  if (basename(root) !== 'checkpoints' || !isShadowPath(dirname(root), shadow)) return
  const info = (path: string) => lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!(await info(root))?.isDirectory() || !(await info(shadow))?.isDirectory() ||
      !(await info(join(shadow, 'HEAD')))?.isFile()) return
  const run = (args: string[], input?: string) => git(shadow, ['--git-dir=.', ...args], undefined, undefined, input)
  const refs = new Map<string, string[]>()
  const all = new Set((await run(['for-each-ref', '--format=%(refname)'])).split('\n').filter(Boolean))
  for (const ref of all) {
    const id = /^refs\/clef\/(?:bases|checkpoints)\/(.+)$/.exec(ref)?.[1]
    if (id) refs.set(id, [...refs.get(id) ?? [], ref])
  }
  async function remove(ids: string[]) {
    const names = ids.flatMap(id => refs.get(id) ?? [])
    if (names.length) {
      for (let i = 0; i < names.length; i += batchSize) {
        await run(['update-ref', '--stdin'], names.slice(i, i + batchSize).map(name => 'delete ' + name + '\n').join(''))
      }
      for (const name of names) all.delete(name)
    }
    if (!all.size) await rm(shadow, { recursive: true })
    return names.length > 0
  }
  const gc = () => run(['gc', '--prune=now', '--quiet'])
  return { refs, all, run, remove, gc }
}

export function removeCheckpoints(shadow: string, turnIds: string[]) {
  return withShadow(shadow, async () => {
    const repo = await refsOf(shadow)
    if (repo && await repo.remove(turnIds) && repo.all.size) await repo.gc()
  })
}

function candidates(ids: Iterable<string>, live: ReturnType<ReadLiveTurns>, now: number) {
  const expired: string[] = [], completed: string[] = []
  for (const id of ids) {
    const ended = live.get(id)
    if (!live.has(id) || ended !== undefined && ended < now - checkpointMaxAge) expired.push(id)
    else if (ended !== undefined) completed.push(id)
  }
  completed.sort((a, b) => live.get(a)! - live.get(b)!)
  return { expired, completed }
}

export function inspectShadowRepo(shadow: string, readLiveTurns: ReadLiveTurns, now: number) {
  return withShadow(shadow, async () => {
    const repo = await refsOf(shadow)
    if (!repo) return { bytes: 0, reclaimable: 0 }
    const { expired, completed } = candidates(repo.refs.keys(), readLiveTurns(), now)
    const bytes = await directoryBytes(shadow)
    let reclaimable = completed.length ? Math.max(0, bytes - maxBytes) : 0
    const discard = new Set(expired.flatMap(id => repo.refs.get(id)!))
    if (discard.size === repo.all.size) reclaimable = bytes
    else if (discard.size) {
      // Independent snapshot commits can still share trees and blobs.
      const size = async (refs: string[]) => Number(await repo.run(
        ['rev-list', '--objects', '--disk-usage', '--stdin'], refs.join('\n') + '\n'))
      const all = [...repo.all]
      const released = await size(all) - await size(all.filter(ref => !discard.has(ref)))
      reclaimable = Math.max(reclaimable, released, discard.size * 41)
    }
    return { bytes, reclaimable }
  })
}

export function maintainShadowRepo(shadow: string, readLiveTurns: ReadLiveTurns, now: number, forceGC = false) {
  return withShadow(shadow, async () => {
    const repo = await refsOf(shadow)
    if (!repo) return { bytes: 0, reclaimable: 0, evictedTurnIds: [] }
    const live = readLiveTurns()
    const { expired, completed } = candidates(repo.refs.keys(), live, now)
    const removed = await repo.remove(expired)
    const evictedTurnIds = expired.filter(id => live.has(id))
    if (repo.all.size && (removed || forceGC || parseInt(await repo.run(['count-objects'])) >= 1000)) await repo.gc()
    let bytes = repo.all.size ? await directoryBytes(shadow) : 0
    while (bytes > maxBytes && completed.length) {
      const batch = completed.splice(0, 4)
      await repo.remove(batch)
      evictedTurnIds.push(...batch)
      if (repo.all.size) await repo.gc()
      bytes = repo.all.size ? await directoryBytes(shadow) : 0
    }
    return { bytes, reclaimable: 0, evictedTurnIds }
  })
}

// Linked checkouts share these refs. Never include the user's other refs in a deletion.
async function gitRefs(cwd: string, seen?: Set<string>) {
  const common = await rev(cwd, '--path-format=absolute', '--git-common-dir')
  if (seen?.has(common)) return
  seen?.add(common)
  const run = (args: string[], input?: string) => git(cwd, [
    '--no-lazy-fetch', '-c', 'core.hooksPath=/dev/null', ...args,
  ], undefined, undefined, input)
  const lines = await run(['for-each-ref', '--format=%(refname) %(objectname) %(committerdate:unix) %(symref)',
    'refs/clef/bases/', 'refs/clef/checkpoints/'])
  const refs = lines.split('\n').flatMap(line => {
    const [name, oid, time, symref] = line.split(' ')
    const id = /^refs\/clef\/(?:bases|checkpoints)\/(.+)$/.exec(name)?.[1]
    return id && !symref ? [{ id, name, oid, at: time ? Number(time) * 1000 : undefined }] : []
  })
  async function remove(batch: typeof refs) {
    const files = await readdir(common)
    if (files.includes('index.lock') || files.includes('packed-refs.lock')) throw Error('repository-locked')
    await run(['update-ref', '--no-deref', '--stdin'], batch.map(r => 'delete ' + r.name + ' ' + r.oid + '\n').join(''))
  }
  async function size(included: typeof refs) {
    if (!included.length) return 0
    const revisions = included.map(r => r.oid)
    return Number(await run(['rev-list', '--objects', '--disk-usage', '--not', '--exclude=refs/clef/bases/*',
      '--exclude=refs/clef/checkpoints/*', '--all', '--reflog', '--stdin'], revisions.join('\n') + '\n'))
  }
  return { refs, remove, size }
}

export function removeGitCheckpoints(cwd: string, ids: string[]) {
  return withRepository(cwd, async () => {
    const repo = (await gitRefs(cwd))!
    const turns = new Set(ids)
    const refs = repo.refs.filter(r => turns.has(r.id))
    for (let i = 0; i < refs.length; i += batchSize) await repo.remove(refs.slice(i, i + batchSize))
  })
}

export async function gitCheckpoints(cwd: string, seen: Set<string>, readLiveTurns: ReadLiveTurns, now: number,
  mode: 'inspect' | 'maintain' | 'reclaim', evict: (ids: string[]) => Promise<void>) {
  const repo = await withRepository(cwd, () => gitRefs(cwd, seen))
  if (!repo?.refs.length) return { bytes: 0, reclaimable: 0 }
  const live = readLiveTurns()
  const expired = repo.refs.filter(r => {
    const at = live.has(r.id) ? live.get(r.id) : r.at
    return at !== undefined && at < now - checkpointMaxAge
  })
  const discard = new Set(expired)
  const keep = repo.refs.filter(r => !discard.has(r))
  if (mode === 'inspect') {
    const bytes = await repo.size(repo.refs)
    return { bytes, reclaimable: expired.length ? bytes - await repo.size(keep) : 0 }
  }
  const byTurn = Map.groupBy(expired, r => r.id)
  const ids = [...byTurn.keys()]
  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize)
    await withRepository(cwd, () => repo.remove(batch.flatMap(id => byTurn.get(id)!)))
    const removed = batch.filter(id => live.has(id))
    if (removed.length) await evict(removed)
  }
  return { bytes: mode === 'reclaim' ? await repo.size(keep) : 0, reclaimable: 0 }
}
