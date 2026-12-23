import { z } from "zod"
import { count, id } from "./common.ts"

const totals = z.strictObject({
  input: count.nullable(), output: count.nullable(), cacheRead: count.nullable(), cacheWrite: count.nullable(),
  reasoning: count.nullable(), durationMs: count.nullable(),
  estimatedUsd: z.number().nonnegative().nullable(), billedUsd: z.number().nonnegative().nullable(),
})
export type UsageTotals = z.infer<typeof totals>

const quota = z.strictObject({
  family: id, window: id, usedPercent: z.number().nullable(), resetsAt: count.nullable(),
  source: id, updatedAt: count,
})
export type QuotaWindow = z.infer<typeof quota>

export const UsageReport = z.strictObject({
  kind: z.literal("usage"),
  asOf: count, totals, coverage: z.record(totals.keyof(), count),
  turns: z.array(totals.extend({
    runId: id, sessionId: id, attemptId: id, turnId: id, routeId: id,
    parentSessionId: id.optional(), taskId: id, archived: z.boolean(),
    source: id, updatedAt: count.nullable(), contextUsed: count.nullable(), contextLimit: count.nullable(),
    stopCause: z.enum(["quota", "auth", "rateLimit"]).nullable(),
  })),
  quotas: z.array(quota.extend({ routeId: id, exhaustsAt: count.optional(), remainingMs: count.nullable(), stale: z.boolean() })),
})
export type UsageReport = z.infer<typeof UsageReport>
