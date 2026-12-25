import { AdminError, providerFetch, providerNetwork, requiresExit } from '@clef/provider-admin/network'
import { WorkflowError } from './workflows'
import { gaugeDiameter, sourceIds } from '../metric-sources'
import { service, modelSettings } from './model-config'
import { keychainServices } from '../resources'
import { Answer, DecisionKey, MergePreview } from '@clef/contracts'
import { taskActions, taskRequest } from './task-ipc'
import { unauthorized, type localFiles } from './local-file'
import type { Sessions } from './sessions'
import { z } from 'zod'
import { shellRequest, type ShellCall } from './shell'
import type { Engine, Keychain, SettingsStore } from '../ports'
import { phonePort, saveProviderKey, saveRelay } from './settings'

const relayAddress = z.url({ protocol: /^wss$/ }).pipe(z.string().refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.search && !url.hash
}))

const session = z.string().min(1)
const metricSource = z.enum(sourceIds)
const metricRequest = z.discriminatedUnion('action', [
  z.strictObject({action:z.enum(['read','reload','quota','settings','home'])}),
  z.strictObject({action:z.literal('toggle'),key:z.enum(['enabled','cpu','memory','speed','weekly','running',
    'network','floating','gaugeDetail','animate','manual','all','codexQuota','desktopQuota','agyQuota', ...metricSource.options]),value:z.boolean()}),
  z.strictObject({action:z.literal('pin'),key:z.string().max(512)}),
  z.strictObject({action:z.literal('gaugeSize'),size:z.int().min(gaugeDiameter.min).max(gaugeDiameter.max),preview:z.boolean().optional()}),
  z.strictObject({action:z.literal('reveal'),source:metricSource,index:z.int().nonnegative()}),
  z.strictObject({action:z.literal('resize'),height:z.int().min(100).max(4000)}),
  z.strictObject({action:z.literal('folder'),source:metricSource,remove:z.int().nonnegative().optional(),reset:z.boolean().optional()}),
])
const sections=z.strictObject({sources:z.boolean(),models:z.boolean(),traffic:z.boolean()})
const username=z.string().max(128)
const reportRequest=z.discriminatedUnion('op',[
  z.strictObject({op:z.enum(['read','open','check','disable','pause','resume','forget','remove','cancel'])}),
  z.strictObject({op:z.literal('preview'),username:username.optional(),sections:sections.optional(),english:z.boolean().optional()}),
  z.strictObject({op:z.literal('service'),url:z.string().max(2048)}),
  z.strictObject({op:z.literal('start'),username,sections}),
  z.strictObject({op:z.literal('rename'),username}),
  z.strictObject({op:z.literal('sections'),sections}),
])
const request = z.discriminatedUnion('method', [
  z.strictObject({ method: z.enum(['readLocalFile', 'revealLocalFile']), href: z.string(), externalId: session.optional() }),
  z.strictObject({ method: z.literal('previewExternalImage'), nativeId: z.guid(), file: z.string().min(1), original: z.boolean() }),
  z.strictObject({ method: z.literal('watchExternal'), nativeId: z.guid().nullable() }),
  z.strictObject({method:z.literal('report'),command:reportRequest}),
  z.strictObject({method:z.literal('modelDial'),command:z.enum(['read','enable','disable','notify','mute','refresh','benchmarks','open'])}),
  z.strictObject({ method: z.literal('metrics'), command: metricRequest }),
  z.strictObject({ method: z.literal('watchSessions') }),
  z.strictObject({ method: z.literal('showTree'), turns: z.union([z.boolean(), z.array(session)]) }),
  z.strictObject({ method: z.literal('showSession'), session: z.union([session, z.array(session)]).nullable(), reset: session.optional() }),
  z.strictObject({ method: z.literal('answer'), session, decision: DecisionKey, answer: Answer }),
  z.strictObject({ method: z.literal('worktree'), session, action: z.enum(['merge', 'discard']), preview: MergePreview.optional() }),
  z.strictObject({ method: z.literal('moreHistory'), session, from: session }),
  z.strictObject({ method: z.literal('readOutput'), session, command: session }),
  z.strictObject({ method: z.literal('diff'), session, turn: session }),
  z.strictObject({ method: z.literal('subscribeCounts') }),
  z.strictObject({ method: z.literal('testModels'), service, key: z.string().optional() }),
  z.strictObject({ method: z.literal('workflowsList') }),
  z.strictObject({ method: z.literal('workflowSave'), workflow: z.unknown() }),
  z.strictObject({ method: z.literal('workflowDelete'), id: z.string() }),
  z.strictObject({ method: z.literal('triggerSettings'), config: z.unknown().optional() }),
  z.strictObject({ method: z.literal('triggerEvents') }),
  z.strictObject({ method: z.literal('triggerDecide'), triggerId: session, revision: z.int(), decision: z.enum(['approve', 'reject']) }),
  z.strictObject({ method: z.literal('getSettings') }),
  z.strictObject({ method: z.literal('preparePairing') }),
  z.strictObject({ method: z.literal('saveRelay'), address: relayAddress, password: z.string().min(1) }),
  z.strictObject({ method: z.literal('testRelay') }),
  z.strictObject({ method: z.literal('revokeRelay'), deviceId: z.string().min(1) }),
  z.strictObject({ method: z.literal('copyRelayInstructions') }),
  z.strictObject({
    method: z.literal('saveProviderKey'),
    provider: z.string().trim().min(1),
    key: z.string().min(1)
  })
])

export type DesktopRequest = z.infer<typeof request>

interface Frame {
  url: string
  send?(channel: string, data: string): void
}

interface Services {
  report?(command:import('../report').ReportCommand):unknown
  modelDial?(command:import('../modeldial').DialCommand):unknown
  metrics?(command: z.infer<typeof metricRequest>): Promise<unknown>
  workflows?(call: object): Promise<unknown>
  triggers?(call: object): Promise<unknown>
  files?: ReturnType<typeof localFiles>
  sessions: Pick<Sessions, 'connect' | 'showTree' | 'show' | 'answer' | 'worktree' | 'diff' | 'readOutput' | 'moreHistory'>
  store: SettingsStore
  keychain: Keychain
  engine: Engine
  copyRelayInstructions?(): void
  previewExternalImage?(nativeId: string, file: string, original: boolean): Promise<string>
  watchExternal?(nativeId: string | null): void
  subscribeCounts(): void
  shell?(call: ShellCall): Promise<unknown>
}

async function dispatch(call: DesktopRequest, services: Services) {
  const { store, keychain, engine } = services
  switch (call.method) {
    case 'report': return services.report?.(call.command)
    case 'modelDial': return services.modelDial?.(call.command)
    case 'metrics': return services.metrics?.(call.command)
    case 'workflowsList': return services.workflows!({ op: 'list' })
    case 'workflowSave': return services.workflows!({ op: 'save', workflow: call.workflow })
    case 'workflowDelete': return services.workflows!({ op: 'delete', id: call.id })
    case 'triggerSettings': return services.triggers!(call.config === undefined
      ? { op: 'config.get' } : { op: 'config.set', config: call.config })
    case 'triggerEvents': return services.triggers!({ op: 'events.list' })
    case 'triggerDecide': return services.triggers!({ op: 'events.decide', triggerId: call.triggerId, revision: call.revision, decision: call.decision })
    case 'readLocalFile':
    case 'revealLocalFile':
      return services.files!.open(call, call.method === 'revealLocalFile').catch(() => { throw Error(unauthorized) })
    case 'previewExternalImage': return services.previewExternalImage?.(call.nativeId, call.file, call.original)
    case 'watchExternal': return services.watchExternal?.(call.nativeId)
    case 'watchSessions':
      return services.sessions.connect()
    case 'showTree':
      return services.sessions.showTree(call.turns)
    case 'showSession':
      return services.sessions.show(call.session, call.reset)
    case 'answer':
      return services.sessions.answer(call.session, call.decision, call.answer)
    case 'worktree':
      return services.sessions.worktree(call.session, call.action, call.preview)
    case 'moreHistory': return services.sessions.moreHistory(call.session, call.from)
    case 'readOutput': return services.sessions.readOutput(call.session, call.command)
    case 'diff':
      return services.sessions.diff(call.session, call.turn)
    case 'subscribeCounts':
      return services.subscribeCounts()
    case 'testModels': {
      const s = call.service
      const settings = await store.read()
      const env = requiresExit(undefined, s.baseUrl) ? await providerNetwork(settings.providers?.claude?.network, true) : undefined
      const saved = modelSettings(settings).services.find(v => v.id === s.id)
      const ref = saved && settings.providerKeys?.[s.id]
      let secret = call.key
      if (!secret && ref && keychain.get && ref.service === keychainServices.provider && saved?.baseUrl === s.baseUrl)
        secret = await keychain.get(ref)
      const headers: Record<string,string> = {}
      if (s.protocol === 'anthropic') headers['anthropic-version'] = '2023-06-01'
      if (secret) {
        if (s.protocol === 'anthropic' && s.credentialType !== 'bearer') headers['x-api-key'] = secret
        else headers.Authorization = 'Bearer ' + secret
      }
      const base = s.baseUrl.replace(/\/+$/, '')
      const url = base + (s.protocol === 'openai-responses' || /\/v1$/i.test(base) ? '/models' : '/v1/models')
      const init = { headers, signal:AbortSignal.timeout(7000) }
      const res = env ? await providerFetch(url, init, env) : await fetch(url, { ...init, redirect:'error' })
      if (!res.ok) throw new Error('catalog-' + res.status)
      const data = z.object({ data:z.array(z.object({ id:z.string().trim().min(1) })) }).parse(await res.json())
      return [...new Set(data.data.map(m => m.id))]
    }
    case 'getSettings': {
      const { relay, phonePort } = await store.read()
      return { relayAddress: relay?.address ?? '', phonePort: phonePort ?? null }
    }
    case 'preparePairing':
      return phonePort(store)
    case 'saveRelay':
      await saveRelay(store, keychain, call.address, call.password)
      await engine.reloadRelay?.()
      return
    case 'revokeRelay':
      return engine.revokeRelay?.(call.deviceId)
    case 'copyRelayInstructions':
      return services.copyRelayInstructions?.()
    case 'saveProviderKey':
      return saveProviderKey(store, keychain, call.provider, call.key)
    case 'testRelay': {
      const { relay } = await store.read()
      if (!relay) return { status: 'unavailable' }
      const result = await engine.testRelay(relay)
      return result.status === 'connected'
        ? { status: result.status, path: result.path, latencyMs: result.latencyMs }
        : { status: result.status, reason: result.reason }
    }
  }
}

export function desktopHandler(owner: { mainFrame: Frame; once?(event: 'destroyed', listener: () => void): unknown }, page: string, services: Services) {
  const task = taskActions(services.store, (token, value) => {
    if (owner.mainFrame.url === page) owner.mainFrame.send?.('activity/' + token, JSON.stringify(value))
  }, services.files?.confirm)
  owner.once?.('destroyed', task.close)
  return async (event: { sender: object; senderFrame: Frame | null }, raw: string) => {
    const frame = event.senderFrame
    if (event.sender !== owner || frame !== owner.mainFrame || frame.url !== page) {
      return JSON.stringify({ error: '无权访问' })
    }
    try {
      const data = JSON.parse(raw)
      if (services.shell) {
        const shell = shellRequest.safeParse(data)
        if (shell.success) return JSON.stringify({ value: await services.shell(shell.data) })
      }
      const operation = taskRequest.safeParse(data)
      if (operation.success) return JSON.stringify({ value: await task.dispatch(operation.data) })
      const parsed = request.safeParse(data)
      if (!parsed.success) return JSON.stringify({ error: '请检查输入内容' })
      if (parsed.data.method === 'showSession' && !parsed.data.session) task.close()
      return JSON.stringify({ value: await dispatch(parsed.data, services) })
    } catch (error) {
      if (error instanceof WorkflowError || error instanceof AdminError) return JSON.stringify({ error: error.message })
      if (error instanceof Error && error.message === unauthorized) return JSON.stringify({ error: unauthorized })
      // Electron otherwise logs thrown errors, which may contain a URL or a secret.
      return JSON.stringify({ error: '操作失败，请检查设置' })
    }
  }
}
