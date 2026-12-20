import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import type { MetricSnapshot } from '../ports'
import { gaugeBounds, gaugeModel, gaugeSize } from './gauge-model'
import markup from './gauge.html?raw'

export function floating(close: () => void) {
  let win: BrowserWindow | undefined
  let ready = false, hidden = false, expanded = false, english = false
  let alert=false
  let latest: MetricSnapshot
  let width = 0, height = 0
  let anchor: { above: boolean; alignRight: boolean } | undefined
  function present() {
    if (!win || !ready || hidden) return
    const model = gaugeModel(latest, english, expanded,alert)
    const size = gaugeSize(model)
    if (size.width !== width || size.height !== height) {
      const bounds = win.getBounds()
      // Preserve the dial's position even if the detail panel crosses the display midpoint.
      const { above, alignRight, ...next } = gaugeBounds(screen.getDisplayMatching(bounds).workArea, size, bounds, anchor)
      anchor = expanded ? { above, alignRight } : undefined
      win.setBounds(next)
      ;({width, height} = size)
    }
    win.webContents.send('gauge', model, anchor)
    if (!win.isVisible()) win.showInactive()
  }
  return (s: MetricSnapshot, en: boolean, hide: boolean, alarm=false) => {
    alert=alarm
    hidden = hide
    if (!s.settings.enabled || !s.settings.floating) {
      win?.destroy()
      win = undefined
      anchor = undefined
      expanded = false
      return
    }
    if (hide) { expanded = false; win?.hide(); return }
    latest = s
    english = en
    if (win) return present()
    ready = false
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const size = gaugeSize(gaugeModel(s, en, expanded))
    ;({width, height} = size)
    const {x, y} = gaugeBounds(area, size)
    const w = win = new BrowserWindow({
      x, y, ...size,
      frame:false, transparent:true, hasShadow:false, resizable:false, alwaysOnTop:true, skipTaskbar:true, show:false,
      acceptFirstMouse:true,
      webPreferences:{preload:join(import.meta.dirname,'../preload/gauge.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false},
    })
    w.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true})
    w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    w.webContents.on('will-navigate', e=>e.preventDefault())
    w.webContents.ipc.on('hideGauge', close)
    w.webContents.ipc.on('moveGauge', (_, x: number, y: number) => {
      if (w !== win || hidden || !Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return
      const target = {x, y, width, height}
      const area = screen.getDisplayMatching(target).workArea
      const next = gaugeBounds(area, {width, height}, target)
      w.setPosition(next.x, next.y)
    })
    w.webContents.ipc.on('toggleGauge', () => {
      if (w !== win || hidden) return
      expanded = !expanded
      present()
    })
    w.on('closed', () => { if(win === w) win = undefined })
    w.webContents.once('did-finish-load', () => { if(w === win) { ready = true; present() } })
    void w.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(markup))
  }
}
