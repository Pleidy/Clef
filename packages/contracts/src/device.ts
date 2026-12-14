import { z } from "zod"
import { count, id } from "./common.ts"

export const Device = z.strictObject({
  host: id,
  deviceId: id,
  name: id,
  access: z.enum(["control", "readOnly"]),
  status: z.enum(["active", "revoked"]),
  lastSeenAt: count.optional(),
})
export type Device = z.infer<typeof Device>

// Public invitation metadata only. The one-time secret belongs to the transport.
export const PairingInvite = z.strictObject({
  inviteId: id,
  host: id,
  name: id,
  candidates: z.array(z.strictObject({ kind: z.enum(["lan", "overlay"]), address: id })).min(1),
  expiresAt: count,
})
export type PairingInvite = z.infer<typeof PairingInvite>

export const Pairing = z.strictObject({
  type: z.literal("pairing"),
  inviteId: id,
  connectionId: id,
  deviceId: id,
  step: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("verify"), deviceName: id }),
    z.strictObject({ kind: z.literal("allow"), access: Device.shape.access }),
    z.strictObject({ kind: z.literal("saved") }),
    z.strictObject({ kind: z.literal("active") }),
    z.strictObject({ kind: z.literal("cancel"), reason: id }),
  ]),
})
export type Pairing = z.infer<typeof Pairing>
