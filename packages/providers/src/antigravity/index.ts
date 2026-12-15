import { splitAgyModel } from "@clef/product";
import { orderedEfforts } from "../efforts.ts";
import type { CatalogModel } from "@clef/contracts";
import { cliRoute } from "../direct/routes.ts";
import type { DriverLaunch, DriverOptions } from "../exec/launch.ts";
import { acp } from "./acp.ts";

function buildLaunch(options: DriverOptions, transport: "acp" | "exec" = "acp"): DriverLaunch {
  const { home, cwd, proxy, apiKeyRef } = options;
  cliRoute("agy", transport, proxy);
  const mode = options.profile?.permissionMode ?? "full-access";
  if (mode !== "full-access" && mode !== (transport === "exec" ? "plan" : "ask")) throw new Error("permission-unsupported");
  const args = ["acp", "--stdio", "--disable-telemetry"];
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

export const agy = { ...acp("agy"), buildLaunch, listModels };
