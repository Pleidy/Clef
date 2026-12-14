import { z } from "zod"
import { count, Cursor, id, positive } from "./common.ts"
import { Decision, Delivery } from "./decision.ts"
import { NativeAgent, OrchestrationRun, SessionSummary, SessionTurn } from "./desktop.ts"
import { Device } from "./device.ts"
import { Artifact, Attempt, Effect, OperationProgress, Run, Session, Task, Turn } from "./domain.ts"
import { ProviderCapabilities } from "./provider.ts"

export const MessageBlock = z.strictObject({
  sessionId: id,
  turnId: id,
  messageId: id,
  blockId: id,
  version: positive,
  kind: z.enum(["text", "reasoningSummary", "plan", "tool"]),
  mode: z.enum(["delta", "replace", "final"]),
  text: z.string(),
})
export type MessageBlock = z.infer<typeof MessageBlock>

export const BlockUpdate = z.strictObject({
  type: z.literal("block"),
  subscriptionId: id,
  block: MessageBlock,
})
export type BlockUpdate = z.infer<typeof BlockUpdate>

export const Counts = z.strictObject({ running: count, needsYou: count })
export type Counts = z.infer<typeof Counts>

export const Projection = z.strictObject({
  revision: positive,
  item: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("orchestrationRun"), value: OrchestrationRun }),
    z.strictObject({ kind: z.literal("nativeAgent"), value: NativeAgent }),
    z.strictObject({ kind: z.literal("sessionSummary"), value: SessionSummary }),
    z.strictObject({ kind: z.literal("sessionTurn"), value: SessionTurn }),
    z.strictObject({ kind: z.literal("counts"), value: Counts }),
    z.strictObject({ kind: z.literal("run"), value: Run }),
    z.strictObject({ kind: z.literal("task"), value: Task }),
    z.strictObject({ kind: z.literal("attempt"), value: Attempt }),
    z.strictObject({ kind: z.literal("session"), value: Session }),
    z.strictObject({ kind: z.literal("turn"), value: Turn }),
    z.strictObject({ kind: z.literal("decision"), value: Decision }),
    z.strictObject({ kind: z.literal("artifact"), value: Artifact }),
    z.strictObject({ kind: z.literal("operation"), value: OperationProgress }),
    z.strictObject({ kind: z.literal("effect"), value: Effect }),
    z.strictObject({ kind: z.literal("delivery"), value: Delivery }),
    z.strictObject({ kind: z.literal("device"), value: Device }),
    z.strictObject({ kind: z.literal("capabilities"), value: ProviderCapabilities }),
    z.strictObject({
      kind: z.literal("block"),
      value: MessageBlock.extend({ mode: z.enum(["replace", "final"]) }),
    }),
  ]),
})
export type Projection = z.infer<typeof Projection>

export const Event = z.strictObject({
  type: z.literal("event"),
  subscriptionId: id,
  cursor: Cursor,
  source: z.enum(["engine", "provider", "hook"]),
  projection: Projection,
  pending: count.optional(),
})
export type Event = z.infer<typeof Event>

export const SNAPSHOT_PAGE_SIZE = 100
export const Snapshot = z.strictObject({
  type: z.literal("snapshot"),
  subscriptionId: id,
  watermark: Cursor,
  items: z.array(Projection).max(SNAPSHOT_PAGE_SIZE),
  earlier: id.optional(),
  next: id.nullable(),
})
export type Snapshot = z.infer<typeof Snapshot>

export const SnapshotNext = z.strictObject({
  type: z.literal("snapshot.next"),
  subscriptionId: id,
  watermark: Cursor,
  after: id,
})
export type SnapshotNext = z.infer<typeof SnapshotNext>

export const WaitTimeout = z.strictObject({
  type: z.literal("wait.timeout"),
  reason: z.literal("withdrawn").optional(),
  subscriptionId: id,
  cursor: Cursor,
  pending: count,
})
export type WaitTimeout = z.infer<typeof WaitTimeout>

export const OutputChunk = z.strictObject({
  commandId: id,
  offset: count,
  data: z.base64(),
})
export type OutputChunk = z.infer<typeof OutputChunk>

export const Output = OutputChunk.extend({
  type: z.literal("output"),
  subscriptionId: id,
})
export type Output = z.infer<typeof Output>

export const OutputRequest = z.strictObject({
  type: z.literal("output.get"),
  requestId: id,
  commandId: id,
  offset: count,
  maxBytes: positive,
})
export type OutputRequest = z.infer<typeof OutputRequest>

export const OutputPage = OutputChunk.extend({
  type: z.literal("output.page"),
  requestId: id,
  nextOffset: count.nullable(),
})
export type OutputPage = z.infer<typeof OutputPage>

export const ItemRequest = z.strictObject({
  type: z.literal("item.get"),
  requestId: id,
  ref: id,
  offset: count,
  maxBytes: positive,
})
export type ItemRequest = z.infer<typeof ItemRequest>

export const ItemPage = z.strictObject({
  type: z.literal("item.page"),
  requestId: id,
  ref: id,
  offset: count,
  data: z.base64(),
  nextOffset: count.nullable(),
})
export type ItemPage = z.infer<typeof ItemPage>
