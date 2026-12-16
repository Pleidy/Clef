import { acp, geminiAuthError, geminiInitialize, geminiUpgrade } from "../acp/session.ts";
import { cliRoute } from "../direct/routes.ts";
import type { DriverLaunch, DriverOptions } from "../exec/launch.ts";

const unsupported = "该版本不支持 ACP";

function acpArgs(help: string) {
  const flags = help.split(/\s+/);
  const flag = ["--acp", "--experimental-acp"].find(arg => flags.includes(arg));
  return flag ? [flag] : [];
}

function buildLaunch({ cwd, home, proxy, profile, apiKeyRef, acpArgs }: DriverOptions): DriverLaunch {
  cliRoute("gemini", "acp", proxy);
  const mode = profile?.permissionMode ?? "full-access";
  if (mode !== "ask" && mode !== "full-access") throw new Error("permission-unsupported");
  if (!acpArgs?.length) throw new Error(unsupported);
  const args = [...acpArgs, "--approval-mode", mode === "ask" ? "default" : "yolo"];
  if (profile?.model) args.push("--model", profile.model);
  return { bin: "gemini", args, cwd, env: { HOME: home },
    ...(apiKeyRef && { secret: { ref: apiKeyRef, envKey: "GEMINI_API_KEY" } }) };
}

export const gemini = { ...acp("gemini"), acpArgs, unsupported, upgrade: geminiUpgrade, authError: geminiAuthError, initialize: geminiInitialize, buildLaunch };
