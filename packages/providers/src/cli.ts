import type { Command, LaunchPort, ProbePort, ProbeResult } from "./ports.ts";

export interface Model {
  id: string;
  label: string;
  efforts: string[];
}

export interface ModelProfile<Mode extends string> {
  id: string;
  alias: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  permissionMode?: Mode;
}

const aliasKey = (value: string) => value.replace(/\s/gu, "").toLowerCase();

export function resolveProfile<M extends string>(profiles: readonly ModelProfile<M>[], name: string) {
  const profile = profiles.find(p => p.id === name)
    ?? profiles.find(p => aliasKey(p.alias) === aliasKey(name));
  if (!profile) throw new Error(`Unknown model profile: ${name}`);
  return profile;
}

export interface Environment {
  home: string;
  stateDir: string;
}

export interface LaunchOptions<M extends string> extends Environment {
  cwd: string;
  resumeSessionId?: string;
  profile?: ModelProfile<M>;
  apiKeyRef?: string;
  baseUrl?: string;
}

export interface LaunchSpec extends Command {
  secret?: { ref: string; envKey: string };
}

// Only the host receives a resolved secret. The plan stays usable as JSON.
export async function startProvider({ secret, ...command }: LaunchSpec, port: LaunchPort) {
  if (secret) {
    const value = await port.resolveSecret(secret.ref);
    command.env = { ...command.env, [secret.envKey]: value };
  }
  return port.start(command);
}

export interface Health {
  installed: boolean;
  version: string | null;
  loggedIn: boolean | null;
}

export async function probe(
  port: ProbePort,
  cli: Omit<Command, "args">,
  statusArgs: string[],
  login: (result: ProbeResult) => boolean | null,
): Promise<Health> {
  const version = await port.run({ ...cli, args: ["--version"] });
  if (!version) return { installed: false, version: null, loggedIn: null };
  const status = await port.run({ ...cli, args: statusArgs });
  return {
    installed: true,
    version: version.exitCode === 0 ? version.stdout.trim() : null,
    loggedIn: status && login(status),
  };
}
