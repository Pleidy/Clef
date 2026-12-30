import { claudeUpdatePrefix } from "@clef/product/process";
import { Blocks, type JsonObject, type ParserContext, type ProviderEvent, type Question,
  type Turn } from "../events.ts";

type StreamEvent =
  | { type: "message_start"; message: { id: string } }
  | { type: "content_block_start"; index: number; content_block: { type: string } }
  | { type: "content_block_delta"; index: number; delta:
      { type: "text_delta"; text: string } | { type: "thinking_delta"; thinking: string } };

type Content =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input?: { description?: string } }
  | { type: "tool_result"; tool_use_id: string; is_error?: boolean };

interface Result {
  type: "result";
  uuid: string;
  subtype: string;
  is_error: boolean;
  result?: string;
  errors?: string[];
  terminal_reason?: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
    output_tokens_details?: { thinking_tokens?: number };
  };
}

const retryReasons: Record<string, string> = {
  authentication_failed: "登录失效", oauth_org_not_allowed: "组织未授权", account_on_hold: "账号已暂停",
  billing_error: "额度不足", rate_limit: "请求受限", overloaded: "服务繁忙", invalid_request: "请求无效",
  model_not_found: "模型不可用", server_error: "服务器错误", max_output_tokens: "输出达到上限",
  cloud_credential_error: "云服务凭据无效", unknown: "未知错误",
};

type Frame = { thinking_display?: string; session_id?: string; parent_tool_use_id?: string | null } & (
  | { type: "system"; subtype: string; attempt?: number; max_retries?: number; retry_delay_ms?: number;
      error_status?: number | null; error?: string; no_response?: boolean; usage_limit?: { resets_at: number } }
  | { type: "stream_event"; api_message_id?: string; event: StreamEvent }
  | { type: "assistant"; message: { id: string; content: Content[] }; error?: string; isApiErrorMessage?: boolean }
  | { type: "user"; message: { content: Content[] | string } }
  | { type: "control_request"; request_id: string; request: { subtype: string; tool_use_id?: string; tool_name: string; input: JsonObject } }
  | { type: "control_response"; response: { subtype: string; request_id: string; error?: string } }
  | { type: "control_cancel_request"; request_id: string }
  | Result
);

export function createClaudeParser(context: ParserContext) {
  const { attemptId, turnId, resumeSessionId } = context;
  let sessionId = resumeSessionId ?? "";
  let messageId = "";
  let lastTextBlock = "0";
  let interrupted = false;
  const blocks = new Blocks();
  const subagents = new Set<string>();
  const nextIndex = new Map<string, number>();

  // Claude can reuse the message ID for the update and the following answer.
  function thought(turn: Turn, id: string, block: string, text: string, display: string | undefined, type: "message.delta" | "message.final") {
    const update = display === "updates" && (type === "message.delta" ? text : text.trim());
    return blocks.emit(turn, update ? claudeUpdatePrefix + id : id, block, update ? "commentary" : "thinking", text, type);
  }

  function stream(turn: Turn, { event, api_message_id, thinking_display }: Extract<Frame, { type: "stream_event" }>): ProviderEvent[] {
    if (event.type === "message_start") {
      messageId = event.message.id;
      lastTextBlock = "0";
    }
    if (event.type === "content_block_start" && event.content_block.type === "text") {
      lastTextBlock = String(event.index);
    }
    if (event.type !== "content_block_delta") return [];
    const id = api_message_id ?? messageId;
    const { delta, index } = event;
    if (delta.type === "text_delta") {
      lastTextBlock = String(index);
      return blocks.emit(turn, id, lastTextBlock, "text", delta.text, "message.delta");
    }
    if (delta.type === "thinking_delta") {
      return thought(turn, id, String(index), delta.thinking, thinking_display, "message.delta");
    }
    return [];
  }

  function finish(turn: Turn, result: Result): ProviderEvent[] {
    const events: ProviderEvent[] = [];
    const usage = result.usage;
    if (usage) {
      const cacheRead = usage.cache_read_input_tokens ?? 0;
      const cacheWrite = usage.cache_creation_input_tokens ?? 0;
      const input = usage.input_tokens + cacheRead + cacheWrite;
      const output = usage.output_tokens;
      events.push({ ...turn, type: "usage", scope: "turn", input, output, cacheRead, cacheWrite,
        reasoning: usage.output_tokens_details?.thinking_tokens ?? 0, total: input + output });
    }
    const failed = result.is_error || result.subtype !== "success";
    const stopped = result.terminal_reason === "aborted_tools" || (interrupted && failed);
    if (failed && !stopped) {
      events.push({ ...turn, type: "error", retryable: false,
        message: result.errors?.join("\n") ?? result.result ?? result.subtype });
    } else if (!stopped && result.result) {
      // Some turns send a result without an assistant frame. An already
      // finalized block absorbs the result envelope without comparing text.
      events.push(...blocks.emit(turn, messageId || result.uuid, lastTextBlock, "text", result.result, "message.final"));
    }
    return [...events, { ...turn, type: "turn.completed",
      status: stopped ? "interrupted" : failed ? "failed" : "completed" }];
  }

  return (frame: Frame): ProviderEvent[] => {
    if (frame.parent_tool_use_id && (frame.type === "stream_event" || frame.type === "assistant")) return [];
    if (frame.session_id) sessionId = frame.session_id;
    const turn = { attemptId, sessionId, turnId };
    switch (frame.type) {
      case "system":
        if (frame.subtype === "api_retry") {
          const status = frame.no_response || frame.error_status == null ? "无响应" : "HTTP " + frame.error_status;
          const reason = retryReasons[frame.error ?? "unknown"];
          return [{ ...turn, type: "error", retryable: true,
            message: "正在重试 " + frame.attempt + "/" + frame.max_retries + " · " + reason + "（" + status + "）" }];
        }
        if (frame.subtype !== "init") return [];
        return [
          { type: resumeSessionId ? "session.resumed" : "session.started", attemptId, sessionId },
          { ...turn, type: "turn.started" },
        ];
      case "control_response":
        if (frame.response.subtype === "error") {
          return [{ ...turn, type: "error", message: frame.response.error!, retryable: false }];
        }
        if (frame.response.request_id === `interrupt:${turnId}`) interrupted = true;
        return [];
      case "control_cancel_request":
        return [{ ...turn, type: "decision.closed", requestId: frame.request_id, revision: 1 }];
      case "control_request": {
        const { subtype, tool_name, input, tool_use_id } = frame.request;
        if (subtype !== "can_use_tool") {
          const message = "Unsupported Claude request: " + subtype;
          return [{ type: "request.unsupported", message, response: { type: "control_response",
            response: { subtype: "error", request_id: frame.request_id, error: message } } }];
        }
        const key = { ...turn, type: "decision.requested", ...(typeof tool_use_id === "string" && tool_use_id && { stepId: tool_use_id }), requestId: frame.request_id, revision: 1 } as const;
        if (tool_name === "AskUserQuestion") {
          const questions = (input.questions as Omit<Question, "id">[]).map(q => ({ ...q, id: q.question }));
          return [{ ...key, kind: "question", questions }];
        }
        const file = ["Edit", "Write", "MultiEdit"].includes(tool_name) && input.file_path;
        return [{ ...key, kind: "approval", tool: tool_name, input, ...(typeof file === "string" && { writePaths: [file] }) }];
      }
      case "stream_event":
        return stream(turn, frame);
      case "assistant": {
        if (frame.error || frame.isApiErrorMessage) {
          const text = frame.message.content.flatMap(b => b.type === "text" ? [b.text] : []).join("\n");
          return [{ ...turn, type: "error", message: [frame.error ?? "API error", text].filter(Boolean).join(": "), retryable: false }];
        }
        const { id, content } = frame.message;
        if (id !== messageId) lastTextBlock = "0";
        messageId = id;
        // Claude can emit one assistant frame per block, reusing message.id.
        const offset = nextIndex.get(id) ?? 0;
        nextIndex.set(id, offset + content.length);
        const events: ProviderEvent[] = [];
        for (const [i, block] of content.entries()) {
          const blockId = String(offset + i);
          if (block.type === "thinking") {
            events.push(...thought(turn, id, blockId, block.thinking, frame.thinking_display, "message.final"));
          } else if (block.type === "text") {
            lastTextBlock = blockId;
            events.push(...blocks.emit(turn, id, blockId, "text", block.text, "message.final"));
          } else if (block.type === "tool_use" && ["Task", "Agent"].includes(block.name)) {
            subagents.add(block.id);
            events.push({ ...turn, type: "subagent", id: block.id, title: block.input?.description, status: "started" });
          }
        }
        return events;
      }
      case "user": {
        const events: ProviderEvent[] = [];
        if (!Array.isArray(frame.message.content)) return [];
        for (const block of frame.message.content) {
          if (block.type === "tool_result" && subagents.delete(block.tool_use_id)) {
            events.push({ ...turn, type: "subagent", id: block.tool_use_id,
              status: block.is_error ? "failed" : "completed" });
          }
        }
        return events;
      }
      case "result":
        return finish(turn, frame);
      default:
        return [];
    }
  };
}
