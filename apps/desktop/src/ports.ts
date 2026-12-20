import type { TriggerConfig } from '@clef/engine/src/triggers/schema.ts'
export type { TriggerConfig }
export type TriggerItem = {
  id: string; revision: number; source: string; action: string; status: string; updatedAt: number
  summary: Record<string, unknown> | null; error: string | null
}
import type {
  QuickNotice, QuickQuestion, ListPatch, CatalogModel, Command, Execution, ProviderRoute, RelayStatus, UsageReport,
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
  providers?: Partial<Record<Driver, { enabled?: boolean; authMode?: string; modelProfiles?: Model[] }>>
  modelServices?: import('./main/model-config').ModelService[]
  customProviders?: (Endpoint & { modelProfiles?: Model[] })[]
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
  | 'appearance' | 'general' | 'usage' | 'modeldial' | 'integrations'
export type WorkerDraft = {routeId:string;model:string;effort:string}
export type Route = { worker?:WorkerDraft; panel: Panel | 'tray' | 'master' | 'live' | 'new' | 'search'; settingsPage?: SettingsPage; projectId?: string; away?: boolean; batch?: boolean; query?: string; runTitle?: string; masterSessionId?: string; runId?: string; agentId?: string; summary?: boolean; sessionId?: string; resultId?: string; turnId?: string; attemptId?: string; preview?: boolean }
export const quickKey = (id: string) => JSON.stringify(['quick', id])
export function quickRoute({ sessionId, runId, turnId }: QuickNotice): Route {
  return { panel: 'session', sessionId, runId, turnId }
}

export function noticeRoute({ delivery, decision, turnId }: DesktopNotice): Route {
  const { sessionId, payload } = delivery
  return { panel: 'session', sessionId, turnId, preview: decision?.prompt.kind === 'worktree',
    attemptId: 'attemptId' in payload ? payload.attemptId : payload.decision.attemptId }
}

export function startupHint(reason: string, t: (zh: string, en: string) => string) {
  switch (reason) {
    case 'provider-unavailable': case 'unsupported-provider':
      return t('执行端无法启动，请在设置中检查安装和登录状态后重试。', 'Could not start the provider. Check installation and sign-in in Settings, then retry.')
    case 'authentication_failed':
      return t('认证失败，请在执行端设置中重新登录或更新密钥。', 'Authentication failed. Sign in again or update the key in provider settings.')
    case 'missingKey':
      return t('缺少密钥，请在执行端设置中重新录入。', 'Enter the missing key in provider settings.')
    case '请先在终端运行 agy 完成登录，再重试':
      return t(reason, 'Run agy in Terminal to sign in, then retry.')
    case 'review':
      return t('任务是否送达尚未确认，请先核对执行端记录。', 'Delivery is unconfirmed. Check the provider history first.')
  }
}

export type Preferences = {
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
  quotas: MeterQuota[]; current: {sid?:string; name:string; estimated?:boolean; rate:number; at:number; model?:string; effort?:string; phase?:MetricPhase; until?:number}[]
  paths?:Partial<Record<MetricSource,boolean[]>>; failures?:MetricSource[]
  files: Partial<Record<MetricSource,number>>; busy:boolean; errors:number
}
export type MetricSnapshot = {
  settings:MetricSettings; data:NativeStats; quotas:MeterQuota[]
  today: MetricTotal; total:MetricTotal; history:Record<string,MetricTotal>
  rate:number; estimated?:boolean; peak:number; cpu:number|null; memory:number|null; trend:number[]
  agents:{title:string; model?:string; effort?:string; provider:string; rate:number; estimated?:boolean; at:number; phase?:MetricPhase}[]
  traffic:{name:string; rx:number; tx:number}[]; networkError:boolean; networkReady:boolean
  cooldown:number; message:string; running:number; updated:number
}
export interface DesktopApi extends SessionApi {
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
  preferences(policy?: Preferences['workspaceConflictPolicy'], worktrees?: 'choose' | 'default'): Promise<Preferences>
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
export type TaskAction = Extract<Command['body'], { kind: 'batch' | 'dispatch' | 'resume' | 'queueEdit' | 'queueRemove' |
  'queueSendNow' | 'isolate' | 'retryCheckpoint' | 'stop' | 'finishRun' | 'continue' | 'retry' | 'skipDependency' | 'sessionCommand' | 'compact' | 'attachment.save' }>
export type SessionAction = Extract<Command['body'], { kind: 'fork' | 'rewind' | 'undo' | 'convertProject' | 'cleanupWorktree' }>
export interface TurnActivity {
  steps: { id: string; kind: 'tool' | 'plan' | 'agent'; title: string; status: 'success' | 'failed' | 'running'
    startedAt?: number; endedAt?: number; error?: string; exitCode?: number; command?: boolean; output?: string
    prompt?: string; tokens?: number; model?: string; effort?: string; reads?: { path: string; text: string }[]
    changes?: { path: string; diff?: string }[] }[]
  messages: { id: string; index: number; at?: number; questions?: QuickQuestion[] }[]
  images: { artifactId: string; ref: string; localPath?: string; src: string; summary?: string }[]
}
export interface SessionApi {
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
  showTree(turns: string[] | null): Promise<void>
  showSession(session: string | string[] | null, reset?: string): Promise<void>
  answer(session: string, decision: DecisionKey, answer: Answer): Promise<Resolution>
  worktree(session: string, action: WorkAction, preview?: MergePreview): Promise<Resolution>
  moreHistory(session: string, from: string): Promise<void>
  readOutput(session: string, command: string): Promise<void>
  diff(session: string, turn: string): Promise<string>
}
