import type { Driver } from "@clef/contracts";
import type { ParserContext, ProviderEvent } from "../events.ts";
import { parseNdjson } from "../ndjson.ts";
import { buildLaunch, capabilities } from "./commands.ts";
import { startDriver, type DriverLaunch, type DriverOptions } from "./launch.ts";
import { createParser } from "./parser.ts";

export { buildDriverLaunch } from "./commands.ts";
export { startDriver, type DriverLaunch, type DriverOptions } from "./launch.ts";
export type { ImageInput } from "./turn.ts";

interface ExecPort {
  resolveSecret(ref: string): Promise<string>;
  // Send stdinText and EOF, and stop the owned process on abort.
  start(command: Omit<DriverLaunch, "files" | "secret">, stdinText: string, signal?: AbortSignal): Promise<{
    stdout: AsyncIterable<string>; exit: Promise<number | null>;
  }>;
}

async function* run(driver: Driver, options: DriverOptions & ParserContext, prompt: string,
                    port: ExecPort, signal?: AbortSignal): AsyncGenerator<ProviderEvent> {
  const { stdinText, ...launch } = buildLaunch(driver, options, prompt);
  const process = await startDriver(launch, {
    resolveSecret: ref => port.resolveSecret(ref),
    start: command => port.start(command, stdinText, signal),
  });
  const parser = createParser(driver, options);
  yield* parseNdjson(process.stdout, parser.receive);
  yield* parser.exit(await process.exit, signal?.aborted);
}

export const exec = { capabilities, buildLaunch, createParser, run };
