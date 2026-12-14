import type { Catalog, Execution, PhoneRoute } from '@clef/contracts'
import { chooseEffort } from '@clef/client-runtime'

export type Model = NonNullable<PhoneRoute['models']>[number]

// The mobile catalog already carries each provider's wire values in display order.
export function effortLevels(model?: Model) {
  return model?.efforts ?? []
}

export function modelProviders({ profiles, routes }: Catalog) {
  const priority = (id: string) => id === 'codex' ? 0 : id === 'claude' ? 1 :
    routes?.some(r => r.id === id && r.name !== id) ? 2 : 3
  return [...new Set(profiles.map(p => p.routeId))].sort((a, b) => priority(a) - priority(b))
}

export function providerDefault(catalog: Catalog, id: string) {
  const choices = catalog.profiles.filter(p => p.routeId === id)
  return choices.find(p => !p.profile) ?? choices[0]
}

export function currentModel(route?: PhoneRoute, execution?: Execution) {
  const id = execution?.model ?? route?.defaultModel
  return route?.models?.find(m => m.id === id && m.serviceId === execution?.serviceId)
}

export function selectModel(base: Execution, model: Model, preferred?: Execution): Execution {
  const levels = effortLevels(model)
  const matches = (value?: Execution) => value?.model === model.id && value.serviceId === model.serviceId
  const effort = chooseEffort(levels, base.serviceId === model.serviceId ? base.effort : undefined,
    matches(preferred) ? preferred?.effort : undefined)
  return { ...base, model: model.id, serviceId: model.serviceId, effort, fast: !!model.fast && !!base.fast }
}

// Resolve against the latest catalog even if the user opened the menu before the response arrived.
export function modelSelection(catalog: Catalog, pending: Execution) {
  const route = catalog.routes?.find(r => r.id === pending.routeId)
  const model = currentModel(route, pending) ?? (!pending.model && !route?.defaultModel ?
    route?.models?.find(m => m.serviceId === pending.serviceId) : undefined)
  const preferred = pending.model ? providerDefault(catalog, pending.routeId) : undefined
  return { route, model, execution: model ? selectModel(pending, model, preferred) : pending }
}
