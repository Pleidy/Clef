import { randomUUID } from 'node:crypto'
import type { Context } from '../../main/extensions'
import { manifest } from './manifest'
import { GaugeFeed } from './gauge-feed'
import { floating } from './gauge'
import { monitor } from './metrics'
import { titleFor } from './meter'
import { trayImage } from './tray-metrics'
import type { MetricSnapshot } from './types'
import { z } from 'zod'
import { gaugeDiameter, sourceIds, pinnedQuota, quotaName } from './metric-sources'

const metricSource = z.enum(sourceIds)
const metricRequest = z.discriminatedUnion('action', [
  z.strictObject({action:z.enum(['read','reload','quota'])}),
  z.strictObject({action:z.literal('toggle'),key:z.enum(['enabled','cpu','memory','speed','weekly','running',
    'network','floating','gaugeDetail','animate','manual','all','codexQuota','desktopQuota','agyQuota', ...metricSource.options]),value:z.boolean()}),
  z.strictObject({action:z.literal('pin'),key:z.string().max(512)}),
  z.strictObject({action:z.literal('gaugeSize'),size:z.int().min(gaugeDiameter.min).max(gaugeDiameter.max),preview:z.boolean().optional()}),
  z.strictObject({action:z.literal('reveal'),source:metricSource,index:z.int().nonnegative()}),
  z.strictObject({action:z.literal('folder'),source:metricSource,remove:z.int().nonnegative().optional(),reset:z.boolean().optional()}),
])

export function startUsage({directory,desktop,publish,t}:Context) {
  const {mainDirectory,link,summaries,home,watch,sessions,navigate,locked,alarm}=desktop
  const english=()=>t('zh','en')==='en'
  const feed=new GaugeFeed(summaries,command=>link.query({type:'provider.admin',requestId:randomUUID(),command}),
    watch,sessions,():void=>gauge.changed())
  function changed(){
    feed.chats=desktop.chats
    feed.notices=desktop.notices
    feed.masterTitles=desktop.masterTitles
    gauge.changed()
  }
  const gauge=floating(mainDirectory,feed,navigate,(key,value)=>{void metrics.command({action:'toggle',key,value})},()=>metrics.usage())
  changed()
  let snapshot:MetricSnapshot
  const metrics=monitor(mainDirectory,directory,home,link,summaries,(s,detail)=>{
    snapshot=s
    if(desktop.popup())publish({...s,data:{...s.data,daily:{}},
      history:Object.fromEntries(Object.entries(s.history).sort(([a],[b])=>b.localeCompare(a)).slice(0,7))},'popup')
    if(detail)publish(s,'window')
    gauge.update(s,english(),locked(),!!alarm())
  })
  metrics.running(desktop.running())
  const {sample,reporting,all,network,running,invalidate,redraw}=metrics
  return {
    provide:{sample,reporting,all,network},
    popupSettings:manifest.id,
    activity:{
      running,invalidate,changed,redraw,expanded:gauge.expanded,dispose:gauge.dispose,
      tray(){
        const title=titleFor(snapshot,english())
        const q=snapshot.settings.weekly&&pinnedQuota(snapshot.quotas,snapshot.settings.pin)
        return {title,tooltip:title?' · '+title+(q?' · '+quotaName(q):''):'',
          image:()=>trayImage(snapshot,english(),!!alarm())}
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
      gauge.dispose()
      await metrics.stop()
    },
  }
}
