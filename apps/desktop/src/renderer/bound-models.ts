
import type { Execution } from '@clef/contracts'
import type { TaskModel, TaskRoute } from '../ports'

export function selectedModels(provider?: TaskRoute) {
  return provider?.groups?.flatMap(g => g.models.map(model => ({
    id: JSON.stringify([g.serviceId, model]), group:g.name, routeId:g.routeId, model, serviceId:g.serviceId,
  })))
}

// Every binding has its own catalog, even when two services use the same model ID.
export async function loadTaskModels(provider: TaskRoute, load: (routeId: string) => Promise<TaskModel[]>) {
  if (!provider.groups) return load(provider.id)
  const results = await Promise.all(provider.groups.map(async group => {
    const models = await load(group.routeId)
    return group.models.flatMap(id => {
      const match = models.find(m => m.id === id)
      return match ? [{ ...match, id: JSON.stringify([group.serviceId, id]), isDefault: false }] : []
    })
  }))
  return results.flat()
}

export function selectedRoute(routes: TaskRoute[], id: string) {
  return routes.find(r => r.id === id || r.groups?.some(g => g.routeId === id))
}

// Composite IDs live only in the composer. Never send them as API model names.
export function destination(provider: TaskRoute | undefined, execution: Execution): Execution {
  const choices = selectedModels(provider)
  if (!choices) return execution
  const choice = choices.find(o => o.id === execution.model)
  if (!choice) throw new Error('当前模型不可用，请重新选择模型。')
  return { ...execution, routeId: choice.routeId, model: choice.model }
}

