import { z } from "zod"
import { count, id } from "./common.ts"

export const TurnChanges = z.strictObject({
  attemptId: id,
  turnId: id,
  base: id,
  commit: id,
  diffRef: id,
  files: z.array(z.strictObject({
    path: id,
    from: id.optional(),
    additions: count.nullable(),
    deletions: count.nullable(),
  })),
})
export type TurnChanges = z.infer<typeof TurnChanges>
