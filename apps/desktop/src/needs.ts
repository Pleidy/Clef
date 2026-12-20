import { reminderId, type Decision, type DesktopNotice, type QuickNotice } from '@clef/contracts'
import { quickKey } from './ports'

export type PendingNotice = DesktopNotice & {
  decision: Decision & { prompt: Exclude<Decision['prompt'], { kind: 'worktree' }> }
}

// The delivery stream also carries results and worktree events. Only a live
// request for a user response belongs in the desktop inbox or its badges.
export function collectNeeds(notices: DesktopNotice[], quick: QuickNotice[], noted: readonly string[] = []) {
  const pending = notices.filter((item): item is PendingNotice => {
    const d = item.decision
    if (d?.state.status !== 'pending' || noted.includes(reminderId(d))) return false
    return d.prompt.kind === 'question' || d.prompt.kind === 'form' || d.prompt.kind === 'approval'
  }).sort((a, b) => b.decision.requestedAt - a.decision.requestedAt)
  const quickReplies = quick.filter(q => !noted.includes(quickKey(q.id)))
  return { pending, quickReplies, count: pending.length + quickReplies.length }
}
