import { z } from "zod"
import { id } from "./common.ts"

// Chat approval is a Clef policy, independent of the model endpoint.
export const CHAT_APPROVAL_MODES = ['ask', 'assisted', 'full-access'] as const
export type ChatApprovalMode = typeof CHAT_APPROVAL_MODES[number]
export const DEFAULT_CHAT_APPROVAL: ChatApprovalMode = 'full-access'

export const Driver = z.enum(["codex", "claude", "agy", "opencode", "pi", "dsh", "gemini"])
export type Driver = z.infer<typeof Driver>

export const SessionOwnership = z.strictObject({
  detectable: z.boolean(), fork: z.boolean(),
  holder: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("clef"), sessionId: id, title: id, stalled: z.boolean().optional() }),
    z.strictObject({ kind: z.literal("external"), pid: z.int(), name: id }),
  ]).optional(),
})
export type SessionOwnership = z.infer<typeof SessionOwnership>

export const ApiProtocol = z.enum(["openai-responses", "openai-chat", "anthropic"])
export type ApiProtocol = z.infer<typeof ApiProtocol>

export const driverProtocols = {
  codex: ["openai-responses"], claude: ["anthropic"], agy: [], gemini: [],
  opencode: ApiProtocol.options, pi: ApiProtocol.options, dsh: ApiProtocol.options,
} as const satisfies Record<Driver, readonly ApiProtocol[]>

export function supportsProtocol(driver: Driver | "direct", protocol: ApiProtocol) {
  return driver === "direct" || (driverProtocols[driver] as readonly ApiProtocol[]).includes(protocol)
}

const transport = z.enum(["app-server", "stream-json", "acp", "rpc", "exec"])
export const ProviderRoute = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("native"), driver: Driver, transport }),
  z.strictObject({ kind: z.literal("proxy"), driver: Driver, transport, protocol: ApiProtocol }),
  z.strictObject({ kind: z.literal("direct"), protocol: ApiProtocol }),
])
export type ProviderRoute = z.infer<typeof ProviderRoute>

// This is a vocabulary, not a set of defaults for any driver.
export const Capability = z.enum([
  "resume", "steer", "interrupt", "fork", "rewind", "compact",
  "approval", "sessionApproval", "question", "form", "mcp", "subagents",
  "plan", "reasoningSummary", "toolEvents", "commandOutput", "fileChanges",
  "imageInput", "fileInput", "imageOutput", "fast", "contextUsage", "usage", "quota",
  "nativeSessions", "takeover", "authStatus", "login", "install", "update",
])
export type Capability = z.infer<typeof Capability>

export const ProviderCapabilities = z.strictObject({
  routeId: id,
  route: ProviderRoute,
  features: z.array(Capability),
  streaming: z.enum(["token", "block"]).optional(),
  models: z.array(id).optional(),
  efforts: z.array(id).optional(),
  profiles: z.array(id).optional(),
  permissionModes: z.array(id).optional(),
  commands: z.array(id).optional(),
})
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>

export const Execution = z.strictObject({
  routeId: id,
  profile: id.optional(),
  serviceId: id.optional(),
  transport: z.literal("exec").optional(),
  model: id.optional(),
  effort: id.optional(),
  fast: z.boolean().optional(),
  permissionMode: id.optional(),
})
export type Execution = z.infer<typeof Execution>
