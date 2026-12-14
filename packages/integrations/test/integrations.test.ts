import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Driver } from '@clef/contracts'
import { parse } from 'jsonc-parser'
import { expect, it } from 'vitest'
import { integrations, statusText } from '../src/index.ts'

const make = (home: string) => integrations({ home, directory: join(home, 'data'), node: process.execPath,
  mcp: join(home, 'mcp.js'), status: join(home, "it's status.js"), skill: 'test skill' })

it.each(Driver.options)('previews, snapshots, enables, disables and undoes %s without touching existing entries', async driver => {
  using dir = mkdtempDisposableSync('/tmp/integration-')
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

it('preserves third party status/skills, refuses stale changes and shows role and counts', () => {
  using dir = mkdtempDisposableSync('/tmp/integration-')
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
