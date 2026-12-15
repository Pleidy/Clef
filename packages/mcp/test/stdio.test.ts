import { PassThrough } from "node:stream";
import { once } from "node:events";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { systemClock, type Engine } from "@clef/client-runtime";
import { expect, it, vi } from "vitest";
import { createServer } from "../src/server.ts";

it("serves stdio JSON-RPC, keeps heartbeats out of results and cancels only the subscription", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const stopped = vi.fn();
  const engine: Engine = {
    call: vi.fn(), acknowledge: vi.fn(),
    async *subscribe(_, signal) {
      await new Promise<void>(resolve => {
        finish = resolve;
        signal.addEventListener("abort", () => { stopped(); resolve(); });
      });
      yield { cursor: { host: "h", stream: "r", generation: 1, seq: 7 }, pending: 2, expired: true };
    },
  };
  const input = new PassThrough(), output = new PassThrough();
  const server = createServer(engine, systemClock);
  await server.connect(new StdioServerTransport(input, output));
  const send = (method: string, params: object, id?: number) =>
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const next = async () => JSON.parse(String((await once(output, "data"))[0]));
  const frames: string[] = [];
  output.on("data", chunk => frames.push(String(chunk)));
  try {
    const init = next();
    send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }, 1);
    expect((await init).result.serverInfo.name).toBe("clef");
    send("notifications/initialized", {});
    const progress = next();
    send("tools/call", { name: "agent_wait", arguments: { run_id: "r", json: true }, _meta: { progressToken: 0 } }, 2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await progress).toMatchObject({ method: "notifications/progress", params: { progressToken: 0, progress: 30 } });
    const result = next();
    finish();
    const text = (await result).result.content[0].text;
    expect(text.split("\n")).toHaveLength(1);
    expect(JSON.parse(text)).toEqual({ pending: 2, next: { host: "h", stream: "r", generation: 1, seq: 7 } });
    send("tools/call", { name: "agent_wait", arguments: { attempt_id: "a" } }, 3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(frames).toHaveLength(3);
    send("notifications/cancelled", { requestId: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toHaveBeenCalledOnce();
    expect(engine.call).not.toHaveBeenCalled();
    const invalid = next();
    send("tools/call", { name: "missing", arguments: { json: true } }, 4);
    expect(JSON.parse((await invalid).result.content[0].text)).toMatchObject({ state: "error", code: "invalid-arguments" });
  } finally {
    await server.close();
    vi.useRealTimers();
  }
});
