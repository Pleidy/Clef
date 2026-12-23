import { existsSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Driver, type ProviderNetwork } from '@clef/contracts'
import { nativeDriver, owner, settings as readSettings, type Settings } from '../provider-env/settings.ts'
import { AdminError, credentialRef, installMethods, templates, type AuthMode } from '@clef/provider-admin'

export type Profile = { enabled?: boolean, authMode?: AuthMode, network?: ProviderNetwork }
// Read on each operation so desktop key rotation is visible without restarting clefd.
export function adminSettings(directory: string) {
  const file = join(directory, 'settings.json')
  const read = () => readSettings(directory)
  function save(settings: Settings) {
    writeFileSync(file + '.tmp', JSON.stringify(settings), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  const current = read()
  if ((current.settingsVersion ?? 1) < 2) {
    current.settingsVersion = 2
    current.workspaceConflictPolicy = 'parallel'
    save(current)
  }
  // Only 1.x seeded this profile with the stock Claude instructions. Never migrate a later explicit ask again.
  const marker = join(directory, '.migrated-claude-permissions')
  if (!existsSync(marker)) {
    const settings = read()
    const profile = settings.providers?.claude?.modelProfiles?.find(p => p.id === 'default')
    if (profile?.alias === '默认' && profile.fast === false && profile.guardrails?.enabled &&
        profile.guardrails.text === '1. 仅改动本次目标直接涉及的代码，严禁顺手重构无关旧逻辑、批量调整代码风格或增删无关注释。\n2. 直接给出改动与验证结论，避免冗长铺垫。') {
      if (profile.permissionMode === 'ask') {
        delete profile.permissionMode
        save(settings)
      }
      writeFileSync(marker, '')
    }
  }
  function profile(routeId: string, settings = read()): Profile {
    if (nativeDriver(settings, routeId) === routeId) {
      const provider = settings.providers?.[routeId as Driver] ?? {}
      if (routeId === 'claude') return { ...provider, authMode: 'native_env' }
      if (routeId === 'gemini' && !settings.providerKeys?.[routeId]) provider.authMode ??= 'native_env'
      return provider
    }
    const custom = owner(settings, routeId)
    if (!custom) throw new AdminError('unknown-route')
    return custom
  }
  return {
    read, save, profile,
    keyId(routeId: string) {
      const p = owner(read(), routeId)
      return p?.bindings?.find(b => b.routeId === routeId)?.serviceId ?? routeId
    },
    list() {
      const settings = read()
      const routes = (settings.customProviders ?? []).map(p => ({ routeId: p.id, enabled: p.enabled !== false,
        network: p.network ?? { mode: 'system' as const }, hasCredential: p.bindings ? p.bindings.some(b => !!settings.providerKeys?.[b.serviceId]) : Boolean(settings.providerKeys?.[p.id]) }))
      return { kind: 'list' as const, routes, templates, providers: Driver.options.filter(
        driver => nativeDriver(settings, driver)).map(driver => {
        const p = profile(driver, settings)
        return { driver, enabled: p.enabled !== false, methods: installMethods(driver), authMode: p.authMode,
          network: p.network ?? { mode: 'system' as const }, hasCredential: driver !== 'claude' && Boolean(settings.providerKeys?.[driver]) }
      }) }
    },
    configure(routeId: string, update: Profile) {
      const settings = read()
      if (update.authMode === 'gateway') throw new AdminError('unsupported-auth')
      if (update.authMode === 'oauth' && ['claude', 'dsh', 'pi'].includes(routeId)) throw new AdminError('unsupported-auth')
      const merged = Object.assign(profile(routeId, settings), update)
      if (nativeDriver(settings, routeId) === routeId) (settings.providers ??= {})[routeId as Driver] = merged
      save(settings)
    },
    credential(routeId: string, enabled: boolean) {
      const settings = read()
      const p = profile(routeId, settings)
      const refs = settings.providerKeys ??= {}
      if (enabled) {
        refs[routeId] = credentialRef(routeId)
        delete p.authMode
      }
      else delete refs[routeId]
      save(settings)
    },
    enabled(routeId: string) {
      const settings = read()
      return nativeDriver(settings, routeId) === routeId ? settings.providers?.[routeId as Driver]?.enabled !== false :
        owner(settings, routeId)?.enabled !== false
    },
  }
}
