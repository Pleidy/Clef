import { cliName, productVersion } from '@clef/product'
import { probe, type Environment, type LaunchOptions, type LaunchSpec, type Model } from "../cli.ts";
import type { ProbePort, ProbeResult } from "../ports.ts";
import { createCodexParser } from "./parser.ts";

const modes = {
  "full-access": {
    sandbox: "danger-full-access", sandboxPolicy: { type: "dangerFullAccess" },
    approvalPolicy: "never",
  },
  ask: {
    sandbox: "workspace-write", sandboxPolicy: { type: "workspaceWrite" }, approvalPolicy: "on-request",
  },
  "read-only": {
    sandbox: "read-only", sandboxPolicy: { type: "readOnly" }, approvalPolicy: "never",
  },
} as const;

export type CodexOptions = LaunchOptions<keyof typeof modes>;

function permission({ profile }: CodexOptions) {
  const mode = profile?.permissionMode ?? "full-access";
  if (!Object.hasOwn(modes, mode)) throw new Error(`Unsupported Codex permission mode: ${mode}`);
  return modes[mode];
}

function login(result: ProbeResult) {
  const status = [result.stdout, result.stderr].join("\n");
  if (result.exitCode === 0 && /^\s*(logged in|api[ -]key configured)\b/im.test(status)) return true;
  if (/not (logged|signed) in|no credentials|login required/i.test(status)) return false;
  return null;
}

interface CachedModel {
  slug: string;
  display_name?: string;
  visibility: string;
  supported_reasoning_levels?: { effort: string }[];
}

function listModels(cache: CachedModel[] | { models: CachedModel[] }): Model[] {
  return (Array.isArray(cache) ? cache : cache.models)
    .filter(m => m.visibility === "list")
    .map(m => ({ id: m.slug, label: m.display_name ?? m.slug,
      efforts: (m.supported_reasoning_levels ?? []).map(x => x.effort) }));
}

const env = ({ home, stateDir }: Environment) => ({ HOME: home, CODEX_HOME: stateDir });

function buildLaunch(options: CodexOptions): LaunchSpec {
  permission(options);
  const { cwd, apiKeyRef } = options;
  const args = ["app-server", "--stdio"];
  // The Responses driver reads the key by environment variable name.
  if (apiKeyRef) {
    // Codex 0.177.3 otherwise persists the injected key in shell_snapshots/*.sh.
    args.push("--disable", "shell_snapshot");
    const provider = "model_providers.clef";
    if (options.baseUrl) args.push("-c", `${provider}.base_url=${JSON.stringify(options.baseUrl)}`);
    for (const setting of [
      'model_provider="clef"', `${provider}.name="clef"`,
      `${provider}.env_key="OPENAI_API_KEY"`,
      `${provider}.requires_openai_auth=false`, `${provider}.wire_api="responses"`,
    ]) args.push("-c", setting);
  }
  return {
    bin: "codex", args, cwd, env: env(options),
    ...(apiKeyRef && { secret: { ref: apiKeyRef, envKey: "OPENAI_API_KEY" } }),
  };
}

function threadParams(options: CodexOptions) {
  const { cwd, profile, resumeSessionId } = options;
  const { approvalPolicy, sandbox } = permission(options);
  return {
    cwd, approvalPolicy, sandbox, approvalsReviewer: "user",
    ...(resumeSessionId && { threadId: resumeSessionId }),
    ...(profile?.model && { model: profile.model }),
  };
}

function openThread(options: CodexOptions) {
  const method = options.resumeSessionId ? "thread/resume" : "thread/start";
  return { id: method, method, params: {
    ...threadParams(options), ...(options.resumeSessionId && { excludeTurns: true }),
  } };
}

function startTurn(options: CodexOptions, sessionId: string, turnId: string, prompt: string) {
  const { approvalPolicy, sandboxPolicy } = permission(options);
  const { model, effort, fast } = options.profile ?? {};
  return { id: `turn/start:${turnId}`, method: "turn/start", params: {
    threadId: sessionId, clientUserMessageId: turnId,
    input: [{ type: "text", text: prompt, text_elements: [] }],
    approvalPolicy, approvalsReviewer: "user", sandboxPolicy,
    ...(model && { model }), ...(effort && { effort }),
    ...(fast !== undefined && { serviceTier: fast ? "fast" : "default" }),
  } };
}

export const codex = {
  id: "codex",
  capabilities: {
    transport: "app-server", resume: "thread/resume", interrupt: "turn/interrupt",
    approvals: "interactive", questions: true, subagents: "observe", usage: true,
    permissionModes: Object.keys(modes), defaultPermissionMode: "full-access",
    models: "models_cache.json", profileFields: ["model", "effort", "fast", "permissionMode"],
  },
  listModels, login,
  health: (port: ProbePort, context: Environment) =>
    probe(port, { bin: "codex", cwd: context.home, env: env(context) }, ["login", "status"], login),
  buildLaunch,
  initialize: () => ({ id: "initialize", method: "initialize", params: {
    clientInfo: { name: cliName, version: productVersion }, capabilities: { experimentalApi: true },
  } }),
  initialized: () => ({ method: "initialized" }),
  threadParams, openThread, startTurn,
  interrupt: (sessionId: string, turnId: string) => ({
    id: `turn/interrupt:${turnId}`, method: "turn/interrupt", params: { threadId: sessionId, turnId },
  }),
  createParser: createCodexParser,
} as const;
