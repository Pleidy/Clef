import { apiBase, cliRoute } from "../direct/routes.ts";
import { keyEnv, proxyName, type DriverLaunch, type DriverOptions } from "../exec/launch.ts";
import { acp } from "../antigravity/acp.ts";

function buildLaunch(options: DriverOptions): DriverLaunch {
  const { cwd, home, stateDir, proxy, profile, version } = options;
  cliRoute("opencode", "acp", proxy);
  const v2 = Number(version?.split(".")[0]) >= 2;
  const mode = profile?.permissionMode ?? "full-access";
  const rules = mode === "full-access" ? { "*": "allow" } : mode === "ask" ? { "*": "ask" }
    : { "*": "deny", read: "allow", glob: "allow", grep: "allow", list: "allow" };
  const agent = mode === "read-only" || mode === "plan" ? "plan" : "build";
  const permissions = Object.entries(rules).map(([action, effect]) => ({ action, effect, resource: "*" }));
  const config: Record<string, unknown> = v2
    ? { permissions, agents: { [agent]: { permissions } } }
    : { permission: rules, agent: { [agent]: { permission: rules } } };
  if (proxy) {
    const { protocol } = proxy.driver;
    const sdk = { "openai-chat": "openai-compatible", "openai-responses": "openai", anthropic: "anthropic" }[protocol];
    const apiKey = `{env:${keyEnv}}`;
    const base = apiBase(proxy.baseUrl, protocol);
    const settings = { baseURL: protocol === "anthropic" ? base + "/v1" : base, apiKey,
      ...(protocol === "anthropic" && proxy.credentialType === "bearer" && { headers: { Authorization: "Bearer " + apiKey } }) };
    config[v2 ? "providers" : "provider"] = { [proxyName(proxy)]: {
      name: proxy.providerId, env: [keyEnv], models: { [proxy.model]: { name: proxy.model } },
      ...(v2 ? { package: "@opencode/ai/providers/" + sdk, settings } : { npm: "@ai-sdk/" + sdk, options: settings }),
    } };
    config.model = proxyName(proxy) + "/" + proxy.model;
  } else if (profile?.model) config.model = profile.model;
  return { bin: "opencode", args: ["acp", "--cwd", cwd], cwd, env: {
    HOME: home, ...(proxy && { XDG_DATA_HOME: stateDir, XDG_CONFIG_HOME: stateDir, XDG_CACHE_HOME: stateDir }),
    OPENCODE_DISABLE_AUTOUPDATE: "true", OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
  }, ...(proxy && { secret: { ref: proxy.apiKeyRef, envKey: keyEnv } }) };
}

export const opencode = { ...acp("opencode"), buildLaunch };
