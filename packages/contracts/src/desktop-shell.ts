import { z } from 'zod'
import { ListPatch, PairedDevice } from './phone.ts'
import { count, id, positive } from './common.ts'
import { Decision, Delivery, HandledBy } from './decision.ts'

// Local desktop extension after Hello. Never part of the mobile command union.
const size = { cols: positive.max(65535), rows: positive.max(65535) }
export const TerminalCommand = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list') }),
  z.strictObject({ kind: z.literal('open'), ...size }),
  z.strictObject({ kind: z.literal('watch'), id: id.nullable(), offset: count }),
  z.strictObject({ kind: z.literal('input'), id, data: z.string() }),
  z.strictObject({ kind: z.literal('resize'), id, ...size }),
  z.strictObject({ kind: z.literal('close'), id }),
])
export type TerminalCommand = z.infer<typeof TerminalCommand>

export const ShellRequest = z.strictObject({
  type: z.literal('desktop.shell'), requestId: id,
  project: id.optional(),
  action: z.union([
    TerminalCommand,
    z.strictObject({ kind: z.literal('notices'), consumerId: id }),
    z.strictObject({ kind: z.literal('readActivity'), away: z.strictObject({ from: count, to: count }).optional() }),
    z.strictObject({ kind: z.literal('storage'), reclaim: z.boolean() }),
  ]),
})
export type ShellRequest = z.infer<typeof ShellRequest>

const exit = z.strictObject({ code: z.int().nullable(), signal: id.nullable() })
export const TerminalTab = z.strictObject({ id, cwd: id, shell: id, pid: positive, ...size, exit: exit.optional() })
export type TerminalTab = z.infer<typeof TerminalTab>

export const TerminalEvent = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('output'), id, offset: count, data: z.base64() }),
  z.strictObject({ kind: z.literal('exit'), id, offset: count, ...exit.shape }),
])
export type TerminalEvent = z.infer<typeof TerminalEvent>

export const DesktopNotice = z.strictObject({
  turnId: id, delivery: Delivery, project: id, title: id, decision: Decision.optional(),
})
export type DesktopNotice = z.infer<typeof DesktopNotice>

export const QuickNotice = z.strictObject({
  id, sessionId: id, attemptId: id, runId: id, turnId: id,
  title: id, project: id,
  heading: z.string().optional(),
  body: z.string(),
  options: z.array(id).min(1),
  at: count,
})
export type QuickNotice = z.infer<typeof QuickNotice>

const DesktopActivity = z.strictObject({
  sessionId: id, attemptId: id, turnId: id, title: id, at: count,
  kind: z.enum(['completed', 'failed', 'escalation', 'answered', 'approved', 'merged']),
  handledBy: HandledBy.optional(),
})
export type DesktopActivity = z.infer<typeof DesktopActivity>
export const StorageUsage = z.strictObject({
  database: count, wal: count, outputs: count, indexes: count, attachments: count, checkpoints: count,
  diagnostics: count, masterCopies: count.optional(), snapshots: count, worktrees: count, reclaimable: count,
})
export type StorageUsage = z.infer<typeof StorageUsage>
export const ShellMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('desktop.phoneDevicesSnapshot'), revision: count, devices: z.array(PairedDevice), browserDevices: z.array(id) }),
  z.strictObject({ type: z.literal('desktop.phoneDevicesChanged'), revision: count, deviceId: id, reason: z.enum(['revoked','readOnly','activated']) }),
  z.strictObject({ type: z.literal('desktop.reply'), requestId: id, tabs: z.array(TerminalTab).optional(), failed: z.boolean().optional() }),
  z.strictObject({ type: z.literal('desktop.terminal'), event: TerminalEvent }),
  z.strictObject({ type: z.literal('desktop.storage'), requestId: id, usage: StorageUsage }),
  z.strictObject({ type: z.literal('desktop.activity'), requestId: id, items: z.array(DesktopActivity) }),
  z.strictObject({ type: z.literal('desktop.preferences'), value: ListPatch }),
  z.strictObject({ type: z.literal('desktop.external'), changed:z.array(id), rows:z.array(z.strictObject({
    session:id, driver:z.enum(['codex','claude','agy','gemini']), updatedAt:count,
    running:z.boolean().optional(), title:id.optional(),
  })) }),
  z.strictObject({ type: z.literal('desktop.settings') }),
  z.strictObject({ type: z.literal('desktop.notices'), items: z.array(DesktopNotice), quickReplies: z.array(QuickNotice).optional() }),
])
export type ShellMessage = z.infer<typeof ShellMessage>
