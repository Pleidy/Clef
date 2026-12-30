import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Driver } from '@clef/contracts'
import { parse } from 'jsonc-parser'
import { expect, it } from 'vitest'
import { integrations, statusText } from '../src/index.ts'

const skill = readFileSync(new URL('../../mcp/SKILL.md', import.meta.url), 'utf8')
const make = (home: string, options: {skill?:string, node?:string} = {}) => integrations({ home, directory: join(home, 'data'), node: process.execPath,
  mcp: join(home, 'mcp.js'), status: join(home, "it's status.js"), skill, ...options })

it.each(Driver.options)('previews, snapshots, enables, disables and undoes %s without touching existing entries', async driver => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const home = dir.path
  const manager = make(home)
  const file = manager.preview(driver, true).changes[0].path
  const previous = driver === 'codex' ? '# preserved\n[mcp_servers.existing]\ncommand = "existing"\n'
    : driver === 'dsh' ? '- id: existing\n' : JSON.stringify({ mcpServers: { existing: { command: 'existing' } },
      mcp: { existing: { type: 'local' } }, private: 'marker' }) + '\n'
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, previous)
  const preview = manager.preview(driver, true)
  expect(readFileSync(file, 'utf8')).toBe(previous)
  expect(JSON.stringify(preview)).not.toContain('marker')
  const on = manager.apply(driver, true, preview.revision)
  const snapshot = join(home, 'data/integration-transactions', on.transactionId!)
  expect(statSync(snapshot).mode & 0o777).toBe(0o600)
  expect(JSON.parse(readFileSync(snapshot, 'utf8'))[0].before).toBe(previous)
  expect(readFileSync(file, 'utf8')).toContain('existing')
  const state = manager.list().find(row => row.driver === driver)!
  expect(state.mcp).toBe(true)
  if (driver === 'claude') expect(state).toMatchObject({ skill: true, statusLine: true })
  const installed = on.changes.find(change => change.entry === 'skill')
  if (installed && driver !== 'claude') expect(readFileSync(installed.path, 'utf8')).toBe(skill)
  if (driver === 'pi') {
    const extension = on.changes.find(c => c.entry === 'extension')!.path
    const source = readFileSync(extension, 'utf8')
    const module = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
    const registrations: string[] = []
    module.default({ registerMcpServer: (id: string) => registrations.push(id) })
    expect(registrations).toEqual(['clef'])
  }
  const off = manager.apply(driver, false, manager.preview(driver, false).revision)
  expect(manager.list().find(row => row.driver === driver)?.mcp).toBe(false)
  expect(readFileSync(file, 'utf8')).toContain('existing')
  manager.undo(off.transactionId!)
  manager.undo(on.transactionId!)
  expect(readFileSync(file, 'utf8')).toBe(previous)
  expect(on.changes.slice(1).every(change => !existsSync(change.path))).toBe(true)
})

it('upgrades the original Claude skill once and restores it on undo', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const manager = make(dir.path)
  const file = manager.preview('claude', true).changes.find(change => change.entry === 'skill')!.path
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, skill)
  const preview = manager.preview('claude', true)
  expect(readFileSync(file, 'utf8')).toBe(skill)
  const update = manager.apply('claude', true, preview.revision)
  const text = readFileSync(file, 'utf8')
  expect(text).toContain("```bash\nopen 'clef://session/<session_id>'\n```")
  expect(text).not.toContain('](clef://')
  expect(manager.apply('claude', true, manager.preview('claude', true).revision).transactionId).toBeNull()
  manager.undo(update.transactionId!)
  expect(readFileSync(file, 'utf8')).toBe(skill)
})

it('preserves third party status/skills, refuses stale changes and shows role and counts', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const manager = make(dir.path)
  const preview = manager.preview('claude', true)
  const [mcp, status, skill] = preview.changes.map(change => change.path)
  mkdirSync(dirname(skill), { recursive: true })
  writeFileSync(status, '{"statusLine":{"command":"other"}}')
  writeFileSync(skill, 'other')
  expect(() => manager.apply('claude', true, preview.revision)).toThrow('stale-preview')
  const result = manager.apply('claude', true, manager.preview('claude', true).revision)
  expect(result.changes.map(c => c.action)).toEqual(['add', 'conflict', 'conflict'])
  expect(parse(readFileSync(status, 'utf8')).statusLine.command).toBe('other')
  expect(readFileSync(skill, 'utf8')).toBe('other')
  writeFileSync(mcp, '{"mcpServers":{"clef":{"command":"user"}}}')
  expect(() => manager.undo(result.transactionId!)).toThrow('integration-changed')
  expect(() => manager.apply('claude', true, manager.preview('claude', true).revision)).toThrow('mcp-name-taken')
  expect(statusText({ running: 3, needsYou: 1 })).toContain('主会话 · 运行 3 · 待处理 1')
  expect(statusText({ running: 0, needsYou: 0 }, 'parent')).toContain('子会话')
})

it('upgrades the legacy Clef MCP entry for agy', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const manager = make(dir.path)
  const file = join(dir.path, '.gemini/config/mcp_config.json')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ mcpServers: { clef: { command: 'node', args: ['/path/to/Clef/mcp/server.mjs'] } } }))
  manager.apply('agy', true, manager.preview('agy', true).revision)
  expect(parse(readFileSync(file, 'utf8')).mcpServers.clef.args).toEqual([join(dir.path, 'mcp.js')])
})

it('keeps the orchestration skill exclusive to agy during Gemini setup, removal and undo', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const manager = make(dir.path)
  const file = join(dir.path, '.gemini/skills/clef-orchestration/SKILL.md')
  manager.apply('agy', true, manager.preview('agy', true).revision)
  const preview = manager.preview('gemini', true)
  expect(preview.changes).toEqual([{ entry: 'mcp', action: 'add', path: join(dir.path, '.gemini/settings.json') }])
  manager.apply('gemini', true, preview.revision)
  const off = manager.apply('gemini', false, manager.preview('gemini', false).revision)
  expect(readFileSync(file, 'utf8')).toBe(skill)
  manager.undo(off.transactionId!)
  expect(readFileSync(file, 'utf8')).toBe(skill)
  manager.apply('agy', false, manager.preview('agy', false).revision)
  expect(existsSync(file)).toBe(false)
  expect(parse(readFileSync(preview.changes[0].path, 'utf8')).mcpServers.clef.env.CLEF_CALLER).toBe('gemini')
})

it('isolates invalid configs and upgrades Clef entries after a bundle move', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const manager = make(dir.path)
  const old = integrations({ home: dir.path, directory: dir.path, node: 'node',
    mcp: '/Old/Clef.app/Contents/Resources/clefd/mcp.js', status: '/Old/Clef.app/Contents/Resources/clefd/status.js',
    skill: '---\nname: clef-orchestration\n---\nold' })
  old.apply('claude', true, old.preview('claude', true).revision)
  const path = manager.preview('codex', true).changes[0].path
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '[broken')
  expect(manager.list()).toHaveLength(Driver.options.length)
  expect(manager.list()).toContainEqual(expect.objectContaining({ driver: 'gemini', mcp: false, skill: false }))
  const update = manager.preview('claude', true)
  expect(update.changes.map(c => c.action)).toEqual(['add', 'add', 'add'])
  manager.apply('claude', true, update.revision)
  expect(manager.preview('claude', false).changes.every(c => c.action === 'remove')).toBe(true)
})

it('checks connected clients without writing, rejects stale plans and restores the whole update', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const previous = make(dir.path, { skill: skill + '\nlegacy\n' })
  const manager = make(dir.path)
  const drivers = ['codex', 'claude', 'agy'] as const
  const files = drivers.map(driver => {
    const preview = previous.preview(driver, true)
    previous.apply(driver, true, preview.revision)
    return preview.changes.find(c => c.entry === 'skill')!.path
  })
  const contents = () => files.map(path => readFileSync(path, 'utf8'))
  const before = contents()
  const plan = manager.updates()
  expect(plan.targets).toEqual(expect.arrayContaining(drivers.map(driver => ({ driver, entries: ['skill'], skipped: [] }))))
  expect(plan.targets).toHaveLength(3)
  expect(manager.updates()).toEqual(plan)
  expect(contents()).toEqual(before)
  expect(JSON.stringify(plan)).not.toContain(dir.path)
  expect(make(dir.path, {skill: skill + '\nv2'}).updates().fingerprint).not.toBe(plan.fingerprint)

  writeFileSync(files[2], before[2] + 'my notes')
  expect(() => manager.update(plan.revision)).toThrow('stale-preview')
  expect(contents().slice(0, 2)).toEqual(before.slice(0, 2))
  const safe = manager.updates()
  expect(safe.targets).toContainEqual({ driver: 'agy', entries: [], skipped: ['skill'] })
  const result = manager.update(safe.revision)
  expect(result.changes).toHaveLength(2)
  expect(contents()[2]).toBe(before[2] + 'my notes')
  expect(manager.updates().targets).toEqual([{ driver: 'agy', entries: [], skipped: ['skill'] }])
  expect(manager.update(manager.updates().revision).transactionId).toBeNull()
  manager.undo(result.transactionId!)
  expect(contents().slice(0, 2)).toEqual(before.slice(0, 2))
  expect(manager.updates()).toEqual(safe)
})

it.each(Driver.options)('updates managed %s launchers without adding missing components', driver => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const previous = make(dir.path, { node: join(dir.path, 'old/node') })
  const preview = previous.preview(driver, true)
  previous.apply(driver, true, preview.revision)
  const removed = preview.changes.filter(c => c.entry === 'skill' || c.entry === 'statusLine')
  for (const change of removed) unlinkSync(change.path)
  const manager = make(dir.path)
  const plan = manager.updates()
  expect(plan.targets).toEqual([{ driver, entries: driver === 'pi' ? ['mcp', 'extension'] : ['mcp'], skipped: [] }])
  const result = manager.update(plan.revision)
  expect(manager.updates().targets).toEqual([])
  for (const change of removed) expect(existsSync(change.path)).toBe(false)
  manager.undo(result.transactionId!)
  expect(manager.updates()).toEqual(plan)
})

it('preserves unrelated settings, customized launcher fields and user-owned skills', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'integration-'))
  const old = make(dir.path, { node: '/old/node' })
  const manager = make(dir.path)
  const preview = old.preview('claude', true)
  old.apply('claude', true, preview.revision)
  const file = preview.changes[0].path
  const first = manager.updates()
  const config = { ...JSON.parse(readFileSync(file, 'utf8')), unrelated: 'my setting' }
  writeFileSync(file, JSON.stringify(config))
  const next = manager.updates()
  expect(next.revision).not.toBe(first.revision)
  expect(next.fingerprint).toBe(first.fingerprint)
  expect(() => manager.update(first.revision)).toThrow('stale-preview')
  config.mcpServers.clef.env.EXTRA = 'private'
  writeFileSync(file, JSON.stringify(config))
  const customized = manager.updates()
  expect(customized.targets).toEqual([{ driver: 'claude', entries: ['statusLine'], skipped: ['mcp'] }])
  expect(JSON.stringify(customized)).not.toContain('private')
  manager.update(customized.revision)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(config)
  writeFileSync(file, '{bad config')
  expect(manager.updates().targets).toEqual([{ driver: 'claude', entries: [], skipped: ['config'] }])
})
