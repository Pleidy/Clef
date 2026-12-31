import { ExternalTurn, ExternalFileChange, ExternalLive, ExternalMessageMeta } from './provider-admin.ts'
import { z } from 'zod'
import { AgentPage } from './agent.ts'
import { count, id } from './common.ts'
import { TurnChanges } from './checkpoints.ts'
import { MessageBlock } from './stream.ts'
import { Execution } from './provider.ts'
import { Decision, DecisionKey, MergePreview } from './decision.ts'
import { Device, PairingInvite } from './device.ts'

// JSON entries carried by the steers/<turnId> view result. Offsets use JS string indices.
export const PhoneSteer = z.strictObject({
  messageId: id, prompt: z.string(), afterMessageId: id.optional(), offset: count.optional(),
  afterQuestionId: id.optional(),
})
export type PhoneSteer = z.infer<typeof PhoneSteer>

const quickQuestion = z.strictObject({ title: z.string().optional(), options: z.array(id).min(1) })
export type QuickQuestion = z.infer<typeof quickQuestion>

// Agent notifications are untrusted, non-blocking suggestions. Keep only public fields.
export function normalizeQuestions(value: unknown): QuickQuestion[] {
  if (!Array.isArray(value)) return []
  const questions: QuickQuestion[] = []
  for (const item of value) {
    if (!item || !Array.isArray(item.options) || !item.options.length ||
        !item.options.every((v: unknown) => typeof v === 'string' && v.trim())) continue
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    questions.push({ ...(title && { title }), options: [...item.options] })
  }
  return questions
}
export const PHONE_MIN_VERSION = 21
export const PHONE_MODEL_VERSION = 9
export const PHONE_DISPATCH_VERSION = 11
export const PHONE_BINDINGS_VERSION = 12
export const PHONE_ASSET_VERSION = 13
export const PHONE_CHILD_ASSETS_VERSION = 14
export const PHONE_TOOLS_VERSION = 16
export const PHONE_HOST_VERSION = 36
export const PHONE_GIT_VERSION = 40
export const PHONE_SERVICES_VERSION = 39
export const PHONE_DELIVERY_VERSION = 38
export const PHONE_EXTERNAL_SYNC_VERSION = 35
export const PHONE_QUOTA_VERSION = 34
export const PhoneQuota = z.array(z.strictObject({
  window: z.enum(['5h','weekly','pool']), remaining: z.number().min(0).max(100),
  resetsAt: count.nullable(), validUntil: count, family: id.optional(),
})).max(3)
export type PhoneQuota = z.infer<typeof PhoneQuota>
export const PHONE_BRANCH_VERSION = 33
export const PHONE_CHECKLIST_VERSION = 32
export const PHONE_INSIGHTS_VERSION = 24
// The Mac exposes a small read-only projection of published data, never its cache file.
export const PhoneInsights = z.object({
  status:z.object({
    generated:count, observed:count, stale:z.boolean(), paused:z.boolean(),
    products:z.array(z.object({
      id:z.enum(['codex','claude_code','gemini']),
      official:z.enum(['operational','unknown','degraded_performance','partial_outage','major_outage']),
      stale:z.boolean(), signal:z.enum(['insufficient','watch','normal','elevated','unknown']),
      full:z.number().min(0).max(100).nullable(),calibrating:z.boolean(),
    })).max(3),
  }).optional(),
  board:z.object({
    published:count,entries:z.array(z.object({
      model:id.max(240),effort:id.max(40),score:z.number().min(0).max(100),
    })).max(2000),
  }).optional(),
})
export type PhoneInsights=z.infer<typeof PhoneInsights>
const group = z.strictObject({removed:z.boolean().optional(),name: id.max(80).optional(), order: count.optional(), pinned: z.boolean().optional()})
const sid = {session: id}
const tid = {...sid, turn: id}
const mobileJob = z.strictObject({routeId: id, profile: id.optional(), prompt: id.max(32000), after: z.array(count).max(12)})
export const PhoneService = z.strictObject({
  id: z.string().regex(/^svc-[a-f0-9-]{36}$/), name: z.string().trim().min(1),
  protocol: z.enum(['openai-responses','openai-chat','anthropic-messages']),
  baseUrl: z.url({protocol:/^https?$/}).refine(value=>{
    try {
      const url=new URL(value)
      return !url.username && !url.password && !url.search && !url.hash
    } catch { return false }
  }),
  credentialType: z.enum(['api-key','bearer']), models: z.array(z.string().trim().min(1)),
})
export type PhoneService = z.infer<typeof PhoneService>
export const PhoneGitStatus = z.strictObject({
  branch: id.optional(), detached: z.boolean(), upstream: id.optional(), ahead: count, behind: count,
  changes: count, local: z.array(id), remote: z.array(id), managed: z.boolean(), busy: z.boolean(),
  readable: z.boolean(), writable: z.boolean(),
})
export type PhoneGitStatus = z.infer<typeof PhoneGitStatus>
export const PhoneAction = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('gitStatus'), ...sid}),
  z.strictObject({kind:z.literal('gitSwitch'), ...sid, branch:id, remote:z.boolean().optional()}),
  z.strictObject({kind:z.enum(['gitCreateBranch','gitMerge','gitDeleteBranch']), ...sid, branch:id}),
  z.strictObject({kind:z.enum(['gitPull','gitPush']), ...sid}),
  z.strictObject({kind:z.literal('saveService'), service:PhoneService}),
  z.strictObject({kind:z.literal('deleteService'), id:PhoneService.shape.id}),
  z.strictObject({kind:z.literal('pullServiceKey'), id:PhoneService.shape.id, baseUrl:PhoneService.shape.baseUrl}),
  z.strictObject({kind:z.literal('pushServiceKey'), service:PhoneService, key:z.string().min(1)}),
  z.strictObject({kind:z.literal('modelInsights')}),
  z.strictObject({kind:z.literal('quota'),routeId:id,serviceId:id.optional(),model:id.optional()}),
  z.strictObject({kind: z.literal('delete'), ...sid, external: z.boolean().optional()}),
  z.strictObject({kind: z.literal('rename'), ...sid, title: id.max(80), external: z.boolean().optional()}),
  z.strictObject({kind:z.literal('profile'),routeId:id,previous:id.optional(),alias:id.max(80).optional(),
    model:id.optional(),serviceId:id.optional(),effort:id.optional(),fast:z.boolean().optional()}),
  z.strictObject({kind: z.literal('search'), session: id.optional(), text: id.max(512), offset: count.optional()}),
  z.strictObject({kind: z.literal('files'), session:id.optional(), project:id.optional(), text: z.string().max(512), offset: count.optional()}),
  z.strictObject({kind: z.literal('info'), ...sid}),
  z.strictObject({kind: z.literal('queueDraft'), ...sid, messageId: id}),
  z.strictObject({kind: z.literal('diff'), ...tid, path: id.optional(), merge: z.boolean().optional()}),
  z.strictObject({kind: z.literal('paths'), ...sid, paths: z.array(id)}),
  z.strictObject({kind: z.literal('preview'), ...sid, path:id, line:count.optional(), uploaded:z.boolean().optional()}),
  z.strictObject({kind: z.literal('subagents'), ...sid, agent:id.optional(), offset:count.optional(), turnOffset:count.optional(), processTurn:count.optional(), before:count.optional()}),
  z.strictObject({kind: z.literal('fork'), ...tid}),
  z.strictObject({kind: z.enum(['undo','rewind']), ...tid, previewRef: id.optional()}),
  z.strictObject({kind: z.literal('convertProject'), ...sid, name: id.max(80)}),
  z.strictObject({kind: z.literal('export'), ...sid, format: z.enum(['json','markdown'])}),
  z.strictObject({kind: z.enum(['retry','finishRun','stopRun']), ...sid, attempt: id}),
  z.strictObject({kind:z.literal('mergeBatch'),...sid,items:z.array(z.strictObject({decision:DecisionKey,preview:MergePreview})).min(1).max(100)}),
  z.strictObject({kind: z.literal('delegate'), ...sid, attempt: id, jobs: z.array(mobileJob).min(1).max(12)}),
])
export type PhoneAction = z.infer<typeof PhoneAction>
export type PhoneGitAction = Extract<PhoneAction,{kind:`git${string}`}>
export const PHONE_LIST_VERSION = 15

export const ListPatch = z.strictObject({
  noted: z.array(id.max(2048)).max(512).optional(),
  mode: z.enum(['project','repo','environment','status','time','none']).optional(),
  sort: z.enum(['manual','updated','created','title']).optional(),
  order: z.array(id).optional(),
  folders: z.record(id, group).optional(),
  chats: z.record(id, z.strictObject({
    name: z.string().trim().min(1).max(80).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), folder: id.optional(),
  })).optional(),
})
export type ListPatch = z.infer<typeof ListPatch>
const preferences = z.strictObject({ type: z.literal('phone.preferences'), value: ListPatch, ack: id.optional() })
const external = z.strictObject({
  branch: id.optional(),
  type: z.literal('phone.external'), session: id, request: id, driver: z.enum(['agy','codex','claude','gemini']).optional(), state: z.enum(['available','busy','readonly','running','error']),
  turns:z.array(ExternalTurn).optional(), copyAt: count.optional(), revision: id.optional(), unchanged: z.boolean().optional(), messages: z.array(z.strictObject({ role: z.enum(['user','assistant']), text: z.string(), steer:z.boolean().optional(), fileCount:count.optional(), outputs:z.record(z.string(),z.string()).optional(), meta: ExternalMessageMeta.optional() })),
  live: ExternalLive.optional(), fileCount:count.optional(), files: z.array(ExternalFileChange).optional(),
  next: count.nullable(), ticket: id.optional(), sent: z.boolean().optional(), error: z.string().optional(),
})
export type PhoneExternal = z.infer<typeof external>

// A direct invitation contains a literal private, loopback (simulator) or Tailscale address.
// A hostname resolved by the phone could instead point at a public server.
export function nearby(address: string) {
  if (!z.ipv4().safeParse(address).success) return
  const [a, b] = address.split('.').map(Number) as [number, number, number, number]
  if (a === 100 && b >= 64 && b <= 127) return 'overlay'
  if (a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (a === 169 && b === 254)) return 'lan'
}

export const DirectAddress = z.string().refine(value => {
  const match = /^ws:\/\/([0-9.]+):([1-9]\d{0,4})$/.exec(value)
  return !!match && !!nearby(match[1]!) && Number(match[2]) <= 65535
})
export const DirectInvite = PairingInvite.extend({
  candidates: z.array(z.strictObject({ kind: z.enum(['lan', 'overlay']), address: DirectAddress })).min(1),
  invitationKey: z.base64().length(44),
})
export type DirectInvite = z.infer<typeof DirectInvite>

export const PairedDevice = Device.extend({ generation: count })
const device = PairedDevice
const candidates = z.array(z.strictObject({ kind: z.enum(['lan', 'overlay']), address: id }))
export type PairedDevice = z.infer<typeof device>
const credential = z.strictObject({
  deploymentId: id, roomId: id, deviceId: id, role: z.literal('phone'),
  generation: count, expiresAt: count, ticket: id, deviceKey: id,
})
export type PhoneCredential = z.infer<typeof credential>

const project = z.strictObject({
  id, name: id, isolation: z.enum(['auto', 'shared', 'worktree']).optional(),
  conflictPolicy: z.enum(['parallel', 'worktree', 'queue']).optional(),
})
const phoneRoute = z.strictObject({
  id, name: id, driver: id.optional(), defaultModel: id.optional(), failed: z.boolean().optional(),
  models: z.array(z.strictObject({ id, label: id, serviceId: id.optional(), serviceName: id.optional(), efforts: z.array(id), fast: z.boolean().optional() })).optional(),
})
export type PhoneRoute = z.infer<typeof phoneRoute>
const catalog = z.strictObject({
  modelServices: z.array(PhoneService.extend({hasKey:z.boolean()})).optional(),
  routes: z.array(phoneRoute).optional(), projects: z.array(project), profiles: z.array(Execution),
})
export type Catalog = z.infer<typeof catalog>
export const PhoneCatalog = catalog.extend({
  projects: z.array(project.extend({ path: id })),
})
export type LocalCatalog = z.infer<typeof PhoneCatalog>

// Management is only available over the desktop's private Unix connection.
export const PhoneAdmin = z.strictObject({
  type: z.literal('phone.manage'),
  action: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('invite'), address: id.refine(nearby), name: id, copied: z.boolean().optional() }),
    z.strictObject({ kind: z.literal('listen'), address: id.refine(nearby) }),
    z.strictObject({ kind: z.literal('allow'), connectionId: id, code: z.string().regex(/^\d{6}$/) }),
    z.strictObject({ kind: z.literal('cancel'), connectionId: id }),
    z.strictObject({ kind: z.enum(['revoke', 'readOnly']), deviceId: id }),
    z.strictObject({ kind: z.literal('list') }),
    z.strictObject({ kind: z.literal('remoteEndpoint'), enabled: z.boolean(), port: count, allowedDevices: z.array(id), candidates }),
    z.strictObject({ kind: z.literal('remoteSecrets'), deviceIds: z.array(id) }),
    z.strictObject({ kind: z.literal('remoteRelaySign'), deviceId: id, deploymentId: id, nonce: id }),
    z.strictObject({ kind: z.literal('preferences'), patch: ListPatch, seed: z.boolean() }),
    PhoneCatalog.extend({ kind: z.literal('catalog') }),
  ]),
})
export type PhoneAdmin = z.infer<typeof PhoneAdmin>
export const PhoneNotice = z.union([
  preferences,
  z.strictObject({ type: z.literal('phone.invite'), link: id }),
  z.strictObject({ type: z.literal('phone.check'), connectionId: id, deviceId: id, code: id }),
  z.strictObject({ type: z.literal('phone.remoteSecrets'), host: id,
    devices: z.array(z.strictObject({ deviceId: id, authKeyBase64: z.base64(), generation: count })),
    relay: z.strictObject({ address: id, roomId: id }).optional() }),
  z.strictObject({ type: z.literal('phone.remoteRelaySigned'), roomId: id, proof: id }),
  z.strictObject({ type: z.literal('phone.remoteRelaySigned'), error: id }),
  z.strictObject({ type: z.literal('phone.devices'), browserDevices: z.array(id), devices: z.array(device), address: z.string(), port: count,
    listenError: z.strictObject({ address: z.string(), port: count, code: id }).optional(),
    missingKeys: z.array(id), remoteVerifiedAt: z.record(id, count) }),
  z.strictObject({ type: z.literal('phone.cancelled') }),
])
export type PhoneNotice = z.infer<typeof PhoneNotice>

const upload = z.strictObject({
  type: z.literal('phone.upload'), id,
  part: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('begin'), name: id.optional(), resumeId: z.string().regex(/^[a-f0-9]{64}$/).optional(), size: count, extension: z.string().regex(/^[a-z0-9]{1,12}$/) }),
    z.strictObject({ kind: z.literal('chunk'), offset: count, data: z.base64() }),
    z.strictObject({ kind: z.literal('finish'), sha256: z.base64() }),
    z.strictObject({ kind: z.literal('cancel') }),
  ]),
})
export type Upload = z.infer<typeof upload>
// Native children have no independent Clef attempt. A line is an upsert, scoped
// to one authenticated subscription and parent turn. Raw provider frames stay local.
const nativeChild = z.strictObject({
  type: z.literal('phone.child'), subscriptionId: id, turnId: id, childId: id,
  effort: id.optional(), tokens: count.optional(),
  title: id, model: id.optional(), routeId: id.optional(), startedAt: count.optional(), endedAt: count.optional(),
  state: z.enum(['running', 'completed', 'failed', 'stopped']),
  line: z.strictObject({ id, kind: z.enum(['prompt', 'text', 'step', 'summary']), text: z.string() }).optional(),
})
export type PhoneChild = z.infer<typeof nativeChild>

export const PhoneFrame = z.discriminatedUnion('type', [
  catalog.extend({ type: z.literal('phone.catalog') }),
  z.strictObject({ type: z.literal('phone.branch'), subscriptionId: id, branch: id.optional() }),
  z.strictObject({ type: z.literal('phone.queue'), subscriptionId: id, steer: z.boolean(), more: z.boolean(),
    messages: z.array(z.strictObject({ messageId: id, prompt: z.string(), steer: z.boolean() })) }),
  upload, nativeChild, preferences, external,
  z.strictObject({ type:z.literal('phone.externalChanged'), session:id }),
  z.strictObject({type: z.literal('phone.action'), request: id, action: PhoneAction}),
  z.strictObject({type: z.literal('phone.result'), request: id, data: z.string(), more: z.boolean()}),
  z.strictObject({ type: z.literal('phone.organize'), refresh:z.boolean().optional(), request: id, patch: ListPatch, seed: z.boolean() }),
  z.strictObject({ type: z.literal('phone.history'), fullTurn:count.optional(), turnOffset:count.optional(), processTurn:count.optional(), before:count.optional(), session: id, revision: id.optional(), recent: z.boolean().optional(), request: id, offset: count.optional(),
    submit: z.strictObject({ ticket: id, prompt: z.string().trim().min(1).max(32000) }).optional() }),
  z.strictObject({ type: z.literal('phone.models'), routeId: id }),
  z.strictObject({ type: z.literal('phone.refreshAssets'), subscriptionId:id, turnIds:z.array(id).min(1).max(64) }),
  z.strictObject({ type: z.literal('phone.childAssets'), subscriptionId: id, turnId: id, childId: id }),
  z.strictObject({ type: z.literal('phone.activity'), subscriptionId: id, turnId: id, childId: id.optional(),
    startedAt: count.optional(), endedAt: count.optional(),
    stepCount: count.optional(), omittedSteps: count.optional(),
    messageBreaks: z.array(count).optional(),
    questions: z.array(z.strictObject({ id, items: z.array(quickQuestion).min(1) })).optional(),
    steps: z.array(z.strictObject({ id, title: id, detail: z.string().optional(), state: id,
      tool:id.optional(), command:id.optional(), durationMs:count.optional(), error:id.optional(), output:id.optional(),
      additions:count.optional(), deletions:count.optional() })),
    fileCount:count.optional(), files: TurnChanges.shape.files.optional(),
    assets: z.array(z.strictObject({ id, name: id, path:id.optional(), size: count, input: z.boolean(),
      purpose: z.enum(['result', 'process']).optional(),
      // Cache identity is never accepted as a download capability.
      revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      image: z.strictObject({ width: z.int().positive(), height: z.int().positive(),
        preview: z.strictObject({ id, size: z.int().positive() }).optional() }).optional(),
    })) }),
  z.strictObject({ type: z.literal('phone.download'), subscriptionId: id, id, offset: count }),
  z.strictObject({ type: z.literal('phone.chunk'), subscriptionId: id, id, offset: count, data: z.base64(), done: z.boolean(), failed: z.boolean().optional() }),
  z.strictObject({ type: z.literal('phone.probe') }),
  z.strictObject({ type: z.literal('phone.relaySaved'), ticket: id }),
  z.strictObject({ type: z.literal('phone.more'), subscriptionId: id }),
  z.strictObject({ type: z.literal('phone.read'), subscriptionId: id, ref: id, offset: count.optional() }),
  z.strictObject({ type: z.literal('phone.item'), subscriptionId: id, ref: id, text: z.string(), offset: count.optional(), more: z.boolean().optional(), failed: z.boolean().optional() }),
  z.strictObject({ type: z.literal('phone.blocks'), subscriptionId: id, blocks: z.array(MessageBlock) }),
  z.strictObject({ type: z.literal('phone.progress'), id, received: count, reason: id.optional(), revision: id.optional(), name: id.optional(),
    status: z.enum(['uploading', 'ready', 'failed', 'cancelled']) }),
  z.strictObject({ type: z.literal('phone.review'), decision: DecisionKey, state: id }),
  z.strictObject({ type: z.literal('phone.remote'), enabled: z.boolean(), port: count, relayPath: z.literal('/clef-remote'), candidates }),
  z.strictObject({ type: z.literal('phone.access'), device, credential,
    hostVersion: z.strictObject({ version:id.max(64), build:count }).optional() }),
  z.strictObject({ type: z.literal('phone.revoke') }),
  z.strictObject({ type: z.literal('phone.revoked'), deviceId: id }),
  z.strictObject({ type: z.literal('phone.summary'), sessions: z.array(AgentPage.shape.sessions.unwrap().element.extend({
    state: id.optional(), execution: Execution.optional(), projectId: id.optional(),
    temporary: z.boolean().optional(), taskId: id.optional(), dependencies: z.array(id).optional(),
    activity:id.optional(), canContinue:z.boolean().optional(), currentTurn: id.optional(), external: z.boolean().optional(), discovered:z.boolean().optional(), continuation: z.boolean().optional(), attention: z.boolean().optional(),
    pendingKeys: z.array(id).optional(), checksFailed: z.boolean().optional(), mergeState: z.enum(['ready','conflict']).optional(),
    repoId: id.optional(), repoName: id.optional(), repositoryKnown: z.boolean().optional(),
    createdAt: count.optional(), updatedAt: count.optional(), tokens: count.optional(),
    parentSessionId: id.optional(), startedAt: count.optional(), endedAt: count.optional(), closed: z.boolean().optional(),
    isolation: z.enum(['project', 'shared', 'worktree']).optional(),
  })),
    decisions: z.array(z.strictObject({ sessionId: id, decision: Decision, changes: TurnChanges.optional(),
      checks: z.enum(['passed', 'failed', 'not-run']).optional() })), more: z.boolean() }),
  z.strictObject({ type: z.literal('phone.view'), page: AgentPage, deferred: z.array(id).optional(), results: z.record(id, z.string()),
    blocks: z.array(MessageBlock).optional() }),
])
export type PhoneFrame = z.infer<typeof PhoneFrame>
export type PhoneActivity = Extract<PhoneFrame, { type: 'phone.activity' }>
export type PhoneSummary = Extract<PhoneFrame, { type: 'phone.summary' }>

// The relay can prioritize control over an unfinished bulk frame. Reassemble
// each lane separately, then present complete packets to Wire in nonce order.
export function relayOrder<T>(deliver: (packet: T) => void) {
  const pending = new Map<number, T>()
  let next = 0
  return (packet: T) => {
    if (!Array.isArray(packet) || packet[0] !== 'sealed') return deliver(packet)
    const seq = Number(packet[1])
    if (seq < next || pending.has(seq)) throw Error('Duplicate relay frame')
    pending.set(seq, packet)
    while (pending.has(next)) {
      deliver(pending.get(next)!)
      pending.delete(next++)
    }
  }
}
