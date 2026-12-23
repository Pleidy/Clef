import { z } from "zod"
import { count, id } from "./common.ts"
import { FileConflict, TurnChanges } from "./checkpoints.ts"
import { Turn } from "./domain.ts"

const phase = z.enum(["queued", "starting", "running", "waiting", "responding", "completed", "failed", "stopped", "unknown"])
const checks = z.enum(["passed", "failed", "not-run"]).optional()
const workspace = {
  checkpoint: Turn.shape.checkpoint,
  merge: z.enum(["unavailable", "ready", "merged", "discarded", "conflict"]),
  providerEndedAt: count.optional(),
}

export const OrchestrationRun = z.strictObject({
  masterSessionId: id, masterTitle: id.optional(), source: z.enum(["Clef", "Claude Code", "Codex", "Antigravity", "CLI", "Mobile", "MCP"]).optional(),
  run: id, title: id.optional(), completed: count, total: count,
})
export type OrchestrationRun = z.infer<typeof OrchestrationRun>

export const NativeAgent = z.strictObject({
  turnId: id, agentId: id, title: id, state: z.enum(["running", "completed", "failed", "stopped"]),
})
export type NativeAgent = z.infer<typeof NativeAgent>

// One current attempt per session in a run. No messages, patches or decision prompts.
export const SessionSummary = z.strictObject({
  run: id, session: id, attempt: id, turnId: id, title: id, provider: id, model: id.optional(), effort: id.optional(),
  permissionMode: id.optional(), masterSessionId: id.optional(), taskId: id.optional(), dependsOn: z.array(id).optional(),
  reused: z.literal(true).optional(), agentCount: count.optional(),
  parentSessionId: id.optional(), origin: z.enum(["main", "delegated", "provider"]),
  projectRoot: id.optional(), branch: id.optional(), checks, createdAt: count.optional(), updatedAt: count.optional(),
  activity: id.optional(), failure: z.string().optional(),
  stalled: z.literal(true).optional(), repeatedCommand: z.strictObject({ command: id, times: count }).optional(),
  stoppedBy: id.optional(),
  quotaPause: z.strictObject({ resetsAt: count.optional(), auto: z.boolean() }).optional(),
  workspaceOwner: z.strictObject({
    session: id, run: id, title: id, provider: id, state: phase, stalled: z.literal(true).optional(), startedAt: count.optional(),
  }).optional(),
  projectId: id, state: phase, pending: count, pendingKeys: z.array(id).optional(), startedAt: count.optional(), ...workspace,
})
export type SessionSummary = z.infer<typeof SessionSummary>

export const SessionTurn = z.strictObject({
  sessionId: id, attemptId: id, turnId: id, startedAt: count.optional(), progress: z.array(phase),
  checks,
  checkpointError: z.string().optional(), fileConflicts: z.array(FileConflict).optional(),
  result: z.string().optional(), changes: TurnChanges.optional(), ...workspace,
})
export type SessionTurn = z.infer<typeof SessionTurn>
