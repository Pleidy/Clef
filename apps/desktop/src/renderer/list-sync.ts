import { useEffect, useSyncExternalStore } from 'react'
import type { ListPatch } from '@clef/contracts'
import type { Flags } from './workspace'
import { saveNotes } from './review-notes'
import { readView } from './session-list'

const storage = typeof localStorage === 'undefined' ? undefined : localStorage
const queue: ListPatch[] = JSON.parse(storage?.listOutbox || '[]')
for (const patch of queue) for (const chat of Object.values(patch.chats ?? {})) Reflect.deleteProperty(chat,'deleted')
let noted: string[] = JSON.parse(storage?.notedRequests || '[]')
const listeners = new Set<() => void>()
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const getNoted = () => noted
export const useNoted = () => useSyncExternalStore(subscribe, getNoted, getNoted)
function updateNoted(values: string[]) {
  const next = [...new Set(values)].slice(-512)
  if (JSON.stringify(next) === JSON.stringify(noted)) return
  noted = next
  if (storage) storage.notedRequests = JSON.stringify(noted)
  listeners.forEach(fn => fn())
}
export function acknowledge(key: string) {
  if (noted.includes(key)) return
  organize({ noted: [key] })
  updateNoted([...noted, key])
}
export const externalDrafts = new Map<string,string>()
let wake = () => {}
export function organize(patch: ListPatch) {
  queue.push(patch)
  if (storage) storage.listOutbox = JSON.stringify(queue)
  wake()
}
export function queuedChats() {
  return queue.flatMap(p=>[...Object.keys(p.chats??{}),...p.order??[]])
}
export function forgetChats(ids:Set<string>) {
  for (const id of ids) { externalDrafts.delete(id); saveNotes(id, []) }
  for (const patch of queue) {
    for (const id of ids) delete patch.chats?.[id]
    if (patch.order) patch.order = patch.order.filter(id=>!ids.has(id))
  }
  for (let i=queue.length-1;i>=0;i--) {
    const p = queue[i]
    if (!p.mode && !p.sort && !p.noted?.length && !p.order?.length && !Object.keys(p.chats??{}).length && !p.folders)
      queue.splice(i,1)
  }
  localStorage.listOutbox = JSON.stringify(queue)
  const view = readView(localStorage.sessionList)
  localStorage.sessionList = JSON.stringify({...view,order:view.order.filter(id=>!ids.has(id))})
  window.dispatchEvent(new Event('clef:list'))
}
export function useListSync(enabled: boolean, setFlags: (value: Record<string, Flags>) => void) {
  useEffect(() => {
    if (!enabled) return
    let active = true, busy = false
    let pushed = 0
    function apply(result:ListPatch) {
      updateNoted([...result.noted ?? [], ...queue.flatMap(p=>p.noted??[])])
      const flags: Record<string, Flags> = JSON.parse(localStorage.sessionFlags || '{}')
      for (const [key, fields] of Object.entries(result.chats ?? {})) flags[key] = { ...flags[key], name:undefined, ...fields }
      const json = JSON.stringify(flags)
      if (json !== localStorage.sessionFlags) { localStorage.sessionFlags = json; setFlags(flags) }
      const view = readView(localStorage.sessionList)
      const folders = JSON.stringify(result.folders ?? {})
      if (folders !== localStorage.clefFolders) {
        localStorage.clefFolders = folders
        window.dispatchEvent(new Event('clef:list'))
      }
      const ids = new Set(result.order ?? view.order)
      const merged = { ...view, mode: result.mode ?? view.mode, sort: result.sort ?? view.sort,
        order: [...ids] }
      if (JSON.stringify(merged) !== JSON.stringify(view)) {
        localStorage.sessionList = JSON.stringify(merged)
        window.dispatchEvent(new Event('clef:list'))
      }
    }
    const unsubscribe = window.clef.onPreferences(value=>{ pushed++; apply(value) })
    async function sync() {
      if (!active || busy) return
      busy = true
      try {
        let result: ListPatch = {}
        let version = pushed
        do {
          version = pushed
          const seed = !localStorage.listSeededV19
          const flags: Record<string, Flags> = JSON.parse(localStorage.sessionFlags || '{}')
          const { mode, sort, order } = readView(localStorage.sessionList)
          const patch = seed ? { noted, mode, sort, order, chats: Object.fromEntries(Object.entries(flags)
            .map(([key, { name, pinned, archived, folder }]) => [key, { name, pinned, archived, folder }])) } : queue[0]
          result = await window.clef.listPreferences(patch ?? {}, seed)
          if (!active) return
          if (seed) localStorage.listSeededV19 = '1'
          else if (patch && queue[0]===patch) { queue.shift(); localStorage.listOutbox = JSON.stringify(queue) }
        } while (queue.length)
        if (version === pushed) apply(result)
      } catch { /* Retain unacknowledged changes across restarts. */ }
      finally { busy = false }
    }
    wake = () => void sync()
    wake()
    const timer = setInterval(wake, 60000)
    return () => { active = false; unsubscribe(); clearInterval(timer); wake = () => {} }
  }, [enabled, setFlags])
}
