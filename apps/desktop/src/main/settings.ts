import { createHash } from 'node:crypto'
import type { ProviderAdminCommand } from '@clef/contracts'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Keychain, SettingsStore } from '../ports'
import { keychainServices, normalizeProviderSettings } from '../resources'

type Patch = Extract<ProviderAdminCommand,{kind:'settingsPatch'}>
export function fileSettings(directory: string, onSleepChange?: (enabled: boolean) => void,
  commit?: (patch: Patch) => Promise<void>): SettingsStore {
  const file = join(directory, 'settings.json')
  // Preserve the original baseline for overlapping reads, and the latest for spread copies.
  const snapshots = new WeakMap<object, Record<string, unknown>>()
  let baseline: Record<string, unknown> = {}
  function remember(settings: object, persisted: object = settings) {
    baseline = structuredClone(persisted) as Record<string, unknown>
    snapshots.set(settings, baseline)
  }
  return {
    async read() {
      try {
        const settings = JSON.parse(await readFile(file, 'utf8'))
        normalizeProviderSettings(settings)
        remember(settings)
        return settings
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        const defaults = { providerKeys: {}, preventSleep: false, idleSleep: false }
        remember(defaults, {})
        return defaults
      }
    },
    async write(settings) {
      if (commit) {
        const next = settings as unknown as Record<string, unknown>
        const previous = snapshots.get(settings) ?? baseline
        const changes: Patch['changes'] = []
        for (const key of new Set([...Object.keys(previous),...Object.keys(next)])) {
          const before = JSON.stringify(previous[key])
          const after = JSON.stringify(next[key])
          if (before === after) continue
          changes.push({field:key as Patch['changes'][number]['field'],
            before:createHash('sha256').update(before ?? '').digest('hex'), value:after === undefined ? undefined : JSON.parse(after)})
        }
        if (changes.length) await commit({kind:'settingsPatch',changes})
      } else await writeFile(file, JSON.stringify(settings), { mode: 0o600 })
      remember(settings)
      onSleepChange?.(settings.preventSleep)
    }
  }
}

export async function saveProviderKey(store: SettingsStore, keychain: Keychain, provider: string, key: string) {
  const ref = { service: keychainServices.provider, account: provider }
  await keychain.set(ref, key)
  const settings = await store.read()
  await store.write({ ...settings, providerKeys: { ...settings.providerKeys, [provider]: ref } })
}
