import { lstat, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { git } from './git.ts'
import { withShadow } from './index.ts'

const maxBytes = 512 * 1024 * 1024
const maxAge = 14 * 24 * 60 * 60 * 1000
const minKeep = 20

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
      await run(['update-ref', '--stdin'], names.map(name => 'delete ' + name + '\n').join(''))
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
    if (!live.has(id)) expired.push(id)
    else if (live.get(id) !== undefined) completed.push(id)
  }
  completed.sort((a, b) => live.get(a)! - live.get(b)!)
  let start = 0
  while (start < completed.length - minKeep && live.get(completed[start])! < now - maxAge) {
    expired.push(completed[start++])
  }
  return { expired, completed: completed.slice(start) }
}

export function inspectShadowRepo(shadow: string, readLiveTurns: ReadLiveTurns, now: number) {
  return withShadow(shadow, async () => {
    const repo = await refsOf(shadow)
    if (!repo) return { bytes: 0, reclaimable: 0 }
    const { expired } = candidates(repo.refs.keys(), readLiveTurns(), now)
    const bytes = await directoryBytes(shadow)
    let reclaimable = Math.max(0, bytes - maxBytes)
    if (!repo.all.size) reclaimable = bytes
    else if (expired.length) {
      // Only count objects unreachable from every retained ref.
      const discard = new Set(expired.flatMap(id => repo.refs.get(id)!))
      const revisions = [...repo.all].map(ref => discard.has(ref) ? ref : '^' + ref)
      const size = await repo.run(['rev-list', '--objects', '--disk-usage', '--stdin'], revisions.join('\n') + '\n')
      reclaimable = Math.max(reclaimable, Number(size), discard.size * 41)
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
    return { bytes, reclaimable: Math.max(0, bytes - maxBytes), evictedTurnIds }
  })
}
