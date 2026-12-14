import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AdminResult } from '@clef/contracts'
import { localSocketPath } from '@clef/wire'
import type { SettingsStore, TaskModel } from '../ports'

type Catalog = Extract<AdminResult, { kind: 'catalog' }>

// The public catalog lists supported levels only. Read the recommendation from
// the same Codex cache, and only forward levels advertised by that model.
export async function withEfforts(catalog: Catalog, store: SettingsStore): Promise<Omit<Catalog, 'models'> & { models: TaskModel[] }> {
  if (catalog.routeId !== 'codex' || catalog.source !== 'models_cache.json') return catalog
  const native = (await store.read()).providers?.codex?.authMode === 'native_env'
  const root = native ? process.env.CODEX_HOME || join(homedir(), '.codex') : join(dirname(localSocketPath()), 'providers', 'codex')
  try {
    const cache = JSON.parse(await readFile(join(root, 'models_cache.json'), 'utf8'))
    const levels = new Map<string, string>(cache.models.map((m: { slug: string; default_reasoning_level?: string }) =>
      [m.slug, m.default_reasoning_level]))
    return { ...catalog, models: catalog.models.map(model => {
      const recommendedEffort = levels.get(model.id)
      return recommendedEffort && model.efforts.includes(recommendedEffort) ? { ...model, recommendedEffort } : model
    }) }
  } catch {
    // A refresh may replace the cache while the dialog is open.
    return catalog
  }
}
