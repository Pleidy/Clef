import { OrchestrationRun } from '@clef/contracts'
import { z } from 'zod'

const text = z.string().min(1)
const provider = z.enum(['codex', 'claude', 'gemini'])
const permission = z.enum(['read-only', 'full-access'])
const policy = z.enum(['deny', 'confirm', 'auto'])
export const configSchema = z.strictObject({
  enabled: z.boolean(),
  actions: z.strictObject({
    'app.install_local': z.enum(['deny', 'confirm']),
    'session.start': policy,
    notify: policy,
  }),
  sessionStart: z.strictObject({
    allowedCwds: z.array(text),
    allowedProviders: z.array(provider),
    allowedModelProfiles: z.array(text).optional(),
    maxPermissionMode: permission,
  }),
})
export type TriggerConfig = z.infer<typeof configSchema>
export const defaults: TriggerConfig = {
  enabled: false,
  actions: { 'app.install_local': 'confirm', 'session.start': 'confirm', notify: 'auto' },
  sessionStart: { allowedCwds: [], allowedProviders: ['codex'], maxPermissionMode: 'read-only' },
}

export const triggerId = z.string().regex(/^[a-zA-Z0-9._-]{8,128}$/)
const envelope = {
  version: z.literal(1), id: triggerId, source: text, createdAt: z.int(),
  ttlSec: z.int().positive().max(3600).default(300),
}
export const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...envelope, action: z.literal('app.install_local'), payload: z.strictObject({ appPath: text.endsWith('.app') }) }),
  z.strictObject({ ...envelope, action: z.literal('session.start'), payload: z.strictObject({
    cwd: text, provider, prompt: text, modelProfile: text.optional(), permissionMode: permission.default('read-only'),
    masterSessionId: text.optional(), masterTitle: text.optional(), masterCwd: text.optional(),
    masterSource: OrchestrationRun.shape.source,
  }) }),
  z.strictObject({ ...envelope, action: z.literal('notify'), payload: z.strictObject({
    title: text.max(128), body: text.max(1024),
  }) }),
])
export type TriggerRequest = z.infer<typeof requestSchema>

export const controlSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('config.get') }),
  z.strictObject({ op: z.literal('config.set'), config: configSchema }),
  z.strictObject({ op: z.literal('events.list') }),
  z.strictObject({ op: z.literal('events.subscribe') }),
  z.strictObject({ op: z.literal('events.decide'), triggerId, revision: z.int(), decision: z.enum(['approve', 'reject']) }),
])
