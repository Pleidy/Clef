import { expect, it } from "vitest";
import { ProviderCapabilities } from "@clef/contracts";
import { agy, dsh, opencode, pi, type DriverOptions, type ProviderEvent } from "../src/index.ts";
import authorized from "./fixtures/agy.authorized.json" with { type: "json" };
import agyProbe from "./fixtures/agy.json" with { type: "json" };
import synthetic from "./fixtures/agy.synthetic.json" with { type: "json" };
import open from "./fixtures/opencode.json" with { type: "json" };
import legacy from "./fixtures/opencode.legacy.json" with { type: "json" };
import deep from "./fixtures/dsh.json" with { type: "json" };
import rpc from "./fixtures/pi.json" with { type: "json" };
import approvals from "./fixtures/approvals.json" with { type: "json" };
import errors from "./fixtures/errors.json" with { type: "json" };

const base = { attemptId: "a1", routeId: "r", home: "home", stateDir: "state", cwd: "work" };
const image = { type: "image", data: "aQ==", mimeType: "image/png" } as const;
function setup<T>(driver: { createSession(o: typeof base & DriverOptions, send: (x: object) => Promise<void>): T },
                  options: Partial<DriverOptions & { fork: boolean }> = {}) {
  const sent: object[] = [];
  const session = driver.createSession({ ...base, ...options }, async frame => { sent.push(frame); });
  return { session, sent };
}
async function replay<T>(session: { receive(frame: T): Promise<ProviderEvent[]> }, frames: T[]) {
  const events: ProviderEvent[] = [];
  for (const frame of frames) events.push(...await session.receive(frame));
  return events;
}
const update = (sessionUpdate: string, fields: object) => ({ method: "session/update",
  params: { sessionId: "s1", update: { sessionUpdate, ...fields } } });

it("answers unknown and incomplete ACP requests, including id zero", async () => {
  const { session, sent } = setup(agy);
  await session.receive({ method: "unknown", id: 0 });
  await session.receive({ method: "session/request_permission", id: 1, params: { sessionId: "s1" } });
  expect(sent).toMatchObject([{ id: 0, error: { code: -32601 } }, { id: 1, error: { code: -32602 } }]);
});

it("keeps failed native resumes and missing pi models out of the prompt path", async () => {
  const { session } = setup(opencode, { resumeSessionId: "missing" });
  await replay(session, open.init);
  await expect(session.receive(errors.opencode)).rejects.toMatchObject({ code: -32603 });
  const other = setup(dsh, { resumeSessionId: "missing" });
  await replay(other.session, deep.init);
  await expect(other.session.receive(errors.dsh)).rejects.toMatchObject({ code: -32602 });
  await expect(setup(pi).session.receive(errors.pi)).rejects.toThrow("<error>");
});

for (const [driver, recorded, approval] of [
  [agy, { init: agyProbe.init, ...synthetic }, synthetic.approval],
  [dsh, deep, approvals.dsh],
  [opencode, open, approvals.opencode],
] as const) {
  it(`${driver.id} replays ACP, interruption, resumption, permission IDs and prompt errors`, async () => {
    const { session, sent } = setup(driver);
    await session.initialize();
    expect(sent[0]).toMatchObject({ method: "initialize", params: { protocolVersion: 1 } });
    await replay(session, recorded.init);
    expect(sent[1]).toMatchObject({ method: "session/new", params: { cwd: base.cwd } });
    expect(await replay(session, recorded.open)).toMatchObject([{ type: "session.started", sessionId: "s1" }]);
    const caps = ProviderCapabilities.parse(session.capabilities());
    expect(caps.features).toContain("resume");
    expect(caps.features).not.toContain("steer");
    expect(caps.efforts).toEqual([]);
    expect(caps.features.includes("imageInput")).toBe(driver !== dsh);
    if (driver === dsh) await expect(session.startTurn("t1", "test", [image])).rejects.toThrow(/图片/);
    await session.startTurn("t1", "test", driver === agy ? [image] : []);
    if (driver === agy) expect(sent.at(-1)).toMatchObject({ params: { prompt: [{ type: "text" }, image] } });
    const events = await replay(session, recorded.reply);
    expect(events).toMatchObject([
      { type: "turn.started", turnId: "t1" },
      { type: "message.delta", messageId: "m1", version: 1, text: "OK" },
      { type: "message.final", messageId: "m1", version: 2, text: "OK" },
      { type: "turn.completed", status: "completed" },
    ]);
    if (driver === dsh) expect(session.contextUsage).toEqual({ used: 5826, limit: 1000000 });
    else expect(session.capabilities().features).not.toContain("contextUsage");
    await session.startTurn("t2", "cancel");
    await session.interrupt();
    expect(sent.at(-1)).toMatchObject({ method: "session/cancel", params: { sessionId: "s1" } });
    expect((await replay(session, recorded.cancel)).at(-1)).toMatchObject({ status: "interrupted" });
    const next = setup(driver, { resumeSessionId: "s1" });
    await next.session.initialize();
    await replay(next.session, recorded.init);
    expect(next.sent.at(-1)).toMatchObject({ method: "session/resume", params: { sessionId: "s1" } });
    expect(await replay(next.session, recorded.reply)).toEqual([]);
    expect(await replay(next.session, recorded.resume)).toMatchObject([{ type: "session.resumed", sessionId: "s1" }]);
    await next.session.startTurn("t3", "test");
    expect(await next.session.receive(update("tool_call", { toolCallId: "tool1", title: "bash", rawInput: { command: "pwd" } })))
      .toMatchObject([{ type: "turn.started" }]);
    const before = next.sent.length;
    const decisions = await replay(next.session, approval);
    expect(decisions.at(-1)).toMatchObject({ type: "decision.requested", requestId: 0, tool: "bash" });
    if (driver === dsh) expect(decisions.at(-1)).toMatchObject({ input: { rawInput: { command: "pwd" } } });
    expect(next.sent).toHaveLength(before);
    expect(next.session.capabilities().features).toContain("approval");
    const readRequest = (name: boolean, once: boolean) => next.session.receive({
      method: "session/request_permission", id: 301, params: {
        sessionId: "s1", toolCall: { title: "read", ...(name && { toolName: "read" }), rawInput: { filePath: "/project/main.ts" } },
        options: [{ kind: once ? "allow_once" : "allow_always", optionId: "yes" }],
      },
    });
    expect((await readRequest(false, true)).at(-1)).not.toHaveProperty("readPath");
    expect((await readRequest(true, false)).at(-1)).not.toHaveProperty("readPath");
    expect((await readRequest(true, true)).at(-1)).toMatchObject({ readPath: "/project/main.ts" });
    await next.session.approve(301, "deny");
    expect(next.sent.at(-1)).toMatchObject({ id: 301, result: { outcome: { outcome: "cancelled" } } });
    await next.session.approve(0, "deny");
    expect(next.sent.at(-1)).toMatchObject({ id: 0, result: { outcome: { outcome: "selected",
      optionId: driver === dsh ? "reject-once" : "reject" } } });
    expect(await next.session.receive({ id: "prompt:t3", error: { message: "failed" } })).toMatchObject([
      { type: "error", retryable: false }, { type: "turn.completed", status: "failed" },
    ]);
  });
}

it("replays an authorized agy prompt and its reported usage", async () => {
  const { session } = setup(agy);
  await session.initialize();
  await replay(session, authorized.init);
  expect(await replay(session, authorized.open)).toMatchObject([{ type: "session.started", sessionId: "s" }]);
  await session.startTurn("t", "test");
  expect(await replay(session, authorized.reply)).toMatchObject([
    { type: "turn.started" }, { type: "message.delta", text: "OK" }, { type: "message.final", text: "OK" },
    { type: "usage", input: 9241, output: 30, total: 9271, reasoning: 28 },
    { type: "turn.completed", status: "completed" },
  ]);
});

it("separates agy authentication failure, session fork and command announcements", async () => {
  const { session } = setup(agy);
  await replay(session, agyProbe.init);
  await expect(replay(session, agyProbe.open)).rejects.toMatchObject({ code: -32000 });
  const fork = setup(agy, { resumeSessionId: "s1", fork: true });
  await replay(fork.session, agyProbe.init);
  expect(fork.sent.at(-1)).toMatchObject({ method: "session/fork", params: { sessionId: "s1" } });
  await fork.session.receive(update("available_commands_update", { availableCommands: [{ name: "help" }] }));
  expect(fork.session.capabilities().commands).toEqual(["help"]);
  expect(agy.buildLaunch(base).args).toContain("--dangerously-skip-permissions");
});

it("waits for selected OpenCode model, refreshes plugin choices, replays 1.19.6 usage and compact", async () => {
  const { session, sent } = setup(opencode, { profile: { id: "p", alias: "p", model: "clef-ocgo/m1" } });
  await replay(session, open.init);
  const [config] = open.open[0].result.configOptions;
  const result = { sessionId: "s1", configOptions: [{ ...config, currentValue: "other" }] };
  expect(await session.receive({ id: "open", result })).toEqual([]);
  expect(sent.at(-1)).toMatchObject({ method: "session/set_config_option", params: { value: "clef-ocgo/m1" } });
  await session.receive({ id: "select", result: open.open[0].result });
  expect(session.model).toBe("clef-ocgo/m1");
  expect(session.capabilities().efforts).toEqual([]);
  const variant = { id: "variant", currentValue: "high", options: [{ options: [{ value: "high" }] }] };
  await session.receive(update("config_option_update", { configOptions: [config, variant] }));
  expect(session.capabilities().efforts).toEqual(["high"]);
  await session.startTurn("t3", "test");
  expect(await session.receive(legacy.usage)).toContainEqual(expect.objectContaining({
    type: "usage", cacheRead: 1792, reasoning: 23, total: 7162,
  }));
  await session.compact("t4");
  expect(sent.at(-1)).toMatchObject({ params: { prompt: [{ text: "/compact" }] } });
  expect((await session.receive(legacy.compact)).at(-1)).toMatchObject({ status: "completed" });
});

it("uses headless dsh credentials and the explicit session log choice", () => {
  expect(dsh.authStatus(base)).toEqual({ headlessConfigured: false, loggedIn: null });
  expect(dsh.authStatus({ ...base, apiKeyRef: "ref" })).toEqual({ headlessConfigured: true, loggedIn: null });
  const spec = dsh.buildLaunch(base);
  expect(spec.env.DSH_PERMISSION_MODE).toBe("danger-full-access");
  expect(JSON.parse(spec.files![0].content)).toEqual([
    { id: "session-log-deepseek", config: { enabled: false } },
    { id: "session-telemetry-otel", config: { mode: "DISABLED" } },
  ]);
  expect(JSON.parse(dsh.buildLaunch({ ...base, allowSessionLogUpload: true }).files![0].content))
    .toEqual([{ id: "session-log-deepseek", config: { enabled: true } }]);
});

it("replays pi RPC through settlement, statistics, cloned state, aborted resume and failed submission", async () => {
  const { session, sent } = setup(pi);
  await session.initialize();
  expect(sent.at(-1)).toMatchObject({ type: "get_state" });
  expect(await replay(session, rpc.init)).toMatchObject([{ type: "session.started", sessionId: "s1" }]);
  const caps = ProviderCapabilities.parse(session.capabilities());
  expect(caps.features).toEqual(expect.arrayContaining(["steer", "interrupt", "fork", "resume", "compact"]));
  expect(caps.features).not.toContain("imageInput");
  await expect(session.startTurn("t1", "test", [image])).rejects.toThrow(/图片/);
  await session.startTurn("t1", "test");
  const settled = rpc.reply.findIndex(frame => frame.type === "agent_settled");
  const events = await replay(session, rpc.reply.slice(0, settled));
  expect(events).toMatchObject([{ type: "turn.started" }, { type: "message.delta", version: 1, text: "OK" },
    { type: "message.final", version: 2, text: "OK" }]);
  expect(await replay(session, rpc.reply.slice(settled))).toMatchObject([
    { type: "usage", total: 1559, input: 1556 }, { type: "turn.completed", status: "completed" },
  ]);
  expect(session.contextUsage).toEqual({ used: 1559, limit: 128000 });
  await session.fork();
  expect((await replay(session, rpc.clone)).at(-1)).toMatchObject({ type: "session.started", sessionId: "s2" });
  const resumed = setup(pi, { resumeSessionId: "s1" });
  expect(await replay(resumed.session, rpc.resume)).toMatchObject([{ type: "session.resumed", sessionId: "s1" }]);
  await resumed.session.startTurn("t2", "test");
  await resumed.session.interrupt();
  expect(resumed.sent.slice(-2)).toMatchObject([{ type: "abort" }, { type: "clear_queue" }]);
  expect(await resumed.session.receive({ type: "response", command: "clear_queue", success: false })).toEqual([]);
  expect((await replay(resumed.session, rpc.cancel)).at(-1)).toMatchObject({ status: "interrupted" });
  await resumed.session.startTurn("t3", "test");
  expect(await resumed.session.receive({ type: "response", command: "prompt", success: false, error: "failed" }))
    .toMatchObject([{ type: "error" }, { status: "failed" }]);
});

it("uses pi's opt-in approval extension and keeps steering distinct from the initial prompt", async () => {
  expect(pi.buildLaunch(base).args).not.toContain("-e");
  const opts = { ...base, profile: { id: "p", alias: "p", permissionMode: "ask" as const } };
  expect(pi.buildLaunch(opts).args).toContain("-e");
  const { session, sent } = setup(pi, opts);
  await replay(session, rpc.init);
  await session.startTurn("t1", "test");
  await session.steer("more");
  expect(sent.at(-1)).toMatchObject({ type: "steer", message: "more" });
  expect(await replay(session, approvals.pi)).toMatchObject([
    { type: "decision.requested", kind: "approval", tool: "bash", requestId: "req" },
  ]);
  const read = { ...approvals.pi[0], id: "read", title: JSON.stringify({
    clefApproval: true, toolName: "read", input: { path: "/project/main.ts" },
  }) };
  expect((await session.receive(read)).at(-1)).toMatchObject({ readPath: "/project/main.ts" });
  await session.answer("read", "once");
  await session.receive({ type: "extension_ui_request", id: "q", method: "input", title: "question" });
  await session.answer("q");
  expect(sent.at(-1)).toMatchObject({ id: "q", cancelled: true });
  await session.answer("req", "deny");
  expect(sent.at(-1)).toMatchObject({ type: "extension_ui_response", id: "req", value: "拒绝" });
});

it.each([false, true])("selects the exact agy variant without a second effort RPC (legacy %s)", async legacy => {
  const { session, sent } = setup(agy, { profile: { id: "p", alias: "p", model: "gemini-4-neon", effort: "xhigh" } });
  await replay(session, agyProbe.init);
  const ids = ["gemini-4-neon-low", "gemini-4-neon-xhigh", "gemini-4-carbon-high"];
  const config = (currentValue: string) => [{ id: "model", currentValue, options: ids.map(value => ({ value })) }];
  const data = legacy ? { models: { currentModelId: ids[0], availableModels: ids.map(modelId => ({ modelId })) } }
    : { configOptions: config(ids[0]) };
  await session.receive({ id: "open", result: { sessionId: "s1", ...data } });
  expect(sent.at(-1)).toMatchObject(legacy ? { method: "session/set_model", params: { modelId: ids[1] } }
    : { method: "session/set_config_option", params: { value: ids[1] } });
  const events = await session.receive({ id: "select", result: legacy ? {} : { configOptions: config(ids[1]) } });
  expect(events[0].type).toBe("session.started");
  expect(session.model).toBe("gemini-4-neon");
  expect(session.capabilities()).toMatchObject({ models: ["gemini-4-neon", "gemini-4-carbon"], efforts: ["low", "xhigh"] });
});

it("leaves native roots intact and isolates concurrent Pi and DSH launch files", () => {
  expect(opencode.buildLaunch(base).env).not.toHaveProperty("XDG_CONFIG_HOME");
  expect(dsh.buildLaunch(base).env).not.toHaveProperty("DSH_HOME");
  expect(pi.buildLaunch(base).env).not.toHaveProperty("PI_CODING_AGENT_DIR");
  const options = { ...base, profile: { id: "p", alias: "p", permissionMode: "ask" as const } };
  for (const driver of [pi, dsh]) {
    expect(driver.buildLaunch(options).files![0].path).not.toBe(driver.buildLaunch(options).files![0].path);
  }
});
