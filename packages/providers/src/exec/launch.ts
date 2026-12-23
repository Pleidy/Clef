import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Driver } from "@clef/contracts";
import type { LaunchOptions, LaunchSpec } from "../cli.ts";
import { apiBase, type ProxyRoute } from "../direct/routes.ts";

export interface DriverOptions extends LaunchOptions<"full-access" | "ask" | "read-only" | "plan" | "acceptEdits" | "dontAsk" | "auto"> {
  proxy?: ProxyRoute;
  proxyEnv?: Record<string, string>;
  version?: string;
  acpArgs?: string[];
  geminiAuth?: "gemini-api-key" | "vertex-ai";
  allowSessionLogUpload?: boolean;
}
export interface DriverLaunch extends Omit<LaunchSpec, "bin"> {
  bin: Driver;
  files?: { path: string; content: string }[];
}

export async function startDriver<T extends object>({ files, secret, ...command }: DriverLaunch, port: {
  resolveSecret(ref: string): Promise<string>;
  start(command: Omit<DriverLaunch, "files" | "secret">): Promise<T>;
}) {
  async function clean() {
    for (const { path } of files ?? []) await rm(path, { force: true });
    if (command.bin === "pi" && command.env.PI_CODING_AGENT_DIR) {
      await rm(command.env.PI_CODING_AGENT_DIR, { recursive: true, force: true });
    }
  }
  try {
    for (const file of files ?? []) {
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.content, { mode: 0o600 });
    }
    if (secret) {
      command.secretEnvKey = secret.envKey;
      command.env = { ...command.env, [secret.envKey]: await port.resolveSecret(secret.ref) };
    }
    const child = await port.start(command);
    if (files && "exit" in child && child.exit instanceof Promise) {
      child.exit = child.exit.finally(clean);
    }
    return child;
  } catch (error) {
    await clean();
    throw error;
  }
}

export const keyEnv = "CLEF_PROVIDER_API_KEY";
export const proxyName = (proxy: ProxyRoute) => "clef-" + proxy.providerId;
export function piEndpoint(proxy: ProxyRoute) {
  const { protocol } = proxy.driver;
  const api = { "openai-chat": "openai-completions", "openai-responses": "openai-responses",
    anthropic: "anthropic-messages" }[protocol];
  return { api, baseUrl: apiBase(proxy.baseUrl, protocol), models: [{ id: proxy.model }] };
}
export function configFile(options: DriverOptions, name: string, data: unknown) {
  return { path: join(options.stateDir, name), content: JSON.stringify(data) };
}
