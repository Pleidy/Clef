import { z } from "zod"
import { count, id } from "./common.ts"

export const FileConflict = z.strictObject({
  path: id, turnId: id, sessionId: id, runId: id, title: id,
})
export type FileConflict = z.infer<typeof FileConflict>

export const TurnChanges = z.strictObject({
  attemptId: id,
  turnId: id,
  base: id,
  commit: id,
  diffRef: id,
  files: z.array(z.strictObject({
    path: id,
    from: id.optional(),
    possible: z.literal(true).optional(),
    additions: count.nullable(),
    deletions: count.nullable(),
  })),
})
export type TurnChanges = z.infer<typeof TurnChanges>
