import { useSyncExternalStore } from 'react'
import type { ExtensionStates } from '../ports'

let states:ExtensionStates={}
const listeners=new Set<()=>void>()
let off:()=>void
function receive(next:ExtensionStates) {
  states=next
  for(const update of listeners) update()
}
function subscribe(update:()=>void) {
  listeners.add(update)
  if(listeners.size===1) {
    const before=states
    off=window.clef.onExtensions(receive)
    void window.clef.extensions().then(next=>{if(before===states)receive(next)})
  }
  return ()=>{
    listeners.delete(update)
    if(!listeners.size) off()
  }
}
export function useExtensions() {
  return useSyncExternalStore(subscribe,()=>states,()=>states)
}
