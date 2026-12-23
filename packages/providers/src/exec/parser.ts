import type { Driver } from "@clef/contracts";
import { claude } from "../claude/index.ts";
import { Blocks, type ParserContext, type ProviderEvent } from "../events.ts";
import { piMessages, type PiMessage } from "../pi/messages.ts";
import { addUsage, failure, tokens, type Tokens } from "./turn.ts";

interface Frame {
  type?: string; event?: string;
  sessionID?: string; sessionId?: string; session_id?: string; thread_id?: string; conversation_id?: string;
  id?: string; text?: string; phase?: string; message?: string | PiMessage["message"];
  error?: { message?: string; data?: { message?: string } } | string;
  item?: { type: string; id: string; text: string };
  usage?: { input_tokens: number; output_tokens: number; cached_input_tokens?: number; reasoning_output_tokens?: number;
    inputTokens: number; outputTokens: number; totalTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number;
    reasoningTokens?: number };
  part?: { text?: string; reason?: string; tokens?: { input: number; output: number; total?: number;
    reasoning?: number; cache?: { read?: number; write?: number } } };
  reason?: { kind: string };
  step_update?: { step_type: string; text_delta?: string };
  result?: { conversation_id?: string; status: string; finished_reason?: string; error?: string; response?: string;
    usage?: { input_tokens: number; output_tokens: number; thinking_tokens?: number } };
}

export function exitMessage(code: number | null, stderr?: string) {
  const status = code === null ? "收到信号" : "退出码 " + code;
  return "执行端已退出（" + status + "）" + (stderr ? "：" + stderr.slice(0, 240) : "");
}

// The native terminal frame describes the model result. Process exit still has to confirm success.
export function createParser(driver: Driver, context: ParserContext) {
  const { attemptId, turnId, resumeSessionId } = context;
  const turn = { attemptId, turnId, sessionId: resumeSessionId ?? "" };
  const blocks = new Blocks();
  const pi = piMessages();
  const parseClaude = claude.createParser(context);
  let opened = false, terminal = false, interrupted = false;
  let error: string | undefined, usage: Tokens | undefined;
  let sequence = 0;

  function receive(frame: Frame): ProviderEvent[] {
    const { type, event, result, part, item } = frame;
    const events: ProviderEvent[] = [];
    if (driver === "claude") {
      if (frame.session_id) turn.sessionId = frame.session_id;
      for (const e of parseClaude(frame as Parameters<typeof parseClaude>[0])) {
        if (e.type === "turn.completed") {
          terminal = e.status === "completed";
          interrupted = e.status === "interrupted";
        } else if (e.type === "error" && !e.retryable) error ??= e.message;
        else events.push(e);
      }
      return events;
    }
    const session = frame.thread_id ?? frame.conversation_id ?? result?.conversation_id ??
      frame.sessionID ?? frame.sessionId ?? (type === "session" ? frame.id : undefined);
    if (!opened && session) {
      opened = true;
      turn.sessionId = session;
      events.push({ type: resumeSessionId ? "session.resumed" : "session.started", sessionId: session, attemptId },
        { ...turn, type: "turn.started" });
    }
    if (type === "error" || type === "turn.failed" || event === "error") {
      terminal = false;
      error = typeof frame.error === "string" ? frame.error : frame.error?.data?.message ?? frame.error?.message
        ?? (typeof frame.message === "string" ? frame.message : "执行端返回错误");
      return events;
    }
    const append = (text: string, final: boolean, messageId = turnId) => {
      events.push(...blocks.emit(turn, messageId, "text", "text", text, final ? "message.final" : "message.delta"));
    };
    const u = frame.usage;
    switch (driver) {
      case "codex":
        if (type === "item.completed" && item?.type === "agent_message") append(item.text, true, item.id);
        if (type === "turn.completed") {
          terminal = true;
          if (u) usage = tokens(u.input_tokens, u.output_tokens, u.cached_input_tokens, 0, u.reasoning_output_tokens);
        }
        break;
      case "agy":
        if (event === "step_update" && frame.step_update?.step_type === "agent_response" && frame.step_update.text_delta) {
          append(frame.step_update.text_delta, false);
        }
        if (event === "result" && result) {
          interrupted = result.finished_reason === "interrupted";
          terminal = result.status === "SUCCESS";
          if (!terminal) error = result.error ?? result.status;
          if (result.response) append(result.response, true);
          const count = result.usage;
          if (count && count.input_tokens !== undefined && count.output_tokens !== undefined) {
            usage = tokens(count.input_tokens, count.output_tokens, 0, 0, count.thinking_tokens);
          }
        }
        break;
      case "opencode":
        if (type === "text" && part?.text) append(part.text, true, String(++sequence));
        if (type === "step_finish") {
          terminal = part?.reason !== "tool-calls" && part?.reason !== "error";
          const count = part?.tokens;
          if (count) {
            const read = count.cache?.read ?? 0, write = count.cache?.write ?? 0;
            usage = addUsage(usage, tokens(count.input + read + write, count.output, read, write, count.reasoning, count.total));
          }
        }
        break;
      case "pi":
        events.push(...pi.receive(turn, frame as PiMessage));
        if (type === "agent_settled") terminal = true;
        if (type === "message_end") {
          usage = pi.usage;
          interrupted = pi.aborted;
          error = pi.error;
        }
        break;
      case "dsh":
        if (type === "status" && frame.phase === "step_end" && u) {
          usage = addUsage(usage, tokens(u.inputTokens, u.outputTokens, u.cacheReadTokens,
            u.cacheWriteTokens, u.reasoningTokens, u.totalTokens));
        }
        if (type === "text" && frame.text) append(frame.text, false);
        if (type === "final") {
          terminal = frame.reason?.kind === "completed";
          interrupted = frame.reason?.kind === "cancelled";
          if (frame.text) append(frame.text, true);
        }
        break;
    }
    return events;
  }

  function exit(code: number | null, cancelled = false, stderr?: string): ProviderEvent[] {
    const events: ProviderEvent[] = [];
    if (usage) events.push({ ...turn, type: "usage", scope: "turn", ...usage });
    if (interrupted || cancelled) return [...events, { ...turn, type: "turn.completed", status: "interrupted" }];
    if (!terminal || code !== 0 || (driver === "pi" && pi.error)) {
      return [...events, ...failure(turn, error ?? exitMessage(code, stderr))];
    }
    return [...events, { ...turn, type: "turn.completed", status: "completed" }];
  }

  return { receive, exit };
}
