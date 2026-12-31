import { File, Paths } from 'expo-file-system'
import { useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { localPreview } from './preview'

export type SecurityPrefs={lock?:boolean,notifications?:boolean}
const file=()=>new File(Paths.document,'security-prefs.json')

export function securityPrefs():SecurityPrefs{
  const f=file()
  return f.exists?JSON.parse(f.textSync()):{}
}

export function useSecurity(){
  const [prefs,set]=useState(securityPrefs)
  const [locked,lock]=useState(!!prefs.lock)
  const background=useRef<number|undefined>(undefined)
  const checking=useRef(false)
  async function unlock(){
    if(checking.current)return
    checking.current=true
    try{if(await localPreview.authenticate('解锁 Clef'))lock(false)}
    finally{checking.current=false}
  }
  useEffect(()=>{
    if(!prefs.lock)return
    const sub=AppState.addEventListener('change',state=>{
      if(state==='background')background.current=Date.now()
      if(state==='active' && background.current!=null){
        if(Date.now()-background.current>30000)lock(true)
        background.current=undefined
      }
    })
    return ()=>sub.remove()
  },[prefs.lock])
  useEffect(()=>{if(locked)void unlock()},[locked])
  function update(change:SecurityPrefs){
    const next={...prefs,...change}
    file().writeSync(JSON.stringify(next))
    set(next)
  }
  return {prefs,update,locked,unlock}
}
