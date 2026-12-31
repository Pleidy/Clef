import { photoSource, type InlinePhoto } from '@clef/provider-admin'
import { clip } from '../../projections/operation.ts'
import { resolve } from 'node:path'
import { blockKey, checkout } from '@clef/orchestrator'
import { mobileActions } from './actions.ts'
import { continuation, nativeParents, parentOf } from '../../delete.ts'
import { sessionRows, queuedMessages } from '../../commands/queries.ts'
import { temporary } from '../../projects/index.ts'
import { displayedChecks } from '../../session-features/checks.ts'
import { turnVerification, type TurnData, type SessionData } from '../../session-features/state.ts'
import { preferences } from '../../preferences.ts'
import { followBranch, repositoryLookup } from './repository.ts'
import { externalReader } from './external.ts'
import type { ListPatch } from '@clef/contracts'
import { randomUUID } from 'node:crypto'
import { buildNumber, productVersion, checkFailure, normalizeAgyExecution } from '@clef/product'
import { nativeDriver, owner, route, settings } from '../../provider-env/settings.ts'
import { Decision, WireFrame, type Cursor, type MessageBlock } from '@clef/contracts'
import { encodeFrame, localHost, readLabel, versions, type Json, type WireSession } from '@clef/wire'
import { PHONE_SERVICES_VERSION, PHONE_DELIVERY_VERSION, PHONE_HOST_VERSION, PHONE_EXTERNAL_SYNC_VERSION, PHONE_QUOTA_VERSION, PHONE_BRANCH_VERSION, PHONE_CHECKLIST_VERSION, PHONE_MIN_VERSION, PhoneFrame, type LocalCatalog, type PairedDevice, type PhoneCredential, type PhoneRoute, type PhoneSummary } from '@clef/contracts'
import type { openLedger } from '../../ledger.ts'
import { actor, decisionItem, isPending } from '../../decisions/wire.ts'
import { relaySaved } from './relay-client/index.ts'
import { steers } from './steers.ts'
import { activity } from './activity.ts'
import { uploads } from './uploads.ts'
import { boundModels, phoneServices, type ServiceSync } from './models.ts'
import { launcher, task } from './tasks.ts'

type Ledger = Awaited<ReturnType<typeof openLedger>>
type Detail = { process?: boolean, queue?: string, inputs?: Set<string>, reading?: { ref: string, text: string, next: number }, attach?: () => void, activity?: ReturnType<typeof activity>, scanned: Set<string>, pending: Promise<void>, leave: () => void, sessionId: string, requestId: string, cursor: Cursor, turnId?: string, more?: boolean, questions: Map<string, string>, stop?: () => void }

const windowBytes = 64 * 1024
const compress = (value: Json) => Buffer.byteLength(JSON.stringify(value)) >= 4096

// Wire wraps a length-prefixed payload and a 16-byte tag in base64. Reserve
// the widest sequence number and include relay envelopes for either route.
function deliveredBytes(value: Json) {
  const bytes = encodeFrame(['data', value], undefined, compress(value)).length + 16
  const sealed = encodeFrame(['sealed', '18446744073709551615', '']).length + 4 * Math.ceil(bytes / 3)
  const chunks = Math.ceil(sealed / 1028)
  const envelope = JSON.stringify({ type: 'frame', lane: 'control', sessionId: '0'.repeat(36), ciphertext: '' }).length
  return Math.ceil(sealed * 4 / 3) + chunks * (envelope + 1)
}

export function mobilePeer(directory: string, ledger: Ledger, link: WireSession, device: PairedDevice,
  credential: () => PhoneCredential, revoke: () => void, catalog: LocalCatalog = { projects: [], profiles: [] }, paired?: (deviceName?: string) => void,
  publishProfiles?: (routeId:string,profiles:LocalCatalog['profiles'],previous?:string)=>void,
  remote?: () => Extract<import('@clef/contracts').PhoneFrame, {type:'phone.remote'}>, services?:ServiceSync) {
  function updateRemote() { if (version && remote) send(remote()) }
  const photos = uploads(directory, device)
  let writing = Promise.resolve()
  const by = actor('mobile', device.deviceId)
  const lookup = async (id: string) => await ledger.lookup(id, by) ?? ledger.lookup(id, launcher(device.deviceId))
  let announceTimer: ReturnType<typeof setTimeout> | undefined
  // A burst of providers completing should not send the entire catalog per provider.
  function modelsChanged() {
    announceTimer ??= setTimeout(()=>{
      announceTimer=undefined
      if (!closed) { announce(); update() }
    },65)
  }
  const fetching = new Map<PhoneRoute, Promise<void>>()
  let config = settings(directory)
  function describe(execution: PhoneSummary['sessions'][number]['execution']) {
    if (!execution) return execution
    const provider = route(config, execution.routeId)
    const profile = provider?.profiles.find(p => p.id === execution.profile || p.alias === execution.profile)
    const runner = owner(config, execution.routeId)
    const binding = runner?.bindings?.find(b => b.routeId === execution.routeId)
    const routeId = runner?.id ?? execution.routeId
    const info = catalog.routes?.find(r => r.id === routeId)
    return normalizeAgyExecution({ ...execution, routeId, ...(binding && { serviceId: binding.serviceId }), profile: profile?.alias || execution.profile,
      model: execution.model || profile?.model || info?.defaultModel })
  }
  let version = 0, closed = false
  let detail: Detail | undefined
  let previous = ''
  const sessions = new Map<string, PhoneSummary['sessions'][number]>()
  function send(value: WireFrame | PhoneFrame) {
    if (version === 21 && value.type === 'phone.external' && value.driver === 'gemini') {
      value = { type: 'phone.external', request: value.request, session: value.session, state: 'readonly', messages: [], next: null }
    }
    if (!closed && device.status === 'active') link.send(value, value.type !== 'phone.chunk' && compress(value))
  }
  const prefs = preferences(ledger, directory)
  const announceList = (value: ListPatch) => send({ type: 'phone.preferences', value })
  const external = new Map<string, string>()
  let stopFeed:(()=>void)|undefined
  const discovered=new Set<string>()
  const accessible=(id:string)=>!discovered.has(id) || ledger.admin.feed.isDiscovered(id)
  const media = activity(directory,'preview',send,false,true,28)
  const roots = new Map<string,{cwd:string,driver:string,storage?:string,paths:Map<string,string>,images:Map<string,InlinePhoto|undefined>}>()
  const checklists = () => version >= PHONE_CHECKLIST_VERSION
  const deliveries = () => version >= PHONE_DELIVERY_VERSION
  const actions = mobileActions(ledger, device, () => !closed, sessions, () => catalog, send, directory, publishProfiles,
    {media, root:id=>{
      const root=external.has(id) && accessible(id) ? roots.get(id) : undefined
      return root && discovered.has(id) ? {...root,cwd:'unresolved'} : root
    }},()=>version>=30,checklists,deliveries,services,(session,branch)=>{
      if (detail?.sessionId===session) send({type:'phone.branch',subscriptionId:detail.requestId,branch})
      else if (external.has(session)) send({type:'phone.branch',subscriptionId:session,branch})
    })
  const history = externalReader(ledger, id => accessible(id) ? external.get(id) : undefined,
    () => !closed && device.status === 'active' && device.access === 'control', send, ()=>version>=28, (session,cwd,images,driver,storage,paths)=>{
      const previous = roots.get(session)
      const root=previous?.cwd===cwd && previous.storage===storage ? previous :
        {cwd,driver,storage,images:new Map<string,InlinePhoto|undefined>(),paths:new Map<string,string>()}
      for(const image of images) root.images.set(image.file,photoSource.get(image))
      paths?.forEach((target,path)=>root.paths.set(path,target))
      roots.set(session,root)
    },()=>version>=30,checklists,()=>version>=PHONE_BRANCH_VERSION,id=>!discovered.has(id),deliveries)
  let scheduled:NodeJS.Timeout|undefined
  const repository = repositoryLookup(() => {
    if (scheduled || closed) return
    scheduled=setTimeout(() => { scheduled = undefined; if (!closed) update() }, 75)
  })
  const closedPeer=link.closed.then(async () => {
    stopFeed?.()
    clearTimeout(announceTimer)
    clearTimeout(scheduled)
    prefs.listeners.delete(announceList)
    closed = true
    ledger.listeners.delete(update)
    detail?.stop?.()
    detail?.leave()
    // A submitted photo can still be awaiting the ledger commit.
    await ledger.serial(async()=>{})
    await writing
    await photos.close(device.status === 'active' && device.access === 'control').catch(() => {})
  })

  function phoneDecision(decision: Decision) {
    if (version < 31) delete decision.stepId
    return decision
  }

  async function overview() {
    if (detail && !ledger.desktopState().sessions[detail.sessionId]) {
      detail.stop?.()
      detail.leave()
      detail = undefined
    }
    const decisions: PhoneSummary['decisions'] = []
    const state = ledger.desktopState()
    for (const entry of Object.values(state.decisions)) {
      if (!isPending(state,entry)) continue
      const decision = phoneDecision(decisionItem(entry))
      const turn: TurnData = state.turns[decision.turnId]
      if (turn.hidden) continue
      const changes = decision.prompt.kind === 'worktree'
        ? JSON.parse((await ledger.item('changes/' + decision.turnId))!).changes : undefined
      decisions.push({sessionId:turn.sessionId,decision,changes,checks:displayedChecks(turn)})
    }
    const pages: PhoneSummary[] = []
    sessions.clear()
    const parents = nativeParents(state)
    const totals = ledger.admin.phoneTotals()
    const created = new Map<string, number>()
    const masters = new Map<string, PhoneSummary['sessions'][number]>()
    external.clear()
    {
      const state = ledger.desktopState()
      for (const turn of Object.values(state.turns)) {
        if (turn.startedAt) created.set(turn.sessionId, Math.min(created.get(turn.sessionId) ?? Infinity, turn.startedAt))
      }
      for (const row of Object.values(state.sessions)) {
        if (state.attempts[row.attemptId].archived) continue
        const tags = readLabel(row.name)
        const id = tags.master_session_id
        const borrowed = continuation(state.tasks[state.attempts[row.attemptId].taskId].runId)
        if (borrowed) {
          external.set(ledger.aliases.get(borrowed) ?? borrowed, tags.master_source && tags.master_source !== 'Clef' ? tags.master_source :
            nativeDriver(config, row.execution?.routeId ?? '') === 'gemini' ? 'Gemini CLI' : row.execution?.routeId === 'codex' ? 'Codex' : 'Claude Code')
          continue
        }
        if (id && !external.has(id) && !row.parentSessionId && !state.sessions[id] && !parents.has(id) && tags.master_source !== 'Mobile' && tags.master_source !== 'Clef')
          external.set(ledger.aliases.get(id) ?? id, tags.master_source || 'CLI')
      }
    }
    const all = sessionRows(state)
    const projects = new Map(catalog.projects.map(p=>[p.path,p]))
    for (let offset=0; offset===0 || offset<all.length; offset+=64) {
      const more = offset+64 < all.length
      const rows = all.slice(offset,offset+64).map(row => {
        const task = state.tasks[state.attempts[row.attempt].taskId]
        const source = state.sessions[row.session]
        const tags = readLabel(row.title)
        const master = tags.master_session_id
        const borrowed = continuation(row.run)
        const parent = parentOf(source,row.run,parents,ledger.aliases)
        const projection = ledger.desktop.sessionSummary(row.session)
        const project = task.worktree?.project ?? task.workspaceId
        const published = projects.get(project)
        const turn = state.turns?.[state.attempts[row.attempt].currentTurnId]
        const item: PhoneSummary['sessions'][number] = {
          ...row, provider: owner(config,row.provider)?.id ?? row.provider,
          parentSessionId: parent && parent !== row.session ? parent : undefined,
          closed: source.status !== 'open', temporary: !!project && temporary(directory,project),
          taskId: task.taskId, dependencies: task.dependsOn.filter(dep => !turn?.skippedDependencies?.includes(dep)), currentTurn: turn?.turnId,
          ...(!project || temporary(directory,project) ? { repositoryKnown: true } : repository(project)),
          createdAt: created.get(row.session), updatedAt: projection?.updatedAt ?? turn?.endedAt ?? turn?.startedAt,
          startedAt: turn?.startedAt, endedAt: turn?.endedAt ?? (row.state === 'waiting' ? projection?.updatedAt : undefined),
          tokens: totals.get(row.attempt), continuation: borrowed ? true : undefined,
          ...(version>=28 && projection?.activity && {activity:clip(projection.activity,128)}),
          ...(version>=28 && row.state==='stopped' && projection?.stoppedBy && {canContinue:true}),
          pendingKeys: projection?.pendingKeys,
          checksFailed: projection?.checks === 'failed' || undefined,
          mergeState: projection?.merge === 'ready' || projection?.merge === 'conflict' ? projection.merge : undefined,
          attention: !!projection?.pending ||
            projection?.merge === 'ready' || projection?.merge === 'conflict' || undefined,
          execution: describe(source.execution && { ...source.execution,
            ...(source.access === 'read-only' && { permissionMode: 'read-only' }) }),
          projectId: published?.id,
          title: projection?.title || tags.title || row.provider,
          isolation: task.worktree ? 'worktree' : state.sessions[row.session].shared ? 'shared' : 'project',
        }
        if (parent && (master === parent || master && ledger.aliases.get(master) === parent || borrowed) && !state.sessions[parent] && !masters.has(parent)) {
          const provider = external.get(parent) ?? tags.master_source ?? 'Clef'
          masters.set(parent, { session: parent, attempt: row.attempt, provider, ...(version<30 || !external.has(parent) ? {state:'succeeded'} : {}), run: row.run,
            title: tags.master_title || tags.run_title || provider + ' · ' + parent.slice(0, 8),
            external: external.has(parent) && !(version === 21 && provider === 'Gemini CLI'), closed: true, projectId: item.projectId, isolation: item.isolation,
            repoId: item.repoId, repoName: item.repoName, repositoryKnown: item.repositoryKnown, createdAt: item.createdAt })
        }
        sessions.set(row.session, item)
        return item
      })
      pages.push({ type: 'phone.summary', sessions: rows, more, decisions: more ? [] : decisions })
    }
    const sources=new Map((version>=PHONE_EXTERNAL_SYNC_VERSION ? ledger.admin.feed.snapshot().rows : []).map(row=>[row.session,row]))
    discovered.clear()
    for(const [id,row] of sources) {
      if(!row.title || masters.has(id) || sessions.has(id) || parents.has(id) || ledger.aliases.has(id))continue
      const provider=row.driver==='codex'?'Codex':row.driver==='agy'?'Antigravity':'Claude Code'
      discovered.add(id)
      external.set(id,provider)
      masters.set(id,{session:id,provider,attempt:id,run:id,title:row.title,external:true,discovered:true,closed:true})
    }
    if (masters.size) {
      const last = pages[pages.length - 1]
      last.more = true
      last.decisions = []
      const roots = [...masters.values()]
      if (version>=30) await Promise.all(roots.map(async row=>{
        if (!row.external)return
        const source=sources.get(row.session)
        if(source?.driver==='agy'){
          if(source.title)row.title=source.title
          const model=ledger.admin.feed.model(row.session)
          if(model)row.execution={routeId:'agy',model}
        }
        row.updatedAt=source?.updatedAt
        row.state=source?.running ? 'running' : await ledger.admin.externalState(row.session)
        if(source?.running===false && row.state==='running')row.state=undefined
      }))
      while (roots.length) {
        const rows = roots.splice(0, 64)
        pages.push({ type: 'phone.summary', sessions: rows, more: !!roots.length, decisions: roots.length ? [] : decisions })
      }
    }
    const current = JSON.stringify(pages)
    if (current !== previous) {
      for (const page of pages) send(page)
      previous = current
    }
  }

  function follow(view: Detail, turnId: string, snapshot: MessageBlock[]) {
    let timer: NodeJS.Timeout | undefined
    let blocks: MessageBlock[] = []
    let replaying = true, attached = false, disposed = false
    const lengths = new Map<string,number>()
    const versions = new Map<string, number>()
    const operations = new Map<string, (silent?: boolean) => void>()
    function flush() {
      clearTimeout(timer)
      timer = undefined
      if (!blocks.length || disposed || !attached) return
      send({ type: 'phone.blocks', subscriptionId: view.requestId, blocks })
      blocks = []
    }
    const stop = ledger.desktop.output.follow(view.sessionId, turnId, block => {
      if (disposed) return
      if (replaying && block.mode !== 'delta') {
        if (block.kind === 'text') lengths.set(block.messageId,(lengths.get(block.messageId) ?? 0) + block.text.length)
        snapshot.push({ ...block, text: block.text.slice(-windowBytes) })
        versions.set(blockKey(block), block.version)
        return
      }
      blocks.push(block)
      if (!attached) return
      if (block.mode === 'final') flush()
      else timer ??= setTimeout(flush, 50)
    }, (item, done) => {
      const show = (silent = false) => {
        const turn = ledger.desktopState().turns[turnId]
        if (turn && detail === view) view.activity?.live(turn, item, done, silent)
      }
      if (attached) show()
      else operations.set(item.id, show)
    }, recorder => view.activity?.process.update(turnId, recorder))
    replaying = false
    let stopChildren: (() => void) | undefined
    view.attach = () => {
      if (disposed) return
      for (const b of snapshot) if (b.kind === 'text') lengths.set(b.messageId,lengths.get(b.messageId)! - b.text.length)
      for (const [id,cut] of lengths) if (cut) view.activity?.process.trimmed.set(id,cut)
      attached = true
      blocks = blocks.filter(block => {
        const prev = versions.get(blockKey(block))
        return prev === undefined || block.version > prev || (block.version === prev && block.mode === 'final')
      })
      versions.clear()
      flush()
      for (const show of operations.values()) show(true)
      if (operations.size) view.activity?.start(ledger.desktopState().turns[turnId])
      operations.clear()
      if (view.activity) stopChildren = ledger.desktop.output.children(turnId).follow(view.activity.child(turnId))
    }
    const activity = view.activity
    view.stop = () => { activity?.stop(); activity?.process.trimmed.clear(); disposed = true; stopChildren?.(); clearTimeout(timer); stop() }
  }

  async function publish(view: Detail, request?: Json) {
    const { sessionId, requestId } = view
    const state = ledger.desktopState()
    if (!state.sessions[sessionId]) return overview()
    const session = sessions.get(sessionId)
    const turnId = session?.state && ['starting', 'running', 'waiting', 'responding'].includes(session.state)
      ? state.attempts[session.attempt].currentTurnId : undefined
    const snapshot: MessageBlock[] = []
    if (view.more && !request && turnId === view.turnId) return
    const page = await ledger.query({ type: 'agent.query', requestId, query: {
      kind: 'view', sessionId, cursor: { ...view.cursor, host: localHost },
    } })
    if (closed || detail !== view) return
    // Keep the ledger index immutable. Read full results only when requested.
    page.events = page.events!.map(event => ({ ...event, cursor: { ...event.cursor, host: device.host } }))
    page.cursor = { ...page.cursor!, host: device.host }
    if (page.snapshot) {
      view.questions.clear()
      view.scanned.clear()
      view.inputs = undefined
      view.queue = undefined
      view.activity?.stop()
      view.activity = activity(directory,requestId,value=>{ if(detail===view) send(value) },true,true,version)
      if (view.process) view.activity.process.declare()
    }
    if (version >= 28) {
      const turn = session && state.turns[state.attempts[session.attempt].currentTurnId]
      const steer = !!turn && turn.status === 'running' && ledger.canSteer(turn.turnId)
      const source = [...queuedMessages(state, state.sessions[sessionId] as SessionData)]
      if (turn?.status === 'queued') source.unshift({messageId:turn.turnId, prompt:turn.input ?? ''})
      const messages = source.map(({ messageId, prompt, execution }) => ({
        messageId, steer: steer && !execution,
        prompt: Buffer.from(prompt.slice(0, 8192)).subarray(0, 8192).toString().replace(/^(?:照片附件|附件) · .*$/gm, '').trim(),
      }))
      const key = JSON.stringify([steer, messages])
      if (key !== view.queue) {
        view.queue = key
        for (let i = 0; i === 0 || i < messages.length; i += 1) {
          send({ type: 'phone.queue', subscriptionId: requestId, steer, more: i + 1 < messages.length, messages: messages.slice(i, i + 1) })
        }
        for (const { messageId } of messages) loadInputs(view, messageId)
      }
    }
    if (page.snapshot || turnId !== view.turnId) {
      view.stop?.()
      view.turnId = turnId
      if (turnId) follow(view,turnId,snapshot)
    }
    const results: Record<string, string> = {}
    const steering = new Set<string>()
    const budget = windowBytes - (request ? deliveredBytes(request) : 0)
    let remaining = budget
    for (const event of page.events) {
      if (event.kind === 'state') {
        const turn: TurnData = state.turns[event.id]
        if (turn?.steers?.length) {
          steering.add(event.id)
          if (version >= 28) for (const m of turn.steers) loadInputs(view, m.messageId)
        }
        const input = turn?.input
        if (input != null && !(event.id in results) && input.length <= remaining) {
          results[event.id] = input
          remaining -= input.length
        }
      }
      if (event.kind === 'check' && event.state === 'failed') {
        const turn = state.turns[event.id.slice(6)]
        if (turn) {
          const text = checkFailure(turnVerification(turn), zh => zh)
          if (text.length <= remaining) {
            results[event.id] = text
            remaining -= text.length
          }
        }
      }
      if (!event.ref) continue
      if (event.state === 'question') {
        view.questions.set(event.ref, '')
      } else {
        const row = state.deliveries.find(d => d.deliveryId === event.ref)
        const text = event.ref.startsWith('outcome/') ? state.turns[event.ref.slice(8)]?.outcome?.summary
          : row?.kind === 'completion' ? row.outcome.summary : row?.kind === 'escalation' ? row.message : undefined
        if (text != null && text.length <= remaining) {
          results[event.ref] = text
          remaining -= text.length
        }
      }
    }
    // A decision can change without adding a new delivery to the timeline.
    const changedQuestions: string[] = []
    for (const [ref, previous] of view.questions) {
      const text = (await ledger.item(ref))!
      if (previous === text) continue
      changedQuestions.push(ref)
      const question = phoneDecision(Decision.parse(JSON.parse(text)))
      results[ref] = JSON.stringify(question)
      if (question.state.status === 'pending' || question.state.status === 'decided') view.questions.set(ref, text)
      else view.questions.delete(ref)
      if (question.prompt.kind === 'worktree') {
        results['changes/' + question.turnId] = JSON.stringify({ merge: state.turns[question.turnId].merge })
      }
    }
    if (!request && !view.attach && !snapshot.length && !page.events.length && !page.snapshot && !Object.keys(results).length) return
    const deferred: string[] = []
    for (const id of steering) {
      // v29 positions require archive I/O. Resolve them outside the ledger writer.
      if (version >= 29) { deferred.push('steers/' + id); continue }
      const text = await steers(directory, state.turns[id], version)
      if (text.length <= remaining) {
        results['steers/' + id] = text
        remaining -= text.length
      } else deferred.push('steers/' + id)
    }
    const frame: PhoneFrame = { type: 'phone.view', page, results, blocks: snapshot.length ? snapshot : undefined }
    if (deferred.length) frame.deferred = deferred
    if (deliveredBytes(frame) > budget) {
      // Keep merge state and invalidate stale question bodies even on updates without events.
      frame.results = Object.fromEntries(Object.entries(results).filter(([key]) => key.startsWith('changes/')))
      frame.deferred = [...changedQuestions, ...Array.from(steering, id => 'steers/' + id)]
      while (snapshot.some(block => block.text) && deliveredBytes(frame) > budget) {
        for (const block of snapshot) block.text = block.text.slice(Math.ceil(block.text.length / 2))
      }
      while (page.events.length > 1 && deliveredBytes(frame) > budget) {
        page.events.length = Math.ceil(page.events.length / 2)
        page.cursor = page.events.at(-1)!.cursor
        page.more = true
      }
    }
    if (frame.results !== results) {
      // Prefer recent messages. The peer fetches remaining bodies one bounded chunk at a time.
      for (const event of [...page.events].reverse()) {
        const key = event.ref ?? event.id
        if (results[key] === undefined || key in frame.results || changedQuestions.includes(key)) continue
        frame.results[key] = results[key]
        if (deliveredBytes(frame) > budget) { delete frame.results[key]; break }
      }
    }
    if (detail !== view) return
    view.more = page.more
    view.cursor = page.cursor
    send(frame)
    view.attach?.()
    view.attach = undefined
    for (const event of page.events) if (event.kind === 'state') scan(view,event.id)
  }

  // Reissue handles on the current subscription only. Never accept file paths from a peer.
  function loadInputs(view: Detail, id: string) {
    const seen = view.inputs ??= new Set()
    if (seen.has(id)) return
    seen.add(id)
    const activity = view.activity
    const alive = () => !closed && detail === view && view.activity === activity && !(ledger.desktopState().turns[id] as TurnData)?.hidden
    void ledger.attachmentRefs(id).then(refs => {
      if (refs.length && alive()) return activity?.inputs(id, refs, alive)
    }).catch(() => seen.delete(id))
  }
  function scan(view: Detail, id: string, completedOnly = false) {
    const state = ledger.desktopState()
    const turn: TurnData = state.turns[id]
    if (!turn || turn.hidden || turn.sessionId !== view.sessionId || view.scanned.has(id)) return
    if (turn.endedAt === undefined || turn.checkpoint === 'pending') {
      if (!completedOnly) {
        view.activity?.start(turn)
        loadInputs(view, id)
      }
      return
    }
    view.scanned.add(id)
    const attempt = state.attempts[turn.attemptId]
    const files = attempt.artifacts.filter(a => a.turnId === id && a.kind === 'file').map(a => a.ref)
    if (turn.changes) {
      const root = checkout(state.tasks[attempt.taskId])
      for (const file of turn.changes.files) files.push(resolve(root, file.path))
    }
    const activity = view.activity
    const alive = () => !closed && detail === view && activity === view.activity && !(ledger.desktopState().turns[id] as TurnData)?.hidden
    view.pending = view.pending.then(async () => {
      if (alive()) await activity?.history(turn, files, alive, await ledger.attachmentRefs(id))
    }).catch(() => { view.scanned.delete(id) })
  }

  let refreshQueued = false
  function update() {
    if (refreshQueued) return
    refreshQueued = true
    void ledger.serial(async () => {
      refreshQueued = false
      if (closed) return
      await overview()
      if (detail) await publish(detail)
    }).catch(() => link.close())
  }

  function updateCatalog(value: LocalCatalog) {
    {
      config = settings(directory)
      const profiles: LocalCatalog['profiles'] = []
      const routes = [...new Set(value.profiles.map(p => p.routeId))].map(id => {
        const provider = route(config, id)
        const runner = owner(config, id)
        const published = value.profiles.filter(p => p.routeId === id)
        {
          const fallback = provider?.profiles.find(p => p.id === 'default')
          const plain = published.find(p => !p.profile)
          const model = plain?.model ?? fallback?.model ?? provider?.endpoint?.defaultModel
          const serviceId = plain?.serviceId ?? (fallback?.model === model ? fallback?.serviceId : undefined)
            ?? runner?.bindings?.find(b => model && b.models.includes(model))?.serviceId ?? runner?.bindings?.[0]?.serviceId
          const same = fallback?.model === model && (!fallback?.serviceId || fallback.serviceId === serviceId)
          profiles.push({ routeId: id, model, ...(serviceId && { serviceId }),
            effort: plain?.effort ?? (same ? fallback?.effort : undefined),
            fast: plain?.fast ?? (same ? fallback?.fast : undefined),
            ...((fallback?.permissionMode === 'plan' || fallback?.permissionMode === 'read-only') &&
              { permissionMode: fallback.permissionMode }) })
          for (const p of published) {
            if (!p.profile) continue
            const preset = provider?.profiles.find(item => item.alias === p.profile || item.id === p.profile)
            const serviceId = preset?.serviceId ?? runner?.bindings?.find(b => p.model && b.models.includes(p.model))?.serviceId
            profiles.push({ ...p, ...(serviceId && { serviceId }) })
          }
        }
        if (runner?.bindings) {
          const models = runner.bindings.flatMap(binding =>
            boundModels(config, runner, binding, ledger.admin.cachedCatalog(binding.routeId)?.models))
          return { id, name: runner.name || id, driver: provider?.driver, models, defaultModel: runner.defaultModel }
        }
        const configured = provider?.endpoint?.models?.map(m => typeof m === 'string'
          ? { id: m, label: m, efforts: [] } : { id: m.id, label: m.label || m.id, efforts: m.efforts ?? [], fast: m.fast })
        const cached = ledger.admin.cachedCatalog(id)
        return { id, name: provider?.endpoint?.name || id, driver: provider?.driver,
          models: cached?.models ?? (configured?.length ? configured : undefined),
          defaultModel: provider?.endpoint?.defaultModel ?? cached?.defaultModel }
      })
      catalog = { ...value, routes, profiles: profiles.map(normalizeAgyExecution) }
    }
    announce()
    if (version) update()
  }
  function loadModels(routeId: string) {
    const info = catalog.routes?.find(r => r.id === routeId)
    if (!info) return Promise.resolve()
    const active = fetching.get(info)
    if (active) return active
    const pending = readModels(routeId, info).finally(() => fetching.delete(info))
    fetching.set(info, pending)
    return pending
  }
  async function readModels(routeId: string, info: PhoneRoute) {
    const snapshot = config
    const runner = owner(snapshot, routeId)
    const fetchModels = async (id: string) => {
      const { result } = await ledger.admin.request({ type: 'provider.admin', requestId: randomUUID(), command: { kind: 'catalog', routeId: id } })
      return result
    }
    try {
      if (runner?.bindings) {
        // A catalog may advertise more models than were published to this phone.
        // Refresh capabilities independently and retain each failed service's last known values.
        let failed = false
        const groups = await Promise.all(runner.bindings.map(async binding => {
          const previous = info.models?.filter(m => m.serviceId === binding.serviceId) ?? []
          if (!previous.length) return previous
          const result = await fetchModels(binding.routeId).catch(() => undefined)
          if (result?.kind === 'catalog' && result.models.length && (result.httpStatus ?? 200) < 300)
            return boundModels(snapshot, runner, binding, result.models)
          failed = true
          return previous
        }))
        info.models = groups.flat()
        info.failed = failed || !info.models.length
      } else {
        const result = await fetchModels(routeId)
        if (result.kind === 'catalog' && result.models.length && (result.httpStatus ?? 200) < 300) {
          info.models = result.models
          info.defaultModel ??= result.defaultModel
          info.failed = false
        } else info.failed = true
      }
    } catch { info.failed = true }
    if (!closed && catalog.routes?.includes(info)) modelsChanged()
  }
  function announce() {
    clearTimeout(announceTimer)
    announceTimer=undefined
    if (version) send({ type: 'phone.catalog',
      ...(version>=PHONE_SERVICES_VERSION && {modelServices:phoneServices(config)}),
      routes: catalog.routes?.map(route => ({ ...route,
        driver: version === 21 && route.driver === 'gemini' ? undefined : route.driver,
        models: route.models?.map(m => ({ ...m, serviceName: config.modelServices?.find(s => s.id === m.serviceId)?.name })) })), profiles: catalog.profiles,
      // v21/22 reject the entire catalog for an unknown policy. Only the
      // projection changes: task dispatch still uses the Mac's original policy.
      projects: catalog.projects.map(({ id, name, isolation, conflictPolicy }) => ({
        id, name, isolation, ...(version < 23 && conflictPolicy === 'parallel' ? {} : { conflictPolicy }),
      })) })
  }

  async function receive(raw: Json, refreshed = false) {
    if (closed || device.status !== 'active') return
    if (version && typeof raw === 'object' && raw && 'type' in raw && String(raw.type).startsWith('phone.')) {
      const message = PhoneFrame.parse(raw)
      if (message.type === 'phone.action') {
        if (version<PHONE_SERVICES_VERSION && ['saveService','deleteService','pullServiceKey','pushServiceKey'].includes(message.action.kind))return
        if (message.action.kind === 'quota' && version < PHONE_QUOTA_VERSION) return
        if (version < 28 && (['queueDraft','preview','paths','subagents'].includes(message.action.kind) || message.action.kind==='diff' && message.action.path)) return
        void actions(message,version).catch(() => link.close())
        return
      }
      if (message.type === 'phone.organize') {
        if(version>=28 && message.refresh){previous='';await overview()}
        const value = device.access === 'control' ? prefs.apply(message.patch, message.seed) : prefs.read()
        return send({ type: 'phone.preferences', value, ack: message.request })
      }
      if (message.type === 'phone.history') {
        // Takeover re-enters the serialized ledger. Do not wait inside this writer.
        if(message.fullTurn!=null && version<PHONE_EXTERNAL_SYNC_VERSION)return
        void history(message).catch(() => link.close())
        return
      }
      if (message.type === 'phone.models') {
        void loadModels(message.routeId).catch(() => link.close())
        return
      }
      if (message.type === 'phone.refreshAssets') {
        if (detail?.requestId === message.subscriptionId) for (const id of message.turnIds) scan(detail,id,true)
        return
      }
      if (message.type === 'phone.childAssets') {
        const view = detail
        if (!view || view.requestId !== message.subscriptionId || !view.activity) return
        const turn = ledger.desktopState().turns[message.turnId]
        if (!turn || (turn as TurnData).hidden || turn.sessionId !== view.sessionId) return
        void view.activity.childAssets(turn, message.childId, () => !closed && detail === view).catch(() => {})
        return
      }
      if (message.type === 'phone.download') {
        if (version>=28 && message.subscriptionId==='preview') void media.download(message.id,message.offset).catch(()=>link.close())
        else if (detail?.requestId === message.subscriptionId) void detail.activity?.download(message.id, message.offset).catch(() => link.close())
        return
      }
      if (message.type === 'phone.probe') return send(message)
      if (message.type === 'phone.relaySaved') return relaySaved.get(link)?.(message.ticket)
      if (message.type === 'phone.more' && detail?.requestId === message.subscriptionId) return publish(detail, message)
      if (message.type === 'phone.read' && detail?.requestId === message.subscriptionId) {
        const view = detail
        const { ref, subscriptionId, offset = 0 } = message
        const state = ledger.desktopState()
        const source = state.deliveries.find(d => d.sessionId === view.sessionId && d.deliveryId === ref)
        const part = view.process && /^(segment|body|picture|original)\/(\d+)\/(.+)$/.exec(ref)
        const turn = state.turns[source?.turnId ?? (part ? part[3] : ref.replace(/^(outcome|steers|steps)\//, ''))] as TurnData | undefined
        function deliver(text?: string) {
          if (detail !== view) return
          if (text == null) return send({ type: 'phone.item', subscriptionId, ref, text: '', failed: true })
          const chunk = text.slice(offset, offset + 6000)
          const next = offset + chunk.length
          const more = next < text.length
          view.reading = more ? { ref, text, next } : undefined
          return send({ type: 'phone.item', subscriptionId, ref, text: chunk, offset, more })
        }
        if (version >= 31 && ref === 'process/') {
          view.process = true
          send({type:'phone.item', subscriptionId, ref, text:''})
          view.activity?.process.declare()
          return
        }
        if (!turn || turn.sessionId !== view.sessionId || turn.hidden) return deliver()
        if (offset) return deliver(view.reading?.ref === ref && view.reading.next === offset ? view.reading.text : undefined)
        if (part) {
          const kind = part[1], index = Number(part[2])
          const activity = view.activity!
          const readPart = async () => {
            if (!activity.process.get(turn.turnId)) {
              scan(view,turn.turnId,true)
              await view.pending
            }
            if (activity !== view.activity || view !== detail) return
            const log = activity.process.get(turn.turnId)?.log
            if (kind === 'segment') return JSON.stringify(log?.details(index))
            if (kind === 'body') return log?.snapshot(false).segments[index]?.text
            return JSON.stringify(await activity.picture(turn,index,kind === 'original'))
          }
          void readPart().then(deliver, () => deliver())
          return
        }
        if (version>=30 && ref.startsWith('steps/')) return deliver(view.activity?.earlier(turn.turnId))
        if (ref.startsWith('steers/')) {
          void steers(directory, turn, version).then(deliver, () => deliver())
          return
        }
        if (source?.kind === 'question') {
          const text = await ledger.item(ref)
          return deliver(text && JSON.stringify(phoneDecision(JSON.parse(text))))
        }
        return deliver(source ? await ledger.item(ref) : ref.startsWith('outcome/') ? turn.outcome?.summary : turn.input)
      }
      if (message.type === 'phone.revoke') return revoke()
      if (message.type === 'phone.upload') {
        // Keep disk I/O ordered per connection, outside the ledger writer.
        writing = writing.then(async () => {
          const progress = device.access === 'readOnly'
            ? { type: 'phone.progress' as const, id: message.id, received: 0, status: 'failed' as const, reason: '这台手机仅可查看' }
            : await photos.receive(message).catch(() => ({ type: 'phone.progress' as const, id: message.id,
              received: 0, status: 'failed' as const, reason: '电脑无法写入文件' }))
          const { type, id, status, received } = progress
          send(version >= 28 ? progress : { type, id, status, received })
        })
        return
      }
      return link.close()
    }
    const frame = WireFrame.parse(raw)
    if (!version) {
      if (frame.type !== 'hello' || frame.client !== 'mobile') return link.close()
      const supported = { min: PHONE_MIN_VERSION, max: versions.max }
      if (frame.versions.min > supported.max || frame.versions.max < supported.min) {
        send({ type: 'incompatible', versions: supported })
        return link.close()
      }
      prefs.listeners.add(announceList)
      version = Math.min(frame.versions.max, supported.max)
      send({ type: 'welcome', host: device.host, versions: supported, version })
      send({ type: 'phone.access', device: { ...device, name: frame.deviceName ?? device.name }, credential: credential(),
        ...(version>=PHONE_HOST_VERSION && {hostVersion:{version:productVersion,build:buildNumber}}) })
      updateRemote()
      updateCatalog(catalog)
      paired?.(frame.deviceName)
      ledger.listeners.add(update)
      if(version>=PHONE_EXTERNAL_SYNC_VERSION)stopFeed=ledger.admin.feed.subscribe(frame=>{
        for(const session of frame.changed)if(external.has(session) && accessible(session))send({type:'phone.externalChanged',session})
        scheduled??=setTimeout(()=>{scheduled=undefined;if(!closed)update()},500)
      })
      return overview()
    }
    if (frame.type === 'receipt.get') return send(await lookup(frame.operationId)
      ?? { type: 'receipt.error', operationId: frame.operationId, code: 'unknown' })
    if (frame.type !== 'command') return link.close()
    const { body, operationId } = frame
    if (body.kind === 'subscribe') {
      const { subscriptionId: requestId, cursor } = body
      if (cursor.host !== device.host || !cursor.stream.startsWith('session/')) return link.close()
      detail?.stop?.()
      detail?.leave()
      detail = undefined
      const sessionId = cursor.stream.slice(8)
      if (!ledger.desktopState().sessions[sessionId]) { previous = ''; return overview() }
      const leave = ledger.watchSession(sessionId)
      const stopBranch = version >= PHONE_BRANCH_VERSION && followBranch(() => {
        const state = ledger.desktopState()
        const session = state.sessions[sessionId]
        const attempt = session && state.attempts[session.attemptId]
        const task = attempt && state.tasks[attempt.taskId]
        return task && checkout(task)
      }, branch => send({ type:'phone.branch', subscriptionId:requestId, branch }))
      detail = { sessionId, scanned: new Set(), pending: Promise.resolve(),
        leave() { if (stopBranch) stopBranch(); leave() },
        activity: activity(directory, requestId, value => { if (detail?.requestId === requestId) send(value) }, true, true, version), requestId, cursor, questions: new Map() }
      return publish(detail, frame)
    }
    if (body.kind === 'unsubscribe') {
      if (detail?.requestId === body.subscriptionId) {
        detail.stop?.()
        detail.leave()
        detail = undefined
      }
      return
    }
    const queueAction = (body.kind === 'queueRemove' || body.kind === 'queueSendNow') && version >= 28 &&
      sessions.has(body.sessionId) && !external.has(body.sessionId) && !sessions.get(body.sessionId)?.continuation
    if (device.access === 'readOnly' || !queueAction && !['answer', 'merge', 'discard', 'stop', 'dispatch', 'resume'].includes(body.kind)) {
      return send({ type: 'receipt', operationId, recordedAt: Date.now(), digest: 'denied',
        result: { status: 'rejected', reason: device.access === 'readOnly' ? 'read-only' : 'phone-operation' } })
    }
    if (body.kind === 'dispatch' || body.kind === 'resume') {
      const prior = await lookup(operationId)
      if (prior?.result.status==='rejected' && prior.result.reason==='session-deleted') return send(prior)
      // Replayed drafts can arrive before the new connection requests its model catalog.
      if (body.kind === 'resume' && (!sessions.has(body.sessionId) || sessions.get(body.sessionId)?.continuation || external.has(body.sessionId)))
        return send({ type: 'receipt', operationId, recordedAt: Date.now(), digest: 'denied',
          result: { status: 'rejected', reason: 'phone-operation' } })
      const execution = body.execution
      if (!refreshed && execution?.model) {
        const route = catalog.routes?.find(r => r.id === execution.routeId)
        const model = route?.models?.find(m => m.id === execution.model && m.serviceId === execution.serviceId)
        if (route && (!route.models || (model && ((execution.effort && !model.efforts.includes(execution.effort)) ||
          (execution.fast && !model.fast))))) {
          // Network reads must not hold the writer. Recheck access and the current
          // allowlist when the result arrives, including revocation during the fetch.
          void loadModels(route.id).then(() => ledger.serial(() => receive(raw, true))).catch(() => link.close())
          return
        }
      }
      const ids = body.attachments ?? []
      const paths = photos.paths(ids)
      const previous = body.kind === 'resume' ? sessions.get(body.sessionId)?.execution : undefined
      const request = paths && (body.kind !== 'resume' || !body.requestedPermission || body.execution) &&
        task(body, paths, catalog, device.deviceId, operationId, previous)
      if (!request) return send({ type: 'receipt', operationId, recordedAt: Date.now(), digest: 'denied',
        result: { status: 'rejected', reason: paths ? 'unknown-project-or-profile' : 'missing-photo' } })
      if (body.kind === 'dispatch' && request.body.kind === 'dispatch') {
        const { permissionMode, effort, fast } = body.execution
        const preset = request.body.execution
        request.body.execution = { ...preset, permissionMode: permissionMode ?? preset.permissionMode,
          effort: effort ?? preset.effort, fast: fast ?? preset.fast }
      }
      // A desktop policy change must not re-execute an operation under another issuer.
      const other = request.by.source === 'phone' ? launcher(device.deviceId) : by
      if (await ledger.lookup(operationId, other)) return send({ type: 'receipt.error', operationId, code: 'conflict' })
      const receipt = await ledger.command({ ...frame, body: request.body }, request.by)
      if (receipt.type === 'receipt' && receipt.result.status === 'accepted') photos.retain(ids)
      return send(receipt)
    }
    if (await ledger.lookup(operationId, launcher(device.deviceId))) {
      return send({ type: 'receipt.error', operationId, code: 'conflict' })
    }
    const receipt = await ledger.command(frame, by)
    send(receipt)
    if ((body.kind === 'merge' || body.kind === 'discard') && receipt.type === 'receipt' && receipt.result.status === 'accepted') {
      // Git completion re-enters the ledger writer. Do not hold it while waiting.
      const { decision } = body
      void ledger.query({ type: 'agent.query', requestId: operationId, query: { kind: 'worktree', decision } })
        .then(page => send({ type: 'phone.review', decision, state: page.state! })).catch(() => link.close())
    }
  }
  return Object.assign(receive, { updateCatalog, updateRemote, closed:closedPeer })
}
