import { probe, type Environment, type LaunchOptions, type LaunchSpec, type Model } from "../cli.ts";
import type { ProbePort, ProbeResult } from "../ports.ts";
import { createClaudeParser } from "./parser.ts";
import { orderedEfforts } from "../efforts.ts";

const modes = {
  "full-access": "bypassPermissions",
  ask: "default",
  plan: "plan",
  "read-only": "plan",
  acceptEdits: "acceptEdits",
  dontAsk: "dontAsk",
  auto: "auto",
} as const;

export type ClaudeOptions = LaunchOptions<keyof typeof modes> & { proxyEnv?: Record<string, string> };

function login(result: ProbeResult): boolean | null {
  try {
    const status = JSON.parse(result.stdout);
    return typeof status.loggedIn === "boolean" ? status.loggedIn : null;
  } catch {
    return null;
  }
}

interface CachedModel {
  id: string;
  name?: string;
  runtime?: { effort_levels?: string[] };
  thinking?: { effort_options?: { id: string }[] };
}

type Alias = { default?: string; per_provider?: Record<string, string> };
function listModels(cache?: { catalog: { config: { models: CachedModel[]; provider_alias_targets?: Record<string, Alias> } } },
  provider?: string): Model[] {
  const models = new Map<string, Model>();
  for (const m of cache?.catalog.config.models ?? []) {
    const efforts = m.runtime?.effort_levels ?? m.thinking?.effort_options?.map(x => x.id) ?? [];
    models.set(m.id, { id: m.id, label: m.name ?? m.id, efforts: orderedEfforts(efforts) });
  }
  for (const id of ["opus", "sonnet", "haiku"]) {
    const alias = cache?.catalog.config.provider_alias_targets?.[id];
    const target = (provider && alias?.per_provider?.[provider]) || alias?.default;
    if (!models.has(id)) models.set(id, { id, label: id, efforts: target ? models.get(target)?.efforts ?? [] : [] });
  }
  return [...models.values()];
}

const env = ({ home, stateDir }: Environment) => ({ HOME: home, CLAUDE_CONFIG_DIR: stateDir });

function settings(proxyEnv?: Record<string, string>, fastMode?: boolean) {
  return proxyEnv || fastMode !== undefined ? ["--settings", JSON.stringify({ fastMode, env: proxyEnv })] : [];
}

function buildLaunch(options: ClaudeOptions): LaunchSpec {
  const { cwd, apiKeyRef, profile, resumeSessionId } = options;
  const mode = profile?.permissionMode ?? "full-access";
  if (!Object.hasOwn(modes, mode)) throw new Error(`Unsupported Claude permission mode: ${mode}`);
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--include-partial-messages", "--permission-prompt-tool", "stdio",
    "--permission-mode", modes[mode],
  ];
  if (mode === "read-only") args.push("--tools", "Read,Grep,Glob");
  if (resumeSessionId) args.push("--resume", resumeSessionId);
  if (profile?.model) args.push("--model", profile.model);
  if (profile?.effort) args.push("--effort", profile.effort);
  args.push(...settings(options.proxyEnv, profile?.fast));
  return {
    bin: "claude", args, cwd, env: {
      ...(apiKeyRef ? env(options) : { HOME: options.home }),
      ...(options.baseUrl && { ANTHROPIC_BASE_URL: options.baseUrl }),
    },
    ...(apiKeyRef && { secret: { ref: apiKeyRef, envKey: "ANTHROPIC_API_KEY" } }),
  };
}

export const claude = {
  id: "claude", settings,
  capabilities: {
    transport: "stream-json", resume: "--resume", interrupt: "interrupt",
    approvals: "interactive", questions: true, subagents: "observe", usage: true,
    permissionModes: Object.keys(modes), defaultPermissionMode: "full-access",
    models: "cache/model-catalog", profileFields: ["model", "effort", "fast", "permissionMode"],
  },
  listModels, login,
  permissionMode: (native: string) => Object.entries(modes).find(([, value]) => value === native)?.[0],
  health: (port: ProbePort, context: Environment) =>
    probe(port, { bin: "claude", cwd: context.home, env: env(context) }, ["auth", "status"], login),
  buildLaunch,
  initialize: () => ({ type: "control_request", request_id: "initialize", request: { subtype: "initialize" } }),
  startTurn: (sessionId: string, turnId: string, prompt: string) => ({
    type: "user", uuid: turnId, session_id: sessionId, parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "text", text: prompt }] },
  }),
  interrupt: (turnId: string) => ({
    type: "control_request", request_id: `interrupt:${turnId}`,
    request: { subtype: "interrupt", reason: "interrupt", cancel_queued: true },
  }),
  createParser: createClaudeParser,
} as const;
