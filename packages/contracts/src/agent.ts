import { z } from "zod"
import { count, Cursor, id, positive } from "./common.ts"
import { DecisionKey, MergePreview } from "./decision.ts"
import { Execution } from "./provider.ts"

const target = { runId: id.optional(), attemptId: id.optional(), sessionId: id.optional(), batchId: id.optional() }
const page = { offset: count.optional(), limit: positive.optional() }
export const AgentTask = z.strictObject({
  prompt: z.string(), execution: Execution, sessionId: id.optional(), projectId: id.optional(),
  parentAttemptId: id.optional(), label: id.optional(), taskIntent: z.enum(["write", "analysis", "review"]).optional(),
  isolation: z.enum(["auto", "shared", "worktree"]).optional(), dependsOn: z.array(id).optional(), includeUpstream: z.boolean().optional(),
})
export type AgentTask = z.infer<typeof AgentTask>

export const AgentCommands = [
  z.strictObject({ kind: z.literal("batch"), runId: id, tasks: z.array(AgentTask.extend({ taskId: id.optional() })).min(1), maxParallel: positive.optional() }),
  z.strictObject({ kind: z.literal("continue"), sessionId: id, runTitle: id.optional(), runId: id.optional(), prompt: z.string() }),
  z.strictObject({ kind: z.literal("resolveWaiting"), sessionId: id, decision: DecisionKey, note: z.string().optional() }),
  z.strictObject({ kind: z.literal("finishRun"), runId: id, summary: z.string().optional() }),
  z.strictObject({ kind: z.literal("nameSession"), sessionId: id, title: id }),
  z.strictObject({ kind: z.literal("worktree"), sessionId: id, action: z.enum(["merge", "discard"]),
    confirm: z.boolean(), preview: MergePreview.optional() }),
] as const

export const AgentAccepted = z.strictObject({
  runId: id.optional(), batchId: id.optional(), started: z.array(id).optional(), state: id.optional(),
  cursor: Cursor.optional(), preview: MergePreview.optional(), pending: count.optional(),
  summary: z.string().optional(), more: z.boolean().optional(), ref: id.optional(),
})

export const AgentQuery = z.strictObject({
  type: z.literal("agent.query"), requestId: id,
  query: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("sessions"), runId: id.optional(), provider: id.optional(), status: id.optional(), ...page }),
    z.strictObject({ kind: z.literal("view"), ...target, ...page, cursor: Cursor.optional(),
      detail: z.enum(["summary", "changes"]).optional() }),
    z.strictObject({ kind: z.literal("item"), ref: id, ...page }),
    z.strictObject({ kind: z.literal("worktree"), decision: DecisionKey }),
    z.strictObject({ kind: z.literal("update"), force: z.boolean().optional() }),
  ]),
})
export type AgentQuery = z.infer<typeof AgentQuery>

export const AgentViewEvent = z.strictObject({
  cursor: Cursor, id, revision: positive, kind: z.enum(["state", "result", "file", "check", "error"]),
  state: id.optional(), ref: id.optional(), path: id.optional(),
})
export type AgentViewEvent = z.infer<typeof AgentViewEvent>
export const AgentPage = z.strictObject({
  type: z.literal("agent.page"), requestId: id, state: id.optional(), summary: z.string().optional(),
  run: id.optional(), batch: id.optional(), started: z.array(id).optional(),
  sessions: z.array(z.strictObject({ session: id, state: id, title: id, provider: id, attempt: id, run: id })).optional(),
  cursor: Cursor.optional(), snapshot: z.boolean().optional(), events: z.array(AgentViewEvent).optional(),
  item: z.union([z.strictObject({ ref: id, offset: count, text: z.string() }),
    z.strictObject({ ref: id, offset: count, data: z.base64() })]).optional(), more: z.boolean().optional(),
  currentVersion: id.optional(), latestVersion: id.optional(),
})
export type AgentPage = z.infer<typeof AgentPage>
