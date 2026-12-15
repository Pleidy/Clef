import { taskLabel } from '@clef/wire'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  Driver, ProviderAdminResult, type AdminResult, type Command, type NativeHistorySession,
  type ProviderAdminRequest, type Receipt, type ReceiptError,
} from '@clef/contracts'
import { IntegrationError, integrations } from '@clef/integrations'
import { MissingKey, keychainServices } from '@clef/keychain'
import type { State, Transition, Turn } from '@clef/orchestrator'
import {
  AdminError, checkExit, endpointCatalog, installers, installPlan, nativeHistory, nativeRoot, networkEnv, providerNetwork,
} from '@clef/provider-admin'
import type { Command as Launch, ProviderKeys } from '@clef/providers'
import { turnUsage, usageReport, type UsageSample } from '@clef/usage'
import type { SessionData } from '../session-features/state.ts'
import { owner } from '../provider-env/settings.ts'
import { providerKeys } from '../lifecycle/keys.ts'
import { cliAdmin } from './cli.ts'
import { adminSettings } from './settings.ts'

type Dispatch = (command: Command, target: NativeHistorySession) => Promise<Receipt | ReceiptError>
type Serial = <T>(callback: () => Promise<T>) => Promise<T>
type Measured = Turn & { usage?: UsageSample }
declare const __ORCHESTRATION_SKILL__: string

function assets(directory: string, home: string) {
  const local = import.meta.url.endsWith('.ts')
  const file = (source: string, built: string) => fileURLToPath(new URL(local ? source : built, import.meta.url))
  return { home, directory, node: process.execPath, env: process.env,
    mcp: file('../../../mcp/src/main.ts', './mcp.js'), status: file('./status.ts', './status.js'),
    skill: local ? readFileSync(new URL('../../../mcp/SKILL.md', import.meta.url), 'utf8') : __ORCHESTRATION_SKILL__ }
}

export function providerAdmin(directory: string, read: () => State, serial: Serial, dispatch: Dispatch,
  keys: ProviderKeys = providerKeys(directory), now = Date.now) {
  const home = process.env.HOME ?? homedir()
  const settings = adminSettings(directory)
  const cli = cliAdmin(directory, home, settings)
  const jobs = installers(cli.inspect, driver => settings.configure(driver, { enabled: true }))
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
      if (result.kind === 'catalog' && result.models.length && (result.httpStatus ?? 200) < 300) {
        const parsed = ProviderAdminResult.parse({ type: 'provider.admin.result', requestId: frame.requestId, result })
        if (parsed.result.kind === 'catalog') entry.result = parsed.result
      }
      return result
    }).finally(() => { entry.pending = undefined })
  }
  function history(driver: NativeHistorySession['driver'], exclude?: string) {
    return nativeHistory(driver === 'agy' ? join(home,'.gemini','antigravity','brain') : nativeRoot(driver, home), driver, id => {
      const state = read()
      for (const session of Object.values(state.sessions) as SessionData[]) {
        if (session.execution?.routeId !== driver || session.sessionId === exclude) continue
        const source = session.nativeHistory
        if (session.providerSessionId !== id && !(typeof source === 'object' && source.nativeId === id)) continue
        const turn = state.turns[state.attempts[session.attemptId].currentTurnId]
        if (turn.endedAt === undefined || turn.checkpoint === 'pending' || session.process === 'alive') {
          return { writer: 'headless', sessionId: session.sessionId }
        }
      }
      return { writer: null }
    }, undefined, settings.read().codexHistoryRoots)
  }
  function usage(command: Extract<ProviderAdminRequest['command'], { kind: 'usage' }>) {
    const state = read()
    const rows = (Object.values(state.turns) as Measured[]).flatMap(turn => {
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
    return usageReport(rows, now(), [...cli.quotas].flatMap(([routeId, windows]) =>
      command.routeId && command.routeId !== routeId ? [] : windows.map(q => ({ ...q, routeId }))))
  }
  async function perform({ requestId, command: c }: ProviderAdminRequest, verify?: (target: NativeHistorySession) => boolean): Promise<AdminResult> {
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
        const network = settings.profile(c.routeId).network ?? { mode: 'system' }
        return { kind: 'exit', ...await checkExit(network, await networkEnv(network)) }
      }
      case 'credential':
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
          const env = await providerNetwork(endpoint.network ?? { mode: 'system' })
          const target = service ? { ...service, defaultModel:binding?.models[0] } : endpoint
          return endpointCatalog(routeId, target, ref && await keys.resolveSecret(ref.account), env, model)
        }
        const driver = Driver.parse(routeId)
        const result = await cli.catalog(driver, model)
        if (c.kind === 'check' && !result.httpStatus) result.authorized = (await cli.inspect(driver)).authorized
        return result
      }
      case 'history': return history(c.driver).list(c.offset, c.limit)
      case 'detail': return history(c.driver).detail(c.nativeId, c.offset, c.limit)
      case 'takeover': return serial(async () => {
        // Continuing a master must never silently fork an archive or select another source.
        if (c.runId.startsWith('clef-external/')) {
          for (const other of [c.driver === 'codex' ? 'claude' : 'codex', 'agy'] as const) try {
            await history(other).detail(c.nativeId, 0, 0)
            throw new AdminError('ambiguous-native-session')
          } catch (error) {
            if (!(error instanceof AdminError && error.message === 'unknown-native-session')) throw error
          }
        }
        const target = await history(c.driver).available(c.nativeId)
        if (target.rollout && c.runId.startsWith('clef-external/')) throw new AdminError('archive-read-only')
        if (verify && !verify(target)) throw new AdminError('stale-session')
        const receipt = await dispatch({ type: 'command', operationId: requestId, body: {
          kind: 'dispatch', runId: c.runId, taskId: JSON.stringify([c.driver, c.nativeId, requestId]),
          label: c.runId.startsWith('clef-external/') ? taskLabel({ master_source: target.driver === 'codex' ? 'Codex' : 'Claude Code' }) : undefined,
          projectId: target.cwd, prompt: c.prompt, isolation: 'shared', execution: { routeId: c.driver },
        } }, target)
        return { kind: 'takeover' as const, receipt }
      })
      case 'usage': return usage(c)
      case 'preview':
      case 'apply':
      case 'integrations':
      case 'undo': {
        const manager = integrations(assets(directory, home))
        if (c.kind === 'integrations') return { kind: 'integrations', targets: manager.list() }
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
    recentHistory(session: NativeHistorySession, offset: number) {
      return history(session.driver).detail(session.nativeId, offset, 12, true)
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
    async request(frame: ProviderAdminRequest, verify?: (target: NativeHistorySession) => boolean): Promise<ProviderAdminResult> {
      const response = { type: 'provider.admin.result' as const, requestId: frame.requestId }
      try {
        const result = frame.command.kind === 'catalog' ? await readCatalog(frame, frame.command.routeId) : await perform(frame, verify)
        return ProviderAdminResult.parse({ ...response, result })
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
    openCodeVersion: cli.openCodeVersion,
    keyReference(routeId: string) {
      if (!settings.profile(routeId).authMode) return keys.reference(settings.keyId(routeId))
    },
    network: (routeId: string) => providerNetwork(settings.profile(routeId).network ?? { mode: 'system' }),
    resolveSecret: (ref: string) => keys.resolveSecret(ref),
    async launch(command: Launch, sessionId: string) {
      const session: SessionData = read().sessions[sessionId]
      const routeId = session.execution!.routeId
      if (!settings.enabled(routeId)) throw new AdminError('disabled')
      const driver = command.bin
      if (session.nativeHistory && session.providerSessionId && (driver === 'codex' || driver === 'claude')) {
        await history(driver, sessionId).available(session.providerSessionId)
      }
      const native = routeId === driver ? await cli.launch(driver, !!session.nativeHistory) : undefined
      const env = native?.env ?? await providerNetwork(settings.profile(routeId).network ?? { mode: 'system' })
      const secretEnvKey = native?.secretEnvKey ?? command.secretEnvKey
      const args = [...command.args]
      if (driver === 'codex' && (env.OPENAI_API_KEY || secretEnvKey) && !args.includes('shell_snapshot')) {
        args.splice(args.at(-1) === '-' ? args.length - 1 : args.length, 0, '--disable', 'shell_snapshot')
      }
      return { ...command, args, secretEnvKey, env: { ...command.env, ...env, CLEF_PARENT_ATTEMPT: session.attemptId, CLEF_DATA_DIR: directory } }
    },
    observe(turnId: string, frame: object) {
      if (!meters.has(turnId)) meters.set(turnId, turnUsage(now))
      meters.get(turnId)!.observe(frame)
    },
    journal(next: Transition, target?: NativeHistorySession & { rollout?: string }) {
      for (const event of next.events) {
        if (event.type === 'sessionChanged') {
          const session: SessionData = event.session
          if (target) {
            session.providerSessionId = target.nativeId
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
    close: jobs.close,
  }
}

export type ProviderAdmin = ReturnType<typeof providerAdmin>
