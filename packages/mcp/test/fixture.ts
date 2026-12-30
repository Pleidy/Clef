import { fork } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdtempDisposableSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalEngine } from "@clef/client-runtime/local";
import type { Args, ToolName } from "@clef/client-runtime/orchestration";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";

export async function fixture(realTimeouts = false) {
  const { ProcessRegistry } = await import(new URL("../../host/src/ownership.ts", import.meta.url).href);
  const registry = new ProcessRegistry("mcp-tools");
  const dir = mkdtempDisposableSync(join(tmpdir(), "cn-mcp-"));
  const cwd = dir.path;
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  symlinkSync(process.execPath, join(cwd, "node"));
  for (const provider of ["codex", "claude"]) {
    copyFileSync(new URL("./provider.cjs", import.meta.url), join(cwd, provider));
    chmodSync(join(cwd, provider), 0o700);
  }
  const { mockExit, exitNetwork } = await import(new URL("../../engine/test/trace.ts", import.meta.url).href);
  const { url } = await mockExit();
  const child = fork(new URL("./engine.mjs", import.meta.url), [], {
    cwd, detached: true, execArgv: [], env: { TRACE_URL: url, EXIT_NETWORK: JSON.stringify(exitNetwork), ...(realTimeouts && { CLEF_TEST_TIMEOUTS: "real" }), PATH: cwd + ":/usr/bin:/bin", HOME: cwd, TMPDIR: cwd, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  registry.registerGroup(child.pid!);
  const exited = once(child, "exit");
  const [path] = await Promise.race([once(child, "message"),
    exited.then(() => { throw new Error("合成引擎启动失败"); })]);
  let client: Client;
  let server: ReturnType<typeof createServer>;
  async function connect() {
    await client?.close();
    await server?.close();
    server = createServer(new LocalEngine(path, "mcp"));
    client = new Client({ name: "clef-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
  }
  await connect();
  async function callText(name: ToolName, args: Args) {
    const response = await client.callTool({ name, arguments: { ...args, json: true } });
    const [{ text }] = response.content as { text: string }[];
    if (response.isError || text.includes("\n")) throw new Error(name + " " + text);
    return text;
  }
  return {
    cwd, read, connect, callText, local: new LocalEngine(path, "mcp"),
    async call(name: ToolName, args: Args = {}) {
      return JSON.parse(await callText(name, args));
    },
    async close() {
      await client.close();
      await server.close();
      if (existsSync(join(cwd, "pids"))) {
        for (const pid of new Set(read("pids").trim().split(/\s+/).map(Number))) registry.registerDetached(pid);
      }
      child.send("close");
      const [code] = await exited;
      const report = registry.sample();
      console.log(JSON.stringify(report));
      dir.remove();
      if (code || report.residualProcesses !== 0 || report.unknown.length) throw new Error("合成引擎未完全退出");
    },
  };
}
