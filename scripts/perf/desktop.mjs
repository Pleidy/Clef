// Electron entry in a private directory alongside an unmodified electron-vite build.
import { app, ipcMain, session } from 'electron'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const now = () => Number(process.hrtime.bigint()) / 1e6
const send = value => process.stdout.write('perf ' + JSON.stringify(value) + '\n')
const home = process.env.HOME
app.setPath('home', home)
app.setPath('appData', home)
app.setPath('userData', home)
app.setPath('sessionData', home)
app.setPath('crashDumps', home)
if (app.getPath('home') !== home) throw new Error('Isolated home required')
app.whenReady().then(() => session.defaultSession.registerPreloadScript({
  type: 'frame', filePath: join(import.meta.dirname, 'preload.cjs'),
}))

app.once('browser-window-created', (_, win) => {
  const contents = win.webContents
  const cdp = (method, params) => contents.debugger.sendCommand(method, params)
  const processes = () => app.getAppMetrics().map(({ pid, type }) => ({
    pid, role: ({ Browser: 'main', Tab: 'renderer', GPU: 'GPU' })[type] ?? 'helper',
  }))

  // Map renderer performance.now to the same monotonic axis as Node's hrtime.
  async function calibrate() {
    const samples = []
    for (let i = 0; i < 9; i++) {
      const a = now()
      const { result } = await cdp('Runtime.evaluate', { expression: 'performance.now()' })
      const b = now()
      samples.push({ offset: (a + b) / 2 - result.value, rttMs: b - a })
    }
    return samples.sort((a, b) => a.rttMs - b.rttMs)[0]
  }

  win.once('show', () => {
    const shown = now()
    ipcMain.once('perf-ready', async (_, marks) => {
      contents.debugger.attach()
      const { offset, rttMs } = await calibrate()
      for (const key of Object.keys(marks)) marks[key] += offset
      send({ marks: { ...marks, shown }, rttMs, processes: processes() })
    })
    contents.send('perf-shown')
  })

  ipcMain.once('perf-frames', (_, frames) => send({ frames }))
  ipcMain.once('perf-loaded', (_, lines) => send({ lines }))
  async function command({ op, value }) {
    switch (op) {
      case 'quit': app.quit(); break
      case 'processes': send(processes()); break
      case 'trace': send(await calibrate()); contents.send('perf-trace', value); break
      case 'output': contents.send('perf-output', { ...value, ipc: now() }); break
      case 'history': contents.send('perf-history', value); break
      case 'snapshot': {
        const { usedSize } = await cdp('Runtime.getHeapUsage')
        const { nodes, jsEventListeners } = await cdp('Memory.getDOMCounters')
        send({ heapBytes: usedSize, nodes, listeners: jsEventListeners })
        break
      }
      case 'run': {
        let x = 0
        const click = () => {
          const mouse = { x: 20 + x++ % 100, y: 20, button: 'left', clickCount: 1 }
          void cdp('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' })
          void cdp('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' })
        }
        const done = once(ipcMain, 'perf-done')
        contents.send('perf-run', value)
        const timer = setInterval(click, 1000)
        const [, result] = await done
        clearInterval(timer)
        send(result)
        break
      }
    }
  }
  createInterface({ input: process.stdin }).on('line', line => void command(JSON.parse(line)))
  process.stdin.once('end', () => app.quit())
})
await import('./out/main/index.js')
