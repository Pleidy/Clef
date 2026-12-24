import { AgentDelivery, AgentEscalation } from "./agent-delivery.ts"
import { z } from "zod"
import { count, id, positive } from "./common.ts"
import { FileConflict, TurnChanges } from "./checkpoints.ts"
import { Checks } from "./domain.ts"

export const DecisionKey = z.strictObject({
  requestId: id,
  attemptId: id,
  revision: positive,
})
export type DecisionKey = z.infer<typeof DecisionKey>

export const MergePreview = z.strictObject({
  artifactId: id,
  branch: id,
  head: id,
  targetBranch: id,
  targetHead: id,
  files: TurnChanges.shape.files.optional(),
})
export type MergePreview = z.infer<typeof MergePreview>

const prompt = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("question"),
    text: id,
    options: z.array(id).optional(),
  }),
  z.strictObject({
    kind: z.literal("form"),
    text: id,
    fields: z.array(z.strictObject({
      fieldId: id, label: id, type: z.enum(["text", "boolean", "choice"]),
      required: z.boolean(), options: z.array(id).optional(),
    })),
  }),
  z.strictObject({ kind: z.literal("approval"), text: id, sessionApproval: z.boolean(),
    conflicts: z.array(FileConflict).optional() }),
  z.strictObject({ kind: z.literal("worktree"), text: id, preview: MergePreview }),
])

export const Answer = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reply"), text: id }),
  z.strictObject({ kind: z.literal("form"), values: z.record(id, z.union([z.string(), z.boolean()])) }),
  z.strictObject({ kind: z.literal("approve"), scope: z.enum(["once", "session"]), conflict: z.enum(["overwrite", "wait"]).optional() }),
  z.strictObject({ kind: z.literal("reject"), reason: z.string().optional() }),
])
export type Answer = z.infer<typeof Answer>

export const WorktreeDecision = z.strictObject({
  kind: z.enum(["merge", "discard"]),
  preview: MergePreview,
})
export type WorktreeDecision = z.infer<typeof WorktreeDecision>

export const HandledBy = z.enum(["desktop", "phone", "cli", "mcp"])
export const DecisionResult = z.strictObject({
  actorId: id,
  handledBy: HandledBy.optional(),
  decidedAt: count,
  choice: z.union([Answer, WorktreeDecision]),
})
export type DecisionResult = z.infer<typeof DecisionResult>

export const Decision = DecisionKey.extend({
  stepId: id.optional(),
  turnId: id,
  prompt,
  risk: z.enum(["normal", "high"]),
  impact: z.string(),
  requestedAt: count,
  expiresAt: count.optional(),
  state: z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("pending") }),
    z.strictObject({ status: z.literal("decided"), result: DecisionResult }),
    z.strictObject({ status: z.literal("delivered"), result: DecisionResult, deliveredAt: count }),
    z.strictObject({ status: z.literal("void"), reason: id, result: DecisionResult.optional() }),
  ]),
})
export type Decision = z.infer<typeof Decision>

export const Delivery = AgentDelivery.extend({
  runId: id,
  resultId: id,
  seq: positive,
  summary: z.string(),
  ref: id,
  readAt: count.optional(),
  payload: z.union([
    z.strictObject({ kind: z.enum(["completed", "failed"]), attemptId: id, checks: Checks }),
    z.strictObject({ kind: z.enum(["question", "escalation"]), decision: DecisionKey }),
    AgentEscalation,
  ]),
})
export type Delivery = z.infer<typeof Delivery>
