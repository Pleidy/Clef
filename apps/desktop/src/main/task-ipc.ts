import { attachmentRef, previewImage } from './attachment-preview'
import { constants, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { readdir, access, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { LocalEngine } from '@clef/client-runtime/local'
import { Command, Driver, Execution, supportsProtocol, FeatureProgress, ProjectList, SessionInfo, WireFrame, type ApiProtocol, type ItemPage, type TurnChanges, type ProviderRoute } from '@clef/contracts'
import { connectUnix, localHost, desktopSocketPath, taskLabel, versions } from '@clef/wire'
import { z } from 'zod'
import { hasGeminiRoute, normalizeAgyExecution } from '../resources'
import { withEfforts } from './model-efforts'
import { activity, activityImage } from './task-activity'
import { replyImageLinks } from '../ports'
import type { TurnActivity, SessionAction, SettingsStore, TaskAction, TaskProfile, TaskRoute } from '../ports'

const actions: TaskAction['kind'][] = ['batch', 'dispatch', 'resume', 'quotaQueue', 'queueEdit', 'queueRemove', 'queueSendNow', 'isolate', 'retryCheckpoint',
  'stop', 'finishRun', 'continue', 'retry', 'skipDependency', 'sessionCommand', 'compact', 'attachment.save']
const sessionActions: SessionAction['kind'][] = ['fork', 'rewind', 'undo', 'convertProject', 'cleanupWorktree']
const id = z.string().min(1)
export const taskRequest = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('taskSetup'), recent: z.array(id).max(16).optional() }),
  z.strictObject({ method: z.literal('previewAttachment'), ref: id.regex(attachmentRef), original: z.boolean(), digest:z.string().regex(/^[a-f0-9]{64}$/).optional(), session: id.optional(), turn: id.optional() }),
  z.strictObject({ method: z.literal('activityImage'), turn: id, artifactId: id, original:z.boolean() }),
  z.strictObject({ method: z.literal('turnActivity'), token: id, turn: id, live: z.boolean() }),
  z.strictObject({ method: z.literal('endActivity'), token: id }),
  z.strictObject({ method: z.literal('taskModels'), routeId: id }),
  z.strictObject({ method: z.literal('taskInfo'), sessionId: id }),
  z.strictObject({ method: z.literal('turnFiles'), turnId: id }),
  z.strictObject({ method: z.literal('runClosed'), runId: id }),
  z.strictObject({ method: z.literal('taskFiles'), project: id, query: z.string() }),
  z.strictObject({ method: z.literal('sessionAction'), action: Command.shape.body.refine(b => sessionActions.some(k => k === b.kind)) }),
  z.strictObject({ method: z.literal('taskAction'),
    context: z.strictObject({ operationId: id.optional(), masterSessionId: id.optional(), runTitle: id.optional(), batchAttachments: z.array(z.array(id)).optional() }).optional(),
    action: Command.shape.body.refine(b =>
      actions.some(k => k === b.kind) && (b.kind !== 'stop' || 'sessionId' in b.target || 'runId' in b.target)) }),
])
export type TaskRequest = z.infer<typeof taskRequest>

type Provider = { enabled?: boolean; modelProfiles?: TaskProfile[] }
type RouteSettings = {
  providerKeys?: Record<string,unknown>
  modelServices?: { id:string; name:string }[]
  providers?: Partial<Record<Driver, Provider>>
  customProviders?: (Provider & { id: string; name: string; protocol: ApiProtocol; runMode?: string
    bindings?: import('./model-config').Binding[]
    driver?: Driver; defaultDriver?: Driver; defaultModel?: string })[]
}

// Never pass settings, credentials or launch arguments to the page.
function routes(config: RouteSettings) {
  const enabled = Driver.options.filter(driver => config.providers?.[driver]?.enabled !== false &&
    !(driver === 'gemini' && hasGeminiRoute(config.customProviders)))
  const result: TaskRoute[] = []
  const transport = { codex: 'app-server', claude: 'stream-json', agy: 'acp', gemini: 'acp', opencode: 'acp', dsh: 'acp', pi: 'rpc' } as const
  function add(id: string, name: string, route: ProviderRoute, settings?: Provider, defaultModel?: string) {
    const presets = settings?.modelProfiles?.map(({ id, alias, model, effort, fast, permissionMode, serviceId }) =>
      ({ id, alias, model, effort, fast, permissionMode, serviceId })) ?? []
    const groups = config.customProviders?.find(p => p.id === id)?.bindings?.map(b => ({
      ...b, hasKey:!!config.providerKeys?.[b.serviceId], name: config.modelServices?.find(s => s.id === b.serviceId)?.name ?? b.serviceId
    }))
    // Invalidate cached capabilities on service, account reference or allowlist changes.
    const scope = groups?.map(g => [g.routeId, g.models, config.modelServices?.find(s => s.id === g.serviceId), config.providerKeys?.[g.serviceId]])
    const catalogKey = createHash('sha256').update(JSON.stringify([id, route, settings, scope, config.providerKeys?.[id]])).digest('hex')
    result.push({ id, name, route, presets, defaultModel, groups, catalogKey })
  }
  const names = { codex: 'Codex', claude: 'Claude', agy: 'Antigravity', gemini: 'Gemini CLI', opencode: 'OpenCode', pi: 'pi', dsh: 'dsh' }
  for (const driver of enabled) add(driver, names[driver], { kind: 'native', driver, transport: transport[driver] },
    config.providers?.[driver])
  for (const p of config.customProviders ?? []) {
    if (p.enabled === false) continue
    const { protocol } = p
    if (p.runMode === 'direct') add(p.id, p.name ?? p.id, { kind: 'direct', protocol }, p, p.defaultModel)
    else {
      const candidates = enabled.filter(d => supportsProtocol(d, protocol))
      const driver = p.driver ?? (p.defaultDriver && candidates.includes(p.defaultDriver) ? p.defaultDriver : candidates[0])
      if (candidates.includes(driver)) add(p.id, p.name ?? p.id,
        { kind: 'proxy', driver, protocol, transport: transport[driver] }, p, p.defaultModel)
    }
  }
  return result
}

async function query<T extends 'item.page' | 'provider.admin.result'>(message: Extract<WireFrame, {
  type: 'item.get' | 'provider.admin'
}>, type: T) {
  const result = Promise.withResolvers<Extract<WireFrame, { type: T }>>()
  const link = await connectUnix(desktopSocketPath(), {
    onMessage(raw, source) {
      const frame = WireFrame.parse(raw)
      if (frame.type === 'welcome' && frame.host === localHost && frame.version === versions.max) {
        source.send(message)
      } else if (frame.type === type && 'requestId' in frame && frame.requestId === message.requestId) {
        result.resolve(frame as Extract<WireFrame, { type: T }>)
      }
      else source.close()
    },
  })
  link.send({ type: 'hello', versions, client: 'desktop' })
  void link.closed.then(() => result.reject(new Error('引擎连接已断开')))
  return result.promise.finally(() => link.close())
}

async function admin(command: { kind: 'catalog'; routeId: string } | { kind: 'usage'; attemptId: string }) {
  return (await query({ type: 'provider.admin', requestId: crypto.randomUUID(), command }, 'provider.admin.result')).result
}

const local = new LocalEngine(desktopSocketPath(), 'desktop')
async function request(body: Command['body'], operationId: string = crypto.randomUUID()) {
  const receipt = await local.request({ type: 'command', operationId, body })
    .catch(() => local.request({ type: 'receipt.get', operationId }))
  return receipt.result
}

export async function readInfo(body: Extract<Command['body'], { kind: 'projectList' | 'sessionInfo' }>) {
  const result = await request(body)
  if (result.status !== 'accepted') throw new Error('无法读取会话')
  return readItem(result.ref!)
}

export async function readTurnResult(turnId: string) {
  const page = await query({ type: 'item.get', requestId: crypto.randomUUID(), ref: 'report/' + turnId,
    offset: 0, maxBytes: 1200 }, 'item.page')
  return Buffer.from(page.data, 'base64').toString()
}

async function readItem(ref: string) {
  const parts: Buffer[] = []
  let offset: number | null = 0
  while (offset != null) {
    const page: ItemPage = await query({ type: 'item.get', requestId: crypto.randomUUID(), ref, offset, maxBytes: 65536 }, 'item.page')
    parts.push(Buffer.from(page.data, 'base64'))
    offset = page.nextOffset
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

async function files(root: string, query: string) {
  const paths: string[] = []
  const match = query.toLowerCase()
  async function visit(folder: string) {
    for (const item of await readdir(join(root, folder), { withFileTypes: true })) {
      if (paths.length >= 40) break
      if (item.name === '.git' || item.name === 'node_modules' || (item.name === 'worktrees' && basename(folder) === '.clef')) continue
      const path = join(folder, item.name)
      if (item.isDirectory()) await visit(path)
      if (item.isFile() && path.toLowerCase().includes(match)) paths.push(path)
    }
  }
  await visit('')
  return paths
}

export function checkoutRoot(workspace: string) {
  for (let dir = workspace; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dir === dirname(dir)) return workspace
  }
}

export function taskActions(store: SettingsStore, emit: (token: string, value: TurnActivity) => void,
  confirm?: (session: string, workspace: string, checkout: string) => void) {
  const turns = new Map<string, { workspace: string; checkout: string; linked: string[]; images?:string[] }>()
  const watchers = new Map<string, () => void>()
  const roots = new Set<string>()
  const attachmentRoot = join(dirname(desktopSocketPath()), 'attachments')
  const sent = new Map<string, Set<string>>()
  async function directory(path: string) {
    try {
      await access(path, constants.R_OK | constants.X_OK)
      return (await stat(path)).isDirectory()
    } catch { return false }
  }
  function close() {
    for (const stop of watchers.values()) stop()
    watchers.clear()
    turns.clear()
    sent.clear()
  }
  async function dispatch(call: TaskRequest) {
    switch (call.method) {
      case 'endActivity':
        watchers.get(call.token)?.()
        watchers.delete(call.token)
        return
      case 'activityImage':
      case 'turnActivity': {
        const roots = turns.get(call.turn)
        if (!roots) return
        if (call.method === 'activityImage') return activityImage(roots.workspace,call.turn,call.artifactId,call.original,roots.images)
        let cancelled = false
        watchers.get(call.token)?.()
        watchers.set(call.token, () => { cancelled = true })
        const { changes, verification }: { changes?: TurnChanges; verification?: TurnActivity['verification'] } = await readItem('changes/' + call.turn)
        if (cancelled) return
        const changed = changes?.files.filter(file => /\.(png|jpe?g|webp|gif)$/i.test(file.path))
          .map(file => resolve(roots.checkout, file.path)) ?? []
        const images = [...new Set([...roots.linked, ...changed])]
        roots.images = images
        watchers.set(call.token, activity(roots.workspace, call.turn, call.live, value => emit(call.token, { ...value, verification }), images))
        return
      }
      case 'previewAttachment': {
        // Drafts prove possession of the original bytes. Sent files must belong to the requested turn.
        if (call.session || call.turn) {
          if (!sent.get(JSON.stringify([call.session, call.turn]))?.has(call.ref)) throw Error('attachment-not-in-turn')
        } else if (!call.digest) throw Error('missing-draft-digest')
        return previewImage(attachmentRoot, call.ref, call.original, call.digest)
      }
      case 'taskSetup': {
        const config = await store.read()
        const projects = ProjectList.parse(await readInfo({ kind: 'projectList' }))
        if (config.project && !projects.some(p => p.projectId === config.project)) {
          projects.unshift({ projectId: config.project, name: basename(config.project) })
        }
        const recent = [...new Set([...(call.recent ?? []), config.project].filter(Boolean))]
        const candidates = projects.filter(p => {
          const path = p.projectId
          return recent.includes(path) || !(/^\/(private\/)?(var\/folders|tmp)\//.test(path) ||
            /\/(\.clef\/worktrees|Clef\/(scratch|worktrees))\//.test(path) ||
            config.worktreeRoot && path.startsWith(config.worktreeRoot + '/'))
        })
        const rank = (path: string) => recent.includes(path) ? recent.indexOf(path) : recent.length
        const ok = await Promise.all(candidates.map(p => directory(p.projectId)))
        const available = candidates.filter((_, i) => ok[i]).sort((a,b) => rank(a.projectId) - rank(b.projectId))
        for (const p of available) roots.add(p.projectId)
        return { project: config.project, worktreeRoot: config.worktreeRoot, projects: available, routes: routes(config as RouteSettings) }
      }
      case 'taskModels': {
        const catalog = await admin({ kind: 'catalog', routeId: call.routeId })
        if (catalog.kind === 'catalog' && catalog.source === 'settings.json' && !catalog.models.length) return []
        if (catalog.kind !== 'catalog' || (catalog.httpStatus ?? 200) >= 300 || !catalog.models.length)
          throw new Error('catalog-unavailable')
        const { models, defaultModel } = await withEfforts(catalog, store)
        return models.map(m => ({ ...m, ...(m.id === defaultModel && { isDefault: true }),
          ...(catalog.source === 'builtin' && { builtin: true }) }))
      }
      case 'taskFiles': {
        if (!roots.has(call.project) && call.project !== (await store.read()).project) throw new Error('请先选择项目')
        return files(call.project, call.query)
      }
      case 'turnFiles': return (await readItem('changes/' + call.turnId)).changes?.files
      case 'runClosed': return (await local.call('agent_view', { run_id: call.runId }, new AbortController().signal)).state === 'completed'
      case 'taskInfo': {
        const [snapshot, execution] = await Promise.all([
          readInfo({ kind: 'sessionInfo', sessionId: call.sessionId }),
          readItem('execution/' + call.sessionId),
        ])
        const parsed = Execution.nullable().parse(execution)
        const info = { ...SessionInfo.parse(snapshot), execution: parsed ? normalizeAgyExecution(parsed) : undefined }
        const checkout = checkoutRoot(info.workspaceId)
        confirm?.(call.sessionId, info.workspaceId, checkout)
        roots.add(info.workspaceId)
        for (const turn of info.turns) {
          const linked = [...replyImageLinks(turn.outcome?.summary ?? '').values()].map(path => resolve(info.workspaceId, path))
          const previous = turns.get(turn.turnId)
          turns.set(turn.turnId, { workspace: info.workspaceId, checkout, linked,
            images: previous?.workspace === info.workspaceId ? previous.images : undefined })
          const prefix = '附件 · ' + attachmentRoot + '/'
          const refs = [turn.input, ...turn.steers?.map(v => v.prompt) ?? []].flatMap(text =>
            text.split('\n').filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length)))
          sent.set(JSON.stringify([call.sessionId, turn.turnId]), new Set(refs.filter(ref => attachmentRef.test(ref))))
        }
        const usage = await admin({ kind: 'usage', attemptId: info.attemptId })
        return { info, checkoutRoot: checkout, usage: usage.kind === 'usage' ? usage : undefined }
      }
      case 'sessionAction': {
        const result = await request(call.action)
        if (result.status === 'rejected') return { state: 'failed', reason: result.reason }
        if (result.status !== 'accepted' || !result.ref) return { state: 'unknown' }
        const { ref } = result
        let progress = FeatureProgress.parse(await readItem(ref))
        while (progress.state === 'pending') {
          await new Promise(resolve => setTimeout(resolve, 100))
          progress = FeatureProgress.parse(await readItem(ref))
        }
        return { ...progress, ref }
      }
      case 'taskAction': {
        const action = call.action as TaskAction
        const { context } = call
        function attach(prompt: string, refs?: string[]) {
          if (refs?.some(ref => !attachmentRef.test(ref))) throw Error('invalid-attachment')
          const paths = refs?.map(ref => '附件 · ' + join(dirname(desktopSocketPath()), 'attachments', ref)) ?? []
          return [prompt, ...paths].filter(Boolean).join('\n')
        }
        if (action.kind === 'batch' || action.kind === 'dispatch') {
          const tasks = action.kind === 'batch' ? action.tasks : [action]
          for (const task of tasks) if (task.projectId && !(await directory(task.projectId)))
            return { status: 'rejected', reason: 'project-inaccessible' }
          tasks.forEach((task, i) => {
            task.label = taskLabel({ title: task.label, master_session_id: context?.masterSessionId, run_title: context?.runTitle })
            task.prompt = attach(task.prompt, action.kind === 'batch' ? context?.batchAttachments?.[i] : action.attachments)
          })
        } else if (action.kind === 'resume' && action.attachments?.length) {
          action.prompt = attach(action.prompt ?? '', action.attachments)
        }
        return request(action, context?.operationId)
      }
    }
  }
  return { dispatch, close }
}
