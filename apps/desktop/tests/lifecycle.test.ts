import { EventEmitter } from 'node:events'
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServiceStatus } from '@clef/contracts'
import { expect, it, vi } from 'vitest'

it('keeps the tray on window close, relaunches after activation and quits only the UI', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'next-desktop-'))
  vi.stubEnv('CLEF_DATA_DIR', home.path)
  vi.stubEnv('HOME', home.path)
  writeFileSync(join(home.path,'extensions.json'),JSON.stringify({version:1,enabled:{usage:false,phone:false,remote:false}}))
  writeFileSync(join(home.path, 'settings.json'), JSON.stringify({ project: home.path }))
  const terminal = vi.fn()
  vi.doMock('../src/main/link', () => ({ shellLink: () => ({ terminal, unwatch() {}, start() {}, close() {} }) }))
  let invoke!: (call: object) => Promise<string>
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home.path, setName() {}, setPath() {}, requestSingleInstanceLock: () => true,
    isReady: () => true, whenReady: () => Promise.resolve(), quit: vi.fn(), relaunch: vi.fn(),
  })
  const windows: EventEmitter[] = []
  const trayIcon = vi.fn()
  const image = { setTemplateImage: vi.fn() }
  const createFromPath = vi.fn(() => image)
  const setToolTip = vi.fn()
  const destroy = vi.fn()
  const unsubscribe = vi.fn()
  const close = vi.fn()
  let notify!: (status: Partial<ServiceStatus>, connected: boolean) => void
  const protocol = { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() }
  vi.doMock('electron', () => ({
    protocol,
    app, powerMonitor: new EventEmitter(), dialog: {}, Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
    nativeImage: { createFromPath },
    Tray: class extends EventEmitter {
      constructor(icon: typeof image) { super(); trayIcon(icon) }
      setToolTip = setToolTip
      setImage = vi.fn()
      setTitle = vi.fn()
      isDestroyed() { return false }
      destroy = destroy
    },
    BrowserWindow: class extends EventEmitter {
      constructor() { super(); windows.push(this) }
      webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' }, setWindowOpenHandler() {},
        ipc: { handle: (_channel: string, handler: ReturnType<typeof import('../src/main/ipc').desktopHandler>) => {
          invoke = call => handler({ sender: this.webContents, senderFrame: this.webContents.mainFrame }, JSON.stringify(call))
        } },
      })
      loadURL(url: string) { this.webContents.mainFrame.url = url }
    },
  }))
  vi.doMock('@clef/client-runtime/local', () => ({
    LocalEngine: class { subscribeCounts() { return unsubscribe } },
  }))
  vi.doMock('@clef/updater/client', () => ({
    watchService(_directory: string, callback: typeof notify) { notify = callback; return { close } },
  }))
  await import('../src/main/index')
  expect(protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith([
    { scheme: 'clef-preview', privileges: { standard: true, secure: true, supportFetchAPI: false } },
  ])
  expect(protocol.handle).toHaveBeenCalledWith('clef-preview', expect.any(Function))
  const assets = join(import.meta.dirname, '../assets')
  expect(createFromPath).toHaveBeenCalledWith(join(assets, 'tray.png'))
  expect(image.setTemplateImage).toHaveBeenCalledWith(true)
  expect(trayIcon).toHaveBeenCalledWith(image)
  expect(setToolTip).toHaveBeenCalledWith('Clef')
  for (const [name, size] of [['tray.png', 18], ['tray@2x.png', 36]] as const) {
    const png = readFileSync(join(assets, name))
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
    expect(png[25]).toBe(6) // RGBA for the transparent menu bar glyph
  }
  vi.unstubAllEnvs()
  const action = { kind: 'open', cols: 132, rows: 42 }
  await invoke({ method: 'terminal', action, turnId: 'missing' })
  expect(terminal).toHaveBeenCalledWith(action, home.path)
  notify({ phase: 'ready' }, true)
  windows[0]!.emit('closed')
  app.emit('window-all-closed')
  expect(app.quit).not.toHaveBeenCalled()
  expect(destroy).not.toHaveBeenCalled()
  expect(unsubscribe).not.toHaveBeenCalled()
  app.emit('activate')
  expect(windows).toHaveLength(2)
  notify({ phase: 'trial' }, false)
  expect(app.relaunch).not.toHaveBeenCalled()
  notify({ phase: 'updated' }, false)
  await vi.waitFor(() => expect(app.relaunch).toHaveBeenCalledOnce())
  expect(app.quit).toHaveBeenCalledOnce()
  app.emit('will-quit', { preventDefault() {} })
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(destroy).toHaveBeenCalledOnce()
})
