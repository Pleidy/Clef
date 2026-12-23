import type { QuotaWindow, UsageReport, UsageTotals } from '@clef/contracts'

type Row = UsageReport['turns'][number]
export type UsageSample = Partial<UsageTotals> & Pick<Row, 'source'> & {
  updatedAt: number
  contextUsed?: number
  contextLimit?: number
  stopCause?: Row['stopCause']
  quotas?: QuotaWindow[]
}

type Limits = {
  usedPercent?: number; used_percent?: number; windowDurationMins?: number; window_minutes?: number
  resetsAt?: number; resets_at?: number; utilization?: number
}
const time = (n?: number) => n ? n < 1e12 ? n * 1000 : n : null
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0

export function agyQuota(text: string, updatedAt: number): QuotaWindow[] {
  return text.split(/\r?\n/).flatMap(line => {
    const [family, name, remaining, reset] = line.split('\t').map(s => s.trim())
    const pct = remaining?.match(/^(\d+(?:\.\d+)?)%$/)
    if (!family || !pct) return []
    const window = /week|seven.?day|7.?day/i.test(name) ? 'weekly' : /five.?hour|5.?h/i.test(name) ? '5h' : name
    return [{ family, window, usedPercent: 100 - Number(pct[1]), resetsAt: Date.parse(reset) || null,
      source: 'agy usage', updatedAt }]
  })
}

interface Tokens {
  inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; reasoningOutputTokens?: number
  input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number
  output_tokens_details?: { thinking_tokens?: number }; input_tokens_details?: { cached_tokens?: number }
  prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number }
  input?: number; output?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number
  cost?: { total?: number }
}

interface Frame {
  command?: string; data?: { contextUsage?: { tokens: number | null; contextWindow: number } }
  type?: string; method?: string; subtype?: string; status?: number
  params?: {
    turnId?: string; turn?: { id: string; error?: Failure }; error?: Failure
    tokenUsage?: { last?: Tokens; total?: Tokens; modelContextWindow?: number }
    rateLimits?: { limitName?: string; limitId?: string; primary?: Limits; secondary?: Limits }
    update?: { sessionUpdate: string; used?: number; size?: number }
  }
  rate_limits?: { limit_name?: string; limit_id?: string; primary?: Limits; secondary?: Limits }
  rate_limit_info?: { status?: string; unifiedWindows?: Record<string, Limits>; rateLimitType?: string; resetsAt?: number; utilization?: number }
  total_cost_usd?: number; billed_usd?: number; error?: Failure
  usage?: Tokens; modelUsage?: Record<string, { contextWindow?: number }>
  message?: { id?: string; role?: string; usage?: Tokens }
  response?: { usage?: Tokens }
}
type Failure = { code?: string | number; type?: string; httpStatus?: number; codexErrorInfo?: string } | string

export function stopCause(error?: Failure, status?: number): Row['stopCause'] {
  const code = typeof error === 'string' ? error : error?.codexErrorInfo ?? error?.type ?? error?.code
  if (typeof error === 'object') status ??= error?.httpStatus
  if (['usageLimitExceeded', 'quota_exceeded', 'insufficient_quota', 'billing_error'].includes(String(code))) return 'quota'
  if (status === 401 || [401, 'unauthorized', 'authentication_error', 'invalid_api_key', 'token_expired'].includes(code!)) return 'auth'
  if (status === 429 || [429, 'rate_limit', 'rate_limit_error', 'rate_limit_exceeded'].includes(code!)) return 'rateLimit'
  return null
}

function windows(frame: Frame, updatedAt: number): QuotaWindow[] {
  const limits = frame.params?.rateLimits
  const raw = frame.rate_limits
  const info = frame.rate_limit_info
  const result: QuotaWindow[] = []
  for (const name of ['primary', 'secondary'] as const) {
    const data = limits?.[name] ?? raw?.[name]
    if (!data) continue
    const minutes = data.windowDurationMins ?? data.window_minutes
    result.push({ family: limits?.limitName || limits?.limitId || raw?.limit_name || raw?.limit_id || 'codex',
      window: minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : minutes ? minutes + 'm' : name,
      usedPercent: data.usedPercent ?? data.used_percent ?? null, resetsAt: time(data.resetsAt ?? data.resets_at),
      source: 'codex.rateLimits', updatedAt })
  }
  const values = info?.unifiedWindows ?? (info?.rateLimitType ? { [info.rateLimitType]: info } : {})
  for (const [name, data] of Object.entries(values)) {
    result.push({ family: 'claude', window: name === 'five_hour' ? '5h' : name === 'seven_day' ? 'weekly' : name,
      usedPercent: info?.status === 'rejected' && info.rateLimitType === name ? 100 : valid(data.utilization) ? data.utilization * 100 : null, resetsAt: time(data.resetsAt),
      source: 'claude.rate_limit_event', updatedAt })
  }
  return result
}

function tokens(t: Tokens, anthropic = false) {
  const cacheRead = t.cachedInputTokens ?? t.cache_read_input_tokens ?? t.cacheRead ??
    t.input_tokens_details?.cached_tokens ?? t.prompt_tokens_details?.cached_tokens
  const cacheWrite = t.cache_creation_input_tokens ?? t.cacheWrite
  const input = t.inputTokens ?? t.input_tokens ?? t.prompt_tokens ?? t.input
  return {
    input: input === undefined ? undefined : input + (anthropic ? (cacheRead ?? 0) + (cacheWrite ?? 0) : 0),
    output: t.outputTokens ?? t.output_tokens ?? t.completion_tokens ?? t.output,
    cacheRead, cacheWrite, reasoning: t.reasoningOutputTokens ?? t.output_tokens_details?.thinking_tokens ?? t.reasoning,
  }
}

export function turnUsage(now = Date.now) {
  let sample: UsageSample | undefined
  let turn: string | undefined
  let baseline: Tokens | undefined
  let previous: Tokens | undefined
  const messages = new Map<string, ReturnType<typeof tokens>>()
  function save(source: string, fields: Partial<UsageSample>) {
    sample ??= { source, updatedAt: now() }
    for (const [key, value] of Object.entries(fields)) {
      if (valid(value) || key === 'stopCause' || key === 'quotas') Object.assign(sample, { [key]: value })
    }
    sample.updatedAt = now()
    sample.source = source
  }
  return {
    read: () => sample,
    observe(raw: object) {
      const frame = raw as Frame
      const { method, type, params, usage, message } = frame
      const quota = windows(frame, now())
      if (quota.length) save(sample?.source ?? quota[0].source, { quotas: [...sample?.quotas ?? [], ...quota] })
      const cause = frame.rate_limit_info?.status === 'rejected' ? 'quota' : stopCause(params?.turn?.error ?? params?.error ?? frame.error, frame.status)
      if (cause) save(sample?.source ?? 'provider.error', { stopCause: cause })
      if (method === 'turn/started') turn = params?.turn?.id
      if (method === 'thread/tokenUsage/updated' && params?.tokenUsage) {
        const { last, total, modelContextWindow } = params.tokenUsage
        // A resume can replay the prior cumulative count before the new turn starts.
        if (!turn) { baseline = total; return }
        if (params.turnId && turn !== params.turnId) return
        const current = tokens(total ?? {})
        const start = tokens(baseline ?? {})
        const delta = tokens(last ?? {})
        for (const key of Object.keys(current) as (keyof typeof current)[]) {
          if (valid(current[key]) && valid(start[key])) delta[key] = current[key] - start[key]
          else if (valid(current[key]) && valid(delta[key]) && !previous) {
            start[key] = current[key] - delta[key]
          }
        }
        baseline = start
        previous = total
        save('codex.tokenUsage', { ...delta, contextUsed: last?.inputTokens, contextLimit: modelContextWindow })
      } else if (type === 'result') {
        const one = Object.values(frame.modelUsage ?? {})
        save('claude.result', { ...tokens(usage ?? {}, true), estimatedUsd: frame.total_cost_usd,
          billedUsd: frame.billed_usd, contextLimit: one.length === 1 ? one[0].contextWindow : undefined })
      } else if (type === 'assistant' && message?.usage) {
        save('claude.message', { contextUsed: tokens(message.usage, true).input })
      } else if (type === 'message_end' && message?.role === 'assistant' && message.usage) {
        const part = tokens(message.usage, true)
        messages.set(message.id ?? String(messages.size), part)
        save('pi.message', { ...sum([...messages.values()]), contextUsed: part.input })
      } else if (frame.command === 'get_session_stats' && frame.data?.contextUsage) {
        const { tokens, contextWindow } = frame.data.contextUsage
        save('pi.stats', { contextUsed: tokens ?? undefined, contextLimit: contextWindow })
      } else if (params?.update?.sessionUpdate === 'usage_update') {
        save('acp.usage', { contextUsed: params.update.used, contextLimit: params.update.size })
      } else if (usage || frame.response?.usage) {
        save('api.usage', { ...tokens(usage ?? frame.response!.usage!), billedUsd: frame.billed_usd })
      }
    },
  }
}

function sum(rows: Partial<UsageTotals>[]): UsageTotals {
  const total = (key: keyof UsageTotals) => rows.length && rows.every(r => valid(r[key]))
    ? rows.reduce((n, r) => n + r[key]!, 0) : null
  return { input: total('input'), output: total('output'), cacheRead: total('cacheRead'), cacheWrite: total('cacheWrite'),
    reasoning: total('reasoning'), durationMs: total('durationMs'), billedUsd: total('billedUsd'), estimatedUsd: total('estimatedUsd') }
}

export type UsageTurn = Pick<Row, 'taskId' | 'attemptId' | 'turnId' | 'sessionId' | 'runId' | 'routeId' | 'parentSessionId' | 'archived'> &
  { startedAt?: number, endedAt?: number, usage?: UsageSample }

export function usageReport(rows: UsageTurn[], asOf: number, extra: (QuotaWindow & { routeId: string })[] = []): UsageReport {
  const samples = new Map<string, QuotaWindow[]>()
  const quotas = new Map<string, UsageReport['quotas'][number]>()
  function add({ routeId, ...q }: QuotaWindow & { routeId: string }) {
    const key = JSON.stringify([routeId, q.family, q.window])
    if (q.resetsAt && q.usedPercent != null) {
      const history = samples.get(key) ?? []
      history.push(q)
      samples.set(key, history)
    }
    if ((quotas.get(key)?.updatedAt ?? -1) > q.updatedAt) return
    const remainingMs = q.resetsAt === null ? null : Math.max(0, q.resetsAt - asOf)
    quotas.set(key, { ...q, routeId, remainingMs, stale: remainingMs === 0 })
  }
  extra.forEach(add)
  const turns = [...new Map(rows.map(t => [t.turnId, t])).values()].map(({ usage, startedAt, endedAt, ...ids }) => {
    for (const q of usage?.quotas ?? []) add({ ...q, routeId: ids.routeId })
    return { ...ids, ...sum([usage ?? {}]), source: usage?.source ?? 'unknown', updatedAt: usage?.updatedAt ?? null,
      stopCause: usage?.stopCause ?? null, contextUsed: usage?.contextUsed ?? null, contextLimit: usage?.contextLimit ?? null,
      durationMs: startedAt !== undefined && endedAt !== undefined ? Math.max(0, endedAt - startedAt) : null }
  })
  for (const [key, series] of samples) {
    const q = quotas.get(key)!
    if (!q.resetsAt || q.usedPercent == null || q.usedPercent >= 100) continue
    const previous = series.filter(p => p.resetsAt === q.resetsAt && p.updatedAt < q.updatedAt &&
      p.updatedAt >= asOf - 3600000).sort((a,b) => a.updatedAt - b.updatedAt)[0]
    if (!previous || q.usedPercent <= previous.usedPercent!) continue
    const rate = (q.usedPercent - previous.usedPercent!) / (q.updatedAt - previous.updatedAt)
    const end = Math.round(q.updatedAt + (100 - q.usedPercent) / rate)
    if (end > asOf && end < q.resetsAt) q.exhaustsAt = end
  }
  const totals = sum([])
  const coverage = {} as UsageReport['coverage']
  for (const key of Object.keys(totals) as (keyof UsageTotals)[]) {
    coverage[key] = 0
    for (const turn of turns) {
      const value = turn[key]
      if (value === null) continue
      totals[key] = (totals[key] ?? 0) + value
      coverage[key]++
    }
  }
  return { kind: 'usage', asOf, turns, totals, coverage, quotas: [...quotas.values()] }
}

export const displayUsage = (value: number | null) => value === null ? '未知' : String(value)
