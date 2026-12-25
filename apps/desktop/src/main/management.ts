import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { projectRepositories } from './repositories'
import { hasGeminiRoute, keychainServices } from '../resources'
import { powerMonitor } from 'electron'
import { z } from 'zod'
import {
  Driver, FeatureProgress, FileAction, FileQuery, GitAction, ProjectList,
  ProviderAdminRequest, SessionInfo, type Command, type LocalCatalog, type PhoneAdmin,
} from '@clef/contracts'
import type { LocalEngine } from '@clef/client-runtime/local'
import type { Settings, SettingsStore } from '../ports'
import type { shellLink } from './link'
import { phoneAddresses, type phonePairing } from './phone'

import { registerToolImage } from './attachment-preview'
import { withEfforts } from './model-efforts'
import { edit, modelSettings, updateModels } from './model-config'
export type { Model, ModelEdit, ModelSettings, Endpoint } from './model-config'

const id = z.string().trim().min(1)
const project = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('projectRename'), projectId: id, name: id }),
  z.strictObject({ kind: z.literal('projectRemove'), projectId: id }),
])
export type ProjectEdit = z.infer<typeof project>
export type DeviceAction = Extract<PhoneAdmin['action'], { kind: 'revoke' | 'readOnly' }>
export const managementRequests = [
  z.strictObject({ method: z.literal('providerAdmin'), command: ProviderAdminRequest.shape.command }),
  z.strictObject({ method: z.literal('fileQuery'), query: FileQuery.shape.query }),
  z.strictObject({ method: z.literal('fileAction'), action: FileAction }),
  z.strictObject({ method: z.literal('deleteSession'),sessionId:id,external:z.boolean().optional() }),
  z.strictObject({ method: z.literal('nameSession'), sessionId: id, title: id }),
  z.strictObject({ method: z.literal('sessionInfo'), sessionId: id }),
  z.strictObject({ method: z.literal('mergeReview'), turnId: id, targetHead: id, head: id }),
  z.strictObject({ method: z.literal('turnGit'), sessionId: id, turnId: id, git: GitAction }),
  z.strictObject({ method: z.literal('repositories') }),
  z.strictObject({ method: z.literal('projects'), edit: project.optional() }),
  z.strictObject({ method: z.literal('modelSettings'), edit: edit.optional() }),
  z.strictObject({ method: z.literal('phoneSettings'), address: id.optional() }),
  z.strictObject({ method: z.literal('sleepSettings'), change: z.strictObject({
    key: z.enum(['preventSleep', 'idleSleep']), enabled: z.boolean(),
  }).optional() }),
  z.strictObject({ method: z.literal('devices'), action: z.strictObject({ kind: z.enum(['revoke', 'readOnly']), deviceId: id }).optional() }),
] as const
type ManagementRequest = z.infer<typeof managementRequests[number]>

function routes(settings: Settings) {
  return [...Driver.options.filter(id => id !== 'gemini' || !hasGeminiRoute(settings.customProviders)).map(id => ({ id, ...settings.providers?.[id] })), ...settings.customProviders ?? []]
}

export function phoneCatalog(settings: Settings, projects: ProjectList): LocalCatalog {
  const list = projects.map(({ projectId, name }) => ({ path: projectId, name }))
  if (settings.project && !list.some(p => p.path === settings.project)) {
    list.unshift({ path: settings.project, name: basename(settings.project) })
  }
  return {
    projects: list.map(p => ({ ...p, id: createHash('sha256').update(p.path).digest('base64url'),
      isolation: 'auto', conflictPolicy: settings.workspaceConflictPolicy ?? 'parallel' })),
    profiles: routes(settings).filter(p => p.enabled !== false).flatMap(p => {
      const choices = (p.modelProfiles ?? []).map(({ id, alias, model, serviceId, effort, fast, permissionMode }) =>
        ({ routeId: p.id, profile: alias || id, model, serviceId, effort, fast, permissionMode }))
      return choices.length ? choices : [{ routeId: p.id, model: 'defaultModel' in p ? p.defaultModel : undefined }]
    }),
  }
}

export function management(store: SettingsStore, local: LocalEngine, link: ReturnType<typeof shellLink>,
  phone: ReturnType<typeof phonePairing>, keychain:import('../ports').Keychain) {
  async function send(body: Command['body']) {
    return (await local.request({ type: 'command', body, operationId: randomUUID() })).result
  }
  async function feature(body: Command['body']) {
    const result = await send(body)
    if (result.status !== 'accepted' || !result.ref) throw Error('missing-item')
    return link.item(result.ref)
  }
  async function progress(ref: string) {
    let progress = FeatureProgress.parse(await link.item(ref))
    while (progress.state === 'pending') {
      await new Promise(resolve => setTimeout(resolve, 100))
      progress = FeatureProgress.parse(await link.item(ref))
    }
    return progress
  }
  async function selectProject(path: string) {
    const result = await send({ kind: 'projectAdd', path })
    if (result.status !== 'accepted' || !result.ref || (await progress(result.ref)).state !== 'completed') throw Error('project-add-failed')
    await store.write({ ...await store.read(), project: path })
    await sync()
  }
  async function sync() {
    const projects = ProjectList.parse(await feature({ kind: 'projectList' }))
    await phone.devices(phoneCatalog(await store.read(), projects))
    return projects
  }
  async function dispatch(call: ManagementRequest) {
    switch (call.method) {
      case 'fileQuery': return link.query({ type: 'files.query', query: call.query, requestId: randomUUID() })
      case 'fileAction': return send(call.action)
      case 'deleteSession': return send({kind:'deleteSession',sessionId:call.sessionId,external:call.external})
      case 'nameSession': return send({ kind: 'nameSession', sessionId: call.sessionId, title: call.title })
      case 'sessionInfo': return SessionInfo.parse(await feature({ kind: 'sessionInfo', sessionId: call.sessionId }))
      case 'mergeReview': return link.item(['merge-review', call.turnId, call.targetHead, call.head].join('/'))
      case 'turnGit': {
        const { sessionId, turnId, git } = call
        const result = await send({ kind: 'turnGit', sessionId, turnId, git })
        if (result.status === 'rejected') return { state: 'failed', reason: result.reason }
        if (result.status !== 'accepted' || !result.ref) throw Error('missing-item')
        return progress(result.ref)
      }
      case 'devices': return phone.manage(call.action)
      case 'phoneSettings': {
        const state = await phone.status(call.address ? { kind: 'listen', address: call.address } : { kind: 'list' })
        return { ...state, addresses: phoneAddresses() }
      }
      case 'sleepSettings': {
        const settings = await store.read()
        if (call.change) {
          settings[call.change.key] = call.change.enabled
          await store.write(settings)
        }
        return { preventSleep: !!settings.preventSleep, idleSleep: !!settings.idleSleep, onBattery: powerMonitor.isOnBatteryPower() }
      }
      case 'repositories':
        return projectRepositories(ProjectList.parse(await feature({ kind: 'projectList' })))
      case 'projects': {
        if (call.edit) {
          const result = await send(call.edit)
          if (result.status !== 'accepted') throw Error('project-update-failed')
          const settings = await store.read()
          if (call.edit.kind === 'projectRemove' && settings.project === call.edit.projectId) {
            delete settings.project
            await store.write(settings)
          }
        }
        return sync()
      }
      case 'modelSettings': {
        const change = call.edit
        if (!change) return modelSettings(await store.read())
        const ref = change.kind === 'service' && change.key
          ? { service:keychainServices.provider, account:change.value.id + '-' + randomUUID() } : undefined
        if (ref && change.kind === 'service' && change.key) await keychain.set(ref,change.key)
        for (let retry=0;;retry++) {
          const settings = await store.read()
          if (change.kind === 'service') {
            const previous = modelSettings(settings).services.find(s => s.id === change.value.id)
            if (!ref && previous?.hasKey && previous.baseUrl !== change.value.baseUrl) throw Error('re-enter-key')
            if (ref) (settings.providerKeys ??= {})[change.value.id] = ref
          }
          updateModels(settings, structuredClone(change))
          try { await store.write(settings); break }
          catch (error) {
            if (retry >= 2 || !(error instanceof Error && error.message === 'settings-changed')) throw error
          }
        }
        await sync()
        return modelSettings(await store.read())
      }
      case 'providerAdmin': {
        const { command } = call
        if (command.kind === 'settingsPatch') throw Error('internal-only')
        const result = await link.query({ type: 'provider.admin', command, requestId: randomUUID() })
        if (command.kind==='detail' && command.dialogue && command.driver==='claude' && result.kind==='detail')
          for (const m of result.messages) if (m.role==='assistant') for (const image of m.meta?.images ?? [])
            registerToolImage(command.nativeId,image)
        if (result.kind === 'catalog') return withEfforts(result, store)
        if (command.kind === 'configure' || result.kind === 'job' && result.state === 'succeeded') await sync()
        return result
      }
    }
  }
  return { dispatch, selectProject }
}
