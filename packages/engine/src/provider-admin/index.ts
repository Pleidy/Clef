import { recordedTurns } from '@clef/provider-admin/turns'
import { turnReader } from './turn-text.ts'
import { externalFeed } from './external-feed.ts'
import { masterCopies } from './copies.ts'
import { readLabel, taskLabel } from '@clef/wire'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  Driver, ProviderAdminResult, parseDesktopAdminReply, type AdminResult, type Command, type NativeHistorySession,
  type ProviderAdminRequest, type Receipt, type ReceiptError, type SessionOwnership, type SessionSummary,
} from '@clef/contracts'
import { IntegrationError, integrations } from '@clef/integrations'
import { MissingKey, keychainServices } from '@clef/keychain'
import type { State, Transition, Turn } from '@clef/orchestrator'
import {
  AdminError, checkExit, endpointCatalog, codexOwner, externalOwner, installers, installPlan, nativeHistory, desktopContent, photoSource, dialogueCache, subagentHistory, networkEnv, providerNetwork, requiresExit,
} from '@clef/provider-admin'
import type { Command as Launch, ProviderKeys } from '@clef/providers'
import { turnUsage, usageReport, type UsageSample } from '@clef/usage'
import type { SessionData } from '../session-features/state.ts'
import { hasGeminiRoute } from '@clef/product'
import { owner, route } from '../provider-env/settings.ts'
import { providerKeys } from '../lifecycle/keys.ts'
import { shortTempRoot } from '../temp.ts'
import { cliAdmin } from './cli.ts'
import { adminSettings } from './settings.ts'

export type Takeover = NativeHistorySession & { revision?: string; rollout?: string; fork?: boolean }
type Dispatch = (command: Command, target: Takeover) => Promise<Receipt | ReceiptError>
type Serial = <T>(callback: () => Promise<T>) => Promise<T>
type Measured = Turn & { usage?: UsageSample }
declare const __ORCHESTRATION_SKILL__: string

export function sessionTemp(sessionId: string) {
  return join(shortTempRoot(), 'clef-s-' + createHash('sha256').update(sessionId).digest('hex').slice(0, 24))
}

function assets(directory: string, home: string) {
  const local = import.meta.url.endsWith('.ts')
  const file = (source: string, built: string) => fileURLToPath(new URL(local ? source : built, import.meta.url))
  return { home, directory, node: process.execPath, env: process.env,
    mcp: file('../../../mcp/src/main.ts', './mcp.js'), status: file('./status.ts', './status.js'),
    skill: local ? readFileSync(new URL('../../../mcp/SKILL.md', import.meta.url), 'utf8') : __ORCHESTRATION_SKILL__ }
}

export function providerAdmin(directory: string, read: () => State, serial: Serial, dispatch: Dispatch,
  keys: ProviderKeys = providerKeys(directory), now = Date.now, summary?: (id: string) => SessionSummary | undefined,
  agyAgents?: (turnId: string) => { nativeId: string, role: string }[]) {
  const home = process.env.HOME ?? homedir()
  const settings = adminSettings(directory)
  const cli = cliAdmin(directory, home, settings, keys)
  const jobs = installers(cli.inspect, driver => settings.configure(driver, { enabled: true }))
  const managed = new Set<number>()
  const meters = new Map<string, ReturnType<typeof turnUsage>>()
  type Catalog = Extract<AdminResult, { kind: 'catalog' }>
  const catalogs = new Map<string, { scope: string; result?: Catalog; pending?: Promise<AdminResult> }>()
  function catalogEntry(routeId: string) {
    const config = settings.read()
    const runner = owner(config, routeId)
    const binding = runner?.bindings?.find(b => b.routeId === routeId) ?? runner?.bindings?.[0]
    const service = config.modelServices?.find(s => s.id === binding?.serviceId)
    const scope = createHash('sha256').update(JSON.stringify([
      runner ?? config.providers?.[routeId as Driver], service, config.providerKeys?.[binding?.serviceId ?? routeId],
    ])).digest('hex')
    const previous = catalogs.get(routeId)
    if (previous?.scope !== scope) catalogs.set(routeId, { scope })
    return catalogs.get(routeId)!
  }
  // Share a live query between desktop, settings and paired phones. A manual
  // refresh after completion always goes back to the provider.
  function readCatalog(frame: ProviderAdminRequest, routeId: string) {
    const entry = catalogEntry(routeId)
    return entry.pending ??= perform(frame).then(result => {
      if (result.kind === 'catalog' && (result.models.length || routeId === 'gemini' && !result.httpStatus) && (result.httpStatus ?? 200) < 300) {
        const parsed = ProviderAdminResult.parse({ type: 'provider.admin.result', requestId: frame.requestId, result })
        if (parsed.result.kind === 'catalog') entry.result = parsed.result
      }
      return result
    }).finally(() => { entry.pending = undefined })
  }
  async function ownership(driver: Driver, id: string, root: string, exclude?: string, reading=false): Promise<SessionOwnership> {
    const { detectable, evidence, fork } = await cli.ownership(driver)
    const state = read()
    const config = settings.read()
    for (const session of Object.values(state.sessions) as SessionData[]) {
      const { sessionId, attemptId } = session
      if (sessionId === exclude || session.forkAt || session.forkNative) continue
      if (session.providerSessionId !== id) continue
      if (route(config, session.execution!.routeId)?.driver !== driver) continue
      const turn = state.turns[state.attempts[attemptId].currentTurnId]
      if (!['starting', 'running', 'waiting', 'responding'].includes(turn.status)) continue
      const row = summary?.(sessionId)
      return { detectable, fork, holder: { kind: 'clef', sessionId, title: row?.title || readLabel(session.name).title || sessionId,
        stalled: row?.stalled } }
    }
    const roots = new Set([root])
    if (driver === 'codex' || driver === 'claude' && root !== cli.root(driver, 'native_env')) {
      roots.add(cli.root(driver, 'native_env'))
      roots.add(join(directory, 'providers', driver))
    }
    if(driver==='codex'){
      const holder=await codexOwner([...roots],id,managed,reading ? ()=>feed.publish(id) : undefined)
      if(holder==='checking')return {detectable:false,fork}
      return {detectable,fork,holder}
    }
    for (const dir of roots) {
      const holder = await externalOwner(driver, dir, id, managed, evidence)
      if (holder) return { detectable, fork, holder }
    }
    // An explicit CLI argument proves a match. An interactive selection leaves no ID in argv.
    return { detectable: detectable && !Array.isArray(evidence), fork }
  }
  async function sessionOwnership(session: SessionData) {
    if (!session.providerSessionId || session.forkAt || session.forkNative) return
    const routeId = session.execution!.routeId
    const driver = route(settings.read(), routeId)?.driver
    if (!driver) return
    const root = driver === routeId ? cli.root(driver, settings.profile(driver).authMode, !!session.nativeHistory)
      : join(directory, 'providers', routeId)
    return ownership(driver, session.providerSessionId, root, session.sessionId)
  }
  const agyRoots = ['antigravity', 'antigravity-cli'].map(name => join(home, '.gemini', name, 'brain'))
  const copies = masterCopies(directory, read, () => settings.read().masterCopies !== false, history)
  const cached = dialogueCache()
  const agents = subagentHistory(cached)
  const turnText=turnReader(({session,positions},start,end)=>positions
    ? history('codex').detail(session.nativeId,0,1,'turns',undefined,{start:0,end:Infinity},false,false,start)
    : history(session.driver).detail(session.nativeId,0,Infinity,false,undefined,{start,end}))
  function turnHistory(session:Pick<NativeHistorySession,'driver'|'nativeId'>,original=false,offset=0,target?:number){
    return session.driver==='codex'
      ? copies.detail('codex',session.nativeId,offset,target==null ? 10 : 1,'turns',undefined,original,target)
      : copies.detail(session.driver,session.nativeId,0,Infinity,false,undefined,original)
  }
  async function codexChanges(nativeId:string,number:number){
    const page=await turnHistory({driver:'codex',nativeId},false,0,number)
    const turn=recordedTurns(page.messages,undefined,false,'codex',page.session.cwd,0,page.positions).find(t=>t.number===number)
    return {kind:'detail' as const,session:page.session,files:turn?.files,messages:[],next:null}
  }
  const feed=externalFeed(read,history,()=>settings.read().externalDiscovery===true,
    cli.root('codex','native_env'),cli.root('claude','native_env'),agyRoots)
  function history(driver: NativeHistorySession['driver'], exclude?: string) {
    const config = settings.read()
    const roots = driver === 'gemini' ? [config.project, ...Object.values(read().tasks)
      .flatMap(task => [task.workspaceId, task.checkoutRoot, task.worktree?.path])].filter((path): path is string => !!path)
      : driver === 'agy' ? agyRoots.slice(1) : config.codexHistoryRoots
    return nativeHistory(driver === 'agy' ? agyRoots[0] : cli.root(driver, 'native_env'), driver, async (id, root, reading) => {
      const info = await ownership(driver, id, root, exclude,reading)
      if(driver==='codex' && !info.detectable && !info.holder)return {writer:'unknown'}
      const { holder } = info
      return { ownership: info, writer: holder?.kind === 'clef' ? 'headless' : holder ? 'unknown' : null, sessionId: holder?.kind === 'clef' ? holder.sessionId : undefined }
    }, roots, cached, feed.observe)
  }
  // Several visible child rows can request their usage at the same time.
  // Index once per turn table, including historical attempts.
  let indexed: State['turns'] | undefined
  const byAttempt = new Map<string, Turn[]>()
  function attemptTurns(id: string, state: State) {
    if (indexed !== state.turns) {
      indexed = state.turns
      byAttempt.clear()
      for (const turn of Object.values(indexed)) {
        let group = byAttempt.get(turn.attemptId)
        if (!group) byAttempt.set(turn.attemptId, group = [])
        group.push(turn)
      }
    }
    return byAttempt.get(id) ?? []
  }
  function usage(command: Extract<ProviderAdminRequest['command'], { kind: 'usage' }>) {
    const state = read()
    const selected = command.attemptId
      ? attemptTurns(command.attemptId, state)
      : Object.values(state.turns)
    const rows = (selected as Measured[]).flatMap(turn => {
      const { turnId, attemptId, sessionId, startedAt, endedAt } = turn
      const { taskId, archived } = state.attempts[attemptId]
      const { runId } = state.tasks[taskId]
      const { execution, parentSessionId } = state.sessions[sessionId]
      const routeId = execution!.routeId
      if (command.routeId && command.routeId !== routeId || command.runId && command.runId !== runId ||
        command.attemptId && command.attemptId !== attemptId) return []
      return [{ turnId, attemptId, taskId, archived, runId, sessionId, parentSessionId, routeId,
        startedAt, endedAt, usage: meters.get(turnId)?.read() ?? turn.usage }]
    })
    return usageReport(rows, now())
  }
  async function perform({ requestId, command: c }: ProviderAdminRequest, verify?: (target: Takeover) => boolean): Promise<AdminResult> {
    switch (c.kind) {
      case 'list': return settings.list()
      case 'settingsPatch': return serial(async () => {
        const config = settings.read() as Record<string, unknown>
        for (const { field, before, value } of c.changes) {
          const actual = createHash('sha256').update(JSON.stringify(config[field]) ?? '').digest('hex')
          if (actual !== before) throw new AdminError('settings-changed')
          if (value === undefined) delete config[field]
          else config[field] = value
        }
        settings.save(config)
        feed.refresh()
        return {kind:'ok' as const}
      })
      case 'configure': return serial(async () => {
        const { kind: _, driver, ...update } = c
        settings.configure(driver, update)
        return settings.list()
      })
      case 'network': return serial(async () => {
        settings.configure(c.routeId, { network: c.network })
        return { kind: 'ok' as const }
      })
      case 'exit': {
        const config = settings.read()
        const network = settings.profile(c.routeId, config).network ?? { mode: 'system' }
        const target = route(config, c.routeId)
        const required = requiresExit(c.routeId, target?.baseUrl, target?.driver)
        return { kind: 'exit', ...await checkExit(network, await networkEnv(network), undefined, required) }
      }
      case 'credential':
        if (c.enabled && c.routeId === 'claude') throw new AdminError('unsupported-auth')
        if (c.enabled && !await keys.resolveSecret(c.routeId)) throw new MissingKey()
        return serial(async () => {
          settings.credential(c.routeId, c.enabled)
          return { kind: 'ok' as const }
        })
      case 'inspect': return { kind: 'inspection', ...await cli.inspect(c.driver) }
      case 'login':
        await cli.login(c.driver)
        return { kind: 'ok' }
      case 'plan':
      case 'start': {
        const { source, env, run } = await cli.installEnv(c.driver)
        return c.kind === 'plan' ? installPlan(c, source, run, home) : jobs.start(requestId, c, source, env)
      }
      case 'cancel': return jobs.cancel(c.jobId)
      case 'job': return jobs.get(c.jobId)
      case 'catalog':
      case 'check': {
        const { routeId } = c
        const model = c.kind === 'check' ? c.model : undefined
        const config = settings.read()
        const endpoint = owner(config, routeId)
        if (endpoint) {
          const binding = endpoint.bindings?.find(b => b.routeId === routeId) ?? endpoint.bindings?.[0]
          const service = binding && config.modelServices?.find(s => s.id === binding.serviceId)
          if (binding && !service) throw new AdminError('unknown-route')
          const ref = config.providerKeys?.[binding?.serviceId ?? routeId]
          if (ref && ref.service !== keychainServices.provider) throw new MissingKey()
          const target = service ? { ...service, defaultModel:binding?.models[0] } : endpoint
          const env = await providerNetwork(endpoint.network, requiresExit(routeId, target.baseUrl, endpoint.driver))
          const fallback = endpoint.driver === 'claude' || (endpoint.runMode !== 'direct' && target.protocol === 'anthropic')
            ? ['low', 'medium', 'high', 'max']
            : endpoint.driver === 'codex' ? ['low', 'medium', 'high', 'xhigh', 'max'] : undefined
          return endpointCatalog(routeId, target, ref && await keys.resolveSecret(ref.account), env, model, undefined, fallback)
        }
        const driver = Driver.parse(routeId)
        const inspection = c.kind === 'check' ? await cli.inspect(driver) : undefined
        const result = await cli.catalog(driver, model)
        if (inspection) result.authorized = inspection.authorized
        return result
      }
      case 'history': {
        const page = await history(c.driver).list(c.offset, c.limit)
        if (c.driver === 'gemini' && page.sessions.length) {
          const loadSession = await cli.geminiLoadSession()
          for (const session of page.sessions) session.loadSession = loadSession
        }
        return page
      }
      case 'subagents': {
        const state = read()
        const session: SessionData = state.sessions[c.sessionId]
        const routeId = session?.execution?.routeId
        const driver = routeId && route(settings.read(), routeId)?.driver
        if (!session?.providerSessionId || !routeId || !(driver === 'agy' || driver === 'claude' || driver === 'codex'))
          throw new AdminError('unknown-native-session')
        const roots = driver === 'agy' ? agyRoots : [driver === routeId ?
          cli.root(driver, settings.profile(driver).authMode, !!session.nativeHistory) : join(directory, 'providers', routeId)]
        if (driver==='codex') roots.push(...settings.read().codexHistoryRoots ?? [])
        const attempt = state.attempts[session.attemptId]
        const turns = attemptTurns(session.attemptId, state)
        const known = driver === 'agy' && agyAgents ? turns.flatMap(t => agyAgents(t.turnId)) : []
        return agents(driver, roots, session.providerSessionId, state.turns[attempt.currentTurnId].endedAt, c.watch, known)
      }
      case 'detail': {
        if(c.driver==='codex' && c.fromEnd && c.limit===0){
          const page=await copies.detail('codex',c.nativeId,0,Infinity)
          return {kind:'detail',session:page.session,files:page.files,messages:[],next:null}
        }
        if(c.driver==='codex' && c.limit===0 && c.dialogue)
          return history('codex').detail(c.nativeId,0,0,false,undefined,undefined,false,true)
        if(c.fullTurn!=null) {
          if(c.driver==='codex' && c.dialogue)return codexChanges(c.nativeId,c.fullTurn)
          const page=await turnHistory(c,false,0,c.fullTurn)
          if(!c.revision || c.revision!==page.revision)throw new AdminError('stale-session')
          const part=await turnText(page,c.fullTurn,c.offset ?? 0)
          return {kind:'detail',session:page.session,revision:page.revision,messages:[{role:'assistant',text:part.text}],next:part.next}
        }
        const tail=c.fromEnd && (c.dialogue!==undefined || c.driver==='codex')
        const original=c.driver==='agy' && (c.dialogue===false || c.fromEnd && !tail)
        const page = await copies.detail(c.driver, c.nativeId, c.offset, c.limit ?? (tail && c.driver==='codex' ? c.offset ? 12 : 4 : undefined), tail ? 'tail' : c.fromEnd ? 'content' : false, c.revision,original)
        if (c.dialogue || tail) page.messages=page.messages.map(desktopContent)
        if(tail && c.driver==='codex'){
          const summary=({path,additions,deletions}:NonNullable<typeof page.files>[number])=>({path,additions,deletions})
          if(page.files)page.files=page.files.map(summary)
          for(const m of page.messages){
            if(m.meta?.files)m.meta={...m.meta,files:m.meta.files.map(summary)}
            if(m.meta?.images && c.dialogue)m.meta={...m.meta,images:m.meta.images.map(image=>({
              name:image.name,file:photoSource.get(image)!.range!
            }))}
          }
        }
        if (c.driver === 'gemini' && !page.copyAt) page.session.loadSession = await cli.geminiLoadSession()
        return page
      }
      case 'takeover': return serial(async () => {
        if (c.driver === 'gemini' && hasGeminiRoute(settings.read().customProviders)) throw new AdminError('ambiguous-native-session')
        if (c.driver === 'gemini' && !await cli.geminiLoadSession()) throw new AdminError('gemini-upgrade-required')
        // Continuing a master must never silently fork an archive or select another source.
        if (c.runId.startsWith('clef-external/')) {
          for (const other of ['codex', 'claude', 'agy', 'gemini'] as const) try {
            if (other === c.driver) continue
            await history(other).detail(c.nativeId, 0, 0)
            throw new AdminError('ambiguous-native-session')
          } catch (error) {
            if (!(error instanceof AdminError && error.message === 'unknown-native-session')) throw error
          }
        }
        const target = await history(c.driver).available(c.nativeId, c.mode)
        if (c.mode === 'fork' && !target.ownership?.fork) throw new AdminError('context-unavailable')
        if (target.rollout && c.runId.startsWith('clef-external/')) throw new AdminError('archive-read-only')
        if (verify && !verify(target)) throw new AdminError('stale-session')
        const receipt = await dispatch({ type: 'command', operationId: requestId, body: {
          kind: 'dispatch', runId: c.runId, taskId: JSON.stringify([c.driver, c.nativeId, requestId]),
          label: c.runId.startsWith('clef-external/') && c.driver !== 'gemini' ? taskLabel({ master_source: target.driver === 'codex' ? 'Codex' : 'Claude Code' }) : undefined,
          projectId: target.cwd, prompt: c.prompt, isolation: 'shared', execution: { routeId: c.driver },
        } }, { ...target, fork: c.mode === 'fork' })
        return { kind: 'takeover' as const, receipt }
      })
      case 'usage': return usage(c)
      case 'preview':
      case 'apply':
      case 'integrations':
      case 'integrationUpdates':
      case 'updateIntegrations':
      case 'undo': {
        const manager = integrations(assets(directory, home))
        if (c.kind === 'integrations') return { kind: 'integrations', targets: manager.list() }
        if (c.kind === 'integrationUpdates') return manager.updates()
        if (c.kind === 'updateIntegrations') return manager.update(c.revision)
        if (c.kind === 'preview') return manager.preview(c.driver, c.enabled)
        if (c.kind === 'apply') return manager.apply(c.driver, c.enabled, c.revision)
        return manager.undo(c.transactionId)
      }
    }
  }
  return {
    async health({ driver, requestId, refresh }: import('@clef/contracts').ProviderHealthRequest) {
      const { installed, version, authorized } = await cli.inspect(driver, refresh ?? false)
      return { type: 'provider.health' as const, requestId, driver, installed, version, loggedIn: authorized }
    },
    feed, turnText, codexChanges, externalState:cached.externalState,
    // Keep the local tool and image associations that disappear on wire serialization.
    externalAgents(driver:'claude'|'codex'|'agy',sessionId:string,agent?:string) {
      const roots=driver==='agy'?agyRoots:[cli.root(driver,'native_env')]
      if(driver==='codex')roots.push(...settings.read().codexHistoryRoots ?? [])
      return agents(driver,roots,sessionId,undefined,agent?[{nativeId:agent,turns:true}]:[])
    },
    subagentTurns(sessionId:string,nativeId:string,requestId:string) {
      return perform({type:'provider.admin',requestId,command:{kind:'subagents',sessionId,watch:[{nativeId,turns:true}]}})
    },
    agyDirectory(id:string) {
      return agyRoots.map(root=>join(root,id)).find(path=>existsSync(path))
    },
    turnHistory,
    recentHistory(session: NativeHistorySession, offset: number, content=false) {
      return copies.detail(session.driver, session.nativeId, offset, 12, content?'content':true)
    },
    agyResult: cli.agyResult,
    // Desktop-only, bounded live sample. Never read history or run a provider here.
    nativeMeters() {
      const state = read()
      const spans: [string, number, number][] = []
      for (const turn of Object.values(state.turns)) {
        const session = state.sessions[turn.sessionId] as SessionData
        const id = session?.providerSessionId
        if (!id || !turn.startedAt || !(meters.has(turn.turnId) || (turn as Measured).usage)) continue
        spans.push([id, turn.startedAt, turn.endedAt ?? 0])
      }
      return spans
    },
    liveMeters() {
      const state = read()
      const values = []
      for (const [turnId, meter] of meters) {
        const turn = state.turns[turnId]
        if (!turn || turn.endedAt != null) continue
        const sample = meter.read()
        if (!sample) continue
        const session = state.sessions[turn.sessionId] as SessionData
        values.push({ turnId, output: sample.output??0, at: sample.updatedAt, start: turn.startedAt,
          model:session.execution?.model,effort:session.execution?.effort,
          session: turn.sessionId, native: session.providerSessionId, provider: session.execution?.routeId })
      }
      return values
    },
    phoneTotals() {
      const totals = new Map<string, number>()
      for (const turn of Object.values(read().turns) as Measured[]) {
        if ((turn as import('../session-features/state.ts').TurnData).hidden) continue
        const sample = meters.get(turn.turnId)?.read() ?? turn.usage
        if (sample?.input != null && sample.output != null)
          totals.set(turn.attemptId, (totals.get(turn.attemptId) ?? 0) + sample.input + sample.output)
      }
      return totals
    },
    cachedCatalog(routeId: string) { return catalogEntry(routeId).result },
    async request(frame: ProviderAdminRequest, verify?: (target: Takeover) => boolean): Promise<ProviderAdminResult> {
      const response = { type: 'provider.admin.result' as const, requestId: frame.requestId }
      try {
        const result = frame.command.kind === 'catalog' ? await readCatalog(frame, frame.command.routeId) : await perform(frame, verify)
        return parseDesktopAdminReply({ ...response, result })
      } catch (error) {
        const code = error instanceof AdminError || error instanceof IntegrationError ? error.message :
          error instanceof MissingKey ? 'missing-key' : 'provider-admin-failed'
        return { ...response, result: { kind: 'error', code } }
      }
    },
    saveSettings: settings.save,
    enabled(body: Command['body']) {
      if (body.kind === 'dispatch') return settings.enabled(body.execution.routeId)
      if (body.kind === 'batch') return body.tasks.every(t => settings.enabled(t.execution.routeId))
      if (body.kind === 'resume' || body.kind === 'continue' || body.kind === 'retry') {
        const state = read()
        const session = body.kind === 'retry' ? state.attempts[body.attemptId]?.sessionId : body.sessionId
        const execution = state.sessions[session]?.execution
        return !execution || settings.enabled(execution.routeId)
      }
      return true
    },
    async checkGemini(sessionId: string, nativeId: string) {
      if (!await cli.geminiLoadSession()) return 'gemini-upgrade-required'
      try { await history('gemini', sessionId).available(nativeId) }
      catch (error) {
        if (error instanceof AdminError) return error.message
        throw error
      }
    },
    managed, sessionOwnership, recordOwnership: cli.ownership,
    geminiLaunch: cli.geminiLaunch,
    geminiResult: cli.geminiResult,
    geminiAuth: cli.geminiAuth,
    openCodeVersion: cli.openCodeVersion,
    keyReference(routeId: string) {
      if (!settings.profile(routeId).authMode) return keys.reference(settings.keyId(routeId))
    },
    exitNetwork: (id: string) => settings.profile(id).network,
    network: ({ id, baseUrl, driver }: { id: string; baseUrl?: string; driver?: Driver }) =>
      providerNetwork(settings.profile(id).network, requiresExit(id, baseUrl, driver)),
    resolveSecret: (ref: string) => keys.resolveSecret(ref),
    async launch(command: Launch, sessionId: string, net: Record<string, string>) {
      const session: SessionData = read().sessions[sessionId]
      const routeId = session.execution!.routeId
      if (!settings.enabled(routeId)) throw new AdminError('disabled')
      const driver = command.bin
      if (session.providerSessionId && !session.forkAt && !session.forkNative && (driver === 'gemini' || session.nativeHistory && (driver === 'codex' || driver === 'claude'))) {
        const target = await history(driver, sessionId).available(session.providerSessionId)
        if (driver === 'claude' && target.nativeId !== session.providerSessionId) throw new AdminError('stale-session')
      }
      const native = routeId === driver ? await cli.launch(driver, net, !!session.nativeHistory) : undefined
      const env = native?.env ?? net
      const secretEnvKey = native?.secretEnvKey ?? command.secretEnvKey
      const args = [...command.args]
      if (driver === 'codex' && (env.OPENAI_API_KEY || secretEnvKey) && !args.includes('shell_snapshot')) {
        args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, '--disable', 'shell_snapshot')
      }
      const TMPDIR = sessionTemp(sessionId)
      mkdirSync(TMPDIR, { recursive: true, mode: 0o700 })
      return { ...command, args, secretEnvKey, env: { ...command.env, ...env, TMPDIR, CLEF_PARENT_ATTEMPT: session.attemptId, CLEF_DATA_DIR: directory } }
    },
    quotaPause(turnId: string) {
      const sample = meters.get(turnId)?.read()
      const exhausted = sample?.quotas?.filter(q => (q.usedPercent ?? 0) >= 100 && (!q.resetsAt || q.resetsAt > now()))
      if (sample?.stopCause !== 'quota' && !(sample?.stopCause === 'rateLimit' && exhausted?.length)) return
      const times = exhausted?.flatMap(q => q.resetsAt ? [q.resetsAt] : [])
      return { auto: false, resetsAt: times?.length ? Math.max(...times) : undefined }
    },
    observe(turnId: string, frame: object) {
      if (!meters.has(turnId)) meters.set(turnId, turnUsage(now))
      meters.get(turnId)!.observe(frame)
    },
    journal(next: Transition, target?: Takeover) {
      for (const event of next.events) {
        if (event.type === 'sessionChanged') {
          const session: SessionData = event.session
          if (target) {
            session.providerSessionId = target.nativeId
            if (target.fork) session.forkNative = true
            session.nativeHistory = target.rollout ? { nativeId: target.nativeId, path: target.rollout } : true
          } else {
            const previous: SessionData | undefined = read().sessions[session.sessionId]
            if (previous?.nativeHistory && previous.execution?.routeId === session.execution?.routeId) session.nativeHistory = previous.nativeHistory
          }
        }
        if (event.type !== 'turnChanged') continue
        const turn: Measured = event.turn
        if ((turn as import('../session-features/state.ts').TurnData).hidden) continue
        const sample = meters.get(turn.turnId)?.read()
        if (sample) turn.usage = structuredClone(sample)
        if (turn.endedAt !== undefined) meters.delete(turn.turnId)
      }
    },
    copies,
    async close() { feed.stop(); await jobs.close(); await copies.drain() },
  }
}

export type ProviderAdmin = ReturnType<typeof providerAdmin>
