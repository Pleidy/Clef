import { app, dialog, globalShortcut, Notification, Tray } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.HOME
for (const dir of ['home', 'appData', 'userData', 'sessionData', 'crashDumps']) app.setPath(dir, home)
const state = globalThis.fixture = { login: false, shortcuts: new Map(), notifications: [], selection: join(home, 'Atlas') }
app.getLoginItemSettings = () => ({ openAtLogin: state.login })
app.setLoginItemSettings = value => { state.login = value.openAtLogin }
globalShortcut.register = (key, handler) => { state.shortcuts.set(key, handler); return true }
globalShortcut.unregister = key => state.shortcuts.delete(key)
dialog.showOpenDialog = async () => ({ filePaths: [state.selection] })
const setToolTip = Tray.prototype.setToolTip
Tray.prototype.setToolTip = function (text) { state.tray = this; return setToolTip.call(this, text) }
Notification.isSupported = () => true
Notification.prototype.show = function () { state.notifications.push(this) }
Notification.prototype.close = function () { this.dismissed = true }
app.relaunch = () => writeFileSync(join(home, 'relaunch'), '1')
app.getVersion = () => process.env.FIXTURE_VERSION
await import(process.env.FIXTURE_MAIN)
