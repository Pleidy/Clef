import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'

// The packaged installer is standalone. Use the exact job label shipped with the engine.
const job = join(import.meta.dirname, 'launchd.plist')
export const label = existsSync(job)
  ? execFileSync('/usr/bin/plutil', ['-extract', 'Label', 'raw', '-o', '-', job], { encoding: 'utf8' }).trim()
  : 'com.clef.clefd.v' + (await import('../packages/contracts/src/version.ts')).PROTOCOL_VERSION
const protocol = Number(/^com\.clef\.clefd\.v(\d+)$/.exec(label)?.[1])
if (!Number.isSafeInteger(protocol) || protocol < 4) throw Error('无效的本机引擎服务标识')
const previous = Array.from({ length: protocol - 4 }, (_, i) => 'com.clef.clefd.v' + (i + 4))
export const resources = app => join(app, 'Contents/Resources')
export const domain = 'gui/' + process.getuid()
export const run = (exe, args) => execFileSync(exe, args, { encoding: 'utf8', stdio: 'pipe' }).trim()
export const loaded = name => spawnSync('/bin/launchctl', ['print', domain + '/' + name], { stdio: 'ignore' }).status === 0
const field = (app, name) => run('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', join(app, 'Contents/Info.plist')])
export const identity = app => field(app, 'CFBundleIdentifier')
const version = app => field(app, 'CFBundleShortVersionString')
export const verify = app => {
  if (identity(app) !== 'com.clef.app') throw Error('安装包标识不匹配')
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
}

export function locations(source) {
  const home = homedir()
  return { home, source, applications: '/Applications', data: join(home, 'Library/Application Support/Clef'),
    agents: join(home, 'Library/LaunchAgents') }
}

export function release(app) {
  const series = (() => { try { return field(app, 'ClefReleaseSeries') } catch { return '' } })()
  return { series, version: version(app), build: series && Number(field(app, 'CFBundleVersion')) }
}
export function newer(source, current) {
  if (source.series === 'r2') {
    if (!Number.isSafeInteger(source.build) || source.build < 1) throw Error('无效构建号')
    if (current.series === 'r2') return source.build > current.build
    if (!current.series && /^2\.\d+\.\d+$/.test(current.version)) return true
    throw Error('检测到历史版或其他系列，请先单独迁移数据')
  }
  if (current.series || source.series) throw Error('发布系列不兼容')
  return source.version.localeCompare(current.version, 'en', { numeric: true }) > 0
}
function shouldInstall(app, source) {
  if (!existsSync(app)) return true
  if (app === source) return false
  return newer(release(source), release(app))
}
function verifyRuntime(app, data) {
  const res = resources(app)
  const runtime = JSON.parse(execFileSync(join(res, 'node-runtime/bin/node'), [join(res, 'clefd/index.js'), '--verify-runtime'],
    { env: { ...process.env, CLEF_DATA_DIR: data }, timeout: 8000, encoding: 'utf8' }))
  const expected = release(app)
  if (runtime.version !== expected.version || runtime.series !== expected.series || runtime.buildNumber !== expected.build) throw Error('引擎与安装包不一致')
}
async function snapshot(data, dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const name of ['settings.json', 'phones.json', 'phone-https.json']) {
    if (existsSync(join(data, name))) copyFileSync(join(data, name), join(dir, name))
  }
  if (existsSync(join(data, 'clef.sqlite'))) {
    using db = new DatabaseSync(join(data, 'clef.sqlite'), { readOnly: true })
    await backup(db, join(dir, 'clef.sqlite'))
  }
}

export function installApp({ applications, source }, system = { run, verify }, beforeSwap = () => {}) {
  const app = join(applications, 'Clef.app')
  const installed = existsSync(app)
  if (installed) system.verify(app)
  const changed = shouldInstall(app, source)
  if (changed) {
    system.verify(source)
    const stage = join(applications, '.Clef-install-' + crypto.randomUUID() + '.app')
    system.run('/usr/bin/ditto', [source, stage])
    system.verify(stage)
    if (installed) {
      beforeSwap(stage)
      // RENAME_SWAP exchanges the two bundles on the same volume atomically.
      system.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `function run([stage, app]) {
        ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]])
        if ($.renamex_np(stage, app, 2)) throw Error("Clef.app swap failed")
      }`, stage, app])
      return { app, changed, previousBundle: stage }
    } else renameSync(stage, app)
  }
  return { app, changed }
}

export async function waitForIdle(data, timeoutMs = 300_000, confirmations = 1) {
  if (!existsSync(join(data, 'clef.sqlite'))) return
  const deadline = Date.now() + timeoutMs
  using db = new DatabaseSync(join(data, 'clef.sqlite'), { readOnly: true })
  const busy = db.prepare(`SELECT count(*) AS n FROM projections WHERE key LIKE 'turn/%' AND
    (json_extract(state, '$.turn.endedAt') IS NULL OR json_extract(state, '$.turn.checkpoint') = 'pending')`)
  console.log('Waiting for turns and checkpoints:', busy.get().n)
  let idle = 0
  while (true) {
    idle = busy.get().n ? 0 : idle + 1
    if (idle === confirmations) return
    if (Date.now() >= deadline) throw Error('仍有 ' + busy.get().n + ' 个轮次或检查点，请空闲后重试。未中断任务。')
    await wait(3000)
  }
}

// Keep the writer stopped until launchd takes over or the installer aborts.
async function drain(app, data) {
  // Pre-v17 supervisors cannot negotiate a drain. Stop their job before
  // taking a snapshot, then fail closed if a turn raced the first idle check.
  const fixed = join(data, 'com.clef.update.sock')
  const control = existsSync(fixed) ? fixed : join(data, 'com.clef.update.v'+protocol+'.sock')
  if (!existsSync(control)) {
    const old=previous.filter(loaded)
    if (old.length!==1 || loaded(label)) throw Error('无法确定旧引擎，已暂停安装')
    await waitForIdle(data)
    const target=domain+'/'+old[0]
    const plist=join(locations(app).agents,old[0]+'.plist')
    if (!existsSync(plist)) throw Error('未找到原服务配置')
    run('/bin/launchctl',['bootout',target])
    try {
      for (let i=0;loaded(old[0]) || existsSync(join(data,old[0]+'.sock'));i++) {
        if (i>=600) throw Error('旧引擎尚未退出')
        await wait(100)
      }
      await waitForIdle(data,0)
      return {release() {
        if (!loaded(label) && !loaded(old[0]) && existsSync(plist)) run('/bin/launchctl',['bootstrap',domain,plist])
      },check(){ if (loaded(old[0])) throw Error('旧引擎已恢复，取消切换') }}
    } catch(error) {
      if (!loaded(old[0])) run('/bin/launchctl',['bootstrap',domain,plist])
      throw error
    }
  }
  const res = resources(app)
  const child = spawn(join(res,'node-runtime/bin/node'),[join(res,'clefd/index.js'),'--drain-for-install',control],
    {env:{...process.env,CLEF_DATA_DIR:data},stdio:['pipe','pipe','inherit']})
  try {
    await new Promise((resolve,reject) => {
      const timer=setTimeout(()=>reject(Error('等待引擎排空超时')),300000)
      child.once('error',error=>{clearTimeout(timer);reject(error)})
      child.once('exit',()=>{clearTimeout(timer);reject(Error('未能冻结旧引擎，安装已暂停'))})
      child.stdout.once('data',chunk=>{
        clearTimeout(timer)
        if (String(chunk).trim()==='drained') resolve()
        else reject(Error('无效的排空响应'))
      })
    })
    return {release:()=>child.stdin.end(),check(){
      if (child.exitCode!==null || child.signalCode) throw Error('引擎排空锁已失效')
    }}
  } catch(error) { child.stdin.end(); throw error }
}

const installer = { run, loaded, verify, waitForIdle, verifyRuntime, drain }

export async function install(paths, system = installer) {
  let lease
  try {
    return await switchApp(paths,system,async () => {
      if (system.drain) lease=await system.drain(paths.source,paths.data)
      await system.waitForIdle?.(paths.data)
      return () => {
        lease?.check()
      }
    })
  } finally { lease?.release() }
}

async function switchApp(paths, system, freeze) {
  const { data, agents } = paths
  const destination = join(paths.applications, 'Clef.app')
  system.verify(paths.source)
  if (existsSync(destination)) system.verify(destination)
  const restart = system.loaded(label)
  const marker = join(data, 'activation-pending.json')
  const snapshots = join(data, 'snapshots')
  const recovering = existsSync(marker)
  const changed = shouldInstall(destination, paths.source)
  if (restart && !changed && !recovering) {
    try { system.verifyRuntime?.(destination, data); return } catch { /* resume an interrupted activation */ }
  }
  const switching = previous.some(system.loaded)
  if (switching && !changed) throw Error('跨协议安装必须替换应用，请使用更高构建号的安装包')
  const checkLease = restart || switching ? await freeze() : undefined
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const record = recovering ? JSON.parse(readFileSync(marker, 'utf8')) :
    { id: crypto.randomUUID(), phase: 'prepared', version: version(paths.source), release: release(paths.source) }
  if (JSON.stringify(record.release) !== JSON.stringify(release(paths.source)) || record.version !== version(paths.source) || !/^[a-f0-9-]{36}$/.test(record.id)) throw Error('请先恢复未完成的安装')
  function mark(phase) {
    record.phase = phase
    writeFileSync(marker + '.part', JSON.stringify(record), { mode: 0o600 })
    renameSync(marker + '.part', marker)
  }
  if (!recovering) {
    await snapshot(data, join(snapshots, record.id))
    mark('prepared')
  }
  checkLease?.()
  const { app } = installApp(paths, system, stage => {
    checkLease?.()
    record.previousBundle = stage
    mark('swapping')
  })
  mark('activating')
  if (restart || switching) {
    console.log('Restarting', label)
    system.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('AppKit')
      for (const app of ObjC.unwrap($.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.clef.app'))) {
        app.terminate
        for (let i = 0; !app.isTerminated; i++) {
          if (i >= 600) throw Error('桌面退出超时，请关闭应用后重试')
          $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
        }
      }
    `])
  }
  if (restart) {
    const target = domain + '/' + label
    system.run('/bin/launchctl', ['kill', 'SIGTERM', target])
    for (let n = 0; /^\s*pid = /m.test(system.run('/bin/launchctl', ['print', target])); n++) {
      if (n >= 600) throw Error('服务退出超时，稍后重试')
      await wait(100)
    }
    system.run('/bin/launchctl', ['kickstart', target])
  } else {
    const res = resources(app)
    mkdirSync(agents, { recursive: true })
    mkdirSync(data, { recursive: true, mode: 0o700 })
    const file = join(agents, label + '.plist')
    const xml = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const template = readFileSync(join(res, 'clefd/launchd.plist'), 'utf8')
    writeFileSync(file + '.new', template.replaceAll('@RESOURCES@', () => xml(res)).replaceAll('@DATA@', () => xml(data)))
    system.run('/usr/bin/plutil', ['-lint', file + '.new'])
    renameSync(file + '.new', file)
    for (const name of previous) {
      if (system.loaded(name)) {
        await system.run('/bin/launchctl', ['bootout', domain + '/' + name])
        for (let n = 0; existsSync(join(data, name + '.sock')); n++) {
          if (n >= 600) throw Error('旧服务仍在运行，请稍后重试')
          await wait(100)
        }
      }
      // Keep the prior plist available for recovery until verification.
    }
    await system.run('/bin/launchctl', ['bootstrap', domain, file])
  }
  // The supervisor publishes the engine socket only after migration and writer startup.
  const socket = join(data, 'com.clef.clefd.sock')
  for (let i = 0; !existsSync(socket) && i < 1200; i++) await wait(100)
  if (!existsSync(socket)) throw Error('引擎尚未就绪，请检查迁移与服务状态后重跑')
  system.verifyRuntime?.(app, data)
  if (switching) for (const name of previous) {
    if (!system.loaded(name)) rmSync(join(agents,name+'.plist'),{force:true})
  }
  system.run('/usr/bin/open', [app])
  mark('verified')
  try {
    rmSync(marker)
    if (lstatSync(snapshots).isDirectory()) {
      for (const entry of readdirSync(snapshots, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(entry.name)) {
          rmSync(join(snapshots, entry.name), { recursive: true })
        }
      }
    }
  } catch {
    console.warn('安装已成功，快照清理未完成，下次安装时重试')
  }
  if (record.previousBundle) rmSync(record.previousBundle, { recursive: true, force: true })
  console.log('Ready', label, 'desktop opened')
}

export async function activate(paths, job, system = installer) {
  try {
    await system.waitForIdle(paths.data, 12 * 60 * 60 * 1000, 2)
    await install(paths, system)
    const build = job.slice('com.clef.activate.'.length).replace('.', '-')
    if (paths.source === join(paths.data, 'updates', build, 'Clef.app')) rmSync(paths.source, { recursive: true })
  } finally {
    system.run('/bin/launchctl', ['bootout', domain + '/' + job])
  }
}

if (import.meta.main) {
  const paths = locations(resolve(import.meta.dirname, '../../..'))
  const [, , mode, job] = process.argv
  if (mode === '--activation-job' && /^com\.clef\.activate\.r2\.\d+$/.test(job)) await activate(paths, job)
  else await install(paths)
}
