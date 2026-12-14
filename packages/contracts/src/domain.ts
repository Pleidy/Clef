import { z } from "zod"
import { count, id, OperationId } from "./common.ts"
import { Execution } from "./provider.ts"

export const Run = z.strictObject({
  runId: id,
  title: z.string(),
  ownerSessionId: id.optional(),
  status: z.enum(["active", "waiting", "completed", "stopped", "archived"]),
})
export type Run = z.infer<typeof Run>

export const Task = z.strictObject({
  runId: id,
  taskId: id,
  title: z.string(),
  dependsOn: z.array(id),
  currentAttemptId: id.optional(),
  status: z.enum(["pending", "blocked", "active", "review", "accepted", "stopped"]),
  blockedBy: z.string().optional(),
})
export type Task = z.infer<typeof Task>

export const Checks = z.enum(["unknown", "notRun", "running", "passed", "failed"])
export type Checks = z.infer<typeof Checks>

export const Attempt = z.strictObject({
  taskId: id,
  attemptId: id,
  sessionId: id,
  retryOf: id.optional(),
  parentAttemptId: id.optional(),
  archived: z.boolean(),
  work: z.enum(["queued", "running", "waiting", "completed", "failed", "stopped", "unknown"]),
  summary: z.string().optional(),
  checks: Checks,
  process: z.enum(["notStarted", "running", "exited", "unknown"]),
  merge: z.enum(["none", "pending", "ready", "conflict", "merged", "discarded"]),
})
export type Attempt = z.infer<typeof Attempt>

export const Session = z.strictObject({
  sessionId: id,
  parentSessionId: id.optional(),
  providerSessionId: id.optional(),
  origin: z.enum(["main", "delegated", "provider"]),
  execution: Execution,
  projectId: id.optional(),
  status: z.enum(["idle", "active", "waiting", "disconnected", "archived"]),
})
export type Session = z.infer<typeof Session>

export const Turn = z.strictObject({
  turnId: id,
  sessionId: id,
  attemptId: id,
  operationId: OperationId,
  status: z.enum(["queued", "running", "waiting", "completed", "failed", "stopped", "unknown"]),
  startedAt: count.optional(),
  providerEndedAt: count.optional(),
  checkpoint: z.enum(["none", "pending", "committed", "failed"]),
  usage: z.strictObject({
    source: id,
    updatedAt: count,
    input: count.optional(),
    output: count.optional(),
    cacheRead: count.optional(),
    cacheWrite: count.optional(),
  }).optional(),
})
export type Turn = z.infer<typeof Turn>

export const Artifact = z.strictObject({
  artifactId: id,
  attemptId: id,
  turnId: id.optional(),
  kind: z.enum(["worktree", "file", "commit", "pullRequest", "verification", "diff", "output", "image"]),
  ref: id,
  summary: z.string().optional(),
})
export type Artifact = z.infer<typeof Artifact>

// An immutable receipt records the commit. Later provider evidence travels separately.
export const OperationProgress = z.strictObject({
  operationId: OperationId,
  status: z.enum(["queued", "persisted", "accepted", "failed", "unknown"]),
})
export type OperationProgress = z.infer<typeof OperationProgress>

export const Effect = z.strictObject({
  effectId: id,
  operationId: OperationId,
  attemptId: id,
  status: z.enum(["unclaimed", "sent", "confirmed", "void"]),
  reason: z.string().optional(),
})
export type Effect = z.infer<typeof Effect>
