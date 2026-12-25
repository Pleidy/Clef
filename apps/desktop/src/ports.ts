import { isHiddenUserEnvelope, type NativeHistorySession } from '@clef/contracts'
import type { TriggerConfig } from '@clef/engine/src/triggers/schema.ts'
import type { WorkflowPreset } from '@clef/engine/src/workflows/schema.ts'
export type { WorkflowPreset, WorkflowStep, WorkflowSummary } from '@clef/engine/src/workflows/schema.ts'
export type { TriggerConfig }
export type TriggerItem = {
  id: string; revision: number; source: string; action: string; status: string; updatedAt: number
  summary: Record<string, unknown> | null; error: string | null
}
import type {
  Decision, ProviderNetwork, QuickNotice, QuickQuestion, ListPatch, CatalogModel, Command, Execution, ProviderRoute, RelayStatus, UsageReport,
  AdminResult, Driver, FeatureProgress, FileAction, FilePage, FileQuery, GitAction, PairedDevice, PhoneNotice, ProjectList,
  ProviderAdminCommand, Receipt, SessionInfo, AgentPage, Answer, Counts, LocalCatalog, StorageUsage, DesktopActivity, DesktopNotice, ProviderHealth, ServiceStatus, TerminalCommand, TerminalEvent, TerminalTab,
} from '@clef/contracts'
import type { DeviceAction, Endpoint, Model, ModelEdit, ModelSettings, ProjectEdit } from './main/management'
import type { KeyRef } from '@clef/keychain'
export { default as relayInstructions } from '../../../packages/relay/DEPLOY.txt?raw'
export type { Counts, KeyRef, Model, Endpoint, ModelEdit, ModelSettings, RelayStatus }

export interface Keychain {
  get?(ref: KeyRef): Promise<string>
  set(ref: KeyRef, secret: string): Promise<void>
}

export interface RelaySettings {
  address: string
  passwordRef: KeyRef
}

export type RemoteConfig = { enabled:boolean; allowedDevices:string[]; port?:number; stayAwake:boolean; qualityPreset:'auto'|'high'|'balanced'|'saver' }
export type Permission = 'accessibility'|'screen'|'speech'
export type RemoteStatus = {
  telemetry?:{stage?:string;codec?:string;fps:number;rtt:number;route:string;transfer?:number}
  config:RemoteConfig; devices:PairedDevice[]; browserDevices:string[]; permissions?:Record<Permission,boolean>
  active?:string; canSendFiles?:boolean; listening:boolean; error?:string
}
export interface Settings {
  remoteControl?: RemoteConfig
  worktreeRoot?: string
  settingsVersion?: number
  workspaceConflictPolicy?: 'parallel' | 'queue' | 'worktree'
  phonePort?: number
  project?: string
  onboarded?: boolean
  shortcut?: string
  muted?: string[]
  pairedPhones?: string[]
  relay?: RelaySettings
  providers?: Partial<Record<Driver, { enabled?: boolean; authMode?: string; network?: ProviderNetwork; modelProfiles?: Model[] }>>
  modelServices?: import('./main/model-config').ModelService[]
  customProviders?: (Endpoint & { modelProfiles?: Model[] })[]
  masterCopies?: boolean
  codexHistoryRoots?: string[]
  providerPaths?: Partial<Record<Driver, string>>
  providerKeys: Record<string, KeyRef>
  preventSleep: boolean
  idleSleep: boolean
}

export interface SettingsStore {
  read(): Promise<Settings>
  write(settings: Settings): Promise<void>
}

export type ProbeResult =
  | { status: 'connected'; path: 'relay'; latencyMs: number }
  | { status: 'unavailable'; reason?: RelayStatus['reason'] }

export interface Engine {
  testRelay(relay: RelaySettings): Promise<ProbeResult>
  reloadRelay?(): Promise<RelayStatus>
  revokeRelay?(deviceId: string): Promise<RelayStatus>
  subscribeCounts(listener: (counts: Counts) => void): () => void
}

export type Panel = 'home' | 'welcome' | 'settings' | 'terminal' | 'inbox' | 'updates' | 'phone' | 'session'
export type SettingsPage = 'providers' | 'models' | 'history' | 'phone' | 'remote' | 'power' | 'storage' | 'notifications' | 'triggers' | 'updates' | 'diagnostics'
  | 'report'
  | 'appearance' | 'general' | 'usage' | 'modeldial' | 'integrations'
export type WorkerDraft = {routeId:string;model:string;effort:string}
export { displayModel } from '@clef/desktop-ui/blocks'
import { describe as describeProcess, type ProcessAction } from '@clef/product/process'
export type { ProcessAction }

export function operationLabel(action: ProcessAction, t: (zh:string,en:string)=>string) {
  const { label, examples } = describeProcess([action], t)
  return [label, examples].filter(Boolean).join(' ')
}
export { checkLabel, handoffStatus, checkReason, tokens as shellTokens } from '@clef/product/checks'
type Query = (command: ProviderAdminCommand) => Promise<AdminResult>
type History = Extract<AdminResult, { kind: 'detail' }>
export type Dialogue = History['messages']

export async function dialogue({ nativeId, driver }: NativeHistorySession, query: Query, prior?: Pick<History, 'revision' | 'messages'>, active = () => true): Promise<Pick<History, 'messages' | 'live' | 'files' | 'clearedAt' | 'priorIds' | 'copyAt' | 'revision' | 'tokens'>> {
  let messages: Dialogue = []
  let offset = 0
  for (;;) {
    if (!active()) throw Error('cancelled')
    const result = await query({ kind: 'detail', driver, nativeId, dialogue:true, offset, limit: 4096, ...(!offset && prior?.revision && { revision: prior.revision }) })
    if (result.kind !== 'detail' || result.session.nativeId !== nativeId || result.session.driver !== driver) throw Error('unverified')
    if (!offset && prior && result.replaceFrom != null) messages = prior.messages.slice(0, result.replaceFrom)
    for (const message of result.messages) {
      if (message.role === 'tool' || (!message.text.trim() && !message.meta?.tools?.length && !message.meta?.thinking && !(message.role === 'user' && message.meta?.images?.length))) continue
      // Codex records environment and instruction envelopes as user messages.
      if (!message.human && message.role === 'user' && isHiddenUserEnvelope(message.text)) continue
      messages.push(message)
    }
    if (result.next === null) return { messages, tokens: result.tokens, live: result.live, files: result.files, clearedAt: result.clearedAt, priorIds: result.priorIds, copyAt: result.copyAt, revision: result.revision }
    if (result.next <= offset) throw Error('invalid-cursor')
    offset = result.next
  }
}

export type Route = { externalTitle?: string; claudeNetwork?: boolean; worker?:WorkerDraft; panel: Panel | 'tray' | 'master' | 'live' | 'new' | 'search' | 'workflows'; settingsPage?: SettingsPage; projectId?: string; away?: boolean; batch?: boolean; query?: string; runTitle?: string; masterSessionId?: string; runId?: string; agentId?: string; stepId?: string; summary?: boolean; sessionId?: string; resultId?: string; turnId?: string; attemptId?: string; preview?: boolean }
export const quickKey = (id: string) => JSON.stringify(['quick', id])
export function quickRoute({ sessionId, runId, turnId }: QuickNotice): Route {
  return { panel: 'session', sessionId, runId, turnId }
}

export function noticeRoute({ delivery, decision, turnId }: DesktopNotice): Route {
  const { sessionId, payload } = delivery
  return { panel: 'session', sessionId, turnId, stepId: decision?.stepId, preview: decision?.prompt.kind === 'worktree',
    attemptId: 'attemptId' in payload ? payload.attemptId : payload.decision.attemptId }
}

export function failureAction(reason: string) {
  const [code] = reason.split(':', 1)
  if (code.startsWith('exit-')) return 'network'
  if (code === 'authentication_failed') return 'claude'
  if (code === '请先在终端运行 agy 完成登录，再重试') return 'agy'
  if (code === 'billing_error' || code === 'rate_limit') return 'quota'
  if (code === 'model_not_found') return 'model'
  if (/^(overloaded|server_error|API error|network_error|connection_error)$/.test(code) ||
    /network error|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|网络错误/i.test(reason)) return 'continue'
  return 'retry'
}

export function requestData(text: string) {
  try { return JSON.parse(text) } catch { return undefined }
}

export function requestText({ prompt }: Pick<Decision, 'prompt'>) {
  if (prompt.kind === 'form' && prompt.text.startsWith('[')) return prompt.fields.map(f => f.label).join(' · ')
  if (prompt.kind !== 'approval') return prompt.text
  const detail = requestData(prompt.text)
  return String(detail?.input?.command ?? detail?.input?.CommandLine ?? detail?.input?.rawInput?.command ?? detail?.input?.reason ?? detail?.input?.file_path ?? detail?.tool ?? prompt.text)
}

export const coordination = {
  zh: '用户已在 Clef 中指定了子会话，派发由应用处理。请仅确认收到，不重复派发或执行。',
  en: 'Clef handles this delegation. Acknowledge only, without starting additional work.',
}

export function displayedRequest(input: string, title: string) {
  const [lead, ...body] = input.split('\n')
  const lines = Object.values(coordination).includes(lead) && body[0]?.trim().slice(0, 48) === title
    ? body : [lead, ...body]
  const attachments = []
  while (lines.length) {
    const match = /^附件 · \/.+\/attachments\/([a-f\d-]{36}\/([^/]+))$/i.exec(lines.at(-1)!)
    if (!match) break
    attachments.unshift({ id: match[1], name: match[2], image: /\.(png|jpe?g|gif|webp)$/i.test(match[2]) })
    lines.pop()
  }
  return { text:lines.join('\n'), attachments }
}

export function plainText(raw:string) {
  return raw.replace(/^```.*$|^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]*/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|`/g, '').trim()
}

function toolLabel(raw: string, t: (zh: string, en: string) => string) {
  const match = /^(commandExecution|fileChange|mcpToolCall|dynamicToolCall|collabAgentToolCall|webSearch|read_file|write_file|run_command|manage_task|search_web)(?: · exit (-?\d+))?$/.exec(raw)
  if (match) {
    const [,kind, code] = match
    if (code) return t('命令失败，退出码 ', 'Command failed, exit code ') + code
    if (kind === 'commandExecution' || kind === 'run_command') return t('运行命令','Run command')
    if (kind === 'fileChange' || kind === 'write_file') return t('修改文件','Edit files')
    if (kind === 'read_file') return t('读取文件','Read file')
    if (kind === 'manage_task') return t('管理任务','Manage task')
    if (kind === 'webSearch' || kind === 'search_web') return t('搜索网页','Search the web')
    return t('调用工具','Call tool')
  }
}

export function describeAction(raw: string, t: (zh: string, en: string) => string) {
  return toolLabel(raw, t) ?? startupHint(raw, t)?.split('\n')[0] ?? (/^[a-z]+(?:[-_][a-z]+)+$/.test(raw) ? t('执行失败，请查看详情。','Execution failed. Review the details.') : raw)
}

export function startupHint(reason: string, t: (zh: string, en: string) => string) {
  const [code] = reason.split(':', 1)
  const original = reason === code ? '' : '\n' + reason
  switch (code) {
    case 'exit-changed':
      return t('运行期间出口不再符合限制，Claude 已停止。已完成的内容已保留，修好代理后可继续。', 'The exit no longer meets your rules. Claude stopped. Completed work is preserved. Fix the proxy to continue.')
    case 'exit-lost':
      return t('运行期间无法确认出口，Claude 已停止。已完成的内容已保留，修好代理后可继续。', 'The exit could no longer be verified. Claude stopped. Completed work is preserved. Fix the proxy to continue.')
    case 'exit-required':
      return t('消息未发出。请在设置 > Claude > 网络中指定允许的地区或 IP。', 'Message not sent. Set an allowed region or IP in Settings > Claude > Network.')
    case 'exit-blocked':
      return t('当前出口不符合限制，消息未发出。请检查设置 > Claude > 网络。', 'The current exit is blocked. Message not sent. Check Settings > Claude > Network.')
    case 'exit-unavailable':
      return t('无法确认当前出口，消息未发出。请检查设置 > Claude > 网络。', 'Could not verify the current exit. Message not sent. Check Settings > Claude > Network.')
    case 'provider-unavailable': case 'unsupported-provider':
      return t('执行端无法启动，请在设置中检查安装和登录状态后重试。', 'Could not start the provider. Check installation and sign-in in Settings, then retry.')
    case 'authentication_failed':
      return t('登录已失效，请在终端运行 claude 重新登录。', 'Your sign-in expired. Run claude in Terminal to sign in again.') + original
    case 'oauth_org_not_allowed':
      return t('当前组织不允许此登录方式，请联系组织管理员。', 'Your organization does not allow this sign-in method. Contact your administrator.') + original
    case 'account_on_hold':
      return t('账号已暂停使用，请检查账号状态。', 'Your account is on hold. Check your account status.') + original
    case 'billing_error':
      return t('可用额度不足，请检查余额或账单后再试。', 'Insufficient credits. Check your balance or billing and retry.') + original
    case 'rate_limit':
      return t('请求已达限额，请等额度恢复后再试。', 'Rate limit reached. Wait for the limit to reset and try again.') + original
    case 'overloaded':
      return t('服务繁忙，请稍后再试。', 'The service is busy. Try again later.') + original
    case 'model_not_found':
      return t('当前模型不可用，请切换模型后再试。', 'This model is unavailable. Choose another model and retry.') + original
    case 'invalid_request':
      return t('请求无效，请检查输入和模型设置。', 'Invalid request. Check your input and model settings.') + original
    case 'max_output_tokens':
      return t('回复已达到输出上限，请要求 Claude 继续。', 'The output limit was reached. Ask Claude to continue.') + original
    case 'cloud_credential_error':
      return t('云服务认证失败，请检查云服务凭据。', 'Cloud authentication failed. Check your cloud credentials.') + original
    case 'server_error': case 'unknown': case 'API error':
      return t('网络或服务器出错，请检查代理和服务状态后再试。', 'Network or server error. Check your proxy and service status, then retry.') + original
    case 'missingKey':
      return t('缺少密钥，请在执行端设置中重新录入。', 'Enter the missing key in provider settings.')
    case '请先在终端运行 agy 完成登录，再重试':
      return t(reason, 'Run agy in Terminal to sign in, then retry.')
    case 'review':
      return t('任务是否送达尚未确认，请先核对执行端记录。', 'Delivery is unconfirmed. Check the provider history first.')
  }
}

export type Preferences = {
  masterCopies?: boolean
  project?: string; shortcut: string; login: boolean; muted: string[]
  worktreeRoot?: string
  workspaceConflictPolicy: 'parallel' | 'queue' | 'worktree'
}
export type PairState = { kind: 'verify'; code: string; phoneId: string } | { kind: 'active'; phoneId: string }
  | { kind: 'expired' } | { kind: 'failed' }

export type PhoneSettings = Extract<PhoneNotice, { type: 'phone.devices' }> & {
  addresses: { name: string; kind: 'lan' | 'overlay'; address: string }[]
}
export type SleepSettings = Pick<Settings, 'preventSleep' | 'idleSleep'> & { onBattery: boolean }

export type LocalFileRequest = { href: string; externalId?: string }
export type LocalFile = { name: string; path: string; size: number } & (
  | { kind: 'image'; src: string }
  | { kind: 'html'; text: string; previewUrl: string }
  | { kind: 'markdown'; text: string; dir: string }
  | { kind: 'text'; text: string; extension: string; line?: number }
  | { kind: 'binary' }
)

export type MetricSource = import('./metric-sources').SourceId
export type MetricSettings = {
  enabled: boolean; cpu: boolean; memory: boolean; speed: boolean; weekly: boolean; running: boolean
  network: boolean; floating: boolean; animate: boolean; manual: boolean; all: boolean
  gaugeDetail: boolean
  gaugeSize: number
  codexQuota: boolean; desktopQuota: boolean; agyQuota: boolean; pin: string
  sources: Record<MetricSource, boolean>; folders: Record<MetricSource, string[]>
}
export type MetricFlag = Exclude<keyof MetricSettings, 'sources' | 'folders' | 'pin' | 'gaugeSize'>
export type MetricCommand =
  | { action:'read' | 'reload' | 'quota' | 'settings' | 'home' }
  | { action:'pin'; key:string }
  | { action:'reveal'; source:MetricSource; index:number }
  | { action:'resize'; height:number }
  | { action:'toggle'; key: MetricFlag | MetricSource; value:boolean }
  | { action:'gaugeSize'; size:number; preview?:boolean }
  | { action:'folder'; source:MetricSource; remove?:number; reset?:boolean }
export type MetricTotal = { input:number; output:number; cache:number; reasoning:number; count:number; ms:number; timed:number; cost:number|null }
export type MeterQuota = import('@clef/contracts').UsageReport['quotas'][number]
export type MetricPhase = 'generating'|'tool'|'waiting'
export type NativeStats = {
  daily: Record<string, Record<string, MetricTotal>>
  nativeTiming?:Record<string,{ms:number;timed:number}>
  quotas: MeterQuota[]; finished?: {sid:string; state:'completed'|'failed'|'stopped'}[]
  current: {sid?:string; start?:number; name:string; estimated?:boolean; rate:number; at:number; model?:string; effort?:string; phase?:MetricPhase; until?:number}[]
  paths?:Partial<Record<MetricSource,boolean[]>>; failures?:MetricSource[]
  files: Partial<Record<MetricSource,number>>; busy:boolean; errors:number
}
export type MetricSnapshot = {
  settings:MetricSettings; data:NativeStats; quotas:MeterQuota[]
  today: MetricTotal; total:MetricTotal; history:Record<string,MetricTotal>
  rate:number; estimated?:boolean; peak:number; cpu:number|null; memory:number|null; trend:number[]
  agents:{sid?:string; session?:string; turnId?:string; start?:number; title:string; model?:string; effort?:string; provider:string; rate:number; estimated?:boolean; at:number; phase?:MetricPhase}[]
  traffic:{name:string; rx:number; tx:number}[]; networkError:boolean; networkReady:boolean
  cooldown:number; message:string; running:number; updated:number
}
export interface DesktopApi extends SessionApi {
  report(command?:import('./report').ReportCommand):Promise<import('./report').ReportState>
  onReport(listener:(state:import('./report').ReportState)=>void):()=>void
  modelDial(command?:import('./modeldial').DialCommand):Promise<import('./modeldial').DialState>
  onModelDial(listener:(state:import('./modeldial').DialState)=>void):()=>void
  metrics(command?:MetricCommand):Promise<MetricSnapshot>
  onMetrics(listener:(data:MetricSnapshot)=>void):()=>void
  readLocalFile(request: LocalFileRequest): Promise<LocalFile>
  revealLocalFile(request: LocalFileRequest): Promise<void>
  codexHistoryRoots(edit?: 'add' | { remove: string }): Promise<string[]>
  previewExternalImage(nativeId: string, file: string, original: boolean): Promise<string>
  watchExternal(nativeId: string, changed: () => void): () => void
  openLink(href: string): Promise<void>
  providerAdmin(command: ProviderAdminCommand): Promise<AdminResult>
  fileQuery(query: FileQuery['query']): Promise<FilePage['result']>
  fileAction(action: FileAction): Promise<Receipt['result']>
  nameSession(sessionId: string, title: string): Promise<Receipt['result']>
  sessionInfo(sessionId: string): Promise<SessionInfo>
  mergeReview(preview: MergePreview): Promise<{ patch?: string; fastForward?: boolean; conflicts?: { path: string; patch: string }[] }>
  turnGit(sessionId: string, turnId: string, git: GitAction): Promise<FeatureProgress>
  repositories(): Promise<[string, string][]>
  projects(edit?: ProjectEdit): Promise<ProjectList>
  testModels(service: import('./main/model-config').ModelService, key?: string): Promise<string[]>
  modelSettings(edit?: ModelEdit): Promise<ModelSettings>
  devices(action?: DeviceAction): Promise<PairedDevice[]>
  showPanel(panel: Panel): Promise<void>
  onPanel(listener: (route: Route) => void): () => void
  quit(): Promise<void>
  dictate(): Promise<void>
  pageError(name: string, stack: string): Promise<void>
  preferences(policy?: Preferences['workspaceConflictPolicy'], worktrees?: 'choose' | 'default', masterCopies?: boolean): Promise<Preferences>
  storage(reclaim?: boolean): Promise<StorageUsage>
  awayActivity(): Promise<{ from: number; to: number; items: DesktopActivity[] } | undefined>
  onReturn(listener: () => void): () => void
  selectProject(path?: string): Promise<string | undefined>
  providerPath(driver: Driver, path?: string): Promise<string>
  finishWelcome(): Promise<void>
  saveShortcut(value: string): Promise<boolean>
  setLogin(value: boolean): Promise<boolean>
  mute(project: string, value: boolean): Promise<void>
  integrationPaths(): Promise<{ resourcesDir: string; dataDir: string; cliPath: string; nodePath: string; mcpPath: string }>
  registerMcp(driver: ProviderHealth['driver']): Promise<boolean>
  detect(driver: ProviderHealth['driver']): Promise<ProviderHealth>
  listPreferences(patch: ListPatch, seed: boolean): Promise<ListPatch>
  publishPhoneCatalog(catalog: LocalCatalog): Promise<string[]>
  remoteStatus():Promise<RemoteStatus>
  remoteConfig(patch:Partial<Pick<RemoteConfig,'enabled'|'stayAwake'|'qualityPreset'>>):Promise<void>
  remoteAuthorize(deviceId:string,allowed:boolean):Promise<void>
  remoteRequestPermission(permission?:Permission):Promise<void>
  remoteDisconnect():Promise<void>
  remoteSendFiles():Promise<void>
  onRemoteStatus(listener:(status:RemoteStatus)=>void):()=>void
  phoneSettings(address?: string): Promise<PhoneSettings>
  sleepSettings(change?: { key: 'preventSleep' | 'idleSleep'; enabled: boolean }): Promise<SleepSettings>
  startPair(address?: string, copied?: boolean): Promise<string>
  confirmPair(code: string): Promise<void>
  cancelPair(): Promise<void>
  onPair(listener: (event: PairState) => void): () => void
  checkUpdate(): Promise<Pick<AgentPage, 'currentVersion' | 'latestVersion' | 'state'>>
  installUpdate(): Promise<boolean>
  setLanguage(language: string): Promise<void>
  readActivity(): Promise<DesktopActivity[]>
  quickNotices(): Promise<QuickNotice[]>
  onQuickNotices(listener: (items: QuickNotice[]) => void): () => void
  notices(): Promise<DesktopNotice[]>
  onPreferences(listener:(value:ListPatch)=>void):()=>void
  workflowsList(): Promise<WorkflowPreset[]>
  workflowSave(workflow: WorkflowPreset): Promise<WorkflowPreset>
  workflowDelete(id: string): Promise<void>
  onWorkflowsChanged(listener: () => void): () => void
  triggerSettings(config?: TriggerConfig): Promise<TriggerConfig>
  triggerEvents(): Promise<TriggerItem[]>
  triggerDecide(triggerId: string, revision: number, decision: 'approve' | 'reject'): Promise<TriggerItem>
  onTriggerChanged(listener: () => void): () => void
  onSettingsChanged(listener:()=>void):()=>void
  deleteSession(sessionId:string,external?:boolean):Promise<Receipt['result']>
  onNotices(listener: (items: DesktopNotice[]) => void): () => void
  answerNotice(resultId: string, answer: Answer): Promise<string>
  markRead(resultId: string): Promise<void>
  terminal(action: TerminalCommand, turnId?: string): Promise<TerminalTab[] | undefined>
  onTerminal(listener: (event: TerminalEvent) => void): () => void
  getSettings(): Promise<{ relayAddress: string; phonePort: number | null }>
  saveRelay(address: string, password: string): Promise<void>
  testRelay(): Promise<ProbeResult>
  revokeRelay(deviceId: string): Promise<RelayStatus>
  copyRelayInstructions(): Promise<void>
  onRelay(listener: (value: RelayStatus) => void): () => void
  preparePairing(): Promise<number>
  saveProviderKey(provider: string, key: string): Promise<void>
  onService(listener: (value: ServiceStatus) => void): () => void
  onCounts(listener: (counts: Counts) => void): () => void
}

import type {
  DecisionKey, DecisionResult, MergePreview, MessageBlock, OutputChunk, Projection, SessionSummary, TurnChanges
} from '@clef/contracts'
export { CommandOutput, blockId, mergeBlock } from '@clef/output/render'

export type SessionRow = SessionSummary & { bindingRoute?: string }
export type SessionEvent =
  | { kind: 'offline' }
  | { kind: 'online' }
  | { kind: 'projection'; agentTurn?: string; earlier?: string; session: string | null; items: Projection[]; reset: boolean }
  | { kind: 'block'; session: string; block: MessageBlock }
  | { kind: 'output'; session: string; chunk: OutputChunk }

export type WorkAction = 'merge' | 'discard'
export type Resolution = { state: string; decided?: DecisionResult; preview?: MergePreview; summary?: string }
export type TaskProfile = Omit<Execution, 'routeId' | 'profile' | 'transport'> & { id: string; alias: string; serviceId?: string }
export type TaskGroup = { hasKey?:boolean; name: string; serviceId: string; routeId: string; models: string[] }
export type TaskRoute = { catalogKey?: string; groups?: TaskGroup[]; id: string; name: string; route: ProviderRoute; presets: TaskProfile[]; defaultModel?: string }
export type TaskSetup = { project?: string; worktreeRoot?: string; projects: ProjectList; routes: TaskRoute[] }
export type TaskModel = CatalogModel & { recommendedEffort?: string; isDefault?: boolean; builtin?: boolean }
export type TaskInfo = { checkoutRoot: string; info: SessionInfo & { execution?: Execution }; usage?: UsageReport }
export type DispatchContext = { operationId?: string; masterSessionId?: string; runTitle?: string; batchAttachments?: string[][] }
export type TaskAction = Extract<Command['body'], { kind: 'batch' | 'dispatch' | 'resume' | 'quotaQueue' | 'queueEdit' | 'queueRemove' |
  'queueSendNow' | 'isolate' | 'retryCheckpoint' | 'stop' | 'finishRun' | 'continue' | 'retry' | 'skipDependency' | 'sessionCommand' | 'compact' | 'attachment.save' }>
export type SessionAction = Extract<Command['body'], { kind: 'fork' | 'rewind' | 'undo' | 'convertProject' | 'cleanupWorktree' }>
export function toolCategory(name: string) {
  return /^(ToolSearch|TodoWrite|update_plan|update_steps|write_todos|ExitPlanMode|EnterPlanMode|AskUserQuestion)$/i.test(name) ? 'internal'
    : /^(read|read_file|view_file|view_image)$/i.test(name) ? 'read'
    : /^(edit|write|multiedit|apply_patch|edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content)$/i.test(name) ? 'edit'
    : /^(grep|glob|search|search_web|websearch|webfetch|list_dir|list_directory|find_by_name|search_file_content|grep_search|file_search|ls|find)$/i.test(name) ? 'search'
    : /^(agent|task|spawn_agent|invoke_subagent)$/i.test(name) ? 'agent'
    : name === 'imageGeneration' ? 'image'
    : name === 'background_command' ? 'background' : undefined
}

export interface TurnActivity {
  progress?: string
  verification?: import('@clef/product').Verification
  steps: { id: string; current?: string; kind: 'tool' | 'plan' | 'agent'; title: string; status: 'success' | 'failed' | 'running'
    tool?: string; category?: 'read' | 'search' | 'background' | 'internal' | 'planText' | 'image'
    paths?: string[]; query?: string; nativeId?: string
    startedAt?: number; endedAt?: number; durationMs?: number; launched?: boolean; error?: string; exitCode?: number; command?: string; output?: string
    prompt?: string; tokens?: number; model?: string; effort?: string; reads?: { path: string; text: string }[]
    changes?: { path: string; diff?: string }[] }[]
  messages: { id: string; index: number; at?: number; questions?: QuickQuestion[]; answered?: boolean; answerId?: string }[]
  images: { artifactId: string; stepId?: string; ref: string; localPath?: string; summary?: string }[]
}
export function stepTitle(step: TurnActivity['steps'][number], t: (zh: string, en: string) => string) {
  return step.kind === 'tool' && step.title !== step.command
    ? step.title.replace(/^\w+(?= · |$)/, name => toolLabel(name, t) ?? name) : step.title
}

export function firstSentence(text: string) {
  return text.trim().split(/(?<=[。！？!?])|(?<=\.)\s|\n/, 1)[0]
}

export function currentProgress(activity: TurnActivity | undefined, progress: string | undefined, action: string | undefined, en: boolean,
  live?: History['live']) {
  const t = (zh:string, english:string) => en ? english : zh
  const planned = activity?.steps.find(s => s.kind === 'plan' && s.current)?.current ||
    live?.steps?.find(s => s.status === 'in_progress')?.title || live?.focus
  if (planned) return plainText(planned)
  const step = activity?.steps.findLast(s => s.kind === 'tool' && s.status === 'running')
  if (step && step.title !== step.command && step.title !== 'commandExecution') return plainText(stepTitle(step,t))
  const tool = live?.tools?.findLast(s => s.status === 'running')
  if (tool && !commandTool.test(tool.name)) return plainText(operationLabel({ ...tool, value:tool.summary },t))
  const command = step?.command || tool?.summary
  const writing = t('正在输出回答','Writing a reply')
  if (progress?.trim()) {
    if (progress.length > 300 || /^[ \t]*(?:#{1,6}\s|\|.*\||:?-{3,}\s*\|)/m.test(progress)) return writing
    const sentence = firstSentence(plainText(progress))
    return sentence.length < 8 ? writing : sentence
  }
  if (command) return command
  if (action === 'commandExecution' || action === 'run_command') return t('正在运行命令','Running a command')
  if (action === 'fileChange' || action === 'write_file') return t('正在修改文件','Editing files')
  if (action === 'reasoning') return t('正在思考','Thinking')
  if (action === 'agentMessage') return writing
  return t('正在处理','Working')
}

export const commandTool = /^(Bash|exec_command|shell|shell_command|run_command|commandExecution)$/i

export interface SessionApi {
  activityImage(turn: string, artifactId: string, original: boolean): Promise<string>
  turnActivity(turn: string, live: boolean, listener: (activity: TurnActivity) => void): () => void
  taskSetup(recent?: string[]): Promise<TaskSetup>
  previewAttachment(ref: string, original: boolean, digest?: string, session?: string, turn?: string): Promise<string>
  taskModels(routeId: string): Promise<TaskModel[]>
  taskInfo(sessionId: string): Promise<TaskInfo>
  taskFiles(project: string, query: string): Promise<string[]>
  taskAction(action: TaskAction, context?: DispatchContext): Promise<Receipt['result']>
  turnFiles(turnId: string): Promise<TurnChanges['files'] | undefined>
  runClosed(runId: string): Promise<boolean>
  reconnect(): Promise<void>
  onSessions(listener: (event: SessionEvent) => void): () => void
  sessionAction(action: SessionAction): Promise<FeatureProgress & { ref?: string }>
  showTree(visibleOrTurns: boolean | string[]): Promise<void>
  showSession(session: string | string[] | null, reset?: string): Promise<void>
  answer(session: string, decision: DecisionKey, answer: Answer): Promise<Resolution>
  worktree(session: string, action: WorkAction, preview?: MergePreview): Promise<Resolution>
  moreHistory(session: string, from: string): Promise<void>
  readOutput(session: string, command: string): Promise<void>
  diff(session: string, turn: string): Promise<string>
}
