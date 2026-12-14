import { z } from "zod"
import { count, id } from "./common.ts"
import { ApiProtocol, Driver } from "./provider.ts"
import { Receipt, ReceiptError } from "./command.ts"
import { UsageReport } from "./provider-usage.ts"

const endpoint = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value)
  return !url.username && !url.password && !url.search && !url.hash
})
const regions = z.array(z.string().regex(/^[A-Za-z]{2}$/))
export const ProviderNetwork = z.strictObject({
  mode: z.enum(["direct", "system", "proxy"]),
  proxyUrl: endpoint.refine(value => new URL(value).pathname === "/").optional(),
  exitCheck: z.strictObject({ enabled: z.boolean(), allowedRegions: regions, blockedRegions: regions }).optional(),
}).refine(n => n.mode !== "proxy" || n.proxyUrl !== undefined)
export type ProviderNetwork = z.infer<typeof ProviderNetwork>

const authMode = z.enum(["oauth", "native_env", "gateway"])
const method = z.enum(["npm", "homebrew", "script"])
const native = Driver.extract(["codex", "claude", "agy"])
const target = Driver.extract(["codex", "claude", "opencode", "pi", "agy", "dsh"])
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
        "preventSleep","idleSleep","workspaceConflictPolicy","worktreeRoot","codexHistoryRoots","relay","shortcut","muted","onboarded","pairedPhones","remoteControl"]),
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
    z.strictObject({ kind: z.literal("detail"), ...historyKey, offset: count.optional(), limit: count.optional() }),
    z.strictObject({ kind: z.literal("takeover"), driver: native.exclude(["agy"]), nativeId: id, runId: id, prompt: id }),
    z.strictObject({ kind: z.literal("usage"), runId: id.optional(), attemptId: id.optional(), routeId: id.optional() }),
    z.strictObject({ kind: z.literal("integrations") }),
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
  driver: Driver, installed: z.boolean(), version: id.nullable(), source: method.nullable(),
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
  writer: z.enum(["tui", "headless", "desktop", "unknown"]).nullable(),
  sessionId: id.optional(),
})
export type NativeHistorySession = z.infer<typeof session>
const item = z.strictObject({ role: z.enum(["user", "assistant", "tool"]), text: z.string() })
const change = z.strictObject({ path: id, entry: id, action: z.enum(["add", "remove", "unchanged", "conflict"]) })
const status = z.strictObject({ driver: target, mcp: z.boolean(), skill: z.boolean(), statusLine: z.boolean(), extension: z.boolean() })
export const ProviderAdminResult = z.strictObject({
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
    z.strictObject({ kind: z.literal("exit"), region: id.nullable(), allowed: z.boolean() }),
    z.strictObject({ kind: z.literal("catalog"), ...route, models: z.array(model), defaultModel: id.optional(),
      source: id, updatedAt: count, httpStatus: count.optional(), authorized: z.boolean().nullable(),
      modelListed: z.boolean().nullable(), modelUsable: z.null() }),
    z.strictObject({ kind: z.literal("history"), sessions: z.array(session), next: count.nullable() }),
    z.strictObject({ kind: z.literal("detail"), session, messages: z.array(item), next: count.nullable() }),
    z.strictObject({ kind: z.literal("takeover"), receipt: z.union([Receipt, ReceiptError]) }),
    UsageReport,
    z.strictObject({ kind: z.literal("integrations"), targets: z.array(status) }),
    z.strictObject({ kind: z.literal("preview"), revision: id, changes: z.array(change) }),
    z.strictObject({ kind: z.literal("applied"), transactionId: z.uuid().nullable(), changes: z.array(change) }),
  ]),
})
export type ProviderAdminResult = z.infer<typeof ProviderAdminResult>
export type AdminResult = ProviderAdminResult["result"]
