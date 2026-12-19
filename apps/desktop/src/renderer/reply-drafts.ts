import { reminderId, type Decision, type DesktopNotice } from '@clef/contracts'
import { useState, type FormEvent } from 'react'

// Replies belong to one revision of a pending decision. Never persist them to disk.
type Reply = { custom?: string; option?: string; fields?: Map<string, string | boolean> }
const drafts = new Map<string, Reply>()

export function pruneReplies(notices: DesktopNotice[]) {
  if (!drafts.size) return
  const pending = new Set(notices.flatMap(n =>
    n.decision?.state.status === 'pending' ? [reminderId(n.decision)] : []))
  for (const id of drafts.keys()) if (!pending.has(id)) drafts.delete(id)
}

export function useReply(decision: Decision) {
  const id = reminderId(decision)
  const [, redraw] = useState(0)
  const draft = drafts.get(id)
  function edit(reply: Reply) {
    drafts.set(id, reply)
    redraw(n => n + 1)
  }
  function remember(event: FormEvent<HTMLFormElement>) {
    const input = event.target
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return
    const fields = drafts.get(id)?.fields ?? new Map<string, string | boolean>()
    fields.set(input.name, input.type === 'checkbox' && input instanceof HTMLInputElement ? input.checked : input.value)
    drafts.set(id, { fields })
  }
  return { draft, edit, remember }
}
