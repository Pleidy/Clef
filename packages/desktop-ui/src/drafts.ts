import { DEFAULT_CHAT_APPROVAL, type Execution, type ProviderCapabilities } from '@clef/contracts'

export interface Attachment {
  id: string
  name: string
  image: boolean
  thumbnail?: string
  digest?: string
}
export interface Draft {
  operationId?: string
  worker?: {routeId:string;model:string;effort:string}
  prompt: string
  references: string[]
  attachments: Attachment[]
  execution?: Execution
  selectedProfile?: string
  configured?: boolean
  handoff?: string
  approvalChoice?: { routeId: string; mode: string }
}
export interface Submission extends Draft {
  sessionId: string
  execution: Execution
  mode: 'send' | 'steer' | 'queue'
  command?: string
}
export function emptyDraft(execution?: Execution): Draft {
  return { prompt: '', references: [], attachments: [], execution }
}
export function hasContent(draft: Draft) {
  return !!(draft.prompt.trim() || draft.references.length || draft.attachments.length)
}
export type ComposerCapabilities = ProviderCapabilities & { recommendedEffort?: string }

export function allowedExecution(caps: ComposerCapabilities, selected?: Execution): Execution {
  const choice = (list?: string[], value?: string) => value && list?.includes(value) ? value : list?.[0]
  const active = selected?.routeId === caps.routeId ? selected : undefined
  const assisted = caps.permissionModes?.includes('assisted')
  const inherit = !assisted && caps.route.kind !== 'direct' && caps.route.driver === 'claude' && !active?.permissionMode
  return {
    routeId: caps.routeId,
    model: active ? active.model && caps.models?.includes(active.model) ? active.model : undefined : caps.models?.[0],
    effort: active?.effort && caps.efforts?.includes(active.effort) ? active.effort
      : caps.recommendedEffort ?? (active ? undefined : caps.efforts?.[0]),
    permissionMode: active?.permissionMode === 'plan' || active?.permissionMode === 'read-only' ? active.permissionMode : inherit ? undefined : choice(caps.permissionModes, active?.permissionMode ??
      (caps.permissionModes?.includes(DEFAULT_CHAT_APPROVAL) ? DEFAULT_CHAT_APPROVAL : assisted ? 'assisted' : undefined)),
    ...(active?.profile && caps.profiles?.includes(active.profile) && { profile: active.profile }),
    ...(caps.features.includes('fast') && active?.fast != null && { fast: active.fast }),
  }
}

export function commandPrefix(value: string) {
  return value.replace(/^／/, '/').replace(/^＠/, '@')
}

export function pastedFiles(files: File[], text: string) {
  return text.trim() ? files.filter(f => !(f.type.startsWith('image/') && /^(?:image\.(?:png|jpe?g)|)$/i.test(f.name))) : files
}

export function completion(text: string, caret: number) {
  const prefix = commandPrefix(text.slice(0, caret))
  const match = /(?:^|\s)(@[^\s@]*)$|^(\/[^\s/]*)$/.exec(prefix)
  if (!match) return
  const token = match[1] ?? match[2]
  return { kind: match[1] ? 'file' : 'command', query: token.slice(1), start: caret - token.length,
    end: caret + /^\S*/.exec(text.slice(caret))![0].length }
}

export function projectPath(path: string) {
  return !!path && !/^(?:\/|[a-z]:)|\\|(?:^|\/)\.\.(?:\/|$)/i.test(path)
}

interface State {
  draft: Draft
  uploading: number
  failedUploads?: File[]
  failures: { draft: Draft; error: string; mode: Submission['mode']; command?: string }[]
  error?: string
}

// A late upload or rejection belongs to the originating session even after a pane switch.
export class DraftSession {
  private state: State
  private readonly listeners = new Set<() => void>()
  constructor(private readonly key: string, private readonly storage: Pick<Storage, 'getItem' | 'setItem'>) {
    const saved = storage.getItem(key)
    this.state = { uploading: 0, ...(saved ? JSON.parse(saved) : { draft: emptyDraft(), failures: [] }) }
  }
  read = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private disposed = false
  dispose() { this.disposed = true }
  update(patch: Partial<State>) {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    const { draft, failures } = this.state
    if (patch.draft || patch.failures) this.storage.setItem(this.key, JSON.stringify({ draft, failures }))
    this.listeners.forEach(listener => listener())
  }
  edit(changes: Partial<Draft>) {
    this.update({ draft: { ...this.state.draft, operationId: undefined, ...changes }, error: undefined })
  }
  async submit(message: Submission, send: (message: Submission) => Promise<void>) {
    const sent = { ...this.state.draft, operationId: message.operationId, execution: message.execution }
    const cleared = emptyDraft(message.execution)
    // The session still reports the old provider until the queued turn starts.
    // Keep the selection for follow-ups, never the one-time handoff text.
    if (message.configured && message.mode === 'queue') cleared.configured = true
    this.update({ draft: cleared, error: undefined })
    try {
      await send(message)
    } catch (err) {
      const error = String(err)
      if (this.state.draft === cleared && !this.state.uploading) this.update({ draft: sent, error })
      else this.update({ failures: [...this.state.failures, { draft: sent, error, mode: message.mode, command: message.command }] })
    }
  }
  restore(index: number) {
    const { draft, failures } = this.state
    const old = failures[index].draft
    this.update({
      draft: !hasContent(draft) ? old : {
        ...draft, prompt: [draft.prompt, old.prompt].filter(Boolean).join('\n'),
        references: Array.from(new Set([...draft.references, ...old.references])),
        attachments: [...draft.attachments, ...old.attachments],
      },
      failures: failures.filter((_, i) => i !== index), error: undefined,
    })
  }
  private tail = Promise.resolve()
  removeFailed(index: number) {
    this.update({ failedUploads: this.state.failedUploads?.filter((_,i) => i !== index) })
  }
  async attach(file: File, upload: (file: File) => Promise<Attachment>) {
    this.update({ uploading: this.state.uploading + 1, error: undefined })
    try {
      // Preserve insertion order even when a smaller second file finishes first.
      const job = this.tail.then(() => upload(file))
      this.tail = job.then(() => {}, () => {})
      const attachment = await job
      this.edit({ attachments: [...this.state.draft.attachments, attachment] })
    } catch (err) {
      this.update({ failedUploads: [...this.state.failedUploads ?? [], file], error: String(err) })
    } finally {
      this.update({ uploading: this.state.uploading - 1 })
    }
  }
}

const sessions = new Map<string, DraftSession>()
export function forgetDraft(id:string) {
  sessions.get(id)?.dispose()
  sessions.delete(id)
  localStorage.removeItem('desktop-ui.draft.'+id)
}
export function draftFor(sessionId: string) {
  let session = sessions.get(sessionId)
  if (!session) {
    session = new DraftSession('desktop-ui.draft.' + sessionId, localStorage)
    sessions.set(sessionId, session)
  }
  return session
}
