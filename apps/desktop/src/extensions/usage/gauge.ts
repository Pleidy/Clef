import type { Route } from '../../ports'
import { BrowserWindow, screen, type Rectangle } from 'electron'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import type { MetricSnapshot } from './types'
import type { GaugeFeed } from './gauge-feed'
import { cardUpdates, gaugeBounds, gaugeModel, gaugeSize, panelContains, panelLayout, panelUsage, panelQuotas, type PanelMode, type PanelModel } from './gauge-model'
import markup from './gauge.html?raw'

function surface(mainDirectory:string,bounds:Rectangle, panel:boolean) {
  const w=new BrowserWindow({
    ...bounds, type:process.platform==='darwin'?'panel':undefined,
    frame:false, transparent:true, hasShadow:panel, resizable:false, alwaysOnTop:true, skipTaskbar:true,
    show:false, acceptFirstMouse:true,
    webPreferences:{preload:join(mainDirectory,'../preload/gauge.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false},
  })
  w.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true})
  w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  w.webContents.on('will-navigate',e=>e.preventDefault())
  w.webContents.ipc.on('passThrough',(_,pass)=>w.setIgnoreMouseEvents(pass===true,{forward:true}))
  return w
}

function fit(w:BrowserWindow,b:Rectangle) {
  const old=w.getBounds()
  if (old.width!==b.width || old.height!==b.height || old.x!==b.x || old.y!==b.y) w.setBounds(b)
}

export function floating(mainDirectory:string,feed:GaugeFeed, navigate:(route:Route)=>void, save:(key:'floating',value:boolean)=>void,
  usage:()=>import('@clef/contracts').UsageReport|undefined, bind:(ipc:Electron.IpcMain)=>void) {
  let dial:BrowserWindow|undefined, panel:BrowserWindow|undefined
  let ready=false, loaded=false, hidden=false, disposed=false
  let latest:MetricSnapshot, en=false, alarm=false
  let panelMode:PanelMode|null=null
  let first=0, end=0, pinned=false
  let history:MetricSnapshot['history']|undefined, totals:ReturnType<typeof panelUsage>|undefined
  let lastDial='', lastPanel=''
  const sent=new Map<number,number>()
  let pending:ReturnType<typeof setTimeout>|undefined
  const url='data:text/html;charset=UTF-8,'+encodeURIComponent(markup)

  function present() {
    clearTimeout(pending)
    pending=undefined
    if (!dial || !ready || hidden) return
    const model=gaugeModel(latest,en,!!panel,alarm)
    const bounds=dial.getBounds()
    const area=screen.getDisplayMatching(bounds).workArea
    const fixed=gaugeBounds(area,gaugeSize(model),bounds)
    fit(dial,fixed)
    const text=JSON.stringify(model)
    if (lastDial!==text) {
      dial.webContents.send('gauge',model)
      lastDial=text
    }
    if (!dial.isVisible()) dial.showInactive()
    if (!panel || !panelMode) return
    const now=Date.now()
    const pointer=screen.getCursorScreenPoint()
    const live=panelMode==='live'
    const hover=live && panel.isVisible() && panelContains(panel.getBounds(),pointer)
    const count=feed.update(latest,hover,now)
    const sections=feed.sections(en,now,!live)
    const {requests,more,finished}=sections
    const quotas=live?[]:panelQuotas(latest)
    if (!live && history!==latest.history) {
      history=latest.history
      totals=panelUsage(latest,usage(),now)
    }
    const {bounds:frame,...layout}=panelLayout(area,fixed,count,panelMode,{
      quotas:quotas.length,lines:finished.length,results:finished.filter(r=>r.result).length,
      requests:requests.length+more,providers:totals?.providers.length ?? 0,week:!!totals?.days.length,
    })
    if (live) {
      first=Math.min(first,count-layout.columns)
      end=Math.min(count,Math.max(first+layout.columns,end))
      feed.select(first,end,true)
    }
    fit(panel,frame)
    if (hover && !panelContains(frame,pointer)) changed()
    if (!loaded) return
    const view:PanelModel={...layout,...sections,stats:model,cards:live?feed.cards(en,now):[],quotas,pinned,
      usage:live?undefined:totals}
    const key=JSON.stringify({...view,cards:view.cards.map(c=>[c.key,c.rev,c.bodyRev])})
    if (lastPanel!==key) {
      view.cards=cardUpdates(view.cards,sent)
      panel.webContents.send('panel',view)
      lastPanel=key
    }
  }

  function changed() {
    if (panel && !pending) pending=setTimeout(present,250)
  }
  function collapse() {
    if (!panel) return
    const w=panel
    panel=undefined
    loaded=pinned=false
    panelMode=null
    totals=history=undefined
    first=end=0
    lastPanel=''
    sent.clear()
    feed.close()
    if (!w.isDestroyed()) w.destroy()
    present()
  }
  function toggle(mode:PanelMode) {
    if (panelMode===mode) return collapse()
    if (!dial || hidden) return
    panelMode=mode
    first=end=0
    if (mode==='info') feed.close()
    if (panel) {
      present()
      panel.focus()
      return
    }
    const w=panel=surface(mainDirectory,dial.getBounds(),true)
    const face=dial
    const blur=()=>setImmediate(()=>{
      if (panel===w && !pinned && !w.isFocused() && !face.isFocused()) collapse()
    })
    w.on('blur',blur)
    face.on('blur',blur)
    const ipc=w.webContents.ipc
    bind(ipc)
    ipc.on('pin',()=>{pinned=!pinned;present()})
    ipc.on('mode',()=>toggle(panelMode==='live'?'info':'live'))
    ipc.on('collapse',collapse)
    ipc.on('leave',changed)
    ipc.on('visible',(_,from:number,to:number)=>{
      if (panelMode!=='live') return
      first=from
      end=to
      present()
    })
    ipc.on('openSession',(_,key,child)=>{
      const route=feed.route(key,child)
      if (route) { collapse(); navigate(route) }
    })
    w.on('closed',()=>{face.off('blur',blur);if (panel===w) collapse()})
    w.webContents.once('did-finish-load',()=>{if (panel===w) {loaded=true;present()}})
    w.webContents.once('render-process-gone',()=>{if (panel===w) collapse()})
    w.webContents.on('before-input-event',(_,input)=>{
      if (!loaded && input.key==='Escape') collapse()
    })
    const url=import.meta.env.DEV && process.env.ELECTRON_RENDERER_URL ?
      new URL('gauge.html',process.env.ELECTRON_RENDERER_URL) : pathToFileURL(join(mainDirectory,'../renderer/gauge.html'))
    void w.loadURL(url.href+'#panel').catch(()=>{if (panel===w) collapse()})
    present()
    w.showInactive()
    w.focus()
  }
  function destroy() {
    hidden=true
    collapse()
    clearTimeout(pending)
    pending=undefined
    dial?.destroy()
    dial=undefined
    ready=false
    lastDial=''
  }
  function update(snapshot:MetricSnapshot, english:boolean, hide:boolean, alert=false) {
    if (disposed) return
    latest=snapshot
    en=english
    alarm=alert
    if (!latest.settings.enabled || !latest.settings.floating) return destroy()
    hidden=hide
    if (hide) { collapse(); dial?.hide(); return }
    if (dial) {
      if (!dial.isVisible() || dial.getBounds().width!==latest.settings.gaugeSize+24) present()
      else pending ??= setTimeout(present,250)
      return
    }
    const area=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const size=gaugeSize(gaugeModel(latest,en,false))
    const w=dial=surface(mainDirectory,gaugeBounds(area,size),false)
    screen.on('display-metrics-changed',present)
    screen.on('display-removed',present)
    screen.on('display-added',present)
    w.webContents.ipc.on('hideGauge',()=>save('floating',false))
    w.webContents.ipc.on('toggleGauge',(_,mode:PanelMode)=>toggle(mode))
    w.webContents.ipc.on('collapse',collapse)
    w.webContents.ipc.on('moveGauge',(_,x:number,y:number)=>{
      if (w!==dial || hidden || !Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return
      const target={...w.getBounds(),x,y}
      const next=gaugeBounds(screen.getDisplayMatching(target).workArea,target,target)
      w.setPosition(next.x,next.y)
      if (panel) present()
    })
    w.on('closed',()=>{
      screen.off('display-metrics-changed',present)
      screen.off('display-removed',present)
      screen.off('display-added',present)
      if (w===dial) {dial=undefined;collapse()}
    })
    w.webContents.once('did-finish-load',()=>{if (dial===w) {ready=true;present()}})
    void w.loadURL(url)
  }
  return {update,changed,collapse,expanded:()=>!!panel,dispose(){disposed=true;destroy()}}
}
