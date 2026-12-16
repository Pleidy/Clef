import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { FileAction, type Command, type FilePage, type FileQuery, type Receipt, type ReceiptError, type WireFrame } from '@clef/contracts'
import { digest, type Actor, type State } from '@clef/orchestrator'
import type { Store } from '@clef/store'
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
  deleting?: Set<string>, track?: (job:Promise<unknown>,sessionId:string)=>void) {
  const search = searchService(store)
  let paused = 0
  const pending = new Map<string, Promise<Receipt | ReceiptError>>()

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
    if ('sessionId' in action && action.sessionId && deleting?.has(action.sessionId)) {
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
    async storage(reclaim: boolean) {
      if (!reclaim) return store.usage()
      if (paused) throw Error('search-busy')
      paused++
      try {
        await search.close()
        return await store.reclaim()
      } finally { paused-- }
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
      if ('sessionId' in frame.body && frame.body.sessionId) track?.(job,frame.body.sessionId)
      if (!pending.has(id)) {
        pending.set(id, job)
        const clear = () => pending.delete(id)
        void job.then(clear, clear)
      }
      return job
    },
  }
}
