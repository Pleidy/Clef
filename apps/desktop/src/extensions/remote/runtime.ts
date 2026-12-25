import { app, Notification } from 'electron'
import { join } from 'node:path'
import { z } from 'zod'
import type { ShellMessage } from '@clef/contracts'
import { productName } from '../../resources'
import type { Context } from '../../main/extensions'
import { remoteController, type Devices } from './controller'

const id=z.string().min(1)
const request=z.discriminatedUnion('method',[
  z.strictObject({method:z.enum(['remoteStatus','remoteDisconnect','remoteSendFiles'])}),
  z.strictObject({method:z.literal('remoteAuthorize'),deviceId:id,allowed:z.boolean()}),
  z.strictObject({method:z.literal('remoteRequestPermission'),permission:z.enum(['accessibility','screen','speech']).optional()}),
  z.strictObject({method:z.literal('remoteConfig'),patch:z.strictObject({
    stayAwake:z.boolean().optional(),qualityPreset:z.enum(['auto','high','balanced','saver']).optional()
  })}),
])

export function startRemote({desktop,store,dependencies,publish,t}:Context){
  const phone=dependencies.phone as Devices
  let auditNotice:Notification|undefined
  let timer:NodeJS.Timeout|undefined
  const remote=remoteController(app.isPackaged ? join(process.resourcesPath,'remote/clef-remote-host')
    : join(desktop.mainDirectory,'../../../../packages/remote-host/dist/clef-remote-host'),store,phone,publish,body=>{
    if(!Notification.isSupported())return
    auditNotice?.close()
    clearTimeout(timer)
    const notice=new Notification({title:productName+' · '+t('远程控制','Remote control'),body,silent:true})
    auditNotice=notice
    notice.show()
    timer=setTimeout(()=>notice.close(),4000).unref()
  })
  remote.connect()
  return {
    offline:remote.offline,
    settingsChanged:remote.refresh,
    message(event:ShellMessage){
      if(event.type==='desktop.phoneDevicesSnapshot'||event.type==='desktop.phoneDevicesChanged')remote.devices(event)
    },
    menu(){
      const state=remote.status()
      if(!state.active)return
      const items:Electron.MenuItemConstructorOptions[]=[
        ...(state.canSendFiles?[{label:t('发送文件到手机…','Send files to phone…'),click:()=>void remote.sendFiles().catch(()=>{})}]:[]),
        {label:t('远程控制中 · 断开','Remote control · Disconnect'),click:remote.disconnect},
        {type:'separator'},
      ]
      return {items,tooltip:' · '+t('远程控制中','Remote control active'),extraHeight:68}
    },
    command(value:unknown){
      const call=request.parse(value)
      switch(call.method){
        case 'remoteStatus': return remote.status()
        case 'remoteDisconnect': return remote.disconnect()
        case 'remoteRequestPermission': return remote.permissions(call.permission)
        case 'remoteAuthorize': return remote.authorize(call.deviceId,call.allowed)
        case 'remoteConfig': return remote.configure(call.patch)
        case 'remoteSendFiles': return remote.sendFiles()
      }
    },
    async stop(){
      clearTimeout(timer)
      auditNotice?.close()
      await remote.stop()
    },
  }
}
