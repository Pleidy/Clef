import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { State } from '@clef/orchestrator'
import { parentOf, nativeParents } from './delete.ts'
import type { Json, WireSession } from '@clef/wire'
import { ListPatch, PhoneAdmin } from '@clef/contracts'

// One writer per engine. Clients submit changed fields only, never their whole local cache.
const stores = new WeakMap<object, ReturnType<typeof createStore>>()
export function preferences(owner: object, directory: string, read?: () => State) {
  if ('prefs' in owner) return owner.prefs as ReturnType<typeof createStore>
  let store = stores.get(owner)
  if (!store) { store = createStore(directory, read); stores.set(owner, store) }
  return store
}
function createStore(directory: string, read?: () => State) {
  const path = join(directory, 'session-list.json')
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  let migrated = false
  for (const chat of Object.values(raw.chats ?? {}) as {deleted?:boolean}[]) {
    if (Object.hasOwn(chat,'deleted')) { delete chat.deleted; migrated = true }
  }
  let state = ListPatch.parse(raw)
  const listeners = new Set<(value: ListPatch) => void>()
  function apply(patch: ListPatch, seed: boolean) {
    if (!Object.keys(patch).length) return state
    // Offline seeds and queued patches may predate a permanent deletion.
    const live = read?.()
    if (live) {
      let masters: Set<string> | undefined
      function exists(id: string) {
        if (Object.hasOwn(live!.sessions,id)) return true
        if (!masters) {
          masters = new Set()
          const parents = nativeParents(live!)
          for (const session of Object.values(live!.sessions)) {
            const run = live!.tasks[live!.attempts[session.attemptId].taskId].runId
            const master = parentOf(session,run,parents)
            if (master) masters.add(master)
          }
        }
        return masters.has(id)
      }
      patch = { ...patch,
        order: patch.order?.filter(exists),
        chats: patch.chats && Object.fromEntries(Object.entries(patch.chats).filter(([id])=>exists(id))),
        noted: patch.noted?.filter(key => {
          try {
            const [kind,id,revision] = JSON.parse(key)
            if (typeof revision === 'number') return Object.hasOwn(live.attempts,id)
            if (kind === 'waiting' || kind === 'failure') return Object.hasOwn(live.turns,id)
          } catch { /* Preserve keys from other reminder types. */ }
          return true
        }),
      }
    }
    const next = { ...state }
    if (patch.noted?.length) next.noted = [...new Set([...(state.noted ?? []), ...patch.noted])].slice(-512)
    if (patch.mode && (!seed || !state.mode)) next.mode = patch.mode
    if (patch.sort && (!seed || !state.sort)) next.sort = patch.sort
    if (patch.order?.length) {
      const incoming = [...new Set(patch.order)]
      const old = state.order ?? []
      const moved = new Set(incoming)
      const known = new Set(old)
      const added = incoming.filter(k => !known.has(k))
      let i = 0
      next.order = seed ? [...old, ...added] : [...added, ...old].map(k => moved.has(k) ? incoming[i++]! : k)
    }
    if (patch.folders) {
      const folders = Object.assign(Object.create(null), state.folders)
      for (const [id, fields] of Object.entries(patch.folders)) {
        if (['__proto__','prototype','constructor'].includes(id)) continue
        folders[id] = seed ? { ...fields, ...folders[id] } : { ...folders[id], ...fields }
      }
      next.folders = folders
    }
    if (patch.chats) {
      const chats = Object.assign(Object.create(null), state.chats) as NonNullable<ListPatch['chats']>
      for (const [id, fields] of Object.entries(patch.chats)) {
        if (['__proto__', 'constructor', 'prototype'].includes(id)) continue
        chats[id] = seed ? { ...fields, ...chats[id] } : { ...chats[id], ...fields }
        if (live && Object.hasOwn(live.sessions,id)) delete chats[id].name
      }
      next.chats = chats
    }
    if (next.chats && (patch.chats || patch.folders)) {
      const chats = {...next.chats}
      for (const [id, chat] of Object.entries(chats)) {
        if (chat.folder && next.folders?.[chat.folder]?.removed) chats[id] = {...chat,folder:'clef:original'}
      }
      next.chats = chats
    }
    return save(next)
  }
  function save(next: ListPatch) {
    if (migrated || JSON.stringify(next) !== JSON.stringify(state)) {
      migrated = false
      writeFileSync(path + '.tmp', JSON.stringify(next), { mode: 0o600 })
      renameSync(path + '.tmp', path)
      state = next
      for (const notify of listeners) notify(state)
    }
    return state
  }
  function forget(ids: string[], turns: string[], attempts: string[]) {
    const chats = { ...state.chats }
    for (const id of ids) delete chats[id]
    save({ ...state, chats, order: state.order?.filter(id => !ids.includes(id)), noted: state.noted?.filter(key => {
      try {
        const [kind, id] = JSON.parse(key)
        return !attempts.includes(id) && (!['waiting','failure'].includes(kind) || !turns.includes(id))
      } catch { return true }
    }) })
  }
  function clearName(id: string) {
    if (!state.chats?.[id]?.name) return
    const chat = { ...state.chats[id] }
    delete chat.name
    save({ ...state, chats: { ...state.chats, [id]: chat } })
  }
  if (migrated) save(state)
  return { apply, forget, clearName, listeners, read: () => state }
}

export function applyPreferences(prefs:ReturnType<typeof preferences>,raw:Json,link:WireSession){
  if(!raw||typeof raw!=='object'||!('type' in raw)||raw.type!=='phone.manage')return false
  const {action}=PhoneAdmin.parse(raw)
  if(action.kind!=='preferences')return false
  link.send({type:'phone.preferences',value:prefs.apply(action.patch,action.seed)})
  return true
}
