import { z } from "zod"

export const id = z.string().min(1)
export const count = z.int().nonnegative()
export const positive = z.int().positive()

export const OperationId = z.string().min(1)
export type OperationId = z.infer<typeof OperationId>

export const Cursor = z.strictObject({
  host: id,
  stream: id,
  generation: count,
  seq: count,
})
export type Cursor = z.infer<typeof Cursor>
