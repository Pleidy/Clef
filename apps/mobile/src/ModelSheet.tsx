import { useState } from 'react'
import type { Execution } from '@clef/contracts'
import type { Client } from './client'
import type { Direct, DirectChoice } from './direct'
import { useDirectModelPicker, type DirectDraft } from './DirectModelSheet'
import { useMacModelPicker } from './MacModelPicker'
import { useDismissal } from './Motion'
import type { ApprovalMode } from './permissions'
import { Sheet } from './Sheet'

export function ModelSheet({client,initial,close,apply,session,direct,directInitial,switchDirect,settings}:{
  client:Client, session:boolean, initial?:Execution, close():void, apply(value:Execution,permission?:ApprovalMode):void
  direct?:Direct, directInitial?:DirectDraft, switchDirect?(choice:DirectChoice):void, settings?():void
}){
  const {modal,dismiss}=useDismissal()
  const [mode,setMode]=useState<'mac'|'direct'>('mac')
  const mac=useMacModelPicker({active:mode==='mac',client,session,initial,dismiss,close,apply,
    onSwitchDirect:switchDirect && (()=>setMode('direct'))})
  const local=useDirectModelPicker({active:mode==='direct',client,direct,initial:directInitial,dismiss,close,
    apply:switchDirect,onSwitchMac:()=>setMode('mac'),settings})
  const picker=mode==='mac'?mac:local
  return picker && <Sheet modal={modal} {...picker}/>
}
