import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { WireFrame } from '@clef/contracts'
import { claude, codex } from '@clef/providers'
import { expect, it } from 'vitest'
import { createProviderEnvironment } from './index.ts'

function script(home: string, name: string, body: string) {
  const file = join(home, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, '#!/bin/sh\n' + body + '\n', { mode: 0o700 })
  return file
}

const request = { type: 'provider.health.get', requestId: 'r1', driver: 'codex' } as const

it('shares a login PATH, refreshes on demand and never imports unrelated exports or parent keys', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'providers-'))
  const home = dir.path
  const shell = script(home, 'shell', `
    [ "$1" = "-ilc" ] || exit 1
    echo banner
    echo probe >> "$HOME/calls"
    export PRIVATE=hidden
    read -r PATH < "$HOME/path"
    exec /bin/sh -c "$2"`)
  const first = script(home, 'first/codex', 'exit 0')
  const second = script(home, 'second/codex', `
    echo "$*" >> "$HOME/commands"
    if [ "$1" = --version ]; then echo codex-cli 1.0; else echo 'Not logged in' >&2; exit 1; fi`)
  const other = script(home, 'first/claude', 'exit 0')
  writeFileSync(join(home, 'path'), dirname(first) + '\n')
  const env = createProviderEnvironment({ HOME: home, SHELL: shell, PATH: '/usr/bin:/bin',
    OPENAI_API_KEY: 'unused', ANTHROPIC_API_KEY: 'unused', NODE_OPTIONS: 'unused' })
  const options = { home, stateDir: join(home, 'state'), cwd: home }
  const command = codex.buildLaunch(options)
  const [a, b] = await Promise.all([env.launch(home, command), env.launch(home, claude.buildLaunch(options))])
  expect([a.file, b.file]).toEqual([first, other])
  expect(a.env.PATH.split(':')).toContain(dirname(first))
  expect(Object.keys(a.env).sort()).toEqual(['CODEX_HOME', 'HOME', 'PATH', 'SHELL', 'TMPDIR'])
  writeFileSync(join(home, 'path'), dirname(second) + '\n')
  expect((await env.launch(home, command)).file).toBe(first)
  const status = await env.health(home, { ...request, refresh: true })
  expect(WireFrame.parse(status)).toEqual({
    type: 'provider.health', requestId: 'r1', driver: 'codex', installed: true, version: 'codex-cli 1.0', loggedIn: false,
  })
  expect((await env.launch(home, command)).file).toBe(second)
  expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\nprobe\n')
  expect(readFileSync(join(home, 'commands'), 'utf8')).toBe('--version\nlogin status\n')
})

it('uses an absolute executable from settings for both launch and status without a shell', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'providers-'))
  const home = dir.path
  const shell = script(home, 'shell', 'echo probe > "$HOME/calls"')
  const pinned = script(home, 'custom path/native', `
    [ "$CLAUDE_CONFIG_DIR" = "$HOME/providers/claude" ] || exit 1
    case "$*" in
      --version) echo '2.0 (Claude Code)' ;;
      'auth status') echo '{"loggedIn":true}' ;;
    esac`)
  const settings = join(home, 'settings.json')
  writeFileSync(settings, JSON.stringify({ providerPaths: { claude: pinned, codex: join(home, 'missing') } }))
  const env = createProviderEnvironment({ HOME: home, SHELL: shell, PATH: '/usr/bin:/bin' })
  expect((await env.launch(home, claude.buildLaunch({ home, stateDir: home, cwd: home }))).file).toBe(pinned)
  expect(await env.health(home, { ...request, driver: 'claude' }))
    .toMatchObject({ installed: true, version: '2.0 (Claude Code)', loggedIn: true })
  expect(await env.health(home, request)).toMatchObject({ installed: false, version: null, loggedIn: null })
  expect(existsSync(join(home, 'calls'))).toBe(false)
})

it('finds local and nvm binaries after a login timeout on a launchd PATH', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'providers-'))
  const home = dir.path
  const shell = script(home, 'shell', 'exec /bin/sleep 60')
  const local = script(home, '.local/bin/claude', 'exit 0')
  const nvm = script(home, '.nvm/versions/node/v24.0.0/bin/codex', 'exit 0')
  const alarm = Promise.withResolvers<() => void>()
  const env = createProviderEnvironment({ HOME: home, SHELL: shell, PATH: '/usr/bin:/bin' }, {
    after(_ms, callback) { alarm.resolve(callback); return () => {} },
  })
  const options = { home, stateDir: home, cwd: home }
  const pending = env.launch(home, codex.buildLaunch(options))
  const expire = await alarm.promise
  expire()
  const launch = await pending
  expect(launch.file).toBe(nvm)
  expect(launch.env.PATH.split(':')).toContain(dirname(nvm))
  expect((await env.launch(home, claude.buildLaunch(options))).file).toBe(local)
})

it('uses the configured Responses proxy by name or ID and keeps the credential out of the launch plan', async () => {
  const { executionFor, route } = await import('./settings.ts')
  const proxy = { id: 'route1', name: 'my-relay', driver: 'codex' as const, protocol: 'openai-responses' as const,
    baseUrl: 'https://relay.example.com/v1', modelProfiles: [{ id: 'default', alias: '默认', model: 'fixture' }] }
  const config = { customProviders: [proxy] }
  const execution = executionFor(config, { routeId: proxy.name, profile: '默认', effort: 'high' })
  expect(execution).toMatchObject({ routeId: proxy.id, profile: 'default', model: 'fixture', effort: 'high' })
  expect(executionFor(config, { routeId: proxy.id, model: 'override' })).toMatchObject({ model: 'override' })
  const provider = route(config, proxy.id)!
  expect(provider.driver).toBe('codex')
  const plan = codex.buildLaunch({ home: 'home', stateDir: 'state', cwd: 'cwd', baseUrl: provider.baseUrl, apiKeyRef: proxy.id })
  expect(plan.args).toContain('model_providers.clef.base_url="https://relay.example.com/v1"')
  expect(plan.secret).toEqual({ ref: proxy.id, envKey: 'OPENAI_API_KEY' })
  expect(plan.env).not.toHaveProperty('OPENAI_API_KEY')
})
