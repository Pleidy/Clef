import { z } from 'zod'
import { count, id } from './common.ts'

// Local desktop ↔ launchd service. Kept separate from remote command dispatch.
export const LifecycleRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('service.drain') }),
  z.strictObject({ type: z.literal('service.watch') }),
  z.strictObject({ type: z.literal('service.update'), source: id }),
])
export const ServiceDrained = z.strictObject({type:z.literal('service.drained')})
export type LifecycleRequest = z.infer<typeof LifecycleRequest>

export const ServiceStatus = z.strictObject({
  type: z.literal('service.status'),
  version: id,
  series: id.optional(), buildNumber: count.optional(),
  crashes: count,
  phase: z.enum(['ready', 'waiting', 'trial', 'updated', 'rolledBack', 'rejected']),
  pending: id.optional(),
  tasks: count,
  oldHostDraining: z.boolean(),
  attention: z.array(z.strictObject({
    sessionId: id, turnId: id,
    reason: z.enum(['review', 'missingKey', 'resumable', 'history']),
    providerSessionId: id.optional(),
  })),
})
export type ServiceStatus = z.infer<typeof ServiceStatus>
