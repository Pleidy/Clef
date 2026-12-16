import { collect } from "./collect.ts";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ApiProtocol, Driver, ProviderCapabilities } from "@clef/contracts";
import { buildDriverLaunch, driverId, driversForProtocol, exec, resolveRoute, startDriver,
  type SavedProvider } from "../src/index.ts";
import routes from "./fixtures/routes.json" with { type: "json" };
import clips from "./fixtures/exec.json" with { type: "json" };
import agy from "./fixtures/agy.authorized.json" with { type: "json" };

const options = { home: "home", stateDir: "state", cwd: "work", attemptId: "a1", turnId: "t1" };
const provider: SavedProvider = { id: "r1", name: "代理 A", protocol: "openai-chat", runMode: "proxy",
  baseUrl: "https://relay.example.com/gateway/v1", apiKeyRef: "ref", model: "m1", enabled: true, defaultDriver: "pi" };

it("resolves stable IDs ahead of aliases, excludes disabled providers and selects an enabled default", () => {
  const saved = [provider, { ...provider, id: "r2" }, { ...provider, id: "r3", name: "B", enabled: false }];
  expect(driverId("Antigravity")).toBe("agy");
  expect(driverId("OpenCode")).toBe("opencode");
  expect(() => resolveRoute(saved, "代理a")).toThrow(/r1、r2/);
  expect(() => resolveRoute(saved, "r3")).toThrow();
  expect(resolveRoute(saved, "r1")).toMatchObject({ driver: { id: "pi" } });
  expect(resolveRoute(saved, "r1", ["dsh", "codex"])).toMatchObject({ driver: { id: "dsh" } });
  expect(() => resolveRoute(saved, "r1", ["codex"])).toThrow();
  expect(resolveRoute([{ ...provider, runMode: "direct" }], "代理a")).toMatchObject({ kind: "direct" });
});

for (const protocol of ApiProtocol.options) {
  const saved = [{ ...provider, protocol }];
  const allowed = driversForProtocol(protocol);
  for (const id of Driver.options) {
    it(`${protocol} × ${id} matches the isolated CLI request matrix`, async () => {
      const requests = routes[(id + " " + protocol) as keyof typeof routes];
      const select = () => resolveRoute(saved, "r1", Driver.options, id);
      if (!requests) {
        expect(allowed).not.toContain(id);
        expect(select).toThrow();
        return;
      }
      const endpoint = { "openai-chat": "chat/completions", "openai-responses": "responses", anthropic: "messages" }[protocol];
      expect(requests.every(x => x.route === endpoint && x.authorized && x.model && x.stream)).toBe(true);
      expect(allowed).toContain(id);
      const proxy = select();
      if (proxy.kind !== "proxy") throw new Error("Expected proxy");
      const stateDir = await mkdtemp(join(tmpdir(), "provider-"));
      const opts = { ...options, proxy, stateDir };
      const launch = buildDriverLaunch(id, opts);
      const key = "test-value";
      const command = await startDriver(launch, { resolveSecret: async () => key, start: async c => c });
      expect(command.env[launch.secret!.envKey]).toBe(key);
      expect(JSON.stringify(launch)).not.toContain(key);
      expect(command.args.join(" ")).not.toContain(key);
      const proxyBase = protocol === "anthropic" ? "https://relay.example.com/gateway" : provider.baseUrl;
      const nativeApi = { "openai-chat": "openai-completions", "openai-responses": "openai-responses", anthropic: "anthropic-messages" }[protocol];
      if (id === "opencode") {
        const config = JSON.parse(command.env.OPENCODE_CONFIG_CONTENT);
        const sdk = { "openai-chat": "openai-compatible", "openai-responses": "openai", anthropic: "anthropic" }[protocol];
        expect(config.provider["clef-r1"]).toMatchObject({ npm: "@ai-sdk/" + sdk, options: { baseURL: provider.baseUrl } });
      }
      if (id === "codex") expect(command.args.join(" ")).toContain(proxyBase);
      if (id === "claude") expect(command.env.ANTHROPIC_BASE_URL).toBe(proxyBase);
      for (const { path } of launch.files ?? []) {
        const data = await readFile(path, "utf8");
        expect(data).toContain(proxyBase);
        expect(data).toContain(nativeApi);
        expect(data).not.toContain(key);
        await unlink(path);
      }
      if (id === "pi") await rmdir(command.env.PI_CODING_AGENT_DIR);
      await rmdir(stateDir);
      const caps = ProviderCapabilities.parse(exec.capabilities("r1", id, opts));
      expect(caps.route).toEqual({ kind: "proxy", driver: id, protocol, transport: "exec" });
      expect(caps.features).not.toContain("steer");
    });
  }
}

for (const id of Driver.options) {
  if (id === "gemini") {
    it("keeps Gemini on ACP", () => expect(() => exec.buildLaunch(id, options, "hi")).toThrow());
    continue;
  }
  const rows = id === "agy" ? agy.exec : clips[id].frames;
  const context = { ...options };
  const errors = {
    codex: { type: "turn.failed", error: { message: "failed" } },
    claude: { type: "result", subtype: "error", is_error: true, errors: ["failed"] },
    agy: clips.agy.frames[0],
    opencode: { type: "error", error: { data: { message: "failed" } } },
    pi: { type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "failed" } },
    dsh: { type: "error", message: "failed" },
  };
  async function run(frames: object[], code: number | null, aborted = false) {
    const body = frames.map(f => JSON.stringify(f)).join("\n");
    const signal = aborted ? AbortSignal.abort() : undefined;
    return collect(exec.run(id, context, "stdin only", {
      async resolveSecret() { throw new Error("unexpected key"); },
      async start(command, stdin, received) {
        expect(command.args.join(" ")).not.toContain("stdin only");
        expect(stdin).toContain("stdin only");
        expect(received).toBe(signal);
        return { stdout: (async function* () { yield body.slice(0, 5); yield body.slice(5); })(), exit: Promise.resolve(code) };
      },
    }, signal));
  }
  it(`${id} exec replays structured output, totals, cancellation, exit status and resume`, async ({ onTestFinished }) => {
    if (id === "dsh") {
      context.stateDir = await mkdtemp(join(tmpdir(), "provider-dsh-"));
      onTestFinished(async () => {
        await rmdir(context.stateDir);
      });
    }
    const events = await run(id === "codex" ? [{ type: "error", message: "retrying" }, ...rows] : rows, 0);
    expect(events.filter(e => e.type === "message.final")).toMatchObject([
      id === "agy" ? { text: "OK\n", sessionId: "s" } : { text: "OK", sessionId: "s1" },
    ]);
    expect(events.at(-2)).toMatchObject({ type: "usage", total: id === "agy" ? 9257 : 16 });
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", status: "completed" });
    expect((await run(rows, 1)).at(-1)).toMatchObject({ status: "failed" });
    expect((await run([errors[id]], 0)).slice(-2)).toMatchObject([{ type: "error" }, { status: "failed" }]);
    expect((await run([], null, true)).at(-1)).toMatchObject({ status: "interrupted" });
    expect(exec.buildLaunch(id, { ...options, resumeSessionId: "s1" }, "test").args).toContain("s1");
  });
}

it("runs the selected Antigravity variant once, including old combined IDs", () => {
  for (const model of ["gemini-4-neon", "gemini-4-neon-low"]) {
    const { args } = exec.buildLaunch("agy", { ...options, profile: { id: "p", alias: "p", model, effort: "xhigh" } }, "test");
    expect(args.slice(-2)).toEqual(["--model", "gemini-4-neon-xhigh"]);
    expect(args).not.toContain("--effort");
  }
});
