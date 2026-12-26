import { createHash } from "node:crypto";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WireFrame, type Command } from "@clef/contracts";
import { listenUnix, localHost, localVersions as versions } from "@clef/wire";
import { expect, it, vi } from "vitest";
import { LocalEngine } from "@clef/client-runtime/local";
import type { Engine } from "../src/ports.ts";
import { cli } from "../src/cli.ts";

it("maps short CLI and JSON commands onto the same agent protocol", async () => {
  const call = vi.fn<Engine["call"]>(async () => ({ run: "r", attempt: "a", state: "started" }));
  const engine: Engine = { call, subscribe: vi.fn(), acknowledge: vi.fn() };
  const prompt = "一行\n第二行";
  const args = ["start", "--run-id", "r", "--prompt", prompt, "--operation-id", "op"];
  expect(await cli(args, engine)).toBe("run=r attempt=a state=started");
  expect(await cli([...args, "--json"], engine)).toBe('{"run":"r","attempt":"a","state":"started"}');
  expect(call.mock.calls[0][1]).toEqual({ run_id: "r", prompt, operationId: "op" });
  expect(call.mock.calls[1][1]).toEqual(call.mock.calls[0][1]);
  const tasks = [{ prompt }, { prompt: "test" }];
  await cli(["batch", "--tasks", JSON.stringify(tasks)], engine);
  expect(call.mock.calls[2][1].tasks).toEqual(tasks);
  const decision = { requestId: "q", attemptId: "a", revision: 1 };
  await cli(["reply", "s", "--decision", JSON.stringify(decision), "--prompt", "回答"], engine);
  expect(call.mock.calls[3][1]).toMatchObject({ session_id: "s", prompt: "回答", decision });
});

it("waits on one Wire subscription and unsubscribes without interrupt", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cli-"));
  const path = join(dir.path, "com.clef.sock");
  const messages: Command["body"][] = [];
  const cursor = { host: localHost, stream: "inbox", generation: 1, seq: 4 };
  const unsubscribed = Promise.withResolvers<void>();
  const server = await listenUnix(path, {
    onSession() {},
    onMessage(value, link) {
      const msg = WireFrame.parse(value);
      if (msg.type === "hello") return link.send({ type: "welcome", host: localHost, versions, version: versions.max });
      if (msg.type !== "command") return;
      messages.push(msg.body);
      if (msg.body.kind === "unsubscribe") return unsubscribed.resolve();
      if (msg.body.kind !== "subscribe") return;
      const { subscriptionId } = msg.body;
      link.send({ type: "event", subscriptionId, source: "engine", cursor,
        projection: { revision: 1, item: { kind: "operation", value: { operationId: "op", status: "queued" } } } });
      for (const seq of [5, 7]) {
        link.send({ type: "event", subscriptionId, source: "engine", cursor: { ...cursor, seq }, pending: seq === 5 ? 1 : 0,
          projection: { revision: 1, item: { kind: "delivery", value: {
            runId: "r", resultId: "o" + seq, seq, ref: "ref" + seq, summary: "完成",
            payload: { kind: "completed", attemptId: "a" + seq, checks: "passed" },
          } } } });
      }
      link.send({ type: "wait.timeout", subscriptionId, cursor: { ...cursor, seq: 7 }, pending: 0 });
    },
  });
  try {
    const result = await cli(["wait", "s1", "s2", "--since", "20", "--timeout", "600",
      "--cursor", JSON.stringify(cursor), "--peek", "--json"], new LocalEngine(path));
    expect(JSON.parse(result).items).toMatchObject([
      { result: "o5", summary: "完成", ref: "ref5", checks: "passed", status: "completed" }, { result: "o7", summary: "完成", ref: "ref7" },
    ]);
    await unsubscribed.promise;
  } finally {
    await server.close();
  }
  expect(messages).toMatchObject([
    { kind: "subscribe", cursor, inbox: { target: { sessionIds: ["s1", "s2"] }, since: 20, timeoutMs: 600000 } },
    { kind: "unsubscribe", subscriptionId: (messages[0] as { subscriptionId: string }).subscriptionId },
  ]);
});

it("maps review, scoped interruption, structured decisions and worktree previews without losing fields", async () => {
  const call = vi.fn<Engine["call"]>(async () => ({ state: "accepted" }));
  const engine: Engine = { call, subscribe: vi.fn(), acknowledge: vi.fn() };
  const decision = { requestId: "q", attemptId: "a", revision: 1 };
  const answer = { kind: "approve", scope: "once" };
  const preview = { artifactId: "i", branch: "w", head: "h", targetBranch: "base", targetHead: "t" };
  await cli(["review", "--prompt", "审查", "--parent-attempt-id", "a", "--background"], engine);
  await cli(["interrupt", "--run", "r"], engine);
  await cli(["reply", "s", "--decision", JSON.stringify(decision), "--answer", JSON.stringify(answer)], engine);
  await cli(["merge-worktree", "s", "--confirm", "--preview", JSON.stringify(preview)], engine);
  await cli(["finish-run", "r"], engine);
  expect(call.mock.calls.map(([name, args]) => [name, args])).toMatchObject([
    ["agent_review", { parent_attempt_id: "a", background: true }],
    ["agent_interrupt", { run_id: "r" }],
    ["agent_reply", { session_id: "s", decision, answer }],
    ["agent_merge_worktree", { session_id: "s", confirm: true, preview }],
    ["agent_finish_run", { run_id: "r" }],
  ]);
});

it("shows approval details and binds both reply shortcuts to the pending revision without consuming it", async () => {
  const decision = { requestId: "0", attemptId: "a", revision: 2 };
  const input = { command: 'echo "test"', cwd: "/tmp/project", reason: "验证输出" };
  const question = JSON.stringify({ tool: "commandExecution", input });
  const text = JSON.stringify({ ...decision, prompt: { kind: "approval", text: question }, state: { status: "pending" } });
  const call = vi.fn<Engine["call"]>(async name => name === "agent_view"
    ? { item: { ref: "o", offset: 0, text } } : { state: "pending" });
  const engine: Engine = {
    call, acknowledge: vi.fn(),
    async *subscribe() {
      yield { cursor: { host: localHost, stream: "inbox", generation: 1, seq: 1 }, pending: 0,
        delivery: { resultId: "o", kind: "question", attemptId: "a", risk: "high", decision, question } };
    },
  };
  for (const args of [["s"], ["--detail", "item", "--ref", "o"], ["--full", "--ref", "o"]]) {
    const view = await cli(["view", ...args], engine);
    for (const value of Object.values(input)) expect(view).toContain(value);
  }
  await cli(["reply", "s", "--approve"], engine);
  await cli(["reply", "s", "--reject"], engine);
  expect(call.mock.calls.slice(-2).map(([, args]) => args)).toMatchObject([
    { decision, answer: { kind: "approve", scope: "once" } }, { decision, answer: { kind: "reject" } },
  ]);
  expect(engine.acknowledge).not.toHaveBeenCalled();
});

it("propagates a missing engine before sending the command", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cli-"));
  const local = new LocalEngine(join(dir.path, "missing.sock"));
  await expect(local.call("agent_start", { operationId: "offline", prompt: "hi" }, AbortSignal.timeout(1000)))
    .rejects.toMatchObject({ code: "ENOENT" });
});

it("looks up a lost receipt with the original ID and separates unknown, conflict and rejection", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "cli-"));
  const path = join(dir.path, "cli.sock");
  const writes: string[] = [], lookups: string[] = [];
  const digest = createHash("sha256").update('{"kind":"stop","target":{"sessionId":"s"}}').digest("hex");
  const server = await listenUnix(path, {
    onSession() {},
    onMessage(value, link) {
      const msg = WireFrame.parse(value);
      if (msg.type === "hello") return link.send({ type: "welcome", host: localHost, versions, version: versions.max });
      if (msg.type !== "command" && msg.type !== "receipt.get") return;
      const { operationId } = msg;
      if (msg.type === "command") {
        writes.push(operationId);
        if (operationId === "duplicate") return link.send({ type: "receipt.error", operationId, code: "conflict" });
        if (operationId === "deny") return link.send({ type: "receipt", operationId, digest, recordedAt: 1,
          result: { status: "rejected", reason: "unknown-target" } });
        return link.close();
      }
      lookups.push(operationId);
      if (operationId === "lost") return link.send({ type: "receipt.error", operationId, code: "unknown" });
      link.send({ type: "receipt", operationId, digest, recordedAt: 1, result: { status: "accepted" } });
    },
  });
  try {
    const invoke = async (id?: string) => JSON.parse(await cli(["interrupt", "s", "--json",
      ...(id ? ["--operation-id", id] : [])], new LocalEngine(path)));
    expect(await invoke()).toEqual({ operationId: writes[0], state: "accepted" });
    expect(await invoke("lost")).toEqual({ operationId: "lost", state: "unknown" });
    expect(await invoke("duplicate")).toEqual({ operationId: "duplicate", state: "conflict" });
    expect(await invoke("deny")).toEqual({ operationId: "deny", state: "rejected", summary: "unknown-target" });
    expect(writes).toHaveLength(4);
    expect(lookups).toEqual(writes.slice(0, 2));
  } finally {
    await server.close();
  }
});
