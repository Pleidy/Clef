import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { launchAgentLabel, socketName } from '../apps/desktop/src/resources.ts'
import { clefdPlist } from '../apps/desktop/src/main/launchd.ts'
import { migrateLegacy } from '../packages/engine/src/lifecycle/migrate.ts'
import { macKeychain, keychainServices } from '../packages/keychain/src/index.ts'
import { migrate } from '../packages/store/src/schema.ts'
import { dataDirectory } from '../packages/product/src/index.ts'
import manifest from '../package.json' with { type: 'json' }
import { activationJob, scheduleActivation } from './activate.mjs'
import { activate, domain, identity, install, label, resources, run, newer } from './install.mjs'
import { legacyServices, switchFromLegacy } from './switch-from-legacy.mjs'

it.runIf(process.platform === 'darwin')('rehearses a failed switch, restart, online WAL and private keychain migration, then preview removal', async () => {
  using dir = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'switch-'))
  const home = dir.path
  const applications = join(home, 'Applications')
  const app = join(applications, 'Clef.app')
  const agents = join(home, 'Library/LaunchAgents')
  const source = join(home, 'release/Clef.app')
  const data = dataDirectory(home)
  const paths = { home, applications, agents, data, source }
  const previous = data + ' Next'
  const preview = join(applications, 'Clef Next.app')
  const put = (file, text) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text, { mode: 0o600 })
  }
  const read = file => readFileSync(file, 'utf8')
  const bundle = (path, id) => put(join(path, 'Contents/Info.plist'), JSON.stringify({ CFBundleIdentifier: id, CFBundleShortVersionString: '1.1.5' }))
  bundle(source, 'com.clef.app')
  bundle(preview, 'com.clef.next')
  bundle(app, 'other.app')
  put(join(resources(source), 'clefd/launchd.plist'), clefdPlist('@RESOURCES@', '@DATA@'))
  const job = 'com.clef.next.clefd.v3'
  put(join(agents, job + '.plist'), job)
  put(join(home, '.clef/history'), 'history')
  put(join(home, '.clef/codex-home/sessions/rollout.jsonl'), '{}')
  put(join(previous, 'scratch/task/work.txt'), 'work')
  put(join(previous, 'checkpoints/hash/HEAD'), 'ref: refs/heads/main')
  put(join(previous, 'commands/output'), 'test result')
  const claude = join(home, '.claude.json')
  const codex = join(home, '.codex/config.toml')
  const oldJson = '{"mcpServers":{"clef":{},"clef-next":{},"other":{"command":"keep"}}}'
  const oldToml = '[mcp_servers.clef]\ncommand = "old"\n[mcp_servers.clef.env]\nold = "old"\n[projects.demo]\nname = "keep"\n'
  put(claude, oldJson)
  put(codex, oldToml)
  const ref = { service: 'com.clef.next.provider', account: 'model' }
  put(join(previous, 'settings.json'), JSON.stringify({ providerKeys: { model: ref }, customProviders: [{ id: 'model', modelProfiles: [{ model: 'local' }] }] }))
  put(join(previous, 'phones.json'), JSON.stringify({ host: 'mac', devices: [{ deviceId: 'phone', status: 'active' }] }))
  put(join(previous, 'relay-devices.json'), JSON.stringify({ devices: [{ keyRef: { service: 'com.clef.next.device', account: 'mac/phone' } }] }))
  put(join(previous, 'providers/codex/models_cache.json'), '[]')
  using live = new DatabaseSync(join(previous, 'clef-next.sqlite'))
  migrate(live)
  live.exec("PRAGMA journal_mode=WAL; CREATE TABLE demo(id INTEGER); INSERT INTO demo VALUES(42)")
  const turn = { workspaceId: join(previous, 'scratch/task'), shadow: join(previous, 'checkpoints/hash'), input: previous + '/keep' }
  live.prepare("INSERT INTO events(run_id,session_id,type,payload) VALUES ('r','s','turnChanged',?)").run(JSON.stringify({ turn }))
  live.prepare("INSERT INTO projections(key,state) VALUES ('turn/t',?)").run(JSON.stringify({ turn }))
  const chainFile = join(home, 'private.keychain-db')
  const profile = '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ' +
    JSON.stringify(home) + ') (literal "/dev/null"))'
  const safe = command => execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/security', '-i'],
    { input: command + ' ' + JSON.stringify(chainFile) + '\n', stdio: 'pipe' })
  const searchList = () => run('/usr/bin/security', ['list-keychains'])
  const before = searchList()
  safe('create-keychain -p ' + randomUUID())
  try {
    const chain = macKeychain(chainFile)
    const keys = []
    for (const [kind, account] of [['provider', 'model'], ['relay', 'mac'], ['device', 'mac/phone']]) {
      const secret = randomUUID()
      const encoded = Buffer.from(account).toString('base64url')
      safe('add-generic-password -s com.clef.next.' + kind + ' -a ' + encoded + ' -w b64:' + Buffer.from(secret).toString('base64'))
      keys.push({ kind, account, encoded, secret })
    }
    const row = (pid, path) => process.getuid() + ' ' + pid + ' Sun Dec 13 12:34:56 2026 /local/bin/node ' + path
    const repo = join(home, 'Test Repo')
    const table = [row(11, join(repo, 'mcp/server.mjs')), row(12, join(repo, 'monitor/server.mjs')),
      row(13, '/private/tmp/clef-release-ci.fake/monitor/server.mjs'), row(14, '/tmp/not-clef/monitor/server.mjs')].join('\n')
    const pids = legacyServices(table, repo)
    expect([...pids.keys()]).toEqual([11, 12, 13])
    const jobs = new Set([job])
    const calls = []
    let interrupt = true
    const system = {
      identity, verify(path) { expect(identity(path)).toBe('com.clef.app') },
      loaded: name => jobs.has(name), processes: () => new Map(pids),
      stop(pid) { calls.push(pid); pids.delete(pid) },
      quit(path) { calls.push(path) },
      run(exe, args) {
        if (exe === '/bin/launchctl' && args[0] === 'list') return [...jobs].join('\n')
        expect(exe.startsWith('/')).toBe(true)
        if (exe === '/usr/bin/plutil') return run(exe, args)
        calls.push(args[0])
        if (exe === '/usr/bin/ditto') {
          if (interrupt) throw Error('simulated interruption')
          cpSync(args[0], args[1], { recursive: true })
        }
        if (args[0] === 'bootstrap') return migrateLegacy(data, chainFile).then(() => {
          jobs.add(label)
          put(join(data, socketName), '')
        })
        if (args[0] === 'bootout') jobs.delete(args[1].split('/').at(-1))
      },
    }
    const execute = (...flags) => switchFromLegacy(paths, flags, system)
    await expect(execute()).rejects.toThrow('未授权')
    bundle(app, 'com.clef.desktop')
    await execute('--dry-run')
    expect(calls).toEqual([])
    expect(existsSync(data)).toBe(false)
    expect(read(claude)).toBe(oldJson)
    await expect(execute()).rejects.toThrow('simulated interruption')
    expect(calls.slice(0, 5)).toEqual([app, 11, 12, 13, '-u'])
    interrupt = false
    await execute()
    await execute()
    expect(identity(app)).toBe('com.clef.app')
    const date = read(join(data, '.switch-date'))
    const archive = join(home, 'Clef-1.x-archive-' + date)
    expect(read(join(archive, '.clef/history'))).toBe('history')
    expect(read(claude + '.bak-clef-switch-' + date)).toBe(oldJson)
    expect(read(codex + '.bak-clef-switch-' + date)).toBe(oldToml)
    expect(Object.keys(JSON.parse(read(claude)).mcpServers).sort()).toEqual(['clef', 'other'])
    expect(JSON.parse(read(claude)).mcpServers.clef.args[0]).toBe(join(resources(app), 'clefd/mcp.js'))
    expect(read(codex).match(/\[mcp_servers\.clef\]/g)).toHaveLength(1)
    expect(read(codex)).toContain('[projects.demo]')
    expect(read(codex)).not.toMatch(/^(?:command|old)\s*=\s*"old"/m)
    expect(read(join(agents, label + '.plist'))).toContain(join(resources(app), 'clefd/index.js'))
    using db = new DatabaseSync(join(data, 'clef.sqlite'))
    expect(db.prepare('SELECT id FROM demo').get().id).toBe(42)
    const moved = { ...turn, workspaceId: join(data, 'scratch/task'), shadow: join(data, 'checkpoints/hash') }
    expect(JSON.parse(db.prepare('SELECT payload FROM events').get().payload)).toEqual({ turn: moved })
    expect(JSON.parse(db.prepare('SELECT state FROM projections').get().state)).toEqual({ turn: moved })
    expect(read(join(moved.workspaceId, 'work.txt'))).toBe('work')
    expect(read(join(moved.shadow, 'HEAD'))).toContain('refs/heads/main')
    expect(read(join(data, 'commands/output'))).toBe('test result')
    expect(JSON.parse(read(join(data, 'settings.json'))).codexHistoryRoots).toEqual([join(archive, '.clef/codex-home')])
    expect(read(join(data, 'phones.json'))).toBe(read(join(previous, 'phones.json')))
    expect(read(join(data, 'providers/codex/models_cache.json'))).toBe('[]')
    expect(read(join(data, 'settings.json'))).toContain('com.clef.provider')
    expect(read(join(data, 'settings.json'))).toContain('modelProfiles')
    expect(read(join(data, 'relay-devices.json'))).toContain('com.clef.device')
    for (const { kind, account, encoded, secret } of keys) {
      expect(await chain.get({ service: keychainServices[kind], account }) === secret).toBe(true)
      const old = run('/usr/bin/security', ['find-generic-password', '-s', 'com.clef.next.' + kind, '-a', encoded, '-w', chainFile])
      expect(old === 'b64:' + Buffer.from(secret).toString('base64')).toBe(true)
    }
    put(join(data, 'settings.json'), '{}')
    await migrateLegacy(data, chainFile)
    expect(read(join(data, 'settings.json'))).toBe('{}')
    await execute('--remove-next', '--dry-run')
    expect(existsSync(preview)).toBe(true)
    await execute('--remove-next')
    await execute('--remove-next')
    expect([...jobs]).toEqual([label])
    expect(readdirSync(agents)).toEqual([label + '.plist'])
    expect(existsSync(preview) || existsSync(previous)).toBe(false)
    expect(existsSync(join(archive, 'Clef Next/settings.json'))).toBe(true)
  } finally {
    safe('delete-keychain')
    expect(searchList() === before).toBe(true)
  }
}, 30_000)

it('repairs an already migrated preview from the archive before marking it complete', async () => {
  using home = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'repair-'))
  const data = dataDirectory(home.path)
  const legacy = data + ' Next'
  const archive = join(home.path, 'Clef-1.x-archive-20261212')
  const codex = join(archive, '.clef/codex-home')
  const project = join(home.path, 'project')
  const marker = join(data, '.migrated-v4')
  for (const dir of [data, codex, project, join(legacy, 'scratch/a'), join(data, 'scratch/b')]) mkdirSync(dir, { recursive: true })
  writeFileSync(marker, '4\n')
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ codexHistoryRoots: [project], project: join(legacy, 'scratch/a') }))
  writeFileSync(join(legacy, 'scratch/a/file'), 'old')
  writeFileSync(join(data, 'scratch/b/file'), 'new')
  const git = (...args) => run('/usr/bin/git', ['-C', project, ...args])
  git('init', '-q')
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'base', '--allow-empty')
  const path = join(legacy, 'worktrees/branch')
  git('worktree', 'add', '-qb', 'branch', path)
  cpSync(join(legacy, 'worktrees'), join(data, 'worktrees'), { recursive: true })
  const source = join(archive, 'Clef Next')
  renameSync(legacy, source)
  using db = new DatabaseSync(join(data, 'clef.sqlite'))
  migrate(db)
  const task = { workspaceId: path, checkoutRoot: path, worktree: { path, project } }
  db.prepare("INSERT INTO projections(key,state) VALUES ('task/a',?), ('turn/t',?)")
    .run(JSON.stringify({ task }), JSON.stringify({ turn: { workspaceId: join(legacy, 'scratch/a'), shadow: join(legacy, 'checkpoints/sha') } }))
  db.exec("INSERT INTO receipts VALUES ('op','s','digest','{}')")
  db.prepare("INSERT INTO outbox(id,operation_id,payload,state) VALUES ('e','op',?,'sent')").run(JSON.stringify(task))
  const state = key => JSON.parse(db.prepare('SELECT state FROM projections WHERE key=?').get(key).state)
  await expect(migrateLegacy(data)).rejects.toThrow('ENOENT')
  expect(readFileSync(marker, 'utf8')).toBe('4\n')
  expect(state('task/a').task).toEqual(task)
  mkdirSync(join(source, 'checkpoints/sha'), { recursive: true })
  await migrateLegacy(data)
  const moved = join(data, 'worktrees/branch')
  const expected = { workspaceId: moved, checkoutRoot: moved, worktree: { path: moved, project } }
  expect(state('task/a').task).toEqual(expected)
  expect(JSON.parse(db.prepare('SELECT payload FROM outbox').get().payload)).toEqual(expected)
  expect(state('turn/t').turn.shadow).toBe(join(data, 'checkpoints/sha'))
  expect(git('worktree', 'list', '--porcelain')).toContain('worktree ' + moved + '\n')
  expect(readFileSync(join(data, 'scratch/b/file'), 'utf8')).toBe('new')
  expect(readFileSync(marker, 'utf8')).toBe('4.1\n')
  expect(JSON.parse(readFileSync(join(data, 'settings.json')))).toEqual({
    codexHistoryRoots: [project, codex], project: join(data, 'scratch/a'),
  })
  const file = join(data, 'scratch/a/file')
  expect(readFileSync(file, 'utf8')).toBe('old')
  writeFileSync(file, 'updated')
  await migrateLegacy(data)
  expect(readFileSync(file, 'utf8')).toBe('updated')
})

it('recovers late preview results once and leaves sessions edited after the switch alone', async () => {
  using home = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'late-'))
  const data = dataDirectory(home.path)
  const archive = join(home.path, 'Clef-1.x-archive-20261212/Clef Next')
  for (const dir of [data, archive]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(data, '.migrated-v4'), '4.1\n')
  using db = new DatabaseSync(join(data, 'clef.sqlite'))
  using source = new DatabaseSync(join(archive, 'clef-next.sqlite'))
  migrate(db)
  migrate(source)
  const outcome = { work: 'succeeded', checks: 'passed', summary: 'report' }
  for (const id of ['running', 'interrupted', 'edited']) {
    const turn = { turnId: id, sessionId: id, attemptId: id }
    function add(store, key, event) {
      const json = JSON.stringify(event)
      const { lastInsertRowid } = store.prepare("INSERT INTO events(run_id,session_id,type,payload) VALUES ('run',?,?,?)")
        .run(id, event.type, json)
      store.prepare('INSERT INTO projections VALUES (?,?,?)').run(key, json, lastInsertRowid)
    }
    function deliver(store, deliveryId, result) {
      add(store, 'delivery/' + deliveryId, { type: 'delivered', operationId: deliveryId,
        delivery: { ...turn, deliveryId, kind: 'completion', outcome: result } })
      store.prepare("INSERT INTO deliveries(id,inbox,payload) VALUES (?,'run',?)")
        .run(deliveryId, JSON.stringify({ resultId: deliveryId, summary: result.summary, payload: { kind: result.work } }))
    }
    if (id === 'interrupted') deliver(db, 'local', { work: 'failed', summary: 'review' })
    add(db, 'turn/' + id, { type: 'turnChanged', at: 2, operationId: 'local',
      turn: { ...turn, status: id === 'interrupted' ? id : 'running' } })
    if (id === 'edited') add(db, 'session/' + id, { type: 'sessionChanged', session: { name: 'renamed' } })
    add(source, 'turn/' + id, { type: 'turnChanged', at: 4, turn: { ...turn, status: 'ended', endedAt: 3,
      checkpoint: 'committed', changes: { commit: 'abc' }, outcome, usage: { input: 42 } } })
    add(source, 'attempt/' + id, { type: 'attemptChanged', attempt: { artifacts: [] } })
    deliver(source, 'final-' + id, outcome)
  }
  await migrateLegacy(data)
  await migrateLegacy(data)
  const state = id => JSON.parse(db.prepare('SELECT state FROM projections WHERE key=?').get('turn/' + id).state).turn
  for (const id of ['running', 'interrupted']) {
    expect(state(id)).toMatchObject({ status: 'ended', outcome, changes: { commit: 'abc' }, usage: { input: 42 } })
  }
  expect(state('edited').status).toBe('running')
  expect(db.prepare("SELECT id,json_extract(payload,'$.summary') AS summary FROM deliveries ORDER BY seq").all())
    .toEqual([{ id: 'local', summary: 'report' }, { id: 'final-running', summary: 'report' }])
})

it('keeps the versioned service label and fixed readiness socket', () => {
  expect(label).toBe(launchAgentLabel)
  expect(socketName).toBe('com.clef.clefd.sock')
})

it.runIf(process.platform === 'darwin')('replaces the v7 bundle and LaunchAgent before starting the current engine', async () => {
  using home = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'upgrade-'))
  const applications = join(home.path, 'Applications')
  const app = join(applications, 'Clef.app')
  const source = join(home.path, 'release/Clef.app')
  const agents = join(home.path, 'Library/LaunchAgents')
  const data = dataDirectory(home.path)
  const old = 'com.clef.clefd.v7'
  const template = clefdPlist('@RESOURCES@', '@DATA@')
  for (const dir of [agents, data, join(resources(app), 'clefd'), join(resources(source), 'clefd')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(app, 'Contents/Info.plist'), JSON.stringify({ CFBundleShortVersionString: '2.1.1' }))
  writeFileSync(join(source, 'Contents/Info.plist'), JSON.stringify({ CFBundleShortVersionString: '1.0.0', ClefReleaseSeries: 'r2', CFBundleVersion: '10000' }))
  writeFileSync(join(resources(app), 'clefd/launchd.plist'), template.replace(label, old))
  writeFileSync(join(resources(source), 'clefd/launchd.plist'), template)
  writeFileSync(join(agents, old + '.plist'), old)
  writeFileSync(join(data, '.migrated-v4'), '4\n')
  const calls = []
  let oldLoaded = true
  await expect(install({ applications, source: app, agents, data }, {
    verify() {}, loaded: name => name === old, drain() { throw Error('unexpected drain') },
  })).rejects.toThrow('跨协议安装必须替换应用')
  await install({ applications, source, agents, data }, {
    verify() {}, loaded: name => name === old && oldLoaded,
    verifyRuntime() { expect(readdirSync(agents)).toContain(old + '.plist') },
    run(exe, args) {
      if (exe === '/usr/bin/open' || exe === '/usr/bin/osascript' && args[3].includes('AppKit')) return
      if (exe !== '/bin/launchctl') return run(exe, args)
      calls.push(args)
      if (args[0] === 'bootout') oldLoaded = false
      if (args[0] === 'bootstrap') {
        const plist = readFileSync(args[2], 'utf8')
        expect(plist).toContain(launchAgentLabel)
        expect(plist).toContain(data)
        expect(plist).toContain(join(resources(app), 'clefd/index.js'))
        writeFileSync(join(data, socketName), '')
      }
    },
  })
  expect(readdirSync(agents)).toEqual([label + '.plist'])
  expect(calls).toEqual([['bootout', domain + '/' + old], ['bootstrap', domain, join(agents, label + '.plist')]])
  expect(readFileSync(join(data, '.migrated-v4'), 'utf8')).toBe('4\n')
})

it.runIf(process.platform === 'darwin')('runs activation once and does not restart the service or reopen the desktop on a repeat install', async () => {
  const job = activationJob()
  expect(job.RunAtLoad).toBe(true)
  expect(job).not.toHaveProperty('KeepAlive')
  using home = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'activate-'))
  const applications = join(home.path, 'Applications')
  const source = join(home.path, 'release/Clef.app')
  const data = dataDirectory(home.path)
  mkdirSync(data, { recursive: true })
  const paths = { applications, source, agents: join(home.path, 'Library/LaunchAgents'), data }
  for (const [app, version] of [[join(applications, 'Clef.app'), '2.1.0'], [source, '2.1.1']]) {
    mkdirSync(join(resources(app), 'clefd'), { recursive: true })
    writeFileSync(join(app, 'Contents/Info.plist'), JSON.stringify({ CFBundleShortVersionString: version }))
    writeFileSync(join(resources(app), 'clefd/launchd.plist'), clefdPlist('@RESOURCES@', '@DATA@'))
  }
  const calls = []
  const system = {
    verify() {}, loaded: name => name === label,
    waitForIdle() { calls.push('idle') },
    run(exe, args) {
      if (exe === '/bin/launchctl') {
        calls.push(args[0])
        if (args[0] === 'kickstart') writeFileSync(join(data, socketName), '')
        return ''
      }
      if (exe === '/usr/bin/osascript' && args[3].includes('AppKit')) return calls.push('quit')
      if (exe === '/usr/bin/open') return calls.push('open')
      return run(exe, args)
    },
  }
  const pending = join(data, 'activation-pending.json')
  const snapshots = join(data, 'snapshots')
  const old = join(snapshots, randomUUID())
  const link = randomUUID()
  mkdirSync(old, { recursive: true })
  mkdirSync(join(snapshots, 'other'))
  symlinkSync('other', join(snapshots, link))
  writeFileSync(join(snapshots, 'rollback.sqlite'), 'rollback')
  writeFileSync(join(data, 'settings.json'), '{}')
  await expect(install(paths, { ...system, verifyRuntime() { throw Error('bad runtime') } })).rejects.toThrow('bad runtime')
  const record = JSON.parse(readFileSync(pending, 'utf8'))
  expect(record.phase).toBe('activating')
  expect(existsSync(record.previousBundle)).toBe(true)
  expect(existsSync(old)).toBe(true)
  expect(readFileSync(join(snapshots, record.id, 'settings.json'), 'utf8')).toBe('{}')
  await install(paths, system)
  expect(existsSync(pending)).toBe(false)
  expect(existsSync(source)).toBe(true)
  expect(readdirSync(snapshots).sort()).toEqual([link, 'other', 'rollback.sqlite'])
  expect(existsSync(record.previousBundle)).toBe(false)
  await install(paths, system)
  expect(calls).toEqual(['idle', 'quit', 'kill', 'print', 'kickstart', 'idle', 'quit', 'kill', 'print', 'kickstart', 'open'])
})

it.runIf(process.platform === 'darwin').each(['rename', 'EXDEV'])('stages once, retries from disk and removes only the activated bundle (%s)', async mode => {
  using home = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'stage-'))
  const data = dataDirectory(home.path)
  const applications = join(home.path, 'Applications')
  const app = join(applications, 'Clef.app')
  const release = join(home.path, 'release')
  const source = join(release, 'Clef.app')
  const job = activationJob(undefined, data)
  const directory = dirname(job.StandardOutPath)
  const staged = join(directory, 'Clef.app')
  const paths = { data, applications, agents: join(home.path, 'Library/LaunchAgents'), source: staged }
  mkdirSync(applications)
  mkdirSync(join(resources(source), 'clefd'), { recursive: true })
  writeFileSync(join(source, 'Contents/Info.plist'), JSON.stringify({
    CFBundleIdentifier: 'com.clef.app', CFBundleShortVersionString: manifest.version,
    ClefReleaseSeries: manifest.series, CFBundleVersion: String(manifest.buildNumber),
  }))
  writeFileSync(join(resources(source), 'clefd/launchd.plist'), clefdPlist('@RESOURCES@', '@DATA@'))
  const artifacts = mode === 'rename' ? ['Clef.app.sig', 'Clef.zip', 'SHA256SUMS'] : []
  for (const file of artifacts) writeFileSync(join(release, file), file)
  mkdirSync(staged, { recursive: true })
  writeFileSync(join(staged, 'obsolete'), '')
  const jobs = new Set()
  const system = {
    locations: () => ({ ...paths, source }),
    loaded: name => jobs.has(name),
    verify(bundle) { expect(identity(bundle)).toBe('com.clef.app') },
    renameSync(from, to) {
      if (mode === 'EXDEV') throw Object.assign(Error('cross-device'), { code: 'EXDEV' })
      renameSync(from, to)
    },
    waitForIdle(root, limit, confirmations) {
      expect([root, limit, confirmations]).toEqual([data, 43_200_000, 2])
    },
    run(exe, args) {
      if (exe === '/usr/bin/open') return
      if (exe !== '/bin/launchctl') return run(exe, args)
      if (args[0] === 'bootout') jobs.delete(args[1].split('/').at(-1))
      else if (args[2] === join(directory, job.Label + '.plist')) jobs.add(job.Label)
      else writeFileSync(join(data, socketName), '')
    },
  }
  const schedule = () => {
    scheduleActivation(undefined, system)
    expect(jobs.has(job.Label)).toBe(true)
    expect(existsSync(source)).toBe(false)
    expect(existsSync(join(staged, 'obsolete'))).toBe(false)
    expect(job.ProgramArguments[1]).toBe(join(resources(staged), 'clefd/install.mjs'))
  }
  schedule()
  if (artifacts.length) expect(readdirSync(release).sort()).toEqual(artifacts)
  else expect(existsSync(release)).toBe(false)
  for (const step of ['waitForIdle', 'verifyRuntime']) {
    await expect(activate(paths, job.Label, { ...system, [step]() { throw Error(step) } })).rejects.toThrow(step)
    expect(jobs.has(job.Label)).toBe(false)
    expect(identity(staged)).toBe('com.clef.app')
    schedule()
  }
  writeFileSync(job.StandardOutPath, 'log')
  await activate(paths, job.Label, system)
  expect(jobs.has(job.Label)).toBe(false)
  expect(readdirSync(directory).sort()).toEqual(['activation.log', job.Label + '.plist'])
  for (const file of artifacts) expect(readFileSync(join(release, file), 'utf8')).toBe(file)
  expect(() => scheduleActivation(undefined, { ...system, locations: () => ({ ...paths, source: app }) })).toThrow('不能移动')
  await activate({ ...paths, source: app }, job.Label, { ...system, loaded: name => name === label })
  expect(identity(app)).toBe('com.clef.app')
})

it('distinguishes legacy 1.x from the reset series and refuses regressions', () => {
  const initial = { version: '1.0.0', series: 'r2', build: 10000 }
  const update = { ...initial, version: '1.0.1', build: 10001 }
  expect(newer(initial, { version: '2.1.1' })).toBe(true)
  expect(() => newer(initial, { version: '1.0.0' })).toThrow('历史版')
  expect(newer(initial, initial)).toBe(false)
  expect(newer(update, initial)).toBe(true)
  expect(newer(initial, update)).toBe(false)
})
