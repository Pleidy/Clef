import { splitAgyModel } from "@clef/product";
import { orderedEfforts } from "../efforts.ts";
import type { CatalogModel } from "@clef/contracts";
import { cliRoute } from "../direct/routes.ts";
import type { DriverLaunch, DriverOptions } from "../exec/launch.ts";
import { acp } from "../acp/session.ts";

function buildLaunch(options: DriverOptions, transport: "acp" | "exec" = "acp"): DriverLaunch {
  const { home, cwd, proxy, apiKeyRef } = options;
  cliRoute("agy", transport, proxy);
  const mode = options.profile?.permissionMode ?? "full-access";
  if (mode !== "full-access" && mode !== (transport === "exec" ? "plan" : "ask")) throw new Error("permission-unsupported");
  const args = ["acp", "--stdio", "--disable-telemetry", "--log-file", "/dev/stderr"];
  if (mode === "full-access") args.push("--dangerously-skip-permissions");
  return { bin: "agy", args, cwd,
    env: { HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
    ...(apiKeyRef && { secret: { ref: apiKeyRef, envKey: "GEMINI_API_KEY" } }) };
}

function listModels(output: string) {
  const models = new Map<string, CatalogModel>();
  for (const line of output.trim().split(/\r?\n/)) {
    const [id, title] = line.trim().replace(/^[*•]\s+/, "").split(/\t+/, 2);
    const wire = id.split(/\s+/)[0];
    if (!/^[\w.:/-]+$/.test(wire) || /^(id|models?|available)$/i.test(wire)) continue;
    const { model, effort } = splitAgyModel(wire);
    const label = (effort ? title?.replace(/\s*\([^()]+\)$/, "") : title) || model;
    const entry = models.get(model) ?? { id: model, label, efforts: [] as string[] };
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
    models.set(model, entry);
  }
  return [...models.values()].map(m => ({ ...m, efforts: orderedEfforts(m.efforts) }));
}

// agy 1.5.32 also sends end_turn on gateway rejection. Ignore title failures and retries.
function checkEndTurn(text: string, stderr?: string) {
  const code = stderr?.match(/\] agent executor error: generating and executing: request failed \(code (\d{3})\):/)?.[1];
  if (code) return { completed: false, summary: "agy 网关请求失败（HTTP " + code + "）" };
  if (stderr?.includes("] failed to construct executor: plan model not specified; you must specify a valid model")) {
    return { completed: false, summary: "agy 未指定有效模型，无法启动执行器" };
  }
  if (!text.trim() || /\n⚠ [^\n]+\n$/.test(text)) return { completed: null, summary: "结果待核对" };
}

export const agy = { ...acp("agy"), buildLaunch, listModels, checkEndTurn };
