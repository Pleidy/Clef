import { EventEmitter } from 'node:events'
import { mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServiceStatus } from '@clef/contracts'
import { expect, it, vi } from 'vitest'

it('keeps the tray on window close, relaunches after activation and quits only the UI', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'next-desktop-'))
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home.path, setName() {}, setPath() {}, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), quit: vi.fn(), relaunch: vi.fn(),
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
  vi.doMock('electron', () => ({
    app, powerMonitor: new EventEmitter(), dialog: {}, Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
    nativeImage: { createFromPath },
    Tray: class extends EventEmitter {
      constructor(icon: typeof image) { super(); trayIcon(icon) }
      setToolTip = setToolTip
      destroy = destroy
    },
    BrowserWindow: class extends EventEmitter {
      constructor() { super(); windows.push(this) }
      webContents = { setWindowOpenHandler() {}, on() {}, ipc: { handle() {} } }
      loadURL() {}
    },
  }))
  vi.doMock('@clef/client-runtime/local', () => ({
    LocalEngine: class { subscribeCounts() { return unsubscribe } },
  }))
  vi.doMock('@clef/updater/client', () => ({
    watchService(_directory: string, callback: typeof notify) { notify = callback; return { close } },
  }))
  await import('../src/main/index')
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
  expect(app.relaunch).toHaveBeenCalledOnce()
  expect(app.quit).toHaveBeenCalledOnce()
  app.emit('will-quit')
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(destroy).toHaveBeenCalledOnce()
})
