// Runs in the isolated preload world of the temporary app. No renderer API is exposed.
const { ipcRenderer } = require('electron')
const now = () => performance.now()
const startup = { preload: now() }

const observeSettings = new MutationObserver(() => {
  if (!document.querySelector('main h1')?.textContent) return
  startup.content ??= now()
  if (!document.querySelector('fieldset button:enabled')) return
  startup.settings = now()
  observeSettings.disconnect()
})
observeSettings.observe(document, { subtree: true, childList: true, attributes: true })

ipcRenderer.once('perf-shown', () => {
  requestAnimationFrame(function ready() {
    const button = document.querySelector('fieldset button:enabled')
    if (button && startup.settings && document.visibilityState === 'visible') {
      const box = button.getBoundingClientRect()
      if (document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button) {
        ipcRenderer.send('perf-ready', {
          ...startup, clickable: now(), fcp: performance.getEntriesByName('first-contentful-paint')[0].startTime,
        })
        return
      }
    }
    requestAnimationFrame(ready)
  })
})

function panel() {
  const pre = document.createElement('pre')
  pre.style.cssText = 'position:fixed;inset:0;margin:0;overflow:auto;background:white;color:black;font:14px/18px monospace'
  document.body.append(pre)
  return pre
}

// Until the product has a timeline, only this small benchmark panel consumes test IPC.
ipcRenderer.once('perf-trace', (_, count) => {
  const pre = panel()
  const frames = []
  let pending = []
  ipcRenderer.on('perf-output', (_, event) => {
    pending.push({ ...event, received: now() })
    if (pending.length > 1) return
    requestAnimationFrame(() => {
      const batch = pending
      pending = []
      pre.textContent += batch.map(item => item.text).join('')
      pre.scrollTop = pre.scrollHeight
      const commit = now()
      requestAnimationFrame(() => {
        const nextFrame = now()
        for (const { seq, ipc, received } of batch) frames.push({ seq, ipc, received, commit, nextFrame })
        if (frames.length === count) ipcRenderer.send('perf-frames', frames)
      })
    })
  })
})

ipcRenderer.once('perf-history', (_, text) => {
  const pre = panel()
  const lines = text.trimEnd().split('\n')
  const input = []
  pre.addEventListener('pointerdown', e => requestAnimationFrame(() => input.push(now() - e.timeStamp)))
  let first = 0
  const paint = () => { pre.textContent = lines.slice(first, first + 40).join('\n') }
  paint()
  requestAnimationFrame(() => ipcRenderer.send('perf-loaded', lines.length))
  ipcRenderer.once('perf-run', (_, duration) => {
    const intervals = []
    let longTasks = 0
    const observer = new PerformanceObserver(entries => {
      longTasks += entries.getEntries().filter(entry => entry.duration > 50).length
    })
    observer.observe({ type: 'longtask' })
    const start = now()
    let previous
    requestAnimationFrame(function advance(time) {
      if (previous !== undefined) intervals.push(time - previous)
      previous = time
      first = (first + 1) % (lines.length - 39)
      paint()
      if (now() - start < duration) return requestAnimationFrame(advance)
      longTasks += observer.takeRecords().filter(entry => entry.duration > 50).length
      observer.disconnect()
      ipcRenderer.send('perf-done', { intervals, input, longTasks })
    })
  })
})
