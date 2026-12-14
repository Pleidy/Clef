import { z } from "zod"
import { count, id, positive } from "./common.ts"

// Project references resolve against a recorded workspace, including an isolated worktree.
const project = { sessionId: id, turnId: id.optional() }
const page = { offset: count.optional(), limit: positive.optional() }
const editor = z.enum(["vscode", "cursor", "zed", "xcode", "idea", "webstorm", "pycharm", "goland", "clion", "rider", "rustrover"])
export const FileAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("editor.open"), ...project, editor, path: id.optional(), line: positive.optional() }),
  z.strictObject({ kind: z.literal("file.reveal"), ...project, path: id }),
  z.strictObject({ kind: z.literal("export.reveal"), ref: id }),
  z.strictObject({ kind: z.literal("attachment.save"), name: id, data: z.base64() }),
  z.strictObject({ kind: z.literal("session.export"), sessionId: id, format: z.enum(["markdown", "json"]),
    includeTools: z.boolean().optional(), includeAttachments: z.boolean().optional(), destination: id.optional() }),
  z.strictObject({ kind: z.literal("diagnostics.export"), destination: id.optional() }),
])
export type FileAction = z.infer<typeof FileAction>

export const FileQuery = z.strictObject({
  type: z.literal("files.query"), requestId: id,
  query: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("search"), text: id, sessionId: id.optional(), ...page }),
    z.strictObject({ kind: z.literal("files.search"), ...project, text: id, ...page }),
    z.strictObject({ kind: z.literal("files.list"), ...project, path: id.optional(), ...page }),
    z.strictObject({ kind: z.literal("files.read"), ...project, path: id, offset: count.optional(), maxBytes: positive.optional() }),
    z.strictObject({ kind: z.literal("editors.list") }),
  ]),
})
export type FileQuery = z.infer<typeof FileQuery>

export const SearchHit = z.strictObject({
  sessionId: id, turnId: id, source: z.enum(["title", "prompt", "reply", "tool", "path", "file"]),
  path: id.optional(), line: positive, column: positive, before: z.string(), match: id, after: z.string(),
})
export type SearchHit = z.infer<typeof SearchHit>

export const FilePage = z.strictObject({
  type: z.literal("files.page"), requestId: id,
  result: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("search"), hits: z.array(SearchHit), more: z.boolean() }),
    z.strictObject({ kind: z.literal("files.list"), entries: z.array(z.strictObject({
      path: id, kind: z.enum(["file", "directory"]),
    })), more: z.boolean() }),
    z.strictObject({ kind: z.literal("files.read"), path: id, offset: count, data: z.base64(), nextOffset: count.nullable() }),
    z.strictObject({ kind: z.literal("editors.list"), editors: z.array(z.strictObject({ id: editor, name: id })) }),
    z.strictObject({ kind: z.literal("error"), reason: id }),
  ]),
})
export type FilePage = z.infer<typeof FilePage>
