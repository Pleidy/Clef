import { FilePage, FileQuery } from "./files.ts"
import { ProviderAdminRequest, ProviderAdminResult } from "./provider-admin.ts"
import { AgentPage, AgentQuery } from "./agent.ts"
import type { SessionInfo } from "./session-features.ts"
import { z } from "zod"
import { id, positive } from "./common.ts"
import { Command, Receipt, ReceiptError, ReceiptLookup } from "./command.ts"
import { Pairing } from "./device.ts"
import { ProviderHealth, ProviderHealthRequest } from "./provider-health.ts"
import {
  BlockUpdate, Event, ItemPage, ItemRequest, Output, OutputPage, OutputRequest, Snapshot,
  SnapshotNext, WaitTimeout,
} from "./stream.ts"

export { PROTOCOL_VERSION, LOCAL_MIN_VERSION, LOCAL_VERSION, PHONE_REMOTE_VERSION } from "./version.ts"

export const VersionRange = z.strictObject({ min: positive, max: positive })
  .refine(({ min, max }) => min <= max, "min must not exceed max")
export type VersionRange = z.infer<typeof VersionRange>

export const Hello = z.strictObject({
  type: z.literal("hello"),
  versions: VersionRange,
  client: z.enum(["desktop", "mobile", "cli", "mcp"]),
  deviceName: id.optional(),
})
export type Hello = z.infer<typeof Hello>

export const Welcome = z.strictObject({
  type: z.literal("welcome"),
  versions: VersionRange,
  host: id,
  version: positive,
}).refine(({ version, versions }) => versions.min <= version && version <= versions.max,
  "selected version must be in the advertised range")
export type Welcome = z.infer<typeof Welcome>

export const Incompatible = z.strictObject({
  type: z.literal("incompatible"),
  versions: VersionRange,
})
export type Incompatible = z.infer<typeof Incompatible>

export const WireFrame = z.discriminatedUnion("type", [
  Hello, Welcome, Incompatible, Pairing, AgentQuery, AgentPage,
  ProviderHealthRequest, ProviderHealth, FileQuery, FilePage, ProviderAdminRequest, ProviderAdminResult,
  Command, Receipt, ReceiptError, ReceiptLookup,
  Event, Snapshot, SnapshotNext, WaitTimeout,
  Output, OutputRequest, OutputPage, ItemRequest, ItemPage, BlockUpdate,
])
export type WireFrame = z.infer<typeof WireFrame>

// Only local clients read extensible replies. Commands still use WireFrame.parse.
export function parseLocalReply<T extends WireFrame | SessionInfo>(schema: z.ZodType<T>, value: unknown) {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  for (const issue of result.error.issues) {
    if (issue.code !== "unrecognized_keys") throw result.error
    const object = issue.path.reduce<object>((row, key) => Reflect.get(row, key), value as object)
    for (const key of issue.keys) Reflect.deleteProperty(object, key)
  }
  return schema.parse(value)
}

export function localFrame(value: unknown) {
  if (value && typeof value === "object" && "type" in value &&
      !WireFrame.options.some(frame => frame.shape.type.value === value.type)) return
  return parseLocalReply(WireFrame, value)
}
