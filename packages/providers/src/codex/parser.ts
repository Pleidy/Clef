import { Blocks, type JsonObject, type ParserContext, type ProviderEvent, type Question,
  type Turn } from "../events.ts";

interface Tokens {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}

type Item =
  | { type: "fileChange"; id: string; changes: { path: string; kind?: { move_path?: string } }[] }
  | { type: "agentMessage"; id: string; text: string; delivery?: string; questions?: { title?: string; options: string[] }[] }
  | { type: "reasoning"; id: string; summary?: string[]; content?: string[] }
  | { type: "subAgentActivity"; agentThreadId: string; agentPath?: string; kind: "started" | "interacted" | "interrupted" | "completed" }
  | { type: "collabAgentToolCall"; id: string; status: string };

type Id = number | string;
type RpcError = { message: string };
type Thread = { id: string };
type Notification<Method, Params> = {
  method: Method;
  params: { threadId?: string; turnId?: string } & Params;
};

type Request = { id: Id; params?: { itemId?: unknown } } & (
  | { method: string; params?: undefined }
  | Notification<"item/tool/requestUserInput", { questions: Question[] }>
  | Notification<"item/commandExecution/requestApproval", { command?: string; cwd?: string; reason?: string }>
  | Notification<"item/fileChange/requestApproval", { grantRoot?: string; reason?: string }>
  | Notification<"item/permissions/requestApproval", { permissions: JsonObject }>
  | Notification<"mcpServer/elicitation/request", {
      message: string; requestedSchema: JsonObject;
      _meta?: { codex_approval_kind?: string; tool_name: string; tool_params: JsonObject };
    }>
);

type Delta = { itemId: string; delta: string };
type Frame =
  | Request
  | { id: Id; result?: { thread?: Thread }; error?: RpcError }
  | Notification<"thread/started", { thread: Thread }>
  | Notification<"serverRequest/resolved", { requestId: Id }>
  | Notification<"turn/started", { turn: { id: string } }>
  | Notification<"item/agentMessage/delta", Delta>
  | Notification<"item/reasoning/summaryTextDelta", Delta & { summaryIndex: number }>
  | Notification<"item/reasoning/textDelta", Delta & { contentIndex: number }>
  | Notification<"item/started" | "item/completed", { item: Item }>
  | Notification<"thread/tokenUsage/updated", { tokenUsage: { last?: Tokens; total: Tokens } }>
  | Notification<"error", { error: RpcError; willRetry: boolean }>
  | Notification<"turn/completed", {
      turn: { id: string; status: "completed" | "failed" | "interrupted"; error?: RpcError };
    }>;

function decision(turn: Turn, request: Request, edits: Map<string, string[]>): ProviderEvent[] {
  if (request.params) {
    const { method, params: p } = request;
    const stepId = typeof p.itemId === "string" && p.itemId;
    const key = { ...turn, requestId: request.id, ...(stepId && { stepId }), revision: 1, type: "decision.requested" } as const;
    switch (method) {
      case "item/tool/requestUserInput":
        return [{ ...key, kind: "question", questions: p.questions }];
      case "item/commandExecution/requestApproval":
        return [{ ...key, kind: "approval", tool: "commandExecution",
          ...(Object.keys(p).every(k => ["threadId", "turnId", "itemId", "command", "cwd", "reason"].includes(k)) &&
            p.command === "/bin/pwd" && !p.reason && { simpleCommand: true as const }), input: {
          command: p.command ?? "", cwd: p.cwd ?? "", reason: p.reason ?? "",
        } }];
      case "item/fileChange/requestApproval":
        return [{ ...key, kind: "approval", tool: "fileChange", ...(stepId && edits.has(stepId) && { writePaths: edits.get(stepId) }), input: {
          grantRoot: p.grantRoot ?? "", reason: p.reason ?? "",
        } }];
      case "item/permissions/requestApproval":
        return [{ ...key, kind: "approval", tool: "permissions", input: p.permissions }];
      case "mcpServer/elicitation/request":
        if (p._meta?.codex_approval_kind === "mcp_tool_call" &&
            !Object.keys(p.requestedSchema?.properties ?? {}).length) {
          return [{ ...key, kind: "approval", tool: p._meta.tool_name, input: p._meta.tool_params }];
        }
        return [{ ...key, kind: "form", message: p.message, schema: p.requestedSchema }];
    }
  }
  const message = "Unsupported Codex request: " + request.method;
  return [{ type: "request.unsupported", message,
    response: { id: request.id, error: { code: -32601, message } } }];
}

export function createCodexParser(context: ParserContext) {
  const { attemptId } = context;
  let sessionId = context.resumeSessionId ?? "";
  let turnId = context.turnId;
  let started = false;
  let sessionEmitted = false;
  const blocks = new Blocks();
  const edits = new Map<string, string[]>();

  function session(thread: Thread, resumed: boolean): ProviderEvent[] {
    if (sessionEmitted) return [];
    sessionId = thread.id;
    sessionEmitted = true;
    return [{ type: resumed ? "session.resumed" : "session.started", attemptId, sessionId }];
  }

  return (frame: Frame): ProviderEvent[] => {
    if (!("method" in frame)) {
      if (frame.error) {
        return [{ attemptId, sessionId, turnId, type: "error", message: frame.error.message, retryable: false }];
      }
      return frame.result?.thread
        ? session(frame.result.thread, !!context.resumeSessionId || frame.id === "thread/resume") : [];
    }
    if ("id" in frame) return decision({ attemptId, sessionId, turnId }, frame, edits);
    if (frame.method === "serverRequest/resolved") {
      return [{ attemptId, sessionId, turnId, type: "decision.closed", requestId: frame.params.requestId, revision: 1 }];
    }
    if (frame.method === "thread/started") return session(frame.params.thread, !!context.resumeSessionId);
    // The app-server multiplexes child turns on the parent's connection.
    if (sessionId && frame.params?.threadId && frame.params.threadId !== sessionId) return [];
    if (frame.method === "turn/started") {
      started = true;
      turnId = frame.params.turn.id;
    }
    const turn = { attemptId, sessionId: frame.params?.threadId ?? sessionId, turnId: frame.params?.turnId ?? turnId };


    const { method, params: p } = frame;
    switch (method) {
      case "turn/started":
        return [{ ...turn, type: "turn.started" }];
      case "item/agentMessage/delta":
        return blocks.emit(turn, p.itemId, "text", "text", p.delta, "message.delta");
      case "item/reasoning/summaryTextDelta":
        return blocks.emit(turn, p.itemId, `summary:${p.summaryIndex}`, "thinking", p.delta, "message.delta");
      case "item/reasoning/textDelta":
        return blocks.emit(turn, p.itemId, `content:${p.contentIndex}`, "thinking", p.delta, "message.delta");
      case "item/started":
      case "item/completed": {
        const item = p.item;
        // Tool activity is retained in the transcript. Only actual thread events identify agents.
        if (item.type === "fileChange" && method === "item/started") {
          edits.set(item.id, item.changes.flatMap(c => c.kind?.move_path ? [c.path, c.kind.move_path] : [c.path]));
        }
        if (item.type === "collabAgentToolCall") return [];
        if (method === "item/started") return [];
        if (item.type === "subAgentActivity") {
          if (item.kind === "interacted") return [];
          return [{ ...turn, type: "subagent", id: item.agentThreadId, title: item.agentPath,
            status: item.kind === "interrupted" ? "failed" : item.kind }];
        }
        if (item.type === "agentMessage") {
          return blocks.emit(turn, item.id, "text", "text", item.text, "message.final");
        }
        if (item.type === "reasoning") {
          return (["summary", "content"] as const).flatMap(field =>
            (item[field] ?? []).flatMap((text, i) =>
              blocks.emit(turn, item.id, `${field}:${i}`, "thinking", text, "message.final")));
        }
        return [];
      }
      case "thread/tokenUsage/updated": {
        // thread/resume replays the previous turn's usage before turn/started.
        if (context.resumeSessionId && (!started || turn.turnId !== turnId)) return [];
        const { last, total } = p.tokenUsage;
        const usage = last ?? total;
        return [{ ...turn, type: "usage", scope: last ? "last" : "session",
          input: usage.inputTokens, output: usage.outputTokens, total: usage.totalTokens,
          cacheRead: usage.cachedInputTokens, cacheWrite: 0, reasoning: usage.reasoningOutputTokens }];
      }
      case "error":
        return [{ ...turn, type: "error", message: p.error.message, retryable: p.willRetry }];
      case "turn/completed": {
        const { id, error, status } = p.turn;
        const events: ProviderEvent[] = [];
        if (error) events.push({ ...turn, turnId: id, type: "error", message: error.message, retryable: false });
        return [...events, { ...turn, turnId: id, type: "turn.completed", status }];
      }
      default:
        return [];
    }
  };
}
