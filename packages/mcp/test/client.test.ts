import { expect, it, vi } from "vitest";
import { Orchestrator, type Engine, type EngineReply, type ViewEvent, type WaitFrame } from "@clef/client-runtime/orchestration";
import { tools } from "../src/tools.ts";

const at = (seq: number) => ({ host: "h", stream: "r", generation: 1, seq });
const decision = { requestId: "q", attemptId: "a", revision: 2 };
const question: WaitFrame = {
  cursor: at(3), pending: 1,
  delivery: { resultId: "o3", kind: "question", attemptId: "a", decision, question: "保留？",
    options: ["保留", "丢弃"], impact: "影响分支", risk: "high" },
};
const done: WaitFrame = {
  cursor: at(4), pending: 0,
  delivery: { resultId: "o4", kind: "done", attemptId: "a", checks: "failed", summary: "审查完成", ref: "o4" },
};
const expiry = { cursor: at(5), pending: 1, expired: true };
function fixture(reply: EngineReply = {}, frames: WaitFrame[] = []) {
  const engine = {
    call: vi.fn<Engine["call"]>(async () => reply),
    subscribe: vi.fn<Engine["subscribe"]>(async function* () { yield* frames; }),
    acknowledge: vi.fn<Engine["acknowledge"]>(async () => {}),
  };
  return { engine, client: new Orchestrator(engine) };
}

it("includes queue management and keeps a bounded discovery response", () => {
  expect(new Set(tools.map(t => t.name)).size).toBe(16);
  expect(Buffer.byteLength(JSON.stringify(tools))).toBeLessThanOrEqual(8000);
});

it("consumes FIFO per consumer, deduplicates by result ID and acknowledges only applied cursors", async () => {
  const skipped: WaitFrame[] = [
    { cursor: at(1), pending: 2, delivery: { resultId: "o1", attemptId: "a", kind: "progress" } },
    { cursor: at(2), pending: 2, delivery: { resultId: "o2", attemptId: "a", kind: "failure", blocking: false } },
  ];
  const { client, engine } = fixture({}, [...skipped, question, question, done, expiry]);
  const wait = async (input = {}) => JSON.parse(await client.invoke("agent_wait", { run_id: "r", consumer: "c", json: true, ...input }));
  const peek = await wait({ peek: true });
  expect(peek.next).toBeUndefined();
  const received = await wait();
  expect(peek.items).toMatchObject([
    { result: "o3", decision, risk: "high", impact: "影响分支", options: ["保留", "丢弃"] },
    { result: "o4", state: "done", checks: "failed" },
  ]);
  expect(received.next.ack).toEqual([[3, "o3"], [4, "o4"]]);
  expect(received.items).toEqual(peek.items.map((item: object) => ({ ...item, result: undefined })));
  expect(engine.acknowledge).not.toHaveBeenCalled();
  expect(await wait()).toEqual(received);
  const reconnect = new Orchestrator(engine);
  expect(JSON.parse(await reconnect.invoke("agent_wait", { consumer: "c", json: true }))).toEqual(received);
  await wait({ cursor: received.next, peek: true });
  expect(engine.acknowledge).not.toHaveBeenCalled();
  expect(await wait({ cursor: received.next })).toEqual({ pending: 1, next: at(5) });
  expect(await wait({ cursor: received.next })).toEqual({ pending: 1, next: at(5) });
  expect(engine.acknowledge).toHaveBeenCalledTimes(2);
  expect(engine.acknowledge).toHaveBeenNthCalledWith(1, "c", "o3", at(3), expect.any(AbortSignal));
  expect(engine.acknowledge).toHaveBeenNthCalledWith(2, "c", "o4", at(4), expect.any(AbortSignal));
  expect(await wait({ peek: true })).toEqual(peek);
  expect(await wait({ consumer: "other" })).toEqual(received);
  expect(engine.call).not.toHaveBeenCalled();
});

it("returns pending without waiting for an answer and wakes on a blocking failure", async () => {
  const blocked: WaitFrame = {
    cursor: at(1), pending: 2, delivery: { kind: "failure", resultId: "o", attemptId: "a", blocking: true, ref: "log" },
  };
  const { client, engine } = fixture({ state: "started", attempt: "a" }, [blocked]);
  const args = { session_id: "s", operationId: "op", prompt: "保留", decision, background: false };
  expect(await client.invoke("agent_reply", args)).toBe("attempt=a state=pending");
  expect(engine.subscribe).not.toHaveBeenCalled();
  expect(engine.call.mock.calls[0][1]).toEqual({ ...args, background: true });
  expect(await client.invoke("agent_run", { prompt: "work", master_session_id: "master" })).toContain("state=failure");
  expect(engine.subscribe.mock.calls[0][0]).toMatchObject({ attempt_id: "a", consumer: "master" });
});

it.each([true, false])("budgets UTF-8 start, completion, batch and indivisible decisions (json=%s)", async json => {
  const run = "跑".repeat(48) + "1";
  const installed = fixture({ run, executable: "/Applications/Clef.app/Contents/Resources/clefd/clef",
    session: "s".repeat(23), attempt: "a".repeat(23), turn: "t".repeat(36), state: "started", cursor: at(7) });
  const ack = await installed.client.invoke("agent_start", { json, run_id: run });
  expect(Buffer.byteLength(ack)).toBeLessThanOrEqual(512);
  expect(ack).toContain(run);
  expect(ack).toContain("a".repeat(23));
  expect(ack).toContain("cursor");
  const large = "验证结果🙂".repeat(500);
  const args = { json, prompt: large };
  const receipt = fixture({ run: "r", attempt: "a", state: "started", ref: "o", summary: large });
  const start = await receipt.client.invoke("agent_start", args);
  expect(Buffer.byteLength(start)).toBeLessThanOrEqual(512);
  expect(start).toMatch(/more.*next/);
  expect(receipt.engine.call.mock.calls[0][1].prompt).toBe(large);
  const started = Array.from({ length: 900 }, (_, i) => "attempt" + i);
  const { client } = fixture({ started, batch: "b" });
  const batch = await client.invoke("agent_batch", { json });
  expect(Buffer.byteLength(batch)).toBeLessThanOrEqual(4096);
  expect(batch).toMatch(/more.*next/);
  if (json) {
    const page = JSON.parse(batch);
    expect(page.next.offset).toBe(page.started.length);
    expect(page.started.length).toBeGreaterThan(0);
  }
  for (const frame of [
    { ...question, delivery: { ...question.delivery!, question: large } },
    { ...done, delivery: { ...done.delivery!, summary: large } },
  ]) {
    const result = frame.delivery.resultId;
    const response = await fixture({}, [frame]).client.invoke("agent_wait", { json });
    expect(Buffer.byteLength(response)).toBeLessThanOrEqual(1024);
    expect(response).not.toContain("验证结果");
    expect(response).toContain(result);
    expect(response).toMatch(/ackCursor.*itemCursor.*more/);
    if (result === "o3") {
      expect(response).toContain("high");
      expect(response).not.toContain("丢弃");
    }
  }
});

it("filters private bodies, folds revisions, pages by event sequence and reads items at byte offsets", async () => {
  const event = (seq: number, kind: ViewEvent["kind"], id = String(seq)): ViewEvent =>
    ({ id, revision: seq, cursor: at(seq), kind, text: "private", summary: "private", ref: "o" + seq });
  const events = [
    event(1, "error"), event(2, "user"), event(3, "reasoning"), event(4, "command"),
    event(5, "log"), event(6, "state", "s"), event(7, "state", "s"), event(8, "result"),
    { ...event(9, "file"), path: "file.ts" }, event(10, "check"),
  ];
  const { client, engine } = fixture({ events, cursor: at(10) });
  const view = async (args = {}) => JSON.parse(await client.invoke("agent_view", { cursor: at(1), json: true, ...args }));
  const summary = await view();
  expect(summary.items.map((i: ViewEvent) => i.revision)).toEqual([7, 8, 10]);
  expect(summary.next).toEqual(at(10));
  expect(JSON.stringify(summary)).not.toContain("private");
  expect((await view({ detail: "changes" })).items.map((i: ViewEvent) => i.revision)).toEqual([9, 10]);
  expect(engine.acknowledge).not.toHaveBeenCalled();
  engine.call.mockResolvedValueOnce({ events: Array.from({ length: 60 }, (_, i) => event(i + 2, "error")), cursor: at(61) });
  const paged = await view();
  expect(paged.more).toBe(true);
  expect(paged.next.seq).toBe(paged.items.at(-1).revision);
  engine.call.mockResolvedValueOnce({ item: { ref: "o4", offset: 8, text: "🙂测\n".repeat(800) } });
  const fragment = await view({ detail: "item", ref: "o4", offset: 8 });
  expect(Buffer.byteLength(JSON.stringify(fragment))).toBeLessThanOrEqual(1024);
  expect(fragment.next.offset).toBe(8 + Buffer.byteLength(fragment.text));
  expect(fragment.text).not.toContain("�");
});

it("coalesces arrivals 199ms apart and stops only the subscription after 200ms of quiet", async () => {
  vi.useFakeTimers();
  const clock = {
    after(ms: number, callback: () => void) {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
  };
  const engine: Engine = {
    call: vi.fn(), acknowledge: vi.fn(),
    async *subscribe(_, signal) {
      yield { ...question, pending: 0 };
      await new Promise<void>(resolve => clock.after(199, resolve));
      yield done;
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    },
  };
  try {
    const received = vi.fn();
    const promise = new Orchestrator(engine, clock).invoke("agent_wait", { json: true }).then(text => {
      received();
      return JSON.parse(text);
    });
    await vi.advanceTimersByTimeAsync(398);
    expect(received).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await promise).next.ack).toEqual([[3, "o3"], [4, "o4"]]);
    expect(received).toHaveBeenCalledOnce();
    expect(engine.call).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])("drains FIFO pages immediately and confirms only their exact IDs (peek=%s)", async peek => {
  const rows: WaitFrame[] = Array.from({ length: 23 }, (_, index) => ({
    cursor: at(2 * index + 1), pending: 22 - index,
    delivery: { ...done.delivery!, resultId: "x" + index, summary: "完成🙂".repeat(50) },
  }));
  const engine = {
    call: vi.fn(), acknowledge: vi.fn<Engine["acknowledge"]>(async () => {}),
    subscribe: vi.fn<Engine["subscribe"]>(async function* (args) {
      const after = (args.cursor as { seq: number } | undefined)?.seq ?? 0;
      yield* rows.filter(row => row.cursor.seq > after);
      yield { cursor: at(after), pending: 0, expired: true };
    }),
  };
  const clock = { after: vi.fn(() => () => {}) };
  const invoke = (cursor?: object) => new Orchestrator(engine, clock).invoke("agent_wait",
    { batch_id: "b", consumer: "c", json: true, peek, cursor });
  const received: string[] = [];
  let cursor;
  do {
    const text = await invoke(cursor);
    const page = JSON.parse(text);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4096);
    if (!cursor) {
      expect(page.more).toBe(true);
      expect(await invoke()).toBe(text);
      clock.after.mockClear();
    } else {
      expect(engine.subscribe.mock.calls.at(-1)![0].timeout_sec).toBe(0);
      expect(clock.after).not.toHaveBeenCalled();
    }
    expect(engine.acknowledge).toHaveBeenCalledTimes(peek ? 0 : received.length);
    const items = page.items ?? [page];
    received.push(...items.map((item: { result: string }, i: number) => item.result ?? page.next.ack[i][1]));
    if (peek && !page.more) expect(page.next).toBeUndefined();
    else expect(page.next.seq).toBe(received.length * 2 - 1);
    cursor = page.next;
    if (!page.more) break;
  } while (cursor);
  expect(received).toEqual(rows.map(row => row.delivery!.resultId));
  if (!peek) await invoke(cursor);
  expect(engine.acknowledge.mock.calls.map(([, id, c]) => [id, c.seq])).toEqual(peek ? [] :
    rows.map(row => [row.delivery!.resultId, row.cursor.seq]));
});

it("advances past one oversized queue entry and retains the requested page limit", async () => {
  const { client } = fixture({ session: "s", queue: [{ message_id: "first", prompt: "长".repeat(2000) }, { message_id: "second", prompt: "ok" }] });
  const page = JSON.parse(await client.invoke("agent_queue", { session_id: "s", action: "list", limit: 2, json: true }));
  expect(page.next).toMatchObject({ session_id: "s", offset: 1, limit: 2 });
  expect(page.queue).toEqual([{ message_id: "first", truncated: true }]);
});
