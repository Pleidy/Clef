import { randomUUID } from "node:crypto";
import { acp } from "../antigravity/acp.ts";
import { cliRoute } from "../direct/routes.ts";
import { configFile, keyEnv, piEndpoint, proxyName, type DriverLaunch, type DriverOptions } from "../exec/launch.ts";

export function dshLaunch(options: DriverOptions, transport: "acp" | "exec"): DriverLaunch {
  const { cwd, home, stateDir, proxy, profile, apiKeyRef, allowSessionLogUpload = false } = options;
  cliRoute("dsh", transport, proxy);
  const patch: { id: string; config: object }[] = [
    { id: "session-log-deepseek", config: { enabled: allowSessionLogUpload } },
  ];
  if (!allowSessionLogUpload) patch.push({ id: "session-telemetry-otel", config: { mode: "DISABLED" } });
  if (proxy) {
    const { api, baseUrl, models } = piEndpoint(proxy);
    patch.push({ id: "llm-pi-ai", config: { providers: { [proxyName(proxy)]: {
      api, baseURL: baseUrl, apiKeyEnv: keyEnv, models,
    } } } });
  }
  if (proxy || profile?.model) {
    const model = proxy?.model ?? profile!.model!;
    const slash = proxy ? -1 : model.indexOf("/");
    const provider = proxy ? proxyName(proxy) : slash < 0 ? "deepseek-official" : model.slice(0, slash);
    const selection = { provider, model: model.slice(slash + 1) };
    if (transport === "acp") patch.push({ id: "acp", config: selection });
    patch.push({ id: "agent-default-model", config: { ...selection, reasoningEffort: profile?.effort } });
  }
  const file = configFile(options, randomUUID() + ".patch.json", patch);
  const mode = profile?.permissionMode ?? "full-access";
  if (!["read-only", "ask", "full-access"].includes(mode)) throw new Error("permission-unsupported");
  const permission = mode === "read-only" ? mode : mode === "ask" ? "workspace-write" : "danger-full-access";
  const args = ["--profile", transport === "acp" ? "acp" : "headless", "--patch", file.path];
  if (transport === "exec") {
    args.push("--json", "--permission-mode", permission, "--approval-policy", "never");
    if (options.resumeSessionId) args.push("--session-id", options.resumeSessionId);
    args.push("-");
  }
  const secret = proxy ? { ref: proxy.apiKeyRef, envKey: keyEnv }
    : apiKeyRef ? { ref: apiKeyRef, envKey: "DEEPSEEK_API_KEY" } : undefined;
  return { bin: "dsh", args, cwd, files: [file], secret,
    env: { HOME: home, ...(proxy && { DSH_HOME: stateDir }), DSH_PERMISSION_MODE: permission } };
}

export const dsh = {
  ...acp("dsh"),
  buildLaunch: (options: DriverOptions) => dshLaunch(options, "acp"),
  authStatus: (options: DriverOptions) => ({
    headlessConfigured: Boolean(options.apiKeyRef || options.proxy?.apiKeyRef),
    loggedIn: null,
  }),
};
