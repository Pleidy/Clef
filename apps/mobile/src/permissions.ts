import { CHAT_APPROVAL_MODES, DEFAULT_CHAT_APPROVAL, type Catalog, type ChatApprovalMode, type Execution } from '@clef/contracts'
import type { Draft, SavedModel, Session } from './tasks'
import { chooseEffort } from '@clef/client-runtime'
import { currentModel } from './models'

const descriptions = {
  ask: { label: '请求批准', icon: 'hand.raised', detail: '执行端请求批准时，由你决定。' },
  assisted: { label: '帮我批准', icon: 'terminal', detail: '自动批准已确认的低风险操作，其他请求由你决定。' },
  'full-access': { label: '完全访问权限', icon: 'exclamationmark.shield', detail: '允许执行端访问互联网和电脑上的文件。' },
} as const
export const approvalModes = CHAT_APPROVAL_MODES.map(id => ({ id, ...descriptions[id] }))
export type ApprovalMode = ChatApprovalMode

export function permissionLabel(value?: string) {
  if (value === 'read-only') return '受限 · 仅可查看'
  if (value === 'plan') return '受限 · 仅规划'
  return approvalModes.find(m => m.id === value)?.label ?? '权限未知'
}

// Saved drafts from older clients can contain an automatically selected profile.
// Only an explicitly selected profile may opt a new chat into its instructions.
export function composerExecution(catalog: Catalog, draft: Draft, session?: Session, remembered?: SavedModel): Execution | undefined {
  const { profiles, routes } = catalog
  const { execution: saved, selectedProfile, requestedPermission } =
    !session && !draft.execution && remembered?.execution ? remembered : draft
  if (session) {
    if (!draft.override || !saved) return session.execution
    return { ...saved, permissionMode: requestedPermission ?? session.execution?.permissionMode }
  }
  const available = saved && (!saved.profile || selectedProfile === saved.profile) &&
    profiles.some(p => p.routeId === saved.routeId && p.profile === saved.profile &&
      ((p.model === saved.model && p.serviceId === saved.serviceId) ||
       routes?.some(r => r.id === saved.routeId && (!r.models || r.models.some(m => m.id === saved.model && m.serviceId === saved.serviceId)))))
  const base = available ? saved : profiles.find(p => !p.profile && p.routeId === saved?.routeId)
    ?? profiles.find(p => !p.profile) ?? profiles[0]
  if (!base) return
  const choice = CHAT_APPROVAL_MODES.find(mode => mode === requestedPermission)
  const template = profiles.find(p => p.routeId === base.routeId && p.profile === base.profile)
  const restricted = template?.permissionMode === 'plan' || template?.permissionMode === 'read-only'
  const preset = base.profile && selectedProfile === base.profile ? template?.permissionMode : undefined
  const sameModel = template?.model === base.model && template?.serviceId === base.serviceId
  const route = routes?.find(r => r.id === base.routeId)
  const model = currentModel(route, base)
  const preferred = sameModel ? template?.effort : undefined
  const effort = model && (route?.failed === false || model.efforts.length && (base.effort || preferred))
    ? chooseEffort(model.efforts, base.effort, preferred) : base.effort ?? preferred
  return { ...base, effort, permissionMode: restricted ? template.permissionMode : choice || preset || DEFAULT_CHAT_APPROVAL }
}
