import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { guard } from "./guard.ts";
import { cliRoute } from "../direct/routes.ts";
import { configFile, keyEnv, piEndpoint, proxyName, type DriverLaunch, type DriverOptions } from "../exec/launch.ts";

export function piLaunch(options: DriverOptions, transport: "rpc" | "exec"): DriverLaunch {
  const { home, cwd, stateDir, proxy, profile, resumeSessionId } = options;
  cliRoute("pi", transport, proxy);
  const mode = profile?.permissionMode ?? "full-access";
  if (!["read-only", "ask", "full-access"].includes(mode)) throw new Error("permission-unsupported");
  const args = transport === "rpc" ? ["--mode", "rpc"] : ["--mode", "json", "--print"];
  const launch: DriverLaunch = { bin: "pi", cwd, args, env: { HOME: home } };
  if (proxy) {
    const dir = join(stateDir, randomUUID());
    launch.env.PI_CODING_AGENT_DIR = dir;
    args.push("--session-dir", join(stateDir, "sessions"));
    const provider = proxyName(proxy);
    const endpoint = { ...piEndpoint(proxy), apiKey: "$" + keyEnv,
      ...(proxy.credentialType === "bearer" && { authHeader: true }) };
    launch.files = [configFile({ ...options, stateDir: dir }, "models.json", { providers: { [provider]: endpoint } })];
    launch.secret = { ref: proxy.apiKeyRef, envKey: keyEnv };
    args.push("--model", provider + "/" + proxy.model);
  } else if (profile?.model) args.push("--model", profile.model);
  if (profile?.effort) args.push("--thinking", profile.effort);
  if (resumeSessionId) args.push("--session", resumeSessionId);
  if (profile?.permissionMode === "read-only") args.push("--tools", "read,grep,find,ls");
  if (profile?.permissionMode === "ask" && transport === "rpc") {
    const path = join(stateDir, randomUUID() + ".approval.mjs");
    (launch.files ??= []).push({ path, content: guard });
    args.push("-e", path);
  }
  return launch;
}
