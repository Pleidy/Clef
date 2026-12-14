import { z } from "zod"
import { id } from "./common.ts"

export const AgentDelivery = z.strictObject({
  sessionId: id.optional(), name: id.optional(), risk: z.enum(["normal", "high"]).optional(),
  impact: z.string().optional(), options: z.array(id).optional(),
})

export const AgentEscalation = z.strictObject({ kind: z.literal("escalation"), attemptId: id })
