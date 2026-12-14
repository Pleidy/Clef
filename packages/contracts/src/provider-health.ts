import { z } from "zod"
import { id } from "./common.ts"
import { Driver } from "./provider.ts"

const driver = Driver.extract(["codex", "claude"])

export const ProviderHealthRequest = z.strictObject({
  type: z.literal("provider.health.get"),
  requestId: id,
  driver,
  refresh: z.boolean().optional(),
})
export type ProviderHealthRequest = z.infer<typeof ProviderHealthRequest>

export const ProviderHealth = z.strictObject({
  type: z.literal("provider.health"),
  requestId: id,
  driver,
  installed: z.boolean(),
  version: z.string().nullable(),
  loggedIn: z.boolean().nullable(),
})
export type ProviderHealth = z.infer<typeof ProviderHealth>
