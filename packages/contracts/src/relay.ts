import { z } from 'zod'
import { count, id } from './common.ts'

// Local desktop control. Only the engine reads the deployment secret.
export const RelayRequest = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('relay.watch') }),
  z.strictObject({ type: z.literal('relay.reload') }),
  z.strictObject({ type: z.literal('relay.test') }),
  z.strictObject({ type: z.literal('relay.revoke'), deviceId: id }),
])
export type RelayRequest = z.infer<typeof RelayRequest>

export const RelayStatus = z.strictObject({
  type: z.literal('relay.status'),
  status: z.enum(['unconfigured', 'connecting', 'connected', 'error']),
  latencyMs: count.optional(),
  reason: z.enum(['address', 'keychain', 'secret', 'network', 'auth', 'device', 'storage']).optional(),
  devices: z.array(z.strictObject({ deviceId: id, pending: z.boolean(), awaitingConfirmation: z.boolean().optional() })),
})
export type RelayStatus = z.infer<typeof RelayStatus>

// Sent only inside the authorized device's encrypted session.
export const RelayGrant = z.strictObject({
  type: z.literal('relay.grant'),
  address: id,
  credential: z.strictObject({
    deploymentId: id, roomId: id, deviceId: id, role: z.literal('phone'),
    generation: count, expiresAt: count, ticket: id, deviceKey: id,
  }),
})
export type RelayGrant = z.infer<typeof RelayGrant>
