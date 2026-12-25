#!/usr/bin/env node
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { domain, identity, install, label, loaded, locations, resources, run, verify, waitForIdle } from './install.mjs'

// launchctl displays application.<CFBundleIdentifier>.<instance> for the GUI job.
const legacyLabel = 'application.com.clef.desktop'
const oldId = legacyLabel.slice('application.'.length)
const previewId = 'com.clef.next'
const newId = 'com.clef.app'
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

export function legacyServices(table, repo = resolve(import.meta.dirname, '..')) {
  const entries = new Map()
  for (const line of table.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(\S*\/node|node)\s+(.+?\.mjs)(?:\s|$)/.exec(line)
    if (!m || Number(m[1]) !== process.getuid()) continue
    const path = m[5]
    if (path === join(repo, 'monitor/server.mjs') || path === join(repo, 'mcp/server.mjs') ||
      /^\/(?:private\/)?(?:tmp|var\/folders\/[^/]+\/[^/]+\/T)\/clef-release-ci[.\w-]+\/(?:[^/]+\/)*monitor\/server\.mjs$/.test(path)) {
      entries.set(Number(m[2]), m.slice(3).join(' '))
    }
  }
  return entries
}

function processes() {
  return legacyServices(run('/bin/ps', ['-axww', '-o', 'uid=,pid=,lstart=,command=']))
}

async function quit(app, id) {
  const command = join(app, 'Contents/MacOS/')
  const running = () => run('/bin/ps', ['-axww', '-o', 'comm=']).split('\n').some(p => p.trim().startsWith(command))
  if (!running()) return
  run('/usr/bin/osascript', ['-e', 'tell application id "' + id + '" to quit'])
  for (let i = 0; i < 100 && running(); i++) await wait(100)
  if (running()) throw Error('旧应用尚未退出，请稍后重跑')
}

function editClients(home, app, data, date) {
  const claude = join(home, '.claude.json')
  const codex = join(home, '.codex/config.toml')
  const node = join(resources(app), 'node-runtime/bin/node')
  const args = [join(resources(app), 'clefd/mcp.js')]
  let json
  try { json = JSON.parse(existsSync(claude) ? readFileSync(claude, 'utf8') : '{}') }
  catch { throw Error('无法读取 Claude 配置') }
  json.mcpServers ??= {}
  delete json.mcpServers['clef-next']
  json.mcpServers.clef = { type: 'stdio', command: node, args, env: { CLEF_DATA_DIR: data, CLEF_CALLER: 'claude' } }
  const original = existsSync(codex) ? readFileSync(codex, 'utf8') : ''
  let skip = false
  const keep = original.split('\n').filter(line => {
    if (/^# clef:(?:begin|end)\s*$/.test(line)) return false
    if (/^\s*\[/.test(line)) skip = /^\s*\[\s*mcp_servers\s*\.\s*(?:clef|"clef"|'clef')\s*(?:\.|\])/.test(line)
    return !skip
  }).join('\n').trimEnd()
  const toml = [keep, '# clef:begin', '[mcp_servers.clef]', 'command = ' + JSON.stringify(node),
    'args = ' + JSON.stringify(args), 'tool_timeout_sec = 43200', '[mcp_servers.clef.env]',
    'CLEF_DATA_DIR = ' + JSON.stringify(data), 'CLEF_CALLER = "codex"', '# clef:end', ''].join('\n')
  const edits = [[claude, JSON.stringify(json, null, 2) + '\n'], [codex, toml]]
  for (const [file] of edits) {
    const backup = file + '.bak-clef-switch-' + date
    if (existsSync(file) && !existsSync(backup)) copyFileSync(file, backup, constants.COPYFILE_EXCL)
  }
  for (const [file, value] of edits) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file + '.clef-switch', value, { mode: 0o600 })
    renameSync(file + '.clef-switch', file)
  }
}

const mac = { run, loaded, verify, waitForIdle, identity, quit, processes, stop: pid => process.kill(pid, 'SIGTERM') }
export async function switchFromLegacy(paths, flags, system = mac) {
  const { home, data, applications, agents, source } = paths
  const dry = flags.includes('--dry-run')
  const log = text => console.log((dry ? '[预演] ' : '') + text)
  const app = join(applications, 'Clef.app')
  const state = join(data, '.switch-date')
  const date = existsSync(state) ? readFileSync(state, 'utf8').trim() : new Date().toLocaleDateString('sv-SE')
  const archive = join(home, 'Clef-1.x-archive-' + date)
  function move(path) {
    if (existsSync(path)) {
      mkdirSync(archive, { recursive: true, mode: 0o700 })
      renameSync(path, join(archive, path.split('/').at(-1)))
    }
  }
  if (flags.includes('--remove-next')) {
    const next = join(applications, 'Clef Next.app')
    const oldData = join(dirname(data), 'Clef Next')
    const marker = join(data, '.migrated-v4')
    system.verify(app)
    if (!system.loaded(label) || !existsSync(join(data, 'com.clef.clefd.sock')) ||
      (existsSync(oldData) && (!existsSync(marker) || readFileSync(marker, 'utf8') !== '4.1\n'))) throw Error('请先完成迁移并启动新版引擎')
    if (existsSync(next) && system.identity(next) !== previewId) throw Error('预览版标识不匹配')
    const labels = new Set([...readdirSync(agents).map(f => f.replace(/\.plist$/, '')),
      ...system.run('/bin/launchctl', ['list']).split('\n').map(line => line.split(/\s+/).at(-1))]
      .filter(name => /^com\.clef\.next\.clefd\.v\d+$/.test(name)))
    log('退出预览版，卸载 ' + [...labels].join(' ') + '，归档数据至 ' + archive)
    if (dry) return
    if (existsSync(next)) await system.quit(next, previewId)
    for (const name of labels) {
      if (system.loaded(name)) system.run('/bin/launchctl', ['bootout', domain + '/' + name])
      rmSync(join(agents, name + '.plist'), { force: true })
    }
    if (existsSync(next)) rmSync(next, { recursive: true })
    move(oldData)
    return
  }
  const staged = join(applications, '.Clef-1.x-switch.app')
  const legacy = path => {
    if (system.identity(path) !== oldId) return false
    const version = system.run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(path, 'Contents/Info.plist')])
    return version.startsWith('1.')
  }
  const id = existsSync(app) ? system.identity(app) : undefined
  if (id && id !== newId && !legacy(app)) throw Error('未授权的 App 标识 ' + id + '，已停止切换')
  if (existsSync(staged) && !legacy(staged)) throw Error('待注销应用标识不匹配')
  system.verify(id === newId ? app : source)
  const registered = system.processes()
  log('核对 ' + (id ?? '未安装') + '，退出并移出旧版，核对服务 PID ' + [...registered.keys()].join(', ') + '，注销旧 URL 注册')
  log('归档 ~/.clef 到 ' + archive + '，备份 Claude 和 Codex 配置并更新 MCP')
  log('安装 ' + app + '，启动 ' + label + '，等待首次迁移并打开应用')
  if (dry) return
  if (!existsSync(state)) {
    mkdirSync(data, { recursive: true, mode: 0o700 })
    writeFileSync(state, date, { mode: 0o600 })
  }
  if (id === oldId) {
    await system.quit(app, oldId)
    if (!legacy(app)) throw Error('旧版标识已改变')
    renameSync(app, staged)
  }
  for (const [pid, owner] of registered) {
    if (system.processes().get(pid) === owner) system.stop(pid)
  }
  for (let i = 0; i < 100 && system.processes().size; i++) await wait(100)
  if (system.processes().size) throw Error('旧服务尚未退出，请核对后重跑')
  if (existsSync(staged)) {
    system.run(lsregister, ['-u', staged])
    if (!legacy(staged)) throw Error('待删除标识不匹配')
    rmSync(staged, { recursive: true })
  }
  move(join(home, '.clef'))
  editClients(home, app, data, date)
  await install(paths, system)
}

if (import.meta.main) {
  const flags = process.argv.slice(2)
  if (flags.some(value => !['--dry-run', '--remove-next'].includes(value))) throw Error('用法 switch-from-legacy.mjs [--dry-run] [--remove-next]')
  await switchFromLegacy(locations(resolve('/private/tmp/clef-release/Clef.app')), flags)
}
