import { mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CHAT_APPROVAL_MODES, Driver, type Execution } from '@clef/contracts'
import { executionFor, launchOptions, type Settings } from '../provider-env/settings.ts'
import { assisted } from './runtime.ts'

const config: Settings = { customProviders: [
  { id: 'custom-a', name: 'my-relay', baseUrl: 'https://example.invalid/v1', driver: 'codex', protocol: 'openai-responses' },
  { id: 'custom-b', name: 'other', baseUrl: 'https://example.invalid', driver: 'claude', protocol: 'anthropic' },
  { id: 'direct', baseUrl: 'https://example.invalid', runMode: 'direct', protocol: 'openai-chat' },
] }
const approval = { type: 'decision.requested', kind: 'approval', attemptId: 'a', sessionId: 's',
  turnId: 't', requestId: 'r', revision: 1, tool: 'commandExecution', input: {} } as const

it.each([...Driver.options, 'custom-a', 'custom-b', 'direct'])('saves all chat approvals on %s without elevating assisted', routeId => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'clef-approvals-'))
  writeFileSync(join(tmp.path, 'settings.json'), JSON.stringify(config))
  for (const permissionMode of CHAT_APPROVAL_MODES) {
    const resolved = executionFor(config, { routeId, model: 'sample', permissionMode })
    if (typeof resolved === 'string') throw Error(resolved)
    expect(resolved.permissionMode).toBe(permissionMode)
    const { options, provider } = launchOptions(tmp.path, resolved, tmp.path, undefined, routeId.startsWith('custom') || routeId === 'direct' ? 'ref' : undefined)
    expect(options.profile?.permissionMode).toBe(permissionMode === 'assisted' ? 'ask' : permissionMode)
    if (routeId === 'custom-a') expect(provider.driver).toBe('codex')
    if (routeId === 'custom-b') expect(provider.driver).toBe('claude')
  }
})

it('preserves the selected approval on legacy one-shot profiles', () => {
  const input: Execution = { routeId: 'custom-a', model: 'test', transport: 'exec', permissionMode: 'assisted' }
  expect(executionFor(config, input)).toMatchObject(input)
})

it('recognizes a verified low-risk action through the proxy driver and asks for everything else', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'clef-approval-cwd-'))
  writeFileSync(join(tmp.path, 'settings.json'), JSON.stringify(config))
  const { provider } = launchOptions(tmp.path, { routeId: 'custom-a', model: 'test', permissionMode: 'assisted' }, tmp.path, undefined, 'ref')
  const driver = provider.driver!
  const pwd = { ...approval, simpleCommand: true, input: { cwd: tmp.path, command: '/bin/pwd' } } as const
  expect(assisted(pwd, driver, tmp.path)).toBe(true)
  expect(assisted({ ...pwd, input: { ...pwd.input, command: 'other' } }, driver, tmp.path)).toBe(false)
  expect(assisted({ ...pwd, simpleCommand: undefined }, driver, tmp.path)).toBe(false)
  expect(assisted(pwd, driver, tmpdir())).toBe(false)
})

it.each(['claude', 'pi', 'dsh', 'opencode', 'agy'] as const)('limits assisted reads for %s to verified files in the workspace', driver => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'clef-approval-read-'))
  const root = realpathSync(tmp.path)
  const read = (path: string) => driver === 'claude'
    ? { ...approval, tool: 'Read', input: { file_path: path } }
    : { ...approval, tool: 'read', readPath: path }
  for (const name of ['example.ts', '.hidden.ts', 'secret.ts', 'data.json']) {
    const path = join(root, name)
    writeFileSync(path, 'example')
    expect(assisted(read(path), driver, root)).toBe(name === 'example.ts')
  }
  expect(assisted({ ...approval, tool: 'Read' }, driver, root)).toBe(false)
})
