import type { Command, Execution, Receipt, ReceiptError } from '@clef/contracts'
import type { ListPatch, Catalog, PhoneSummary, Upload } from '@clef/contracts'
import type { ListView } from './session-list'

export type Session = PhoneSummary['sessions'][number]
export type Photo = { name?: string; revision?: string; file: string, size: number, extension: Extract<Upload['part'], { kind: 'begin' }>['extension'] }
export type Permission = Extract<Command['body'], { kind: 'resume' }>['requestedPermission']
export type SessionBucket = 'ephemeral' | 'chat' | 'task'
export type SavedModel = { execution: Execution, selectedProfile?: string, requestedPermission?: Permission }
export type Draft = { upstream?: string, selectedProfile?: string, requestedPermission?: Permission, override?: boolean, text: string, project?: string, execution?: Execution, photos?: Photo[] }
export type Message = {
  retryQueued?: boolean, mode?: 'queue' | 'steer', failedFile?: number, id: string, key: string, draft: Draft, attempt?: string, sent: boolean, failure?: string, attachments?: string[]
}
export type SavedChat = {
  session:string, title:string, at:number, position:import('./reading').ReadingPosition
  lines:{user?:string,answer?:string}[]
}
export type Local = {
  lastModel?: Partial<Record<SessionBucket, SavedModel>>
  autoCollapse?: boolean
  ephemeralIds?: string[] // Retained parent first, then its children.
  ephemeralOp?: string
  pendingDeletes?: string[]
  pendingDeleteOps?: string[]
  lastChat?: SavedChat
  project?: string
  // A dispatch can be acknowledged before its new session is in the catalog.
  launches?: Record<string,string>
  listView?: ListView
  folded?: string[]
  unconfirmed?: string[]
  replies?: Record<string,{selected?:number[],sent?:boolean,error?:string}>
  seed21?: boolean
  listSeeded?: boolean
  noted?: string[]
  localNoted?: string[]
  listQueue?: { request: string; patch: ListPatch }[]
  folders?: Record<string, { removed?: boolean, collapsed?: boolean, pinned?: boolean, order?: number, name?: string }>
  chats?: Record<string, { name?: string, folder?: string, archived?: boolean, pinned?: boolean, activityAt?: number }>
  retrieved?: Record<string, { session: string, draft: Draft }>
  drafts: Record<string, Draft>
  messages: Message[]
  promptOwners?: Record<string,string>
  prompts: Record<string, string>
  pending: Record<string, string>
  catalog: Catalog
}
export function empty(): Local {
  return { drafts: {}, messages: [], prompts: {}, pending: {}, catalog: { projects: [], profiles: [] } }
}
export function hiddenSession(local: Local, key: string) {
  return key.startsWith('ephemeral:') || !!local.ephemeralIds?.includes(key) || !!local.pendingDeletes?.includes(key)
}

export function persistentState(local: Local): Local {
  const hidden = (key:string) => hiddenSession(local,key)
  const visible = <T,>(entries:Record<string,T>, exclude:(key:string,value:T)=>boolean) =>
    Object.fromEntries(Object.entries(entries).filter(([key,value])=>!exclude(key,value)))
  // Only the dispatch ID is needed to recover a launch that has not yet returned a session ID.
  const sent = local.messages.find(m=>m.sent && !m.attempt && hidden(m.key))
  return {
    ...local,
    ephemeralOp: sent?.id ?? local.ephemeralOp,
    messages: local.messages.filter(m=>!hidden(m.key)),
    drafts: visible(local.drafts,hidden),
    launches: local.launches && visible(local.launches,(key,id)=>hidden(key)||hidden(id)),
    prompts: visible(local.prompts,id=>hidden(id) || hidden(local.promptOwners?.[id] ?? '')),
    chats: local.chats && visible(local.chats,hidden),
    promptOwners: local.promptOwners && visible(local.promptOwners,(_,owner)=>hidden(owner)),
    retrieved: local.retrieved && visible(local.retrieved,(_,item)=>hidden(item.session)),
    lastChat: local.lastChat && !hidden(local.lastChat.session) ? local.lastChat : undefined,
  }
}

export function ephemeralExecution(execution:Execution,permission?:Permission):Execution {
  return permission ? execution : {...execution,permissionMode:'read-only'}
}

export function routeName(catalog: Catalog, id: string) {
  const builtins: Record<string, string> = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', opencode: 'OpenCode', pi: 'Pi', dsh: 'DSH' }
  const route = catalog.routes?.find(r => r.id === id)
  if (id === 'gemini' && route?.driver === 'gemini') return 'Gemini CLI'
  return builtins[id] ?? route?.name ??
    (/^[0-9a-f-]{32,}$/i.test(id) ? '自定义执行端' : id)
}
export const launchKey = (project?: string, chat = false) => (chat ? 'chat:' : 'new:') + (project ?? '')
export const isolation = { project: '项目目录', shared: '共享目录', worktree: '独立工作树' }
export function policy(project: Catalog['projects'][number]) {
  if (project.isolation && project.isolation !== 'auto') return isolation[project.isolation]
  if (project.conflictPolicy === 'parallel') return '自动 · 并行（默认）'
  return project.conflictPolicy === 'queue' ? '自动 · 写入冲突时排队' : '自动 · 写入冲突时使用独立工作树'
}
export const active = (s: Session) => ['queued', 'starting', 'running', 'waiting', 'responding'].includes(s.state ?? '')
export const replies = ['继续', '总结进展', '运行测试']
export function groups({ sessions, decisions }: PhoneSummary, search = '') {
  const waiting = new Set(decisions.map(d => d.sessionId))
  const result: Record<string, Session[]> = { 等你决定: [], 进行中: [], 已结束: [] }
  const query = search.trim().toLowerCase()
  for (const row of sessions.toReversed()) {
    if (query && ![row.title, row.provider].some(text => text.toLowerCase().includes(query))) continue
    result[waiting.has(row.session) ? '等你决定' : active(row) ? '进行中' : '已结束'].push(row)
  }
  return result
}

export function chatGroups(summary: PhoneSummary, projects: Catalog['projects'], search: string) {
  const names = new Map(projects.map(p => [p.id, p.name]))
  if (!summary.sessions.some(s => s.projectId && names.has(s.projectId))) return groups(summary, search)
  const result: Record<string, Session[]> = Object.create(null)
  const query = search.trim().toLowerCase()
  for (const row of summary.sessions.toReversed()) {
    const name = names.get(row.projectId ?? '') ?? '其他聊天'
    if (!query || [name, row.title, row.provider].some(v => v.toLowerCase().includes(query))) {
      (result[name] ??= []).push(row)
    }
  }
  return result
}

export function command({ id, key, attempt, draft, attachments, mode }: Message): Command {
  const prompt = draft.text
  const body: Command['body'] = attempt
    ? { kind: 'resume', mode: mode ?? 'queue', sessionId: key, attemptId: attempt, prompt, attachments,
      ...(draft.override ? { execution: draft.execution, requestedPermission: draft.requestedPermission } : {}) }
    : { kind: 'dispatch', runId: id, taskId: id, prompt, execution: draft.execution!, projectId: draft.project, attachments }
  return { type: 'command', operationId: id, body }
}

// Only the first entry in each conversation can be in flight.
export function heads(messages: Message[], unconfirmed?:string[]) {
  const keys = new Set<string>()
  return messages.filter(m => {
    if (keys.has(m.key)) return false
    if (m.failure || unconfirmed?.includes(m.id)) {
      if (!m.attempt && (m.sent || m.failedFile!=null)) keys.add(m.key)
      return false
    }
    keys.add(m.key)
    return !m.sent
  })
}

export function settle(store: Local, receipt: Receipt | ReceiptError) {
  const index = store.messages.findIndex(m => m.id === receipt.operationId)
  if (index === -1) return
  const message = store.messages[index]
  const { draft } = message
  if (receipt.type === 'receipt.error' && receipt.code === 'unknown') {
    message.sent = false
    delete message.attachments
    return
  }
  if (receipt.type === 'receipt' && receipt.result.status === 'accepted') {
    store.messages.splice(index, 1)
    const { turnId, sessionId } = receipt.result
    if (turnId && (sessionId || hiddenSession(store,message.key))) (store.promptOwners ??= {})[turnId] = sessionId ?? message.key
    if (turnId) store.prompts[turnId] = draft.text
    return { sessionId, message }
  }
  if (receipt.type==='receipt' && receipt.result.status==='rejected' && receipt.result.reason==='session-deleted') {
    store.messages.splice(index,1)
    return
  }
  const reason = receipt.type === 'receipt' && receipt.result.status === 'rejected' ? receipt.result.reason : '请核对电脑上的结果'
  message.sent = false
  if (reason === 'steer-unavailable') { message.mode = 'queue'; message.retryQueued = true }
  message.failure = rejection(reason)
  return { error: '未送达 · ' + message.failure, message }
}

export function rejection(reason:string){
  const conflict = reason === 'phone-worktree' || reason === 'workspace-busy'
  if (reason==='expired' || reason==='stale-decision' || reason==='unknown-decision') return '请求已失效，请查看最新消息。'
  if (reason==='model-in-use') return '模型服务已绑定执行端，请先在电脑上解除绑定。'
  if (reason==='re-enter-key') return '服务地址已改变，请重新填写并同步密钥。'
  if (reason==='duplicate-service') return '已有同名模型服务。'
  if (reason==='incompatible-service') return '所选协议与已绑定的执行端不兼容。'
  if (reason==='session-deleted') return '会话已删除，请返回会话列表。'
  if (reason==='has-dependents') return '仍有其他任务依赖此聊天，请先处理相关任务。'
  if (reason==='stale-attempt' || reason==='not-running') return '任务状态已变化，请刷新后重试。'
  return conflict ? '项目正在写入，请等待当前任务结束或在电脑上配置独立工作树。'
    : reason === 'model-switch-unavailable' ? '当前会话还不能切换模型，请等待任务结束或新建聊天。'
    : reason === 'permission-restricted' ? '当前任务或上级会话限制了权限，请重新选择。'
    : reason === 'different-provider' ? '切换执行端需要新建聊天。'
    : reason === 'provider-disabled' ? '执行端已停用，请在电脑上启用后重新发送。'
    : reason === 'unknown-project-or-profile' ? '项目或模型配置已变更，请重新选择。'
    : reason === 'missing-photo' ? '电脑未收到完整附件，请重新发送。'
    : reason === 'steer-unavailable' ? '插话未送达，重新发送将排队。'
    : reason === 'read-only' ? '这台手机仅可查看。'
    : reason === 'phone-operation' ? '当前会话无法继续发送。'
    : reason === 'permission-unsupported' ? '当前执行端不支持所选权限。'
    : reason === 'unknown-session' ? '找不到此会话。' : '电脑未接受操作，请刷新后核对会话状态。'
}

export function selectFiles(existing: Photo[], items: (Photo | {name:string, error:string})[], remove: (p:Photo)=>void) {
  const photos = [...existing]
  const errors: string[] = []
  for (const item of items) {
    const reason = 'error' in item ? item.error : !item.size ? '文件为空' : item.size > 32 * 1024 * 1024 ?
      '超过 32 MB' : photos.length >= 12 ? '最多选择 12 个附件' : ''
    if (reason) errors.push((item.name ?? '照片') + ' · ' + reason)
    if ('file' in item) {
      if (reason) remove(item)
      else photos.push(item)
    }
  }
  return { photos, errors }
}
