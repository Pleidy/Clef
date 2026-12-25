import type { Settings } from '../ports'

export type Label = readonly [string,string]
export interface Manifest {
  id:string
  name:Label
  summary:Label
  disabledSummary?:Label
  keywords:string
  requires:readonly string[]
  data:{
    files:readonly string[]
    settings:readonly (keyof Settings)[]
    services:readonly (keyof typeof import('@clef/keychain').keychainServices)[]
    storage:readonly string[]
    description:Label
  }
}

export function related(entries:readonly Manifest[], id:string, enable:boolean) {
  const order = new Set<string>()
  function visit(key:string) {
    if (order.has(key)) return
    const next = enable ? entries.find(m=>m.id===key)!.requires :
      entries.filter(m=>m.requires.includes(key)).map(m=>m.id)
    for (const item of next) visit(item)
    order.add(key)
  }
  visit(id)
  return [...order]
}
