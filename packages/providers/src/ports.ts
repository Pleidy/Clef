import type { Driver } from "@clef/contracts";

export interface Command {
  bin: Driver;
  secretEnvKey?: string;
  cwd: string;
  args: string[];
  env: Record<string, string>;
}

export interface ProcessPort {
  readonly pid?: number;
  readonly stderr?: string;
  readonly exit?: Promise<number | null>;
  writeStdin(jsonLine: string): Promise<void>;
  readonly stdout: AsyncIterable<string>;
}

export interface LaunchPort {
  resolveSecret(ref: string): Promise<string>;
  start(command: Command): Promise<ProcessPort>;
}

export interface ProviderKeys {
  reference(routeId: string): string | undefined;
  resolveSecret: LaunchPort["resolveSecret"];
}

export interface ProbeResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ProbePort {
  // null means the executable is absent. Keep stdout/stderr local to the probe.
  run(command: Command): Promise<ProbeResult | null>;
}
