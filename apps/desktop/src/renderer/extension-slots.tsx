import { extensions } from '../extensions/renderer'
import type { TaskRoute } from '../ports'
import { useExtensions } from './extension-state'

export function useEvidence(route?:TaskRoute) {
  const states=useExtensions()
  const evidence=extensions.find(entry=>entry.useEvidence)
  return evidence?.useEvidence?.(route,states[evidence.manifest.id]?.phase==='running')
}

export function ExtensionCards() {
  const states=useExtensions()
  return extensions.map(({manifest,Card})=>Card&&states[manifest.id]?.phase==='running'&&<Card key={manifest.id}/>)
}

export function useOverviewExtension(){
  const states=useExtensions()
  const entry=extensions.find(e=>e.useOverview)
  return {entry,enabled:!!entry&&states[entry.manifest.id]?.phase==='running'}
}
