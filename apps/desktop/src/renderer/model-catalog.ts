import { useEffect, useSyncExternalStore } from 'react'
import type { TaskModel, TaskRoute } from '../ports'
import { loadTaskModels } from './bound-models'

type Snapshot = { models: TaskModel[]; loading: boolean; failed: boolean }
const empty: Snapshot = { models: [], loading: false, failed: false }
const entries = new Map<string, ReturnType<typeof entry>>()
const freshFor = 5 * 60_000

function restored(key: string, scope: string): TaskModel[] {
  try {
    const cache = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (cache?.scope === scope && Array.isArray(cache.models) && cache.models.every((m: TaskModel) =>
      typeof m.id === 'string' && typeof m.label === 'string' && Array.isArray(m.efforts) &&
      m.efforts.every(v => typeof v === 'string'))) return cache.models
  } catch { /* The in-memory cache also works without persistent storage. */ }
  return []
}

function entry(provider: TaskRoute, scope: string) {
  const key = 'chat.catalog.v2.' + provider.id
  // The engine's Gemini catalog is already persisted and scoped to the active account.
  const nativeGemini = provider.route.kind === 'native' && provider.route.driver === 'gemini'
  let state: Snapshot = { ...empty, models: nativeGemini ? [] : restored(key, scope) }
  let updated = 0
  let pending: Promise<TaskModel[]> | undefined
  const listeners = new Set<() => void>()
  function publish(next: Snapshot) {
    state = next
    for (const notify of listeners) notify()
  }
  function refresh(force = false): Promise<TaskModel[]> {
    if (pending) return pending
    if (!force && !state.failed && Date.now() - updated < freshFor) return Promise.resolve(state.models)
    publish({ ...state, loading: true, failed: false })
    let failed = false
    pending = loadTaskModels(provider, async id => {
      try {
        const models = await window.clef.taskModels(id)
        if (!models.length && !nativeGemini) throw new Error('empty-catalog')
        return models
      } catch {
        failed = true
        const group = provider.groups?.find(g => g.routeId === id)
        if (!group) return state.models
        // Preserve only this binding's previous values, never a same-named model from another service.
        return group.models.flatMap(model => {
          const saved = state.models.find(m => m.id === JSON.stringify([group.serviceId, model]))
          return saved ? [{ ...saved, id: model }] : []
        })
      }
    }).then(models => {
      if (!failed) updated = Date.now()
      if (!nativeGemini && models.length && entries.get(scope)?.read === read) {
        try { localStorage.setItem(key, JSON.stringify({ scope, models })) } catch { /* memory only */ }
      }
      publish({ models, failed, loading: false })
      return models
    }).catch(() => {
      publish({ ...state, failed: true, loading: false })
      return state.models
    }).finally(() => { pending = undefined })
    return pending
  }
  const read = () => state
  return { id: provider.id, read, refresh, subscribe(notify: () => void) {
    listeners.add(notify)
    return () => { listeners.delete(notify) }
  } }
}

function catalog(provider: TaskRoute) {
  const scope = provider.catalogKey ?? JSON.stringify([provider.id, provider.groups])
  let current = entries.get(scope)
  if (!current) {
    for (const [key, old] of entries) if (old.id === provider.id) entries.delete(key)
    current = entry(provider, scope)
    entries.set(scope, current)
  }
  return current
}

export function refreshModels() {
  for (const value of entries.values()) void value.refresh(true)
}
export function preloadModels(routes: TaskRoute[]) {
  for (const route of routes) void catalog(route).refresh()
}

export function cachedModels(provider: TaskRoute) {
  return catalog(provider).read().models
}

const idle = { subscribe: () => () => {}, read: () => empty, refresh: async () => empty.models }
export function useModelCatalog(provider: TaskRoute | undefined, enabled: boolean) {
  const current = provider ? catalog(provider) : idle
  const snapshot = useSyncExternalStore(current.subscribe, current.read)
  useEffect(() => { if (enabled) void current.refresh() }, [current, enabled])
  return { models: snapshot.models, ready: current.refresh,
    status: { loading: snapshot.loading, failed: snapshot.failed, builtin: snapshot.models.some(m => m.builtin),
      refresh: () => { if (enabled) void current.refresh(true) } } }
}
