import { File, Paths } from 'expo-file-system'
import { AppState } from 'react-native'
import type { PhoneSummary } from '@clef/contracts'
import { localPreview } from './preview'

const labels={waiting:'等待你确认',succeeded:'任务已完成',failed:'任务失败'}
export function taskNotifications(){
  let previous=new Map<string,string|undefined>()
  let timer:ReturnType<typeof setTimeout>
  let snapshot=''
  function update({sessions}:PhoneSummary,enabled:boolean){
    const next=new Map<string,string|undefined>()
    let runningCount=0,pendingCount=0,topTitle=''
    for(const {session,title,state} of sessions){
      next.set(session,state)
      if(state==='running' || state==='queued'){
        runningCount++
        topTitle ||= title
      }
      if(state==='waiting'){
        pendingCount++
        if(pendingCount===1)topTitle=title
      }
      const old=previous.get(session)
      if(enabled && AppState.currentState!=='active' && (old==='running' || old==='queued') &&
        (state==='waiting' || state==='succeeded' || state==='failed')){
        void localPreview.scheduleNotification(session,title,labels[state],'clef://session/'+session).catch(()=>{})
      }
    }
    const changed=previous.size!==next.size || sessions.some(r=>previous.get(r.session)!==r.state)
    previous=next
    const value={runningCount,pendingCount,topTitle:topTitle.slice(0,160)}
    const key=JSON.stringify(value)
    if(!changed && snapshot===key)return
    snapshot=key
    clearTimeout(timer)
    timer=setTimeout(()=>new File(Paths.document,'widget-snapshot.json').writeSync(JSON.stringify({...value,updatedAt:Date.now()})),250)
  }
  return {update,dispose:()=>clearTimeout(timer)}
}

export function shortcut(url:string){
  if(url==='clef://ephemeral')return {kind:'ephemeral'} as const
  if(url==='clef://todo')return {kind:'todo'} as const
  if(url.startsWith('clef://share?')){
    const text=new URL(url).searchParams.get('text')
    if(text)return {kind:'share',text} as const
  }
}
