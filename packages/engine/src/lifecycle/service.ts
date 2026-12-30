import { ServiceDrained } from '@clef/contracts'
import { mkdtempDisposable, copyFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OutputStore } from '@clef/output'
import { openStore } from '@clef/store'
import { releaseSeries, buildNumber, dataDirectory } from '@clef/product'
import { watchService } from '@clef/updater/client'
import { runtimeVersion, supervise, type RuntimeStatus } from '@clef/updater'
import { connectUnix, listenUnix, localSocketPath } from '@clef/wire'
import { connectHost } from '../host.ts'
import { gitWorkspace } from '../commands/workspace.ts'
import { startEngine } from '../server.ts'
import { trialPrefix } from '../temp.ts'
import { migrateLegacy } from './migrate.ts'
import { isolateGemini } from '../provider-admin/cli.ts'
import { providerKeys } from './keys.ts'

// Only the disposable copy is migrated. The real address is bound, but there
// is no command handler, effect executor or access to the live workspace.
async function trial(data: string, snapshot: string) {
  await using scratch = await mkdtempDisposable(trialPrefix())
  const db = join(scratch.path, 'clef.sqlite')
  await copyFile(snapshot, db)
  const store = await openStore(scratch.path)
  await store.close()
  using check = new DatabaseSync(db, { readOnly: true })
  if (check.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('数据库检查失败')
  const socket = await listenUnix(localSocketPath(data), {
    onSession: link => link.close(), onMessage() {},
  })
  try {
    // Starts the packaged host (including node-pty) and negotiates through drained.
    const host = await connectHost(new OutputStore(scratch.path, 0), scratch.path)
    await host.close()
  } finally {
    await socket.close()
  }
}

async function writer(data: string, version: string) {
  // Git and other children must not inherit the gateway key during recovery.
  delete process.env.AGY_LLM_GATEWAY_API_KEY
  delete process.env.MallocSpaceEfficient
  isolateGemini()
  const engine = await startEngine(data, undefined, providerKeys(data), {
    workspace: gitWorkspace(data), gitCheckpointCleanup: data === dataDirectory(homedir()),
  }, true)
  const report = () => process.send!({ version, series: releaseSeries, buildNumber, ...engine.status() } satisfies RuntimeStatus)
  async function close(drain: boolean) {
    process.off('disconnect', disconnected)
    if (drain) await engine.drain()
    engine.listeners?.delete(report)
    await engine.close()
    if (process.connected) process.disconnect()
  }
  const disconnected = () => { void close(false) }
  process.once('disconnect', disconnected)
  process.on('message', command => {
    if (command === 'handover') return void engine.handover()
    if (command === 'activate') {
      void engine.activate().then(() => {
        engine.listeners.add(report)
        report()
        process.send!('active')
      })
    } else void close(command === 'drain')
  })
  report()
}

export async function runService(data: string, entry: string) {
  const [, , mode, path, expected] = process.argv
  if (mode === '--drain-for-install') {
    const link = await connectUnix(path, {
      onMessage(value) {
        if (ServiceDrained.safeParse(value).success)
          process.stdout.write('drained\n')
      },
    })
    process.stdin.resume()
    process.stdin.once('end', () => link.close())
    link.send({type:'service.drain'})
    await link.closed
    process.stdin.destroy()
    return
  }
  if (mode === '--verify-runtime') {
    const version = await runtimeVersion(entry)
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { stop.close(); reject(Error('服务未就绪')) }, 5000)
      const stop = watchService(data, value => {
        clearTimeout(timeout)
        stop.close()
        if (value.version !== version || value.series !== releaseSeries || value.buildNumber !== buildNumber ||
            value.oldHostDraining || value.phase === 'rejected') return reject(Error('运行构建不一致'))
        process.stdout.write(JSON.stringify({ version, series: releaseSeries, buildNumber }))
        resolve()
      }, (ms, callback) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer) })
    })
  }
  if (mode === '--trial') {
    if (await runtimeVersion(entry) !== expected) throw new Error('试运行版本不一致')
    return trial(data, path)
  }
  if (mode === '--writer') return writer(data, await runtimeVersion(entry))
  await migrateLegacy(data)
  if (mode === '--migrate') return
  const service = await supervise(data, entry)
  process.stdout.write(JSON.stringify({ type: 'listening', path: service.path }) + '\n')
  const stop = () => { void service.close() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
