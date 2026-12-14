import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientRuntime, systemClock, type Command, type Connection, type DraftStore, type Frame,
  type Receipt, type Route, type Transport, type Window } from "../src/index.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

function accepted(operationId: string): Receipt {
  return { type: "receipt", operationId, digest: "d", recordedAt: 1, result: { status: "accepted" } };
}

function link(log: string[] = []) {
  let lost = () => {};
  const receivers: ((frame: Frame) => void)[] = [];
  return {
    authenticate: vi.fn(async () => {}),
    readyToSync: vi.fn(async () => {}),
    onClose(callback: () => void) { lost = callback; return () => { lost = () => {}; }; },
    drop: () => lost(),
    close: vi.fn(),
    probe: vi.fn(async () => true),
    permissionsAndTodos: vi.fn(async () => {
      log.push("permissions+todos");
      return { permissions: "control", todos: [] };
    }),
    lookup: vi.fn(async (operationId: string): Promise<Receipt> => {
      log.push("lookup:" + operationId);
      return accepted(operationId);
    }),
    send: vi.fn(async (cmd: Command): Promise<Receipt> => {
      log.push("send:" + cmd.operationId);
      return accepted(cmd.operationId);
    }),
    subscribe: vi.fn((_request: Parameters<Connection["subscribe"]>[0], receive: (frame: Frame) => void) => {
      log.push("detail");
      receivers.push(receive);
      return vi.fn();
    }),
    receivers,
  };
}

function runtime(routes: Route[], connect: Transport["connect"], random = 0.5) {
  const drafts = new Map<string, string>();
  const store: DraftStore = {
    async read(key) { return drafts.get(key); },
    async write(key, text) { drafts.set(key, text); },
  };
  return new ClientRuntime({ routes: () => routes, connect }, store, { ...systemClock, random: () => random });
}

const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const text = (operationId: string, sessionId = "s") => ({ type: "command", operationId, body: { kind: "resume", prompt: operationId, sessionId, attemptId: "a" } } as const);
const cursor = { host: "h", stream: "s", generation: 1, seq: 8 };

describe("host ownership and recovery", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("races until usable, ignores late winners and upgrades only after probing the live route", async () => {
    const gate = deferred<void>();
    const slow = link(), relay = link(), direct = link(), mesh = link();
    slow.readyToSync.mockReturnValue(gate.promise);
    mesh.authenticate.mockRejectedValue(new Error("auth"));
    const connect = vi.fn<Transport["connect"]>()
      .mockResolvedValueOnce(slow).mockResolvedValueOnce(mesh).mockResolvedValueOnce(relay)
      .mockResolvedValueOnce(direct);
    const client = runtime(["lan", "mesh", "relay"], connect);
    const host = client.host("h");
    host.connect();
    client.host("h").connect();
    expect(connect).toHaveBeenCalledTimes(3);
    await advance();
    expect(host.status.route).toBe("relay");
    expect(mesh.readyToSync).not.toHaveBeenCalled();
    expect(slow.close).toHaveBeenCalledOnce();
    gate.resolve();
    await advance();
    expect(slow.permissionsAndTodos).not.toHaveBeenCalled();
    await host.networkChanged();
    expect(relay.probe).toHaveBeenCalledOnce();
    await advance();
    expect(host.status.route).toBe("lan");
    expect(relay.close).toHaveBeenCalledOnce();
    await host.foreground();
    expect(direct.probe).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledTimes(4);
    host.suspend();
    await advance(100_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("prefers a simultaneous LAN winner and times mesh out after 1.5 seconds", async () => {
    const routes: Route[] = ["relay", "lan"];
    const mesh = link();
    mesh.authenticate.mockReturnValue(deferred<void>().promise);
    const host = runtime(routes, async (_, route) => route === "mesh" ? mesh : link()).host("h");
    host.connect();
    await advance();
    expect(host.status.route).toBe("lan");
    host.suspend();
    routes.splice(0, 2, "mesh");
    await host.foreground();
    await advance(1499);
    expect(mesh.close).not.toHaveBeenCalled();
    await advance(1);
    expect(mesh.close).toHaveBeenCalledOnce();
    host.suspend();
  });

  it("jitters, caps, and only resets backoff after a stable connection", async () => {
    let current = link();
    const connect = vi.fn(async () => current = link());
    const host = runtime(["lan"], connect).host("h");
    host.connect();
    await advance();
    for (const ms of [750, 1500, 3000, 6000, 12000, 22500, 22500, 750]) {
      const previous = current;
      previous.drop();
      await advance(ms - 1);
      expect(current).toBe(previous);
      await advance(1);
      expect(current).not.toBe(previous);
      if (connect.mock.calls.length === 8) await advance(30_000);
    }
    host.suspend();
  });

  it("retains stale cache, reconciles before details and fences obsolete replies", async () => {
    const log: string[] = [];
    const old = link(), next = link(log);
    const ack = deferred<Receipt>();
    old.send.mockReturnValue(ack.promise);
    const connect = vi.fn().mockResolvedValueOnce(old).mockResolvedValueOnce(next);
    const host = runtime(["lan"], connect).host("h");
    let state!: Window;
    const stop = host.streams.watch("s", w => { state = w; });
    host.connect();
    await advance();
    expect(host.status.connected).toBe(true);
    expect(state.fresh).toBe(false);
    const snapshot: Frame = { kind: "snapshot", data: { title: "cached" }, cursor, caughtUp: true };
    old.receivers[0](snapshot);
    expect(state.fresh).toBe(true);
    const synced = state.syncedAt;
    host.outbox.submit(text("1"));
    old.drop();
    expect(state).toMatchObject({ fresh: false, data: snapshot.data, syncedAt: synced });
    host.outbox.submit(text("2"));
    expect(host.outbox.receipt("1")?.state).toBe("unknown");
    await advance(750);
    expect(log).toEqual(["permissions+todos", "lookup:1", "detail", "send:2"]);
    expect(next.subscribe.mock.calls[0][0]).toMatchObject({ after: cursor, maxSnapshotBytes: 65536 });
    ack.resolve({ ...accepted("1"), result: { status: "rejected", reason: "stale" } });
    old.receivers[0]({ ...snapshot, data: { title: "stale" } });
    next.receivers[0]({ ...snapshot, kind: "delta", cursor: { ...cursor, seq: 9 }, data: { x: 1 } });
    await advance();
    expect(state.data).toEqual({ title: "cached", x: 1 });
    expect(host.outbox.receipt("1")?.state).toBe("accepted");
    stop();
    host.streams.watch("s", w => { state = w; });
    next.receivers[0](snapshot);
    next.receivers[1]({ ...snapshot, data: { title: "大".repeat(30_000) }, cursor: { ...cursor, generation: 2 } });
    expect(state.data).toEqual({ title: "cached", x: 1 });
    next.receivers[1]({ ...snapshot, data: { x: 2 }, cursor: { ...cursor, generation: 2 }, more: true });
    expect(state).toMatchObject({ data: { x: 2 }, fresh: true, more: true });
    expect(state.data).not.toHaveProperty("title");
    next.receivers[1]({ ...snapshot, kind: "delta", cursor: { ...cursor, generation: 2, seq: 11 } });
    expect(state.fresh).toBe(false);
    expect(next.subscribe.mock.calls[2][0].after).toEqual({ ...cursor, generation: 2 });
    host.suspend();
  });

  it("only queues editable text, sends in session order and separates hosts and drafts", async () => {
    const active = link();
    const first = deferred<Receipt>();
    active.send.mockReturnValueOnce(first.promise);
    const client = runtime(["lan"], async () => active);
    const host = client.host("mac");
    const other = client.host("other");
    const decision = { requestId: "q", attemptId: "a", revision: 1 };
    const actions: Command["body"][] = [
      { kind: "answer", decision, answer: { kind: "approve", scope: "once" } },
      { kind: "stop", target: { attemptId: "a" } },
      { kind: "merge", decision, preview: { artifactId: "f", branch: "b", head: "h", targetBranch: "t", targetHead: "k" } },
    ];
    for (const body of actions) {
      const receipt = host.outbox.submit({ type: "command", body, operationId: body.kind });
      expect(receipt).toMatchObject({ state: "undelivered", label: "未送达" });
    }
    for (const id of ["1", "2", "3"]) host.outbox.submit(text(id));
    host.outbox.edit("1", "edited");
    host.outbox.withdraw("2");
    host.outbox.submit(text("4", "other"));
    other.outbox.submit(text("5"));
    host.connect();
    await advance();
    const sends = () => active.send.mock.calls.map(([cmd]) => cmd.operationId);
    expect(sends()).toEqual(["1", "4"]);
    expect(active.send.mock.calls[0][0]).toMatchObject({ body: { prompt: "edited" } });
    first.resolve(accepted("1"));
    await advance();
    expect(sends()).toEqual(["1", "4", "3"]);
    expect(other.outbox.messages()).toEqual([text("5")]);
    const scopes = [
      { host: "mac", project: "p", session: "s" }, { host: "other", project: "p", session: "s" },
      { host: "mac", project: "p2", session: "s" }, { host: "mac", project: "p", launch: "s" },
    ];
    for (const [i, scope] of scopes.entries()) await client.saveDraft(scope, String(i));
    expect(await Promise.all(scopes.map(s => client.readDraft(s)))).toEqual(["0", "1", "2", "3"]);
    host.suspend();
  });
});
