import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { FileAction, type Command, type FilePage, type FileQuery, type Receipt, type ReceiptError, type WireFrame } from '@clef/contracts'
import { digest, type Actor, type State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
import { inspectShadowRepo, isShadowPath, maintainShadowRepo, shadowPaths } from '@clef/workspace'
import { busy } from '../commands/queries.ts'
import { diagnostics } from '../diagnostics/index.ts'
import { searchService } from '../search/index.ts'
import { installedEditors, openEditor, reveal } from './editors.ts'
import { browse, projectPath, workspace } from './project.ts'
import { saveAttachment, transcript } from './session.ts'

export { linkAttachments } from './session.ts'

const actions = new Set<string>(FileAction.options.map(action => action.shape.kind.value))
const isFileAction = (body: Command['body']): body is FileAction => actions.has(body.kind)

function reason(error: unknown) {
  const { message, code } = error as NodeJS.ErrnoException
  if (code === 'ENOENT') return 'not-found'
  if (code === 'EEXIST') return 'already-exists'
  return /^[a-z-]+$/.test(message) ? message : 'file-operation-failed'
}

export function fileService(directory: string, store: Store, read: () => State,
  scoped: (id: string, actor: Actor) => string, now: () => number,
  deleting: Set<string>, track: (job: Promise<unknown>, sessionId?: string) => void,
  evict: (shadow: string, ids: string[]) => Promise<void>) {
  const search = searchService(store)
  let paused = 0
  const pending = new Map<string, Promise<Receipt | ReceiptError>>()

  function readLiveTurns() {
    const state = read()
    const pending = new Set(Object.values(state.decisions).filter(d => d.status === 'pending').map(d => d.turnId))
    return new Map(Object.values(state.turns).map(t =>
      [t.turnId, busy(t) || pending.has(t.turnId) ? undefined : t.endedAt]))
  }

  type Measurement = ReturnType<typeof inspectShadowRepo>
  const sizes = new Map<string, { at: number; job: Measurement }>()
  const running = new Map<string, Measurement>()

  function measure(shadow: string, mode: 'inspect' | 'maintain' | 'reclaim') {
    const at = now()
    const cached = sizes.get(shadow)
    if (mode === 'inspect' && cached && at - cached.at < 30000) return cached.job
    const active = running.get(shadow)
    if (active && mode !== 'reclaim') return active
    const job: Measurement = mode === 'inspect' ? inspectShadowRepo(shadow, readLiveTurns, at) :
      maintainShadowRepo(shadow, readLiveTurns, at, mode === 'reclaim').finally(() => {
        if (running.get(shadow) === job) running.delete(shadow)
      }).then(async result => {
        if (result.evictedTurnIds.length) await evict(shadow, result.evictedTurnIds)
        return { bytes: result.bytes, reclaimable: result.reclaimable }
      })
    if (mode !== 'inspect') running.set(shadow, job)
    sizes.set(shadow, { at, job })
    return job
  }

  async function checkpoints(mode: 'inspect' | 'maintain' | 'reclaim') {
    let bytes = 0, reclaimable = 0
    for (const shadow of await shadowPaths(directory)) {
      const result = await measure(shadow, mode)
      bytes += result.bytes
      reclaimable += result.reclaimable
    }
    return { bytes, reclaimable }
  }

  async function query(request: FileQuery['query']): Promise<FilePage['result']> {
    if (paused) throw Error('search-busy')
    const { kind } = request
    switch (kind) {
      case 'editors.list': return { kind, editors: await installedEditors() }
      case 'search': return search.request({ query: request })
      case 'files.search': return search.request({ query: request, project: workspace(read(), request) })
      case 'files.read':
      case 'files.list': return browse(workspace(read(), request).root, request)
    }
  }

  async function execute(action: FileAction) {
    switch (action.kind) {
      case 'attachment.save': return saveAttachment(directory, action.name, action.data)
      case 'session.export': return transcript(directory, read(), store, action)
      case 'diagnostics.export':
        return diagnostics(action.destination ?? join(directory, 'diagnostics', randomUUID() + '.zip'), directory, read(), store)
      case 'export.reveal':
        if (!await store.projection('export/' + action.ref)) throw new Error('unknown-export')
        await reveal(action.ref)
        return
      case 'file.reveal':
      case 'editor.open': {
        const state = read()
        const location = workspace(state, action)
        const turn = state.turns[location.turnId]
        // An explicit turn opens its isolated checkout. The merge itself is in the project.
        const root = action.kind === 'editor.open' && !action.turnId && turn.merge === 'conflict'
          ? state.tasks[state.attempts[turn.attemptId].taskId].worktree!.project : location.root
        const target = await projectPath(root, action.path)
        if (action.kind === 'file.reveal') await reveal(target)
        else await openEditor(root, target, action)
        return
      }
    }
  }

  // Keep filesystem and application launches off the ledger's serial queue.
  // Concurrent retries join the same operation and durable retries read the original receipt.
  async function command(operationId: string, action: FileAction, by: Actor, id: string): Promise<Receipt | ReceiptError> {
    const hash = digest(action)
    const prior = await pending.get(id) ?? (await store.receipt(id))?.wire
    if (prior) {
      if (prior.type === 'receipt' && prior.digest === hash) return prior
      return { type: 'receipt.error', operationId, code: 'conflict' }
    }
    let result: Receipt['result']
    const projections = []
    if ('sessionId' in action && action.sessionId && deleting.has(action.sessionId)) {
      return {type:'receipt',operationId,digest:hash,recordedAt:now(),result:{status:'rejected',reason:'session-deleting'}}
    }
    try {
      if (by.source === 'phone' && action.kind === 'editor.open') throw new Error('phone-editor')
      const ref = await execute(action)
      if (ref && (action.kind === 'session.export' || action.kind === 'diagnostics.export')) {
        projections.push({ key: 'export/' + ref, state: { kind: action.kind } })
      }
      result = { status: 'accepted', ref }
    } catch (error) {
      result = { status: 'rejected', reason: reason(error) }
    }
    const wire: Receipt = { type: 'receipt', operationId, recordedAt: now(), digest: hash, result }
    await store.commit({ operationId: id, target: ('sessionId' in action && action.sessionId) || action.kind, content: action, events: [], projections, wire }, 'control')
    return wire
  }

  return {
    async pause() { paused++; await search.close() },
    resume() { paused-- },
    pending, close: search.close,
    maintain: () => checkpoints('maintain'),
    captured(shadow: string) {
      if (isShadowPath(directory, shadow)) track(measure(shadow, 'maintain'))
    },
    removed(job: Promise<void>, shadow: string) {
      track(job.then(() => { sizes.delete(shadow) }))
    },
    async storage(reclaim: boolean) {
      const stats = await checkpoints(reclaim ? 'reclaim' : 'inspect')
      const options = { includeCheckpoints: false }
      let usage
      if (reclaim) {
        if (paused) throw Error('search-busy')
        paused++
        try {
          await search.close()
          usage = await store.reclaim(options)
        } finally { paused-- }
      } else usage = await store.usage(options)
      return { ...usage, checkpoints: stats.bytes, reclaimable: usage.reclaimable + stats.reclaimable }
    },
    handle(frame: WireFrame, by: Actor) {
      if (frame.type === 'files.query') {
        const { requestId } = frame
        return query(frame.query).then<FilePage, FilePage>(
          result => ({ type: 'files.page', requestId, result }),
          error => ({ type: 'files.page', requestId, result: { kind: 'error', reason: reason(error) } }))
      }
      if (frame.type !== 'command' || !isFileAction(frame.body)) return
      const id = scoped(frame.operationId, by)
      const job = command(frame.operationId, frame.body, by, id)
      if ('sessionId' in frame.body && frame.body.sessionId) track(job,frame.body.sessionId)
      if (!pending.has(id)) {
        pending.set(id, job)
        const clear = () => pending.delete(id)
        void job.then(clear, clear)
      }
      return job
    },
  }
}
