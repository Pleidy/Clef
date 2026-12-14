import { SessionCommands } from "./session-features.ts"
import { FileAction } from "./files.ts"
import { z } from "zod"
import { count, Cursor, id, OperationId } from "./common.ts"
import { Answer, DecisionKey, DecisionResult, Delivery, WorktreeDecision } from "./decision.ts"
import { AgentAccepted, AgentCommands, AgentTask } from "./agent.ts"

export const Subscription = z.strictObject({
  subscriptionId: id,
  cursor: Cursor,
  history: z.strictObject({ from: id.optional() }).optional(),
  inbox: z.strictObject({
    consumerId: id,
    target: z.union([
      z.strictObject({ runId: id }), z.strictObject({ attemptId: id }),
      z.strictObject({ turnId: id }), z.strictObject({ sessionIds: z.array(id).min(1) }), z.strictObject({ batchId: id }),
    ]).optional(),
    since: count.optional(),
    timeoutMs: count.optional(),
  }).optional(),
  detail: z.enum(["summary", "changes", "item"]).optional(),
})
export type Subscription = z.infer<typeof Subscription>

const scope = z.union([
  z.strictObject({ runId: id }),
  z.strictObject({ attemptId: id }),
])

export const Command = z.strictObject({
  type: z.literal("command"),
  operationId: OperationId,
  body: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("deleteSession"), sessionId: id, external: z.boolean().optional() }),
    ...AgentCommands,
    ...SessionCommands,
    ...FileAction.options,
    AgentTask.extend({ kind: z.literal("dispatch"), runId: id, taskId: id, attachments: z.array(id).optional() }),
    z.strictObject({ kind: z.literal("skipDependency"), attemptId: id, turnId: id, dependencyAttemptId: id }),
    z.strictObject({ kind: z.literal("retry"), attemptId: id }),
    z.strictObject({
      kind: z.literal("resume"),
      requestedPermission: z.enum(["read-only", "ask", "plan", "assisted", "full-access"]).optional(),
      execution: AgentTask.shape.execution.optional(),
      attemptId: id,
      sessionId: id,
      prompt: z.string().optional(),
      attachments: z.array(id).optional(),
      mode: z.enum(["queue", "steer"]).optional(),
    }),
    z.strictObject({ kind: z.literal("answer"), sessionId: id.optional(), decision: DecisionKey, answer: Answer }),
    WorktreeDecision.extend({ decision: DecisionKey }),
    z.strictObject({ kind: z.literal("stop"), target: z.union([scope, z.strictObject({ sessionId: id })]) }),
    Subscription.extend({ kind: z.literal("subscribe") }),
    z.strictObject({ kind: z.literal("unsubscribe"), subscriptionId: id }),
    z.strictObject({ kind: z.enum(["take", "peek"]), consumerId: id, target: scope }),
    z.strictObject({ kind: z.literal("acknowledge"), consumerId: id, resultId: id, cursor: Cursor }),
    z.strictObject({ kind: z.literal("markRead"), resultId: id }),
  ]),
})
export type Command = z.infer<typeof Command>

export const Receipt = z.strictObject({
  type: z.literal("receipt"),
  operationId: OperationId,
  digest: id,
  recordedAt: count,
  result: z.discriminatedUnion("status", [
    AgentAccepted.extend({
      status: z.literal("accepted"),
      attemptId: id.optional(),
      sessionId: id.optional(),
      turnId: id.optional(),
      subscriptionId: id.optional(),
    }),
    z.strictObject({ status: z.literal("pending"), decision: DecisionKey }),
    z.strictObject({ status: z.literal("alreadyDecided"), result: DecisionResult }),
    z.strictObject({ status: z.literal("rejected"), reason: id }),
    z.strictObject({
      status: z.literal("inbox"),
      mode: z.enum(["take", "peek"]),
      delivery: Delivery.nullable(),
      pending: count,
    }),
  ]),
})
export type Receipt = z.infer<typeof Receipt>

export const ReceiptLookup = z.strictObject({ type: z.literal("receipt.get"), operationId: OperationId })
export type ReceiptLookup = z.infer<typeof ReceiptLookup>

export const ReceiptError = z.strictObject({
  type: z.literal("receipt.error"),
  operationId: OperationId,
  code: z.enum(["conflict", "unknown"]),
})
export type ReceiptError = z.infer<typeof ReceiptError>
