import { splitAgyModel } from "@clef/product";
import type { Driver, ProviderCapabilities } from "@clef/contracts";
import { claude, type ClaudeOptions } from "../claude/index.ts";
import { codex, type CodexOptions } from "../codex/index.ts";
import { gemini } from "../gemini/index.ts";
import { agy } from "../antigravity/index.ts";
import { opencode } from "../opencode/index.ts";
import { dshLaunch } from "../dsh/index.ts";
import { piLaunch } from "../pi/launch.ts";
import { apiBase, cliRoute } from "../direct/routes.ts";
import { proxyName, type DriverLaunch, type DriverOptions } from "./launch.ts";

export function buildDriverLaunch(driver: Driver, options: DriverOptions): DriverLaunch {
  const { proxy, profile } = options;
  switch (driver) {
    case "gemini": return gemini.buildLaunch(options);
    case "agy": return agy.buildLaunch(options);
    case "opencode": return opencode.buildLaunch(options);
    case "pi": return piLaunch(options, "rpc");
    case "dsh": return dshLaunch(options, "acp");
    case "codex": {
      cliRoute(driver, "app-server", proxy);
      const launch = codex.buildLaunch({ ...options, apiKeyRef: proxy?.apiKeyRef ?? options.apiKeyRef } as CodexOptions);
      if (proxy) {
        const base = apiBase(proxy.baseUrl, proxy.driver.protocol);
        launch.args.push("-c", "model_providers.clef.base_url=" + JSON.stringify(base),
          "-c", "model=" + JSON.stringify(proxy.model));
      }
      return launch;
    }
    case "claude": {
      cliRoute(driver, "stream-json", proxy);
      const launch = claude.buildLaunch({ ...options, apiKeyRef: proxy?.apiKeyRef ?? options.apiKeyRef,
        profile: proxy ? { ...profile, model: proxy.model } : profile } as ClaudeOptions);
      if (proxy) {
        launch.env.ANTHROPIC_BASE_URL = apiBase(proxy.baseUrl, proxy.driver.protocol);
        if (proxy.credentialType === "bearer") launch.secret!.envKey = "ANTHROPIC_AUTH_TOKEN";
      }
      return launch;
    }
  }
}

const modes: Record<Driver, string[]> = {
  gemini: [],
  codex: ["full-access", "read-only"], claude: claude.capabilities.permissionModes.filter(mode => mode !== "ask"), agy: ["full-access", "plan"],
  opencode: ["full-access", "read-only"], pi: ["full-access", "read-only"], dsh: ["full-access", "read-only"],
};

export function capabilities(routeId: string, driver: Driver, options: DriverOptions): ProviderCapabilities {
  const { proxy, profile } = options;
  const model = proxy?.model ?? profile?.model;
  return { routeId, route: cliRoute(driver, "exec", proxy),
    features: driver === "gemini" ? [] : ["resume", "interrupt", "usage"],
    streaming: ["pi", "agy", "claude"].includes(driver) ? "token" : "block",
    permissionModes: modes[driver], ...(model && { models: [model] }) };
}

export function buildLaunch(driver: Driver, options: DriverOptions, prompt: string) {
  const { cwd, proxy, profile, resumeSessionId } = options;
  const model = proxy?.model ?? profile?.model;
  const effort = profile?.effort;
  const mode = profile?.permissionMode ?? "full-access";
  if (!modes[driver].includes(mode)) throw new Error("该单轮执行端未提供所选权限模式");
  const launch = driver === "pi" ? piLaunch(options, "exec")
    : driver === "dsh" ? dshLaunch(options, "exec")
    : driver === "agy" ? agy.buildLaunch(options, "exec") : buildDriverLaunch(driver, options);
  let stdinText = prompt;
  switch (driver) {
    case "codex": {
      const args = ["exec", ...(resumeSessionId ? ["resume"] : []), "--json", "--skip-git-repo-check",
        ...launch.args.slice(2)];
      if (mode === "full-access") args.push("--dangerously-bypass-approvals-and-sandbox");
      else args.push("-c", 'sandbox_mode="read-only"', "-c", 'approval_policy="never"');
      if (model) args.push("-m", model);
      if (effort) args.push("-c", "model_reasoning_effort=" + JSON.stringify(effort));
      if (!proxy && profile?.fast !== undefined) args.push("-c", 'service_tier="' + (profile.fast ? "fast" : "default") + '"');
      if (resumeSessionId) args.push(resumeSessionId);
      launch.args = [...args, "-"];
      break;
    }
    case "claude":
      launch.args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
        ...launch.args.slice(launch.args.indexOf("--permission-mode"))];
      break;
    case "agy":
      launch.args = ["--print=", "--input-format", "stream-json", "--output-format", "stream-json", "--add-dir", cwd,
        ...(mode === "full-access" ? ["--dangerously-skip-permissions"] : ["--mode", "plan"])];
      if (resumeSessionId) launch.args.push("--conversation", resumeSessionId);
      // A catalog variant is a wire model ID, including when ACP falls back to exec.
      if (model && effort && splitAgyModel(model + "-" + effort).effort) {
        launch.args.push("--model", splitAgyModel(model).model + "-" + effort);
      } else {
        if (model) launch.args.push("--model", model);
        if (effort) launch.args.push("--effort", effort);
      }
      stdinText = JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: prompt }] } }) + "\n";
      break;
    case "opencode":
      launch.args = ["run", "--format", "json", "--dir", cwd, "--agent", mode === "read-only" ? "plan" : "build"];
      if (model) launch.args.push("-m", proxy ? proxyName(proxy) + "/" + model : model);
      if (effort) launch.args.push("--variant", effort);
      if (resumeSessionId) launch.args.push("-s", resumeSessionId);
      break;
  }
  return { ...launch, stdinText };
}
