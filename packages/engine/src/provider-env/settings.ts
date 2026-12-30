import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Driver, type Execution } from '@clef/contracts'
import { MissingKey, type KeyRef } from '@clef/keychain'
import { hasGeminiRoute, normalizeAgyExecution, normalizeProviderSettings } from '@clef/product'
import { nativeRoot, type Endpoint } from '@clef/provider-admin'
import { claude, driverId, driversForProtocol, resolveProfile, resolveRoute, type DriverOptions, type ModelProfile } from '@clef/providers'
import type { Profile as AdminProfile } from '../provider-admin/settings.ts'

type Profile = ModelProfile<string> & { serviceId?: string; guardrails?: { enabled: boolean; text: string } }
type Provider = AdminProfile & { modelProfiles?: Profile[] }
type Proxy = Endpoint & Provider & {
  bindings?: { serviceId: string; routeId: string; models: string[] }[]
  id: string; name?: string; driver?: Driver; defaultDriver?: Driver; runMode?: 'proxy' | 'direct'
}
export type Settings = {
  project?: string
  externalDiscovery?: boolean
  masterCopies?: boolean
  codexHistoryRoots?: string[]
  idleSleep?: boolean
  providerKeys?: Record<string, KeyRef>
  providerPaths?: Partial<Record<Driver, string>>
  providers?: Partial<Record<Driver, Provider>>
  customProviders?: Proxy[]
  modelServices?: (Endpoint & { id: string; name?: string; models: string[] })[]
  worktreeRoot?: string
  settingsVersion?: number
  workspaceConflictPolicy?: 'parallel' | 'queue' | 'worktree'
}

export function settings(directory: string): Settings {
  try {
    const config = JSON.parse(readFileSync(join(directory, 'settings.json'), 'utf8'))
    normalizeProviderSettings(config)
    return config
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return {}
  }
}

export function owner(config: Settings, id: string) {
  return config.customProviders?.find(p => p.id === id || p.bindings?.some(b => b.routeId === id))
}

export function nativeDriver(config: Settings, id: string) {
  const driver = driverId(id)
  return driver === 'gemini' && hasGeminiRoute(config.customProviders) ? undefined : driver
}

export function route(config: Settings, id: string) {
  const native = nativeDriver(config, id)
  if (native) {
    const provider = config.providers?.[native]
    if (provider?.enabled === false) return
    return { id: native, driver: native, profiles: provider?.modelProfiles ?? [], endpoint: undefined, baseUrl: undefined }
  }
  const named = config.customProviders?.filter(p => p.enabled !== false && p.name === id) ?? []
  const runner = owner(config, id) ?? (named.length === 1 ? named[0] : undefined)
  const binding = runner?.bindings?.find(b => b.routeId === id)
  const service = binding && config.modelServices?.find(s => s.id === binding.serviceId)
  if (binding && !service) return
  const proxy = runner && binding && service ? { ...runner, id: binding.routeId, baseUrl:service.baseUrl,
    protocol:service.protocol, credentialType:service.credentialType, defaultModel:binding.models[0] } : runner
  if (!proxy?.baseUrl || proxy.enabled === false) return
  const common = { id: proxy.id, profiles: proxy.modelProfiles ?? [], baseUrl: proxy.baseUrl, endpoint: proxy }
  if (proxy.runMode === 'direct') return { ...common, driver: undefined }
  const enabled = Driver.options.filter(driver => config.providers?.[driver]?.enabled !== false)
  const candidates = driversForProtocol(proxy.protocol, enabled)
  const driver = proxy.driver ?? (proxy.defaultDriver && candidates.includes(proxy.defaultDriver)
    ? proxy.defaultDriver : candidates[0])
  if (candidates.includes(driver)) return { ...common, driver }
}

function claudePermission() {
  try {
    const file = join(nativeRoot('claude', homedir()), 'settings.json')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    return claude.permissionMode(config.permissions?.defaultMode) ?? 'full-access'
  } catch {
    return 'full-access'
  }
}

export function supportsPermission(config: Settings, execution: Execution) {
  const driver = route(config, execution.routeId)?.driver
  const mode = execution.permissionMode === 'assisted' ? 'ask' : execution.permissionMode ?? 'full-access'
  if (!driver) return true
  const exec = execution.transport === 'exec' && mode !== 'ask'
  if (driver === 'gemini') return mode === 'full-access' || mode === 'ask'
  if (driver === 'agy') return mode === 'full-access' || mode === (exec ? 'plan' : 'ask')
  if (driver === 'opencode' && !exec && mode === 'plan') return true
  if (driver === 'claude') return claude.capabilities.permissionModes.includes(mode)
  return ['read-only', 'ask', 'full-access'].includes(mode)
}

// Resolve once, before computing access and workspace ownership. Resumes reuse this execution.
export function executionFor(config: Settings, input: Execution, implicitProfile = true) {
  input = normalizeAgyExecution(input)
  const provider = route(config, input.routeId)
  if (!provider) return 'unsupported-provider'
  const { profiles } = provider
  let profile: Profile | undefined
  if (input.profile) {
    try { profile = resolveProfile(profiles, input.profile) }
    catch { return 'unknown-model-profile' }
  } else profile = profiles.find(p => p.id === 'default')
  let routeId = provider.id
  const model = input.model ?? (profile?.model || provider.endpoint?.defaultModel)
  const runner = owner(config, routeId)
  if (input.serviceId && !runner?.bindings) return 'unknown-model-profile'
  if (runner?.bindings) {
    const bindings = runner.bindings
    const selected = bindings.find(b => b.serviceId === input.serviceId)
    if (input.serviceId && (!selected || (routeId !== runner.id && selected.routeId !== routeId))) return 'unknown-model-profile'
    const pinned = routeId !== runner.id ? bindings.find(b => b.routeId === routeId) : undefined
    const explicit = profile?.serviceId && (!input.model || input.model === profile.model)
      ? bindings.find(b => b.serviceId === profile.serviceId) : undefined
    const matches = bindings.filter(b => model && b.models.includes(model))
    const binding = selected ?? pinned ?? explicit ?? (matches.length === 1 ? matches[0] : undefined)
    if (!binding || !model || !binding.models.includes(model) || !route(config,binding.routeId) ||
        !config.modelServices?.some(s => s.id === binding.serviceId && s.models.includes(model!))) return 'unknown-model-profile'
    routeId = binding.routeId
  }
  const sameModel = !input.model || !profile?.model || profile.model === input.model
  const mode = input.permissionMode ?? profile?.permissionMode ?? (provider.driver === 'claude' ? claudePermission() : undefined)
  return {
    // Ordinary chats can inherit routing and access without opting into a profile's instructions.
    routeId, profile: implicitProfile || input.profile ? profile?.id : undefined, transport: input.transport,
    model, effort: input.effort ?? (sameModel && (implicitProfile || input.profile) ? profile?.effort || undefined : undefined),
    fast: input.fast ?? (sameModel ? profile?.fast : undefined),
    permissionMode: mode,
  }
}

// History RPCs and prompts must use the same proxy, credentials and CLI state directory.
export function launchOptions(directory: string, execution: Execution, cwd: string, resumeSessionId: string | undefined,
  apiKeyRef: string | undefined) {
  const provider = route(settings(directory), execution.routeId)
  if (!provider) throw new Error('unsupported-provider')
  if (provider.endpoint?.bindings && !provider.endpoint.bindings.some(b =>
    b.routeId === execution.routeId && execution.model && b.models.includes(execution.model))) throw new Error('unknown-model-profile')
  if (provider.baseUrl && !apiKeyRef) throw new MissingKey()
  const { driver, endpoint } = provider
  const target = endpoint && resolveRoute([{
    ...endpoint, name: endpoint.name ?? provider.id, enabled: true,
    runMode: endpoint.runMode ?? 'proxy', model: execution.model!, apiKeyRef: apiKeyRef!,
  }], provider.id, undefined, driver)
  const home = homedir()
  const options: DriverOptions = {
    resumeSessionId, cwd, home, apiKeyRef,
    stateDir: execution.routeId === 'claude' ? nativeRoot('claude', home) : join(directory, 'providers', execution.routeId),
    proxy: target?.kind === 'proxy' ? target : undefined,
    profile: { id: execution.profile ?? execution.routeId, alias: execution.routeId, ...execution,
      permissionMode: (execution.permissionMode === 'assisted' ? 'ask' : execution.permissionMode) as NonNullable<DriverOptions['profile']>['permissionMode'] },
  }
  return { provider, target, options }
}
