import { collect } from "./collect.ts";
import { expect, it } from "vitest";
import { ApiProtocol, ProviderCapabilities } from "@clef/contracts";
import { direct, type DirectApiRoute, type HistoryMessage } from "../src/index.ts";
import live from "./fixtures/direct.json" with { type: "json" };

const turn = { turnId: "t", attemptId: "a", sessionId: "s" };
const base = { kind: "direct", model: "m1", baseUrl: "https://relay.example.com/gateway/v1/", apiKeyRef: "ref" } as const;
const resolveSecret = async () => "fixture-credential";
const headers = { "content-type": "text/event-stream; charset=utf-8" };
function sse(rows: unknown[]) {
  const data = rows.map(x => "data: " + (typeof x === "string" ? x : JSON.stringify(x))).join("\r\n\r\n");
  const bytes = new TextEncoder().encode(": keepalive\r\n\r\n" + data);
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers });
}
function replay(route: DirectApiRoute, rows: unknown[]) {
  return collect(direct.run(route, { history: [], prompt: "test", turn }, {
    resolveSecret, fetch: async () => sse(rows),
  }));
}

for (const protocol of ApiProtocol.options) {
  const route = { ...base, protocol };
  const rows = live[protocol];
  it(protocol + " streams thinking separately from the answer", async () => {
    const frame = {
      "openai-responses": { type: "response.reasoning_summary_text.delta", delta: "考虑" },
      "openai-chat": { choices: [{ delta: { reasoning_content: "考虑" } }] },
      anthropic: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "考虑" } },
    }[protocol];
    const events = await replay(route, [frame, ...rows]);
    expect(events).toContainEqual(expect.objectContaining({ type: "message.delta", kind: "thinking", text: "考虑" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "message.final", kind: "text", text: "OK" }));
  });

  it(`${protocol} replays real SSE over single-byte reads, retains history and accounts for usage`, async () => {
    const history: HistoryMessage[] = [{ role: "user", content: "one" }, { role: "assistant", content: "two" }];
    const previous = [...history, { role: "user", content: "three" }];
    const events = await collect(direct.run(route, { history, turn, prompt: "three" }, {
      resolveSecret,
      async fetch(url, init) {
        const suffix = { "openai-responses": "responses", "openai-chat": "chat/completions", anthropic: "messages" }[protocol];
        expect(url).toBe(base.baseUrl + suffix);
        const body = JSON.parse(String(init.body));
        expect(body.input ?? body.messages).toEqual(previous);
        expect(body.stream).toBe(true);
        if (protocol === "anthropic") expect(body.max_tokens).toBe(16384);
        const name = protocol === "anthropic" ? "x-api-key" : "authorization";
        expect(new Headers(init.headers).get(name)).toContain(await resolveSecret());
        return sse(JSON.parse(JSON.stringify(rows).replaceAll('"OK"', '"确认"')));
      },
    }));
    const total = { "openai-responses": 50, "openai-chat": 49, anthropic: 48 }[protocol];
    expect(events).toMatchObject([
      { type: "session.resumed" }, { type: "turn.started" },
      { type: "message.delta", text: "确认", version: 1 },
      { type: "message.final", text: "确认", version: 2 },
      { type: "usage", total, input: 34 }, { type: "turn.completed", status: "completed" },
    ]);
    expect(history).toEqual([...previous, { role: "assistant", content: "确认" }]);
    const caps = ProviderCapabilities.parse(direct.capabilities("direct", route));
    expect(caps.features).toEqual(["interrupt", "usage"]);
    expect(caps.route).toEqual({ kind: "direct", protocol });
  });

  it(`${protocol} cancels the in-flight fetch and distinguishes truncated and failed streams`, async () => {
    const controller = new AbortController();
    let forwarded = false;
    const events = await collect(direct.run(route, { history: [], prompt: "ask", turn, signal: controller.signal }, {
      resolveSecret,
      async fetch(_url, { signal }) {
        forwarded = signal === controller.signal;
        return new Response(new ReadableStream({
          start(stream) {
            signal!.addEventListener("abort", () => stream.error(signal!.reason), { once: true });
            controller.abort();
          },
        }), { headers });
      },
    }));
    expect(forwarded).toBe(true);
    expect(events.at(-1)).toMatchObject({ status: "interrupted" });
    expect((await replay(route, [rows[0]])).at(-1)).toMatchObject({ status: "failed" });
    const failed = await replay(route, [{ type: "error", error: { message: "example" } }]);
    expect(failed.slice(-2)).toMatchObject([{ type: "error", message: "example" }, { status: "failed" }]);
  });
}

it("redacts split credentials and replaces the matching Responses block with the canonical result", async () => {
  const events = await replay({ ...base, protocol: "openai-responses" }, [
    { type: "response.output_text.delta", delta: "a fixture-cre" },
    { type: "response.output_text.delta", delta: "dential b" },
    { type: "response.completed", response: { output: [{ content: [{ type: "output_text", text: "corrected" }] }] } },
  ]);
  expect(JSON.stringify(events)).not.toContain("fixture-cre");
  expect(events.at(-2)).toMatchObject({ type: "message.final", version: 3, text: "corrected" });
});

it("merges Messages cache counters and Chat usage after finish_reason", async () => {
  const messages = await replay({ ...base, protocol: "anthropic" }, [
    { type: "message_start", message: { usage: { input_tokens: 2, cache_read_input_tokens: 5, cache_creation_input_tokens: 3 } } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "ok" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }, { type: "message_stop" },
  ]);
  expect(messages.at(-2)).toMatchObject({ type: "usage", input: 10, output: 4, total: 14, cacheRead: 5, cacheWrite: 3 });
  const chat = await replay({ ...base, protocol: "openai-chat" }, [
    { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } }, "[DONE]",
  ]);
  expect(chat.at(-2)).toMatchObject({ type: "usage", total: 9 });
});

it.each([
  ["openai-responses", { status: "incomplete", output: [{ content: [{ type: "output_text", text: "part" }] }] }],
  ["openai-chat", { choices: [{ finish_reason: "length", message: { content: "part" } }] }],
  ["anthropic", { stop_reason: "max_tokens", content: [{ type: "text", text: "part" }] }],
] as const)("%s retains partial JSON output and fails a truncated turn", async (protocol, frame) => {
  const events = await collect(direct.run({ ...base, protocol }, { history: [], prompt: "ask", turn }, {
    resolveSecret, fetch: async () => Response.json(frame),
  }));
  expect(events.slice(-3)).toMatchObject([
    { type: "message.final", text: "part" }, { type: "error", message: "模型响应被截断" }, { status: "failed" },
  ]);
});

it("does not let a stream terminator override a truncation reason or an empty result", async () => {
  const chat = await replay({ ...base, protocol: "openai-chat" }, [
    { choices: [{ delta: { content: "part" }, finish_reason: "length" }] }, "[DONE]",
  ]);
  const messages = await replay({ ...base, protocol: "anthropic" }, [
    { type: "content_block_delta", delta: { type: "text_delta", text: "part" } },
    { type: "message_delta", delta: { stop_reason: "max_tokens" } }, { type: "message_stop" },
  ]);
  for (const events of [chat, messages]) {
    expect(events.at(-3)).toMatchObject({ type: "message.final", text: "part" });
    expect(events.at(-1)).toMatchObject({ status: "failed" });
  }
  const empty = await replay({ ...base, protocol: "openai-responses" }, [{ type: "response.completed" }]);
  expect(empty.at(-1)).toMatchObject({ status: "failed" });
});

it("reports HTTP and transport errors without credentials", async () => {
  const run = (fetch: () => Promise<Response>) => collect(direct.run({ ...base, protocol: "anthropic" },
    { history: [], prompt: "ask", turn }, { resolveSecret, fetch }));
  const denied = await run(async () => Response.json({ error: { message: "invalid fixture-credential" } }, { status: 401 }));
  expect(denied.at(-2)).toMatchObject({ message: "模型请求失败 (HTTP 401) invalid [REDACTED]" });
  const offline = await run(async () => { throw Error("connection refused"); });
  expect(offline.at(-2)).toMatchObject({ message: "connection refused" });
});
