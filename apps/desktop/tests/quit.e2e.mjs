import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, appendFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import electron from 'electron'

if (process.versions.electron) {
  const { app, BrowserWindow, Notification } = electron
  const { HOME, SCENARIO } = process.env
  for (const path of ['home', 'appData', 'userData', 'sessionData', 'crashDumps']) app.setPath(path, HOME)
  Notification.isSupported = () => false
  BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive
  const log = event => appendFileSync(join(HOME, 'events'), event + '\n')

  let refresh
  const interval = globalThis.setInterval
  globalThis.setInterval = (callback, ms, ...args) => {
    if (ms !== 5000) return interval(callback, ms, ...args)
    refresh = callback
  }
  app.once('before-quit', () => {
    log('before-quit')
    app.on('browser-window-created', () => log('new window during quit'))
  })
  app.once('browser-window-created', (_, main) => {
    main.webContents.once('did-finish-load', () => {
      // Register after Clef's closed handlers so they clear their window references first.
      const gauge = BrowserWindow.getAllWindows().find(win => win !== main)
      if (SCENARIO === 'refresh') {
        gauge.once('closed', () => {
          log('gauge closed')
          refresh()
          log('metrics refreshed')
        })
      } else {
        assert.equal(gauge, undefined)
        if (SCENARIO === 'navigate') main.once('closed', () => {
          app.emit('activate')
          app.emit('open-url', { preventDefault: () => log('open-url handled') }, 'clef://settings')
        })
      }
      app.quit()
    })
  })
  await import('../out/main/index.js')
} else {
  for (const [scenario, expected] of [
    ['refresh', ['gauge closed', 'metrics refreshed']],
    ['navigate', ['open-url handled']],
    ['plain', []],
  ]) {
    if(scenario==='refresh'&&!existsSync('src/extensions/usage'))continue
    using tmp = mkdtempDisposableSync('/tmp/clef-quit-')
    const home = tmp.path
    const data = join(home, 'data')
    mkdirSync(data)
    // Disable source workers. The system metrics interval still runs.
    const settings = { floating: scenario === 'refresh', all: false, sources: {}, folders: {} }
    writeFileSync(join(data, 'local-metrics.json'), JSON.stringify({ settings }))
    const child = spawn(electron, [import.meta.filename, '--use-mock-keychain'], {
      cwd: home, detached: true, stdio: 'ignore',
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', CLEF_DATA_DIR: data, SCENARIO: scenario },
    })
    const timeout = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 6000)
    const [code, signal] = await once(child, 'exit')
    clearTimeout(timeout)
    const events = readFileSync(join(home, 'events'), 'utf8').trim().split('\n')
    assert.deepEqual(events, ['before-quit', ...expected], scenario + ' (exit ' + (signal ?? code) + ')')
    assert.equal(code, 0, scenario + ' exited with ' + (signal ?? code))
    console.log('PASS', scenario, '— exit 0, no new windows')
  }
}
