import fs, { constants, type FSWatcher } from 'node:fs'
import { open, readFile, rename, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { configSchema, defaults, requestSchema } from './schema.ts'

export async function readRequest(path: string) {
  await using file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const stat = await file.stat()
  if (!stat.isFile() || stat.size > 65536) throw Error('无效的请求文件')
  const buffer = Buffer.alloc(stat.size)
  await file.read(buffer, 0, stat.size, 0)
  const request = requestSchema.parse(JSON.parse(buffer.toString()))
  if (basename(path) !== request.id + '.json') throw Error('请求 ID 与文件名不匹配')
  await file.chmod(0o600)
  return request
}

export async function readConfig(path: string) {
  try { return configSchema.parse(JSON.parse(await readFile(path, 'utf8'))) }
  catch { return defaults }
}

export async function atomicJson(path: string, value: unknown) {
  const tmp = path.slice(0, -5) + '.tmp'
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 })
  await rename(tmp, path)
}

export function inboxWatcher(path: string, scan: () => void | Promise<void>) {
  let watcher: FSWatcher | undefined
  let timer: NodeJS.Timeout | undefined
  let scanning = false
  let pending = false
  function schedule(delay: number) {
    clearTimeout(timer)
    if (scanning) pending = true
    else if (delay) timer = setTimeout(run, delay).unref()
    else void run()
  }
  async function run() {
    scanning = true
    pending = false
    try { await scan() }
    finally {
      scanning = false
      // macOS can miss deliveries before the directory watch becomes active.
      if (watcher) schedule(pending ? 50 : 2000)
    }
  }
  function stop() {
    clearTimeout(timer)
    pending = false
    watcher?.close()
    watcher = undefined
  }
  function start() {
    stop()
    watcher = fs.watch(path, { persistent: false }, () => schedule(50))
    watcher.once('error', start)
    schedule(0)
  }
  return { start, stop }
}
