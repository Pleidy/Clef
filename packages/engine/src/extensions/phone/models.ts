import type { CatalogModel, PhoneRoute } from '@clef/contracts'
import type { Settings } from '../../provider-env/settings.ts'

type Runner = NonNullable<Settings['customProviders']>[number]
type Binding = NonNullable<Runner['bindings']>[number]
type Model = NonNullable<PhoneRoute['models']>[number]

export function boundModels(config: Settings, runner: Runner, binding: Binding, remote: CatalogModel[] = []): Model[] {
  const service = config.modelServices?.find(s => s.id === binding.serviceId)
  if (!service) return []
  const source = runner.bindings?.[0]?.serviceId
  const configured = source === binding.serviceId ? runner.models : undefined
  const models: Model[] = []
  for (const id of binding.models) {
    if (!service.models.includes(id)) continue
    const local = configured?.find((m): m is CatalogModel => typeof m !== 'string' && m.id === id)
    const listed = remote.find(m => m.id === id)
    const efforts = listed?.efforts.length ? listed.efforts : local?.efforts ?? []
    const fast = listed?.fast ?? local?.fast
    models.push({ id, serviceId: service.id, label: service.name ? id + ' · ' + service.name : id,
      efforts, ...(fast !== undefined && { fast }) })
  }
  return models
}
