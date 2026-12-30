import { join } from 'node:path'
import { nativeTheme, shell } from 'electron'
import type { ProviderAdminCommand } from '@clef/contracts'
import { localFiles, registerDeliveries } from '../../main/local-file'
import { previewExternalImage, previewImage } from '../../main/attachment-preview'
import { activityImage } from '../../main/task-activity'
import { randomUUID } from 'node:crypto'
import type { Context } from '../../main/extensions'
import { manifest } from './manifest'
import { GaugeFeed } from './gauge-feed'
import { floating } from './gauge'
import { monitor } from './metrics'
import { titleFor, trayFlags } from './meter'
import { trayImage } from './tray-metrics'
import type { MetricSnapshot } from './types'
import { z } from 'zod'
import { gaugeDiameter, sourceIds, pinnedQuota, quotaName } from './metric-sources'

const metricSource = z.enum(sourceIds)
const metricRequest = z.discriminatedUnion('action', [
  z.strictObject({action:z.enum(['read','reload','quota'])}),
  z.strictObject({action:z.literal('toggle'),key:z.enum(['enabled','cpu','memory','speed','weekly','running',
    'network','floating','animate','manual','all','codexQuota','desktopQuota','agyQuota', ...metricSource.options]),value:z.boolean()}),
  z.strictObject({action:z.literal('pin'),key:z.string().max(512)}),
  z.strictObject({action:z.literal('gaugeSize'),size:z.int().min(gaugeDiameter.min).max(gaugeDiameter.max),preview:z.boolean().optional()}),
  z.strictObject({action:z.literal('reveal'),source:metricSource,index:z.int().nonnegative()}),
  z.strictObject({action:z.literal('folder'),source:metricSource,remove:z.int().nonnegative().optional(),reset:z.boolean().optional()}),
])

export function startUsage({directory,desktop,publish,t}:Context) {
  const {mainDirectory,link,summaries,home,watch,sessions,navigate,locked,alarm}=desktop
  const english=()=>t('zh','en')==='en'
  async function query(command:ProviderAdminCommand) {
    const result=await link.query({type:'provider.admin',requestId:randomUUID(),command})
    if (command.kind==='detail' && command.dialogue && command.driver==='claude' && result.kind==='detail')
      registerDeliveries(result,command.offset,command.fromEnd)
    return result
  }
  const brain=join(home,'.gemini','antigravity','brain')
  const files=localFiles(directory,brain,summaries,query,path=>shell.showItemInFolder(path))
  const feed=new GaugeFeed(summaries,query,watch,sessions,():void=>gauge.changed())
  function changed(){
    feed.chats=desktop.chats
    feed.notices=desktop.notices
    feed.masterTitles=desktop.masterTitles
    gauge.changed()
  }
  const gauge=floating(mainDirectory,feed,navigate,(key,value)=>{void metrics.command({action:'toggle',key,value})},()=>metrics.usage(),ipc=>{
    ipc.handle('openLink',(_,href)=>desktop.openLink(href))
    ipc.handle('externalImage',(_,id,file,original)=>previewExternalImage(brain,id,file,original))
    ipc.handle('activityImage',(_,turn,id,original)=>{
      const root=feed.workspace(turn)
      if (root) return activityImage(root,turn,id,original)
    })
    ipc.handle('attachment',(_,session,turn,ref,original)=>{
      if (feed.attachment(session,turn,ref)) return previewImage(join(directory,'attachments'),ref,original)
    })
    ipc.handle('exists',(_,href,externalId)=>files.exists({href,externalId}))
    ipc.handle('image',async(_,href,externalId)=>{
      const file=await files.open({href,externalId})
      if (file?.kind==='image' || file?.kind==='missing') return file
    })
  })
  changed()
  let snapshot:MetricSnapshot
  const metrics=monitor(mainDirectory,directory,home,link,summaries,desktop.popup,(s,detail)=>{
    snapshot=s
    publish(desktop.popup()?{...s,data:{...s.data,daily:{}},
      history:Object.fromEntries(Object.entries(s.history).sort(([a],[b])=>b.localeCompare(a)).slice(0,7))}:undefined,'popup')
    if(detail)publish(s,'window')
    gauge.update(s,english(),locked(),!!alarm())
  })
  metrics.running(desktop.running())
  const {sample,reporting,all,network,running,invalidate,redraw}=metrics
  nativeTheme.on('updated',redraw)
  return {
    provide:{sample,reporting,all,network},
    popupSettings:manifest.id,
    activity:{
      running,invalidate,changed,redraw,expanded:gauge.expanded,dispose:gauge.dispose,
      tray(){
        const title=titleFor(snapshot,english())
        const q=snapshot.settings.weekly&&pinnedQuota(snapshot.quotas,snapshot.settings.pin)
        const flags=trayFlags(snapshot,!!alarm(),nativeTheme.shouldUseDarkColors)
        return {title,key:flags.join('/'),tooltip:title?' · '+title+(q?' · '+quotaName(q):''):'',
          image:()=>trayImage(snapshot,english(),flags)}
      },
    },
    async command(value:unknown){
      const cmd=metricRequest.parse(value)
      const s=await metrics.command(cmd)
      if(cmd.action==='gaugeSize'&&cmd.preview)gauge.update(s,english(),locked(),!!alarm())
      else return s
    },
    suspend(paused:boolean){
      if(paused)gauge.collapse()
      metrics.suspend(paused)
      if(locked())gauge.update(snapshot,english(),true)
    },
    async stop(){
      nativeTheme.off('updated',redraw)
      gauge.dispose()
      await metrics.stop()
    },
  }
}
