import { readFileSync } from "node:fs";
import { claudeUpdatePrefix } from "@clef/product/process";
import { describe, expect, it } from "vitest";
import { claude, codex, createAcpParser, parseNdjson, type MessageBlock, type ProviderEvent } from "../src/index.js";

it("streams Claude updates separately from a reply with the same message id", () => {
  const parse = claude.createParser({ attemptId: "a", turnId: "t" });
  const thinking_display = "updates";
  const events = [
    ...parse({ type: "stream_event", thinking_display, api_message_id: "m", event: {
      type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "核对" } } }),
    ...parse({ type: "assistant", thinking_display, message: { id: "m", content: [{ type: "thinking", thinking: "核对目录" }] } }),
    ...parse({ type: "assistant", message: { id: "m", content: [{ type: "text", text: "完成" }] } }),
    ...parse({ type: "result", uuid: "r", subtype: "success", is_error: false, result: "完成" }),
  ];
  expect(events).toMatchObject([
    { type: "message.delta", kind: "commentary", messageId: claudeUpdatePrefix + "m", version: 1 },
    { type: "message.final", kind: "commentary", messageId: claudeUpdatePrefix + "m", version: 2, text: "核对目录" },
    { type: "message.final", kind: "text", messageId: "m", blockId: "1", text: "完成" },
    { type: "turn.completed" },
  ]);
});

it("reports Claude retries and preserves the final assistant error text", () => {
  const parse = claude.createParser({ attemptId: "a", turnId: "t" });
  const retry = { type: "system", subtype: "api_retry", attempt: 3, max_retries: 10,
    retry_delay_ms: 5000, error_status: 526, error: "server_error" } as const;
  expect(parse(retry)).toMatchObject([{ type: "error", retryable: true, message: "正在重试 3/10 · 服务器错误（HTTP 526）" }]);
  expect(parse({ ...retry, error_status: null, no_response: true })).toMatchObject([{ message: expect.stringContaining("无响应") }]);
  expect(parse({ type: "assistant", error: "server_error", isApiErrorMessage: true, message: { id: "m",
    content: [{ type: "text", text: "HTTP 526" }, { type: "text", text: "Invalid certificate" }] } }))
    .toMatchObject([{ type: "error", retryable: false, message: "server_error: HTTP 526\nInvalid certificate" }]);
});

it("answers Codex requests without params and omits invalid approval step IDs", () => {
  const parse = codex.createParser({ attemptId: "a", turnId: "t" });
  expect(parse({ method: "future/request", id: 0 })).toMatchObject([
    { type: "request.unsupported", response: { id: 0, error: { code: -32601 } } },
  ]);
  for (const itemId of [42, ""]) {
    const [event] = parse({ method: "item/commandExecution/requestApproval", id: 1, params: { command: "pwd", itemId } });
    expect(event).toMatchObject({ type: "decision.requested", kind: "approval", input: { command: "pwd" } });
    expect(event).not.toHaveProperty("stepId");
  }
});

it("binds child questions and resolution to the parent transport", () => {
  const parent = { attemptId: "a", sessionId: "parent", turnId: "t" };
  const parse = codex.createParser({ ...parent, resumeSessionId: parent.sessionId });
  const child = { threadId: "child", turnId: "other" };
  expect(parse({ method: "item/tool/requestUserInput", id: 0, params: { ...child, questions: [{ id: "q", question: "?" }] } }))
    .toMatchObject([{ ...parent, type: "decision.requested", requestId: 0 }]);
  expect(parse({ method: "serverRequest/resolved", params: { ...child, requestId: 0 } }))
    .toMatchObject([{ ...parent, type: "decision.closed", requestId: 0 }]);
});

it("drops resumed usage without a turn id until turn/started", () => {
  const parse = codex.createParser({ attemptId: "a", turnId: "t", resumeSessionId: "s" });
  const total = { inputTokens: 2, outputTokens: 1, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 3 };
  const frame = { method: "thread/tokenUsage/updated", params: { tokenUsage: { total } } } as const;
  expect(parse(frame)).toEqual([]);
  parse({ method: "turn/started", params: { turn: { id: "t" } } });
  expect(parse(frame)).toMatchObject([{ type: "usage", total: 3 }]);
});

for (const provider of [codex, claude]) {
  describe(provider.capabilities.transport, () => {
    const tape = JSON.parse(readFileSync(new URL(`./fixtures/${provider.id}.json`, import.meta.url), "utf8"));
    const synthetic = JSON.parse(readFileSync(new URL(`./fixtures/${provider.id}.synthetic.json`, import.meta.url), "utf8"));
    function replay(scenario: string, source = tape): ProviderEvent[] {
      const context = scenario === "resume" || scenario === "resultOnly"
        ? { attemptId: "a2", turnId: "t2", resumeSessionId: "s1" }
        : { attemptId: "a1", turnId: "t1" };
      return [...tape.init, ...source[scenario]].flatMap(provider.createParser(context));
    }

    it("replaces the streamed reply once and reports native usage", () => {
      expect(replay("reply")).toMatchObject([
        { type: "session.started", sessionId: "s1" },
        { type: "turn.started", turnId: "t1" },
        { type: "message.delta", messageId: "m1", version: 1, text: "你好" },
        { type: "message.final", messageId: "m1", version: 2, text: "你好" },
        provider === claude
          ? { type: "usage", input: 12860, output: 3, total: 12863, cacheRead: 0, scope: "turn" }
          : { type: "usage", input: 8085, output: 3, total: 8088, cacheRead: 3584, scope: "last" },
        { type: "turn.completed", status: "completed" },
      ]);
    });

    it("keeps repeated deltas and replaces the matching block, including split assistant frames", () => {
      const blocks = replay("stream", synthetic).filter((event): event is MessageBlock =>
        event.type === "message.delta" || event.type === "message.final");
      const text = { sessionId: "s1", turnId: "t1", messageId: "m1", blockId: provider === claude ? "1" : "text" };
      expect(blocks).toMatchObject([
        { type: "message.delta", kind: "thinking", version: 1, text: "思" },
        { type: "message.final", kind: "thinking", version: 2, text: "思考" },
        { ...text, type: "message.delta", kind: "text", version: 1, text: "哈" },
        { ...text, type: "message.delta", kind: "text", version: 2, text: "哈" },
        { ...text, type: "message.final", kind: "text", version: 3, text: "哈哈！" },
      ]);
    });

    it("preserves native approval IDs and correlates closure", () => {
      const key = { requestId: provider === codex ? 0 : "req1", attemptId: "a1", revision: 1 };
      const command = provider === codex ? "<shell> -lc 'printf APPROVAL'" : "git init";
      const events = replay("approval");
      expect(events.filter(e => e.type.startsWith("decision."))).toMatchObject([
        { ...key, type: "decision.requested", kind: "approval", input: { command } },
        { ...key, type: "decision.closed" },
      ]);
      if (provider === codex) {
        expect(events.find(e => e.type === "usage")).toMatchObject({ reasoning: 35 });
        expect(events.at(-1)).toMatchObject({ status: "completed" });
      }
    });

    it("leaves questions open with their answer keys and choices", () => {
      expect(replay("question", synthetic).at(-1)).toMatchObject({
        type: "decision.requested", kind: "question", requestId: "q1", attemptId: "a1", revision: 1,
        questions: [{ id: provider === codex ? "color" : "选择颜色", question: "选择颜色",
          options: [{ label: "蓝" }, { label: "绿" }] }],
      });
    });

    it("distinguishes interruption from failure", () => {
      const stopped = replay(provider === codex ? "interrupt" : "approval");
      expect(stopped.at(-1)).toMatchObject({ type: "turn.completed", status: "interrupted" });
      expect(stopped.some(e => e.type === "error")).toBe(false);
      expect(replay("error").filter(e => e.type === "error")).toMatchObject([
        { message: "<error>", retryable: false },
      ]);
      const failure = provider === codex ? replay("turnFailure", synthetic) : replay("error");
      expect(failure.at(-1)).toMatchObject({ type: "turn.completed", status: "failed" });
    });

    it("resumes in a new attempt without rendering history again", () => {
      const events = replay("resume");
      expect(events[0]).toMatchObject({ type: "session.resumed", sessionId: "s1" });
      expect(events.filter(e => e.type === "usage")).toMatchObject([{ turnId: "t2" }]);
      expect(events.filter(e => e.type === "message.final")).toMatchObject([
        { attemptId: "a2", sessionId: "s1", turnId: "t2", messageId: "m2", text: "继续" },
      ]);
      expect(events.at(-1)).toMatchObject({ type: "turn.completed", status: "completed" });
    });

    it("separates subagent calls from the main reply", () => {
      if (provider === codex) {
        // A collab call has no native thread identity. Only subAgentActivity is a thread.
        expect(replay("subagent", synthetic).filter(e => e.type === "subagent")).toEqual([]);
        return;
      }
      expect(replay("subagent", synthetic)).toMatchObject([
        { type: "subagent", id: "agent1", status: "started" },
        { type: "subagent", id: "agent1", status: "completed" },
      ]);
    });

    if (provider === codex) {
      it("keeps the parent turn open across native child turns", () => {
        expect(replay("nativeSubagent")).toMatchObject([
          { type: "session.started", sessionId: "s1" },
          { type: "turn.started", turnId: "t1" },
          { type: "subagent", id: "s2", status: "started" },
          { type: "subagent", id: "s2", status: "completed" },
          { type: "message.final", turnId: "t1", text: "parent" },
          { type: "turn.completed", turnId: "t1", status: "completed" },
        ]);
      });

      it("uses the same item and block for Codex stream and final", () => {
        const block = { messageId: "m1", blockId: "text", text: "你好，世界！" };
        expect(replay("stream").filter(e => e.type.startsWith("message."))).toMatchObject([
          { ...block, type: "message.delta", version: 1 },
          { ...block, type: "message.final", version: 2 },
        ]);
      });
    } else {
      it("uses the Claude result when the assistant frame is absent and includes cache writes", () => {
        expect(replay("resultOnly", synthetic).filter(e => e.type === "message.final")).toMatchObject([
          { messageId: "m2", text: "继续", version: 2 },
        ]);
        expect(replay("usage", synthetic)[0]).toMatchObject({
          type: "usage", input: 12, output: 6, total: 18, cacheRead: 4, cacheWrite: 2, reasoning: 2,
        });
      });
    }
  });
}

it("decodes split NDJSON input and flushes the last ACP frame at EOF", async () => {
  const parse = createAcpParser({ attemptId: "a", sessionId: "s", turnId: "t" });
  const chunks = [
    '{"method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_',
    'chunk","content":{"type":"text","text":"hi"}}}}\n{"id":4,"result":{"stopReason":"cancelled"}}',
  ];
  const events = [];
  for await (const event of parseNdjson(chunks, parse)) events.push(event);
  expect(events).toMatchObject([
    { type: "message.delta", text: "hi", version: 1 },
    { type: "turn.completed", status: "interrupted" },
  ]);
});

it("emits only message text for asynchronous app-server questions without a request id", () => {
  const parse = codex.createParser({ attemptId: "a", turnId: "t" });
  const events = parse({ method: "item/completed", params: { threadId: "s", turnId: "t",
    item: { type: "agentMessage", id: "q", text: "Choose", delivery: "async", questions: [{ options: ["A", "B"] }] } } });
  expect(events).toMatchObject([{ type: "message.final", messageId: "q", text: "Choose" }]);
});
