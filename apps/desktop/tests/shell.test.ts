import { mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { registerProjectMcp } from '../src/main/integrations'
import { fileSettings } from '../src/main/settings'
import { localFile, parseRoute } from '../src/main/routes'
import { shellActions, shellRequest } from '../src/main/shell'
import { mcpName, scheme } from '../src/resources'
import type { DesktopApi } from '../src/ports'

it('limits deep links and terminal calls to product routes and named operations', () => {
  for (const href of ['clef://session/s-123', 'file:///tmp/my%20file.ts#L12-L34', 'https://example.com/'])
    expect(shellRequest.safeParse({ method: 'openLink', href }).success).toBe(true)
  expect(localFile('file:///tmp/my%20file.ts#L12-L34')).toBe('/tmp/my file.ts')
  expect(localFile('file://server/tmp/my.ts')).toBeUndefined()
  expect(localFile('file://user:pass@/tmp/a.ts')).toBeUndefined()
  expect(parseRoute(scheme + '://session/s-123')).toEqual({ panel: 'session', sessionId: 's-123' })
  expect(parseRoute(scheme + '://session/s-123?turn=t-1')).toEqual({ panel: 'session', sessionId: 's-123', turnId: 't-1' })
  expect(parseRoute(scheme + '://decision/o_1')).toEqual({ panel: 'inbox', resultId: 'o_1' })
  for (const url of ['other://session/id', scheme + '://session/id?next=file', scheme + '://decision/id/approve']) {
    expect(parseRoute(url)).toBeUndefined()
  }
  const open = { kind: 'open', cols: 132, rows: 42 }
  expect(shellRequest.safeParse({ method: 'terminal', action: open }).success).toBe(true)
  for (const extra of [{ cwd: '/' }, { file: '/bin/sh' }, { env: {} }, { cols: 0 }]) {
    expect(shellRequest.safeParse({ method: 'terminal', action: { ...open, ...extra } }).success).toBe(false)
  }
})

const electron = vi.hoisted(() => ({
  app: { isPackaged: false },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { on: vi.fn(), removeListener: vi.fn(), invoke: async () => '{}' },
}))
vi.mock('electron', () => electron)

function actions(directory: string) {
  return shellActions(directory, fileSettings(directory), undefined!, undefined!, undefined!,
    vi.fn(), vi.fn(), zh => zh, undefined!)
}

it('reveals regular local files without executing them or following symlinks', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-links-'))
  const { dispatch } = actions(dir.path)
  const files = ['a.command', 'b.sh', 'c.ts'].map(name => join(dir.path, name))
  for (const file of files) writeFileSync(file, '', { mode: 0o755 })
  const link = join(dir.path, 'link')
  symlinkSync(files[0], link)
  for (const file of [...files, link]) await dispatch({ method: 'openLink', href: pathToFileURL(file).href })
  expect(electron.shell.showItemInFolder.mock.calls).toEqual(files.map(file => [file]))
  expect(electron.shell.openPath).not.toHaveBeenCalled()
})

it('returns the active data directory and development and packaged integration paths', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-paths-'))
  const { dispatch } = actions(dir.path)
  const request = shellRequest.parse({ method: 'integrationPaths' })
  const dist = join(import.meta.dirname, '../../../packages/engine/dist')
  expect(await dispatch(request)).toEqual({
    resourcesDir: dist, dataDir: dir.path, cliPath: join(dist, 'cli.js'), nodePath: 'node', mcpPath: join(dist, 'mcp.js'),
  })
  const resources = join(dir.path, 'Clef.app/Contents/Resources')
  const original = process.resourcesPath
  try {
    electron.app.isPackaged = true
    Object.assign(process, { resourcesPath: resources })
    expect(await dispatch(request)).toEqual({
      resourcesDir: resources, dataDir: dir.path, cliPath: join(resources, 'clefd/clef'),
      nodePath: join(resources, 'node-runtime/bin/node'), mcpPath: join(resources, 'clefd/mcp.js'),
    })
  } finally {
    electron.app.isPackaged = false
    Object.assign(process, { resourcesPath: original })
  }
})

it('only notifies the watched external session without forwarding the ID', async () => {
  await import('../src/preload/index')
  const api: DesktopApi = electron.contextBridge.exposeInMainWorld.mock.calls[0][1]
  const changed = vi.fn()
  const stop = api.watchExternal('A', changed)
  const [channel, receive] = electron.ipcRenderer.on.mock.calls[0]
  expect(channel).toBe('externalChanged')
  receive({}, 'B')
  expect(changed).not.toHaveBeenCalled()
  receive({}, 'A')
  expect(changed.mock.calls).toEqual([[]])
  stop()
})

it('dispatches structured session batches in order', async () => {
  vi.resetModules()
  await import('../src/preload/index')
  const api: DesktopApi = electron.contextBridge.exposeInMainWorld.mock.calls[0][1]
  const listener = vi.fn()
  const stop = api.onSessions(listener)
  const [channel, receive] = electron.ipcRenderer.on.mock.calls.at(-1)!
  expect(channel).toBe('sessions')
  const events = [{kind:'online'}, {kind:'projection', session:null, reset:true, items:[]}, {kind:'offline'}]
  receive({}, events)
  expect(listener.mock.calls).toEqual(events.map(event => [event]))
  stop()
})

it('registers MCP once in the selected project and keeps the existing entries', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-mcp-'))
  const file = join(dir.path, '.mcp.json')
  const existing = { command: 'example' }
  writeFileSync(file, JSON.stringify({ mcpServers: { existing } }))
  for (const driver of ['codex', 'claude'] as const) {
    const add = () => registerProjectMcp(dir.path, driver, process.execPath, '/test/mcp.js', dir.path)
    expect(await add()).toBe(true)
    expect(await add()).toBe(false)
  }
  expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers).toMatchObject({ existing, [mcpName]: { args: ['/test/mcp.js'] } })
  expect(readFileSync(join(dir.path, '.codex/config.toml'), 'utf8')).toContain('[mcp_servers.' + mcpName + ']')
})

it('selects a renamed default project without adding it again', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'sh-project-'))
  const store = fileSettings(dir.path)
  const projects = [{ projectId: dir.path, name: 'Renamed' }]
  const request = vi.fn(async () => ({ result: { status: 'accepted', ref: 'list' } }))
  const shell = shellActions(dir.path, store, { request } as unknown as Parameters<typeof shellActions>[2],
    { item: async () => projects } as unknown as Parameters<typeof shellActions>[3], undefined!, vi.fn(), vi.fn(), zh => zh, undefined!)
  const changed = vi.fn()
  shell.catalogChanged.add(changed)
  await shell.dispatch({ method: 'defaultProject', projectId: dir.path })
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: { kind: 'projectList' } }))
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ project: dir.path }), projects)
})
