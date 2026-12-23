import { z } from 'zod'
import { id } from './common.ts'
import { FileConflict } from './checkpoints.ts'
import { SessionOwnership } from './provider.ts'

const session = { sessionId: id }
const turn = { ...session, turnId: id }
const restore = {
  ...turn, previewRef: id.optional(), includePossible: z.array(id).optional(),
  conflicts: z.array(z.strictObject({ path: id, action: z.enum(['overwrite', 'skip']) })).optional(),
}
const queued = { ...session, messageId: id }

export const GitAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['prepare', 'generate', 'retry', 'push', 'pr']) }),
  z.strictObject({ action: z.literal('submit'), branch: id, message: id,
    push: z.boolean().optional(), pr: z.boolean().optional() }),
])
export type GitAction = z.infer<typeof GitAction>

export const SessionCommands = [
  z.strictObject({ kind: z.literal('quotaQueue'), ...session, action: z.enum(['auto','manual','resume']) }),
  z.strictObject({ kind: z.literal('sessionInfo'), ...session }),
  z.strictObject({ kind: z.literal('queueEdit'), ...queued, prompt: id }),
  z.strictObject({ kind: z.literal('queueRemove'), ...queued }),
  z.strictObject({ kind: z.literal('queueSendNow'), ...queued }),
  z.strictObject({ kind: z.literal('sessionCommand'), ...session, command: id, args: z.string().optional() }),
  z.strictObject({ kind: z.literal('fork'), ...session, turnId: id.optional(), title: id.optional() }),
  z.strictObject({ kind: z.literal('compact'), ...session }),
  z.strictObject({ kind: z.literal('retryCheckpoint'), ...turn }),
  z.strictObject({ kind: z.literal('undo'), ...restore }),
  z.strictObject({ kind: z.literal('rewind'), revertFiles: z.boolean().optional(), ...restore }),
  z.strictObject({ kind: z.literal('isolate'), ...session, attemptId: id, turnId: id.optional() }),
  z.strictObject({ kind: z.literal('mergePlan'), ...session }),
  z.strictObject({ kind: z.literal('archiveSession'), ...session }),
  z.strictObject({ kind: z.literal('cleanupWorktree'), ...session }),
  z.strictObject({ kind: z.literal('turnGit'), ...turn, git: GitAction }),
  z.strictObject({ kind: z.literal('projectList') }),
  z.strictObject({ kind: z.literal('projectAdd'), path: id, name: id.optional(), initGit: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('projectRename'), projectId: id, name: id }),
  z.strictObject({ kind: z.literal('projectRemove'), projectId: id }),
  z.strictObject({ kind: z.literal('convertProject'), ...session, name: id.optional(), path: id.optional(),
    initGit: z.boolean().optional() }),
] as const

// Long-running operations return an immutable receipt with an item reference.
export const FeatureProgress = z.strictObject({
  state: z.enum(['pending', 'completed', 'failed', 'unknown']),
  reason: id.optional(),
  message: z.string().optional(),
  sessionId: id.optional(),
  turnIds: z.array(id).optional(),
  files: z.array(id).optional(),
  possibleFiles: z.array(id).optional(),
  conflicts: z.array(id).optional(),
  projectId: id.optional(),
  branch: z.string().optional(),
  identityMissing: z.boolean().optional(),
  hasGh: z.boolean().optional(),
  hash: id.optional(),
  pushed: z.boolean().optional(),
  prUrl: id.optional(),
  failedStep: z.enum(['commit', 'push', 'pr']).optional(),
})
export type FeatureProgress = z.infer<typeof FeatureProgress>

const message = z.strictObject({ messageId: id, prompt: z.string() })
export const SessionInfo = z.strictObject({
  sessionId: id, attemptId: id, runId: id, workspaceId: id, projectId: id.optional(),
  status: z.enum(['open', 'stopped', 'archived']),
  providerSessionId: id.optional(),
  ownership: SessionOwnership.optional(),
  forkedFrom: z.strictObject(turn).optional(),
  worktree: z.strictObject({ project: id, path: id, branch: id }).optional(),
  queue: z.array(message),
  capabilities: z.strictObject({ commands: z.array(id), compact: z.boolean(), steer: z.boolean(), fork: z.boolean() }),
  artifacts: z.array(z.strictObject({ attemptId: id, turnId: id, kind: id, ref: id })),
  turns: z.array(z.strictObject({
    fileConflicts: z.array(FileConflict).optional(),
    checkpointError: z.string().optional(), canRetryCheckpoint: z.boolean().optional(),
    turnId: id, canUndo: z.boolean().optional(), input: z.string(), status: id, checkpoint: id, merge: id, restored: z.boolean().optional(),
    outcome: z.strictObject({ work: id, checks: id, summary: z.string() }).optional(),
    steers: z.array(message).optional(),
    published: z.strictObject({ branch: id, hash: id, push: z.boolean(), pr: z.boolean(),
      pushed: z.boolean().optional(), prUrl: id.optional() }).optional(),
  })),
})
export type SessionInfo = z.infer<typeof SessionInfo>
export const ProjectList = z.array(z.strictObject({ projectId: id, name: id }))
export type ProjectList = z.infer<typeof ProjectList>
