import { z } from "zod"
import { count, id } from "./common.ts"
import { ApiProtocol, Driver, SessionOwnership } from "./provider.ts"
import { Receipt, ReceiptError } from "./command.ts"
import { UsageReport } from "./provider-usage.ts"

const endpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  try {
    const url = new URL(value)
    return !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
})
const regions = z.array(z.string().regex(/^[A-Za-z]{2}$/))
export const ProviderNetwork = z.strictObject({
  mode: z.enum(["direct", "system", "proxy"]),
  proxyUrl: endpoint.refine(value => {
    try { return new URL(value).pathname === "/" } catch { return false }
  }).optional(),
  exitCheck: z.strictObject({ enabled: z.boolean(), allowedRegions: regions, blockedRegions: regions, allowedIps: z.array(z.union([z.ipv4(), z.ipv6()])).optional() }).optional(),
}).refine(n => n.mode !== "proxy" || n.proxyUrl !== undefined)
export type ProviderNetwork = z.infer<typeof ProviderNetwork>

const authMode = z.enum(["oauth", "native_env", "gateway"])
const method = z.enum(["npm", "homebrew", "script"])
const native = Driver.extract(["codex", "claude", "agy", "gemini"])
const target = Driver.extract(["codex", "claude", "opencode", "pi", "agy", "dsh", "gemini"])
const historyKey = { driver: native, nativeId: id }
const route = { routeId: id }
const install = { driver: Driver, action: z.enum(["install", "update"]), method }
const integration = { driver: target, enabled: z.boolean() }
export const ProviderAdminRequest = z.strictObject({
  type: z.literal("provider.admin"), requestId: id,
  command: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("list") }),
    z.strictObject({ kind: z.literal("settingsPatch"), changes: z.array(z.strictObject({
      field: z.enum(["providers","providerKeys","customProviders","modelServices","providerPaths","project","phonePort",
        "preventSleep","idleSleep","workspaceConflictPolicy","worktreeRoot","codexHistoryRoots","externalDiscovery","masterCopies","relay","shortcut","muted","onboarded","pairedPhones","remoteControl"]),
      before: z.string(), value: z.json().optional(),
    })).max(20) }),
    z.strictObject({ kind: z.literal("configure"), driver: Driver, enabled: z.boolean().optional(), authMode: authMode.optional() }),
    z.strictObject({ kind: z.literal("network"), ...route, network: ProviderNetwork }),
    z.strictObject({ kind: z.literal("exit"), ...route }),
    z.strictObject({ kind: z.literal("credential"), ...route, enabled: z.boolean() }),
    z.strictObject({ kind: z.literal("inspect"), driver: Driver }),
    z.strictObject({ kind: z.literal("login"), driver: Driver }),
    z.strictObject({ kind: z.literal("plan"), ...install }),
    z.strictObject({ kind: z.literal("start"), ...install, enableAfter: z.boolean().optional() }),
    z.strictObject({ kind: z.literal("cancel"), jobId: id }),
    z.strictObject({ kind: z.literal("job"), jobId: id }),
    z.strictObject({ kind: z.literal("catalog"), ...route }),
    z.strictObject({ kind: z.literal("check"), ...route, model: id.optional() }),
    z.strictObject({ kind: z.literal("history"), driver: native, offset: count.optional(), limit: count.optional() }),
    z.strictObject({ kind: z.literal("detail"), ...historyKey, dialogue:z.boolean().optional(), fromEnd:z.boolean().optional(), fullTurn:count.optional(), revision: id.optional(), offset: count.optional(), limit: count.optional() }),
    z.strictObject({ kind: z.literal("subagents"), sessionId: id,
      watch: z.array(z.strictObject({ turns:z.boolean().optional(), nativeId: id, revision: id.optional(), offset: count.optional(), limit: count.optional() })).optional() }),
    z.strictObject({ kind: z.literal("takeover"), driver: native.exclude(["agy"]), nativeId: id, runId: id, prompt: id,
      mode: z.enum(["queue", "fork"]).optional() }),
    z.strictObject({ kind: z.literal("usage"), runId: id.optional(), attemptId: id.optional(), routeId: id.optional() }),
    z.strictObject({ kind: z.literal("integrations") }),
    z.strictObject({ kind: z.literal("integrationUpdates") }),
    z.strictObject({ kind: z.literal("updateIntegrations"), revision: id }),
    z.strictObject({ kind: z.literal("preview"), ...integration }),
    z.strictObject({ kind: z.literal("apply"), ...integration, revision: id }),
    z.strictObject({ kind: z.literal("undo"), transactionId: z.uuid() }),
  ]),
})
export type ProviderAdminRequest = z.infer<typeof ProviderAdminRequest>
export type ProviderAdminCommand = ProviderAdminRequest["command"]

const model = z.strictObject({ id, label: id, efforts: z.array(id), fast: z.boolean().optional() })
export type CatalogModel = z.infer<typeof model>
const profile = z.strictObject({
  driver: Driver, enabled: z.boolean(), authMode: authMode.optional(), network: ProviderNetwork,
  methods: z.array(method), hasCredential: z.boolean(),
})
const inspection = z.strictObject({
  driver: Driver, installed: z.boolean(), runnable: z.boolean(), reason: id.optional(), repairCommand: id.optional(),
  version: id.nullable(), source: method.nullable(),
  environmentConfigured: z.boolean(), authorized: z.boolean().nullable(), modelUsable: z.null(),
  updatedAt: count,
})
export type ProviderInspection = z.infer<typeof inspection>
const job = z.strictObject({
  kind: z.literal("job"), jobId: id, ...install, state: z.enum(["running", "checking", "succeeded", "failed", "cancelled"]),
  exitCode: z.int().nullable(), inspection: inspection.optional(),
})
export type InstallJob = z.infer<typeof job>
const session = z.strictObject({
  ...historyKey, cwd: id, title: z.string(), updatedAt: count,
  origin: z.enum(["tui", "headless", "desktop", "unknown"]),
  loadSession: z.boolean().optional(),
  ownership: SessionOwnership.optional(),
  writer: z.enum(["tui", "headless", "desktop", "unknown"]).nullable(),
  sessionId: id.optional(),
})
export type NativeHistorySession = z.infer<typeof session>
export const ExternalStep = z.strictObject({
  title: z.string(), status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]),
})
export type ExternalStep = z.infer<typeof ExternalStep>
export const ExternalTool = z.strictObject({
  name: z.string(), summary: z.string(), status: z.enum(["running", "done", "failed"]), durationMs: count.optional(),
})
export type ExternalTool = z.infer<typeof ExternalTool>
export const ExternalFileChange = z.strictObject({
  path: z.string(), additions: count, deletions: count, patch: z.string().optional(),
})
export type ExternalFileChange = z.infer<typeof ExternalFileChange>
export const ExternalLive = z.strictObject({
  active: z.boolean(), phase: z.enum(["thinking", "working", "waiting_tasks"]).optional(),
  focus: z.string().optional(), startedAt: count.optional(), backgroundTasks: count.optional(),
  steps: z.array(ExternalStep).optional(), tools: z.array(ExternalTool).optional(), thinking: z.string().optional(),
})
export type ExternalLive = z.infer<typeof ExternalLive>
export const ExternalImage = z.strictObject({ name: z.string(), file: z.string() })
export type ExternalImage = z.infer<typeof ExternalImage>
export const ExternalMessageMeta = z.strictObject({
  images: z.array(ExternalImage).optional(),
  thinking: z.string().optional(), durationMs: count.optional(), tools: z.array(ExternalTool).optional(),
  steps: z.array(ExternalStep).optional(), files: z.array(ExternalFileChange).optional(),
})
export type ExternalMessageMeta = z.infer<typeof ExternalMessageMeta>
const historyTool = ExternalTool.extend({ status: ExternalTool.shape.status.or(z.literal("stopped")) })
const historyMeta = ExternalMessageMeta.extend({ tools: z.array(historyTool).optional() })
const question = z.strictObject({title:z.string().optional(), options:z.array(id), answer:z.string().optional()})
const turnStatus = z.enum(['running','completed','stopped','failed'])
const processItem = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('steer'), text:z.string(), images:z.array(ExternalImage).optional(), length:count.optional()}),
  z.strictObject({kind:z.enum(['thinking','commentary','notification']), text:z.string(), outputFile:z.string().optional(), length:count.optional()}),
  z.strictObject({kind:z.literal('tool'), tool:historyTool, exitCode:z.int().optional(), output:z.string().optional(),
    outputLength:count.optional(), summaryLength:count.optional()}),
  z.strictObject({kind:z.literal('steps'), intro:z.string().optional(), current:count.optional(), steps:z.array(ExternalStep.extend({length:count.optional()})), total:count.optional()}),
  z.strictObject({kind:z.literal('question'), question, titleLength:count.optional(), answerLength:count.optional(), optionCount:count.optional(), optionLengths:z.array(count).optional()}),
])
const delivery = z.strictObject({
  files: z.array(id), caption: z.string().optional(), display: z.string().optional(),
})
const followUp = z.strictObject({
  title: id, options: z.array(id), recap: z.string().optional(), blocked: z.boolean(),
})
export const ExternalTurn = z.strictObject({
  deliveries: z.array(delivery.extend({ index:count })).optional(), followUp: followUp.optional(),
  number:count, cleared:z.boolean().optional(), startedAt:count.optional(), endedAt:count.optional(), durationMs:count.optional(),
  user:z.string().optional(), images:z.array(ExternalImage).optional(), answer:z.string().optional(),
  process:z.array(processItem), files:z.array(ExternalFileChange), status:turnStatus, error:z.string().optional(),
  operations:count, fileCount:count, processCount:count, omittedOperations:count, omittedFiles:count, omittedProcess:count,
  userLength:count.optional(), answerLength:count.optional(),
})
export type ExternalTurn = z.infer<typeof ExternalTurn>
const item = z.strictObject({
  at:count.optional(), endedAt:count.optional(), state:turnStatus.optional(), error:z.string().optional(),
  commentary:z.boolean().optional(), steer:z.boolean().optional(), human:z.boolean().optional(), questions:z.array(question).optional(),
  outputLengths:z.record(z.string(),count).optional(), exitCodes:z.record(z.string(),z.int()).optional(), outputs: z.record(z.string(), z.string()).optional(), role: z.enum(["user", "assistant", "tool"]), text: z.string(), meta: historyMeta.optional() })
const detail = z.strictObject({ kind: z.literal("detail"), session, messages: z.array(item), next: count.nullable(),
  live: ExternalLive.optional(), files: z.array(ExternalFileChange).optional(),
  revision: id.optional(), replaceFrom: count.optional(), tokens: count.optional(), clearedAt: z.array(count).optional(), priorIds: z.array(id).optional(), copyAt: count.optional() })
export const ExternalAgent = z.strictObject({
  nativeId: id, parentId: id, name: z.string(), role: z.string().optional(), model: z.string().optional(),
  status: z.enum(["running", "completed", "stopped", "failed", "missing"]),
  startedAt: count.optional(), endedAt: count.optional(), operations: count, tokens: count.optional(),
})
export type ExternalAgent = z.infer<typeof ExternalAgent>
const change = z.strictObject({ path: id, entry: id, action: z.enum(["add", "remove", "unchanged", "conflict"]) })
const status = z.strictObject({ driver: target, mcp: z.boolean(), skill: z.boolean(), statusLine: z.boolean(), extension: z.boolean() })
const adminReply = <T extends z.ZodObject>(detail: T) => z.strictObject({
  type: z.literal("provider.admin.result"), requestId: id,
  result: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("error"), code: id }),
    z.strictObject({ kind: z.literal("ok") }),
    z.strictObject({ kind: z.literal("list"), providers: z.array(profile),
      routes: z.array(z.strictObject({ ...route, enabled: z.boolean(), network: ProviderNetwork, hasCredential: z.boolean() })),
      templates: z.array(z.strictObject({
      id, name: id, protocol: ApiProtocol, baseUrl: endpoint, models: z.array(id), defaultDriver: Driver.optional(),
    })) }),
    inspection.extend({ kind: z.literal("inspection") }),
    z.strictObject({ kind: z.literal("plan"), ...install, command: id, location: id, latest: id.nullable() }),
    job,
    z.strictObject({ kind: z.literal("exit"), region: id.nullable(), ip: id.nullable(), allowed: z.boolean() }),
    z.strictObject({ kind: z.literal("catalog"), ...route, models: z.array(model), defaultModel: id.optional(),
      source: id, updatedAt: count, acpProvidesModels: z.boolean().optional(), httpStatus: count.optional(), authorized: z.boolean().nullable(),
      modelListed: z.boolean().nullable(), modelUsable: z.null() }),
    z.strictObject({ kind: z.literal("history"), sessions: z.array(session), next: count.nullable() }),
    detail,
    z.strictObject({ kind: z.literal("subagents"), rootId: id, agents: z.array(ExternalAgent),
      updates: z.array(z.strictObject({ revision: id, replaceFrom: count, detail })) }),
    z.strictObject({ kind: z.literal("takeover"), receipt: z.union([Receipt, ReceiptError]) }),
    UsageReport,
    z.strictObject({ kind: z.literal("integrations"), targets: z.array(status) }),
    z.strictObject({ kind: z.literal("integrationUpdates"), revision: id, fingerprint: id,
      targets: z.array(z.strictObject({ driver: target, entries: z.array(id), skipped: z.array(id) })) }),
    z.strictObject({ kind: z.literal("preview"), revision: id, changes: z.array(change) }),
    z.strictObject({ kind: z.literal("applied"), transactionId: z.uuid().nullable(), changes: z.array(change) }),
  ]),
})
export const ProviderAdminResult = adminReply(detail)
// Raw checklist, delivery and follow-up metadata is desktop-admin only.
// Phones negotiate the projected turn fields separately.
const desktopReply = adminReply(detail.extend({ positions:z.array(count).optional(), messages: z.array(item.extend({
  plan: z.strictObject({ intro: z.string().optional(), current: count.optional() }).optional(),
  deliveries: z.array(delivery.extend({slot:count})).optional(), followUp: followUp.optional(),
})) }))
export function parseDesktopAdminReply(value: unknown) {
  return desktopReply.parse(value)
}
export type ProviderAdminResult = z.infer<typeof desktopReply>
export type AdminResult = ProviderAdminResult["result"]
