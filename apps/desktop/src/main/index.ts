import { liveReport } from './report'
import { modelDial } from './modeldial'
import { warning, platforms } from '../modeldial'
import { monitor } from './metrics'
import { titleFor } from './meter'
import { trayImage } from './tray-metrics'
import { pinnedQuota, quotaName } from '../metric-sources'
import { GaugeFeed } from './gauge-feed'
import { floating } from './gauge'
import { randomUUID } from 'node:crypto'
import { LocalEngine } from '@clef/client-runtime/local'
import type { ServiceStatus } from '@clef/contracts'
import { macKeychain } from '@clef/keychain'
import { watchService } from '@clef/updater/client'
import { desktopSocketPath } from '@clef/wire'
import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, clipboard, Menu, Notification, nativeImage, powerMonitor, powerSaveBlocker, protocol, shell, screen, Tray } from 'electron'
import { relaySettings } from './relay'
import { relayInstructions, type Counts, type Engine, type Route, type RelayStatus, type SessionRow, type SessionEvent } from '../ports'
import { dataDirectory, dataVariable, productName } from '../resources'
import { Sessions } from './sessions'
import { previewExternalImage } from './attachment-preview'
import { localFiles, previewResponse } from './local-file'
import { workflowClient } from './workflows'
import { triggerClient } from './triggers'
import { desktopHandler } from './ipc'
import { remoteController } from './remote'
import { shellLink } from './link'
import { notificationCenter } from './notifications'
import { phonePairing } from './phone'
import { parseRoute } from './routes'
import { fileSettings } from './settings'
import { shellActions } from './shell'

protocol.registerSchemesAsPrivileged([{ scheme: 'clef-preview', privileges: { standard: true, secure: true, supportFetchAPI: false } }])

const directory = process.env[dataVariable] ?? dataDirectory(app.getPath('home'))
mkdirSync(directory, { recursive: true, mode: 0o700 })
app.setName(productName)
app.setPath('userData', directory)
app.setPath('sessionData', directory)

const page = import.meta.env.DEV && process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL).href
  : pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href

const keychain = macKeychain()
const local = new LocalEngine(desktopSocketPath(directory), 'desktop')
const relay = relaySettings(directory)
const engine: Engine = {
  ...relay,
  subscribeCounts: listener => local.subscribeCounts(listener)
}
let preventSleep = false
let blocker: number | undefined
function updatePower() {
  const needed = preventSleep && counts.running > 0 && !powerMonitor.isOnBatteryPower()
  if (needed && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension')
  if (!needed && blocker !== undefined) {
    powerSaveBlocker.stop(blocker)
    blocker = undefined
  }
}
function setPreventSleep(enabled: boolean) {
  preventSleep = enabled
  updatePower()
}
const store = fileSettings(directory, setPreventSleep, async command => {
  const result = await link.query({type:'provider.admin',requestId:randomUUID(),command})
  if (result.kind !== 'ok') throw Error(result.kind === 'error' ? result.code : 'settings-failed')
})
const workflows = workflowClient(directory, () => publish('workflowsChanged', true))
const triggers = triggerClient(directory, event => {
  if (event.type !== 'notify') publish('triggerChanged', true)
  if (event.type === 'changed' || !Notification.isSupported()) return
  const notice = new Notification(event.type === 'notify' ? { title: event.title, body: event.body } :
    { title: t('事件待审批', 'Trigger approval requested'), body: event.event.action + ' · ' + event.event.source })
  if (event.type === 'pending') notice.on('click', () => navigate({ panel: 'settings', settingsPage: 'triggers' }))
  notice.show()
})
const summaries = new Map<string, SessionRow>()
const runs = new Map<string, Set<string>>()
const center = notificationCenter(directory, store, local, navigate, (items, quickItems, needsYou) => {
  feed.notices=items
  gauge.changed()
  publish('notices', items)
  publish('quickNotices', quickItems)
  if (counts.needsYou !== needsYou) publishCounts({ ...counts, needsYou })
}, t, delivery => {
  const master = summaries.get(JSON.stringify([delivery.runId, delivery.sessionId]))?.masterSessionId
  if (!master) return delivery.runId
  const title = [...summaries.values()].find(row => row.session === master)?.title ?? master
  const number = [...runs.get(master) ?? []].indexOf(delivery.runId) + 1
  return title + ' › ' + (number ? 'Run ' + String(number).padStart(2, '0') : delivery.runId)
}, session => !!window?.isFocused() && !window.isMinimized() && !!sessions?.showing(session))
const phone = phonePairing(directory, event => publish('pair', event))
let auditNotice:Notification|undefined
const remote = remoteController(app.isPackaged ? join(process.resourcesPath,'remote/clef-remote-host')
  : join(import.meta.dirname,'../../../../packages/remote-host/dist/clef-remote-host'),store,phone,state=>{
  publish('remoteStatus',state)
  if (tray && !tray.isDestroyed()) {
    tray.setToolTip(state.active ? productName + ' · ' + t('远程控制中','Remote control active') + lastTitle : productName + lastTitle)

    menus()
    updatePower()
  }
},body=>{
  if(!Notification.isSupported())return
  auditNotice?.close()
  const notice=new Notification({title:productName+' · '+t('远程控制','Remote control'),body,silent:true})
  auditNotice=notice
  notice.show()
  setTimeout(()=>notice.close(),4000).unref()
})
const link = shellLink(directory, center.receive, event => publish('terminal', event), value=>{
  feed.chats = value.chats
  gauge.changed()
  center.setNoted(value.noted ?? [])
  publish('preferences',value)
},()=>{publish('settingsChanged',true);remote.refresh()},remote.devices,remote.offline)
const actions = shellActions(directory, store, local, link, center, phone, navigate, path => service.update(path), t, keychain, remote)

let sessions: Sessions | undefined
let initial: SessionEvent[] | undefined
let window: BrowserWindow | undefined
let popup: BrowserWindow | undefined

let reporting:ReturnType<typeof liveReport>
let dial:ReturnType<typeof modelDial>
let metrics: ReturnType<typeof monitor> | undefined
const feed = new GaugeFeed(summaries, command=>link.query({type:'provider.admin',requestId:randomUUID(),command}),
  ids=>{
    if (ids && !sessions) {
      startOverview()
      initial = undefined
      sessions!.showTree(false)
    }
    sessions?.showGauge(ids)
    if (!window && !ids) {
      sessions?.close()
      sessions=undefined
    }
  }, ()=>sessions, ():void=>gauge.changed())
const gauge = floating(feed, navigate, (key,value)=>{ void metrics?.command({action:'toggle',key,value}) }, ()=>metrics?.usage())
let quitting = false
app.once('before-quit', () => {
  quitting = true
  gauge.dispose()
})
let lastTitle=''
function popupHeight(){return Math.min(screen.getDisplayMatching(tray.getBounds()).workArea.height-12,remote.status().active?774:706)}
let tray: Tray
let trayMenu: Menu
let language = 'zh-CN'
function t(zh: string, en: string) { return language === 'en' ? en : zh }
let service: ReturnType<typeof watchService>
let counts: Counts = { running: 0, needsYou: 0 }
let status: ServiceStatus | undefined
let relayStatus: RelayStatus | undefined
let pending: Route | undefined
let leftAt: number | undefined
let away: { from: number; to: number } | undefined
let locked = false
function leave() { leftAt ??= Date.now() }
function returned() {
  if (locked || leftAt === undefined || !window?.isVisible() || window.isMinimized()) return
  away = { from: leftAt, to: Date.now() }
  leftAt = undefined
  publish('returned', null)
}
const ready = new Set<BrowserWindow>()

function send(win: BrowserWindow, channel: string, data: unknown) {
  if (!ready.has(win)) return
  const frame = win.webContents.mainFrame
  if (!frame.isDestroyed() && frame.url === page) frame.send(channel, JSON.stringify(data))
}

function publish(channel: string, data: unknown) {
  if (window) send(window, channel, data)
  if (popup && (channel === 'modelDial' || channel === 'counts' || channel === 'service')) send(popup, channel, data)
}

function publishCounts(next: Counts) {
  metrics?.running(next.running)
  counts = next
  updatePower()
  publish('counts', counts)
}

function menus() {
  const tools: Electron.MenuItemConstructorOptions[] = [
    { label: t('需要你', 'Needs you'), accelerator: 'CmdOrCtrl+Shift+I', click: () => navigate({ panel: 'inbox' }) },
    { label: t('终端', 'Terminal'), accelerator: 'Ctrl+`', click: () => navigate({ panel: 'terminal' }) },
    { label: t('设置…', 'Settings…'), accelerator: 'CmdOrCtrl+,', click: () => navigate({ panel: 'settings' }) },
    { label: t('检查更新…', 'Check for Updates…'), click: () => navigate({ panel: 'updates' }) },
  ]
  const quit = { role: 'quit', label: t('退出 ', 'Quit ') + productName } as const
  const control: Electron.MenuItemConstructorOptions[] = remote.status().active ? [
    ...(remote.status().canSendFiles ? [{label:t('发送文件到手机…','Send files to phone…'),click:()=>void remote.sendFiles().catch(()=>{})}]:[]),
    {label:t('远程控制中 · 断开','Remote control · Disconnect'),click:remote.disconnect},
    {type:'separator'}
  ] : []
  trayMenu = Menu.buildFromTemplate([...control, { label: t('打开工作区', 'Open workspace'), click: openWindow }, ...tools, quit])
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: productName, submenu: [...tools, { type: 'separator' }, { role: 'hide', label: t('隐藏 ', 'Hide ') + productName }, quit] },
    { label: t('编辑', 'Edit'), submenu: [
      { role: 'undo', label: t('撤销', 'Undo') }, { role: 'redo', label: t('重做', 'Redo') }, { type: 'separator' },
      { role: 'cut', label: t('剪切', 'Cut') }, { role: 'copy', label: t('复制', 'Copy') },
      { role: 'paste', label: t('粘贴', 'Paste') }, { role: 'pasteAndMatchStyle', label: t('粘贴并匹配样式', 'Paste and Match Style') },
      { role: 'delete', label: t('删除', 'Delete') }, { role: 'selectAll', label: t('全选', 'Select All') },
    ] },
    { label: t('显示', 'View'), submenu: [
      { role: 'reload', label: t('重新加载', 'Reload') }, { role: 'forceReload', label: t('强制重新加载', 'Force Reload') },
      { role: 'toggleDevTools', label: t('开发者工具', 'Toggle Developer Tools') }, { type: 'separator' },
      { role: 'resetZoom', label: t('实际大小', 'Actual Size') }, { role: 'zoomIn', label: t('放大', 'Zoom In') },
      { role: 'zoomOut', label: t('缩小', 'Zoom Out') }, { role: 'togglefullscreen', label: t('切换全屏', 'Toggle Full Screen') },
    ] },
    { label: t('窗口', 'Window'), role: 'windowMenu', submenu: [
      { role: 'minimize', label: t('最小化', 'Minimize') }, { role: 'zoom', label: t('缩放', 'Zoom') },
      { role: 'front', label: t('前置全部窗口', 'Bring All to Front') }, { role: 'close', label: t('关闭窗口', 'Close Window') },
    ] },
  ]))
}

function navigate(route: Route) {
  popup?.close()
  if (window && ready.has(window)) send(window, 'panel', route)
  else pending = route
  openWindow()
}

function openWindow() {
  if (quitting || !app.isReady()) return
  if (window) {
    if (window.isMinimized()) window.restore()
    window.focus()
    return
  }
  window = createWindow(false)
}

function toggleTray() {
  if (quitting) return
  if (popup) return popup.close()
  const bounds = tray.getBounds()
  const { workArea } = screen.getDisplayMatching(bounds)
  const x = Math.min(workArea.x + workArea.width - 344, Math.max(workArea.x, Math.round(bounds.x + bounds.width / 2 - 172)))
  popup = createWindow(true)
  popup.setPosition(x, workArea.y + 4)
  popup.on('blur', () => popup?.close())
}

// The first overview can arrive before Electron has even created the window.
function startOverview() {
  initial = []
  sessions = new Sessions(local, event => {
    if (event.kind === 'projection' && !event.session && !event.agentTurn) {
      if (event.reset) { summaries.clear(); runs.clear(); feed.masterTitles.clear() }
      if(event.items.some(({item})=>item.kind==='sessionSummary'&&['completed','failed','stopped'].includes(item.value.state)))metrics?.invalidate()
      for (const { item } of event.items) {
        if (item.kind === 'sessionSummary') summaries.set(JSON.stringify([item.value.run, item.value.session]), item.value)
        if (item.kind === 'orchestrationRun') {
          const { masterSessionId, run } = item.value
          if (item.value.masterTitle && !feed.masterTitles.has(masterSessionId)) feed.masterTitles.set(masterSessionId,item.value.masterTitle)
          if (!runs.has(masterSessionId)) runs.set(masterSessionId, new Set())
          runs.get(masterSessionId)!.add(run)
        }
      }
    }
    if (event.kind==='projection' || event.kind==='block') gauge.changed()
    if (initial) initial.push(event)
    else if (window) send(window, 'sessions', event)
  })
  void sessions.connect()
  return sessions
}

function createWindow(menu: boolean) {
  const win = new BrowserWindow({
    title: productName,
    ...(menu ? { width: 344, height: popupHeight(), frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true }
      : { width: 1440, height: 900, trafficLightPosition: { x: 17, y: 21 }, minWidth: 860, minHeight: 580, titleBarStyle: 'hiddenInset' }),
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, v8CacheOptions: 'bypassHeatCheck',
    },
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  let watcher: FSWatcher | undefined
  let debounce: NodeJS.Timeout | undefined
  function unwatch() {
    clearTimeout(debounce)
    watcher?.close()
    watcher = undefined
  }
  contents.on('did-start-navigation', event => { if (event.isMainFrame) { unwatch(); ready.delete(win) } })
  contents.on('render-process-gone', unwatch)
  contents.once('destroyed', unwatch)
  const view = menu ? new Sessions(local, event => send(win, 'sessions', event)) : sessions ?? startOverview()
  const brainRoot = join(process.env.HOME ?? app.getPath('home'), '.gemini', 'antigravity', 'brain')
  contents.ipc.handle('desktop', desktopHandler(contents, page, {
    report:cmd=>reporting.command(cmd),
    modelDial:cmd=>{
      if(cmd==='open')setImmediate(()=>navigate({panel:'settings',settingsPage:'modeldial'}))
      return dial.command(cmd)
    },
    metrics: async cmd=>{
      if(cmd.action==='resize'){
        if(menu&&popup===win){
          const height=Math.min(cmd.height,screen.getDisplayMatching(tray.getBounds()).workArea.height-12)
          if(win.getSize()[1]!==height)win.setSize(344,height)
        }
        return
      }
      if(cmd.action==='gaugeSize' && cmd.preview){
        const snapshot=await metrics?.command(cmd)
        if(snapshot)gauge.update(snapshot,language==='en',locked,warning(dial.command('read')))
        return
      }
      if(cmd.action==='settings')setImmediate(()=>navigate({panel:'settings',settingsPage:'usage'}))
      if(cmd.action==='home')setImmediate(()=>navigate({panel:'home'}))
      return metrics?.command(cmd)
    },
    store, keychain, engine, sessions: view, triggers: triggers.request, workflows: workflows.request,
    files: localFiles(directory, brainRoot, summaries, command =>
      link.query({ type: 'provider.admin', requestId: randomUUID(), command }), path => shell.showItemInFolder(path)),
    previewExternalImage: (nativeId, file, original) => previewExternalImage(brainRoot, nativeId, file, original),
    watchExternal(nativeId) {
      unwatch()
      if (!nativeId) return
      const logs = join(brainRoot, nativeId, '.system_generated', 'logs')
      try {
        watcher = watch(logs, (_, file) => {
          if (file && !/^transcript(?:_full)?\.jsonl$/.test(file)) return
          clearTimeout(debounce)
          debounce = setTimeout(() => send(win, 'externalChanged', nativeId), 300)
        })
        watcher.on('error', unwatch)
      } catch { unwatch() }
    },
    copyRelayInstructions: () => clipboard.writeText(relayInstructions),
    subscribeCounts() {
      send(win, 'counts', counts)
      if (relayStatus) send(win, 'relay', relayStatus)
      if (status) send(win, 'service', status)
    },
    async shell(call) {
      if ((call.method === 'ready' || call.method === 'setLanguage') && language !== call.language) {
        language = call.language
        menus()
      }
      if (call.method === 'ready') {
        ready.add(win)
        if (!menu && initial) {
          for (const event of initial) send(win, 'sessions', event)
          initial = undefined
        } else if (!menu) view.rendererReady()
        // React has committed the shell. Show it without waiting for compositor feedback.
        win.show()
        if (menu) return send(win, 'panel', { panel: 'tray' })
        const { onboarded } = await store.read()
        const route = pending ?? (!onboarded ? { panel: 'welcome' } : undefined)
        pending = undefined
        if (route) send(win, 'panel', route)
        return
      }
      if (call.method === 'terminal' && call.action.kind === 'open' && call.turnId) {
        const row = [...summaries.values()].find(row => row.turnId === call.turnId)
        if (row?.projectId) return link.terminal(call.action, row.projectId)
      }
      return actions.dispatch(call, away)
    },
  }))
  if (!menu) {
    win.on('hide', leave)
    win.on('minimize', leave)
    win.on('closed', leave)
    win.on('blur', leave)
    win.on('focus', returned)
    win.on('show', returned)
    win.on('restore', returned)
  }
  win.on('closed', () => {
    ready.delete(win)
    if (menu) { view.close(); popup = undefined }
    else {
      window = undefined
      if (gauge.expanded()) {
        view.show(null)
        view.showTree(false)
      } else {
        view.close()
        sessions = undefined
      }
      void phone.cancel()
      link.unwatch()
    }
  })
  void win.loadURL(page)
  return win
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('open-url', (event, url) => {
    const route = parseRoute(url)
    if (!route) return
    event.preventDefault()
    navigate(route)
  })
  app.on('second-instance', (_, argv) => {
    const route = argv.map(parseRoute).find(Boolean)
    if (route) navigate(route)
    else openWindow()
  })
  app.on('activate', openWindow)
  app.on('window-all-closed', () => { /* The menu bar remains available. */ })
  startOverview()
  app.whenReady().then(() => {
    dial=modelDial(directory,s=>publish('modelDial',s),(id,active)=>{
      if(locked||!Notification.isSupported())return
      const n=new Notification({title:platforms[id]+' · ModelDial',
        body:active?t('服务或群体实测出现异常，点击查看。','Service or group signal changed. View details.'):t('监测已恢复正常','Monitoring has returned to normal'),silent:true})
      n.on('click',()=>navigate({panel:'settings',settingsPage:'modeldial'}))
      n.show()
    })
    protocol.handle('clef-preview', previewResponse)
    openWindow()
    const assets = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../../assets')
    if (!app.isPackaged) app.dock?.setIcon(join(import.meta.dirname, '../../src/renderer/clef.png'))
    const trayIcon = nativeImage.createFromPath(join(assets, 'tray.png'))
    trayIcon.setTemplateImage(true)
    tray = new Tray(trayIcon)
    tray.setToolTip(productName)
    metrics=monitor(directory,process.env.HOME??app.getPath('home'),link,summaries,(snapshot,detail)=>{
      const title=titleFor(snapshot,language==='en')
      const q=snapshot.settings.weekly&&pinnedQuota(snapshot.quotas,snapshot.settings.pin)
      const alarm=warning(dial.command('read'))
      const tooltip=(title?' · '+title+(q?' · '+quotaName(q):''):'')+(alarm?t(' · 模型监测异常',' · Model alert'):'')
      if(lastTitle!==tooltip){
        const icon=title&&trayImage(snapshot,language==='en',alarm)
        tray.setImage(icon||trayIcon)
        tray.setTitle(icon?'':title,{fontType:'monospacedDigit'})
        tray.setToolTip(productName+(remote.status().active?' · '+t('远程控制中','Remote control active'):'')+tooltip)
        lastTitle=tooltip
      }
      if(popup)send(popup,'metrics',{...snapshot,data:{...snapshot.data,daily:{}},
        history:Object.fromEntries(Object.entries(snapshot.history).sort(([a],[b])=>b.localeCompare(a)).slice(0,7))})
      if(window&&detail)send(window,'metrics',snapshot)
      gauge.update(snapshot,language==='en',locked,warning(dial.command('read')))
    })
    reporting=liveReport({directory,keychain,metrics,change:s=>publish('report',s)})
    tray.on('click', toggleTray)
    menus()
    tray.on('right-click', () => tray.popUpContextMenu(trayMenu))
    let unsubscribe: (() => void) | undefined
    let relayLink: ReturnType<typeof relay.watchRelay> | undefined
    service = watchService(directory, (next, connected) => {
      const previous = status?.phase
      status = next
      publish('service', next)
      if (next.phase === 'updated' && previous === 'trial') {
        void remote.stop().then(()=>{app.relaunch();app.quit()})
      } else if (connected || previous === 'trial' || (next.phase === 'rolledBack' && previous === 'waiting')) {
        triggers.subscribe()
        workflows.subscribe()
        unsubscribe?.()
        // The engine includes worktrees and omits quick questions. The desktop
        // inbox and Dock share the filtered notice count instead.
        unsubscribe = engine.subscribeCounts(({ running }) => publishCounts({ ...counts, running }))
        void sessions?.connect()
        link.start()
        metrics?.invalidate()
        if (connected && next.phase === 'updated' && next.version === app.getVersion()) navigate({ panel: 'updates' })
        void relayLink?.then(link => link.close(), () => {})
        const watch = relay.watchRelay(value => {
          relayStatus = value
          publish('relay', value)
        })
        relayLink = watch
        const offline = () => {
          if (relayLink !== watch) return
          relayStatus = { type: 'relay.status', status: 'error', reason: 'network', devices: [] }
          publish('relay', relayStatus)
        }
        void watch.then(link => link.closed.then(offline), offline)
      }
    }, (ms, action) => {
      const timer = setTimeout(action, ms)
      return () => clearTimeout(timer)
    })
    powerMonitor.on('lock-screen', () => {
      locked=true
      gauge.collapse()
      void reporting.suspend(true)
      dial.suspend(true)
      metrics?.suspend(true)
      tray.setTitle('');tray.setImage(trayIcon);tray.setToolTip(productName);lastTitle=''
      popup?.close()
      void metrics?.command({action:'read'}).then(s=>gauge.update(s,false,true))
      leave()
    })
    powerMonitor.on('suspend',()=>void reporting.suspend(true))
    powerMonitor.on('suspend',()=>{gauge.collapse();dial.suspend(true);metrics?.suspend(true)})
    powerMonitor.on('resume',()=>{if(!locked){dial.suspend(false);metrics?.suspend(false)}})
    powerMonitor.on('unlock-screen', () => { locked = false; dial.suspend(false); metrics?.suspend(false); returned() })
    powerMonitor.on('resume',()=>{if(!locked)void reporting.suspend(false)})
    powerMonitor.on('unlock-screen',()=>void reporting.suspend(false))
    powerMonitor.on('on-ac', updatePower)
    powerMonitor.on('on-battery', updatePower)
    publishCounts(counts)
    void store.read().then(settings => {
      setPreventSleep(settings.preventSleep)
      if (settings.shortcut) actions.register(settings.shortcut)
    }).catch(() => console.warn('无法恢复桌面设置'))
    app.once('will-quit', event => {
      event.preventDefault()
      void Promise.allSettled([remote.stop(),reporting.stop()]).finally(() => setImmediate(() => app.quit()))
      setPreventSleep(false)
      void relayLink?.then(link => link.close(), () => {})
      triggers.close()
      workflows.close()
      service.close()
      link.close()
      center.close()
      phone.close()
      actions.register('')
      unsubscribe?.()
      dial?.stop()
      metrics?.stop()
      tray.destroy()
    })
  })
}
