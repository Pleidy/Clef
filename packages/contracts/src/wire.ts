import { FilePage, FileQuery } from "./files.ts"
import { ProviderAdminRequest, ProviderAdminResult } from "./provider-admin.ts"
import { AgentPage, AgentQuery } from "./agent.ts"
import { z } from "zod"
import { id, positive } from "./common.ts"
import { Command, Receipt, ReceiptError, ReceiptLookup } from "./command.ts"
import { Pairing } from "./device.ts"
import { ProviderHealth, ProviderHealthRequest } from "./provider-health.ts"
import {
  BlockUpdate, Event, ItemPage, ItemRequest, Output, OutputPage, OutputRequest, Snapshot,
  SnapshotNext, WaitTimeout,
} from "./stream.ts"

export { PROTOCOL_VERSION, PHONE_REMOTE_VERSION } from "./version.ts"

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
