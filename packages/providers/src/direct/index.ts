import type { ApiProtocol, ProviderCapabilities } from "@clef/contracts";
import { Blocks, type ProviderEvent, type Turn } from "../events.ts";
import { failure, tokens, type ImageInput } from "../exec/turn.ts";
import { apiBase, type DirectApiRoute } from "./routes.ts";

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  images?: ImageInput[];
}
interface DirectOptions {
  turn: Turn;
  history: HistoryMessage[];
  prompt: string;
  images?: ImageInput[];
  signal?: AbortSignal;
  effort?: string;
  maxTokens?: number;
}
interface DirectPort {
  resolveSecret(ref: string): Promise<string>;
  fetch(url: string, init: RequestInit): Promise<Response>;
}

function encode(protocol: ApiProtocol, { role, content, images }: HistoryMessage) {
  if (!images?.length) return { role, content };
  const text = { type: protocol === "openai-responses" ? "input_text" : "text", text: content };
  return { role, content: [text, ...images.map(({ data, mimeType }) => {
    const url = `data:${mimeType};base64,${data}`;
    if (protocol === "anthropic") return { type: "image", source: { type: "base64", media_type: mimeType, data } };
    if (protocol === "openai-chat") return { type: "image_url", image_url: { url } };
    return { type: "input_image", image_url: url };
  })] };
}

function request(route: DirectApiRoute, history: HistoryMessage[], effort?: string, maxTokens = 16384) {
  const { protocol, model } = route;
  const base = apiBase(route.baseUrl, protocol);
  const messages = history.map(message => encode(protocol, message));
  const common = { model, stream: true };
  switch (protocol) {
    case "openai-responses":
      return { url: base + "/responses", body: { ...common, input: messages, store: false,
        ...(effort && { reasoning: { effort } }) } };
    case "openai-chat":
      return { url: base + "/chat/completions", body: { ...common, messages, stream_options: { include_usage: true },
        ...(effort && { reasoning_effort: effort }) } };
    case "anthropic":
      return { url: base + "/v1/messages", body: { ...common, messages, max_tokens: maxTokens,
        ...(effort && { output_config: { effort } }) } };
  }
}

// A UTF-8 character, CRLF and the empty line ending an event can each straddle reads.
export async function* readSSE(body: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  for await (const chunk of body) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop()!;
    for (const raw of lines) {
      const line = raw.replace(/\r$/, "");
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (!line && data.length) {
        yield data.join("\n");
        data = [];
      }
    }
  }
  pending += decoder.decode();
  if (pending.startsWith("data:")) data.push(pending.slice(5).trim());
  if (data.length) yield data.join("\n");
}

interface RawUsage {
  input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number;
  total_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number }; prompt_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number };
}
interface Frame {
  type?: string; error?: unknown; usage?: RawUsage;
  status?: string; stop_reason?: string;
  choices?: { delta?: { content?: string; reasoning_content?: string }; message?: { content: string }; finish_reason?: string | null }[];
  message?: { usage?: RawUsage }; content_block?: { type: string; text?: string };
  delta?: string | { type?: string; text?: string; thinking?: string; stop_reason?: string };
  response?: Frame; output?: { content?: { type: string; text: string }[] }[];
  content?: { type: string; text: string }[];
}

function usage(protocol: ApiProtocol, raw: RawUsage) {
  const input = protocol === "openai-chat" ? raw.prompt_tokens : raw.input_tokens;
  const output = protocol === "openai-chat" ? raw.completion_tokens : raw.output_tokens;
  if (input === undefined || output === undefined) return;
  const read = raw.cache_read_input_tokens ?? (raw.input_tokens_details ?? raw.prompt_tokens_details)?.cached_tokens ?? 0;
  const write = raw.cache_creation_input_tokens ?? 0;
  const reasoning = (raw.output_tokens_details ?? raw.completion_tokens_details)?.reasoning_tokens;
  return tokens(input + (protocol === "anthropic" ? read + write : 0), output, read, write, reasoning, raw.total_tokens);
}

function finalText(protocol: ApiProtocol, frame: Frame) {
  if (protocol === "openai-chat") return frame.choices?.[0]?.message?.content;
  const parts = protocol === "anthropic" ? frame.content?.filter(c => c.type === "text")
    : frame.output?.flatMap(item => item.content ?? []).filter(c => c.type === "output_text");
  if (parts?.length) return parts.map(c => c.text).join("");
}

async function* run(route: DirectApiRoute, options: DirectOptions, port: DirectPort): AsyncGenerator<ProviderEvent> {
  const { turn, prompt, images, history, signal, effort, maxTokens } = options;
  const { protocol } = route;
  const key = await port.resolveSecret(route.apiKeyRef);
  const redact = (text: string) => text.replaceAll(key, "[REDACTED]");
  const user: HistoryMessage = { role: "user", content: redact(prompt), ...(images?.length && { images }) };
  const { url, body } = request(route, [...history, user], effort, maxTokens);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (new URL(url).hostname === "opencode.ai") headers["x-opencode-session"] = turn.sessionId;
  if (protocol === "anthropic") headers["anthropic-version"] = "2023-06-01";
  if (protocol === "anthropic" && route.credentialType !== "bearer") headers["x-api-key"] = key;
  else headers.authorization = "Bearer " + key;
  const blocks = new Blocks();
  const raw: RawUsage = {};
  function summary(value: unknown): string {
    const detail = value as { error?: unknown; message?: string; code?: string; type?: string };
    if (detail?.error) return summary(detail.error);
    const message = typeof value === "string" ? value : detail?.message ?? detail?.code ?? detail?.type ?? "";
    return redact(String(message)).replace(/\s+/g, " ").trim().slice(0, 300);
  }
  const output = { text: "", thinking: "" };
  const tail = { text: "", thinking: "" };
  let error = "无法连接模型服务";
  let ended = false, delivered = false;
  let reason: string | undefined;
  try {
    const response = await port.fetch(url, {
      method: "POST", headers, body: JSON.stringify(body), signal, redirect: "error",
    });
    if (!response.ok || !response.body) {
      const body = await response.text();
      let detail: unknown = body;
      try { detail = JSON.parse(body); } catch { /* plain text */ }
      const message = summary(detail);
      yield* failure(turn, `模型请求失败 (HTTP ${response.status})` + (message ? " " + message : ""));
      return;
    }
    delivered = true;
    yield { type: history.length ? "session.resumed" : "session.started", sessionId: turn.sessionId, attemptId: turn.attemptId };
    history.push(user);
    yield { ...turn, type: "turn.started" };
    error = "模型响应未完成";
    const stream = response.headers.get("content-type")?.includes("text/event-stream");
    const frames = stream ? readSSE(response.body) : [await response.text()];
    for await (const data of frames) {
      if (data === "[DONE]") break;
      const f: Frame = JSON.parse(data);
      if (f.error || f.type === "error" || f.response?.error) {
        error = summary(f.response?.error ?? f) || error;
        ended = false;
        break;
      }
      if (!stream || f.type === "response.completed" || f.type === "response.incomplete" || f.type === "response.failed") {
        const result = f.response ?? f;
        const final = finalText(protocol, result);
        if (final) { output.text = redact(final); tail.text = ""; }
        Object.assign(raw, result.usage);
        if (protocol === "openai-chat") {
          reason = result.choices?.[0]?.finish_reason ?? undefined;
          ended = reason === "stop";
        } else if (protocol === "anthropic") {
          reason = result.stop_reason;
          ended = reason === "end_turn" || reason === "stop_sequence";
        } else {
          reason = result.status ?? f.type?.slice("response.".length);
          ended = reason === "completed" && (!stream || f.type === "response.completed");
        }
        break;
      }
      const delta: Partial<typeof output> = {};
      if (protocol === "openai-responses") {
        if (f.type === "response.output_text.delta" && typeof f.delta === "string") delta.text = f.delta;
        if (/^response\.reasoning.*[._]delta$/.test(f.type ?? "") && typeof f.delta === "string") delta.thinking = f.delta;
      } else if (protocol === "anthropic") {
        if (f.type === "content_block_start" && f.content_block?.type === "text") delta.text = f.content_block.text;
        if (f.type === "content_block_delta" && typeof f.delta === "object") {
          if (f.delta?.type === "text_delta") delta.text = f.delta.text;
          if (f.delta?.type === "thinking_delta") delta.thinking = f.delta.thinking;
        }
        Object.assign(raw, f.message?.usage, f.usage);
        if (f.type === "message_delta" && typeof f.delta === "object") reason = f.delta?.stop_reason;
        if (f.type === "message_stop") {
          ended = !reason || reason === "end_turn" || reason === "stop_sequence";
          break;
        }
      } else {
        delta.text = f.choices?.[0]?.delta?.content;
        delta.thinking = f.choices?.[0]?.delta?.reasoning_content;
        if (f.choices?.[0]?.finish_reason) {
          reason = f.choices[0].finish_reason;
          ended = reason === "stop"; // Usage may follow in a separate chunk.
        }
        Object.assign(raw, f.usage);
      }
      for (const kind of ["thinking", "text"] as const) {
        if (!delta[kind]) continue;
        const clean = redact(tail[kind] + delta[kind]);
        let n = Math.min(key.length - 1, clean.length);
        while (n > 0 && !clean.endsWith(key.slice(0, n))) n--;
        tail[kind] = clean.slice(clean.length - n);
        const safe = clean.slice(0, clean.length - n);
        output[kind] += safe;
        if (safe) yield* blocks.emit(turn, turn.turnId, kind, kind, safe, "message.delta");
      }
    }
  } catch (cause) {
    error = summary(cause) || error;
    ended = false;
  }
  if (reason === "length" || reason === "max_tokens" || reason === "incomplete") error = "模型响应被截断";
  if (ended) {
    output.text += tail.text;
    output.thinking += tail.thinking;
  }
  const { text, thinking } = output;
  if (thinking) yield* blocks.emit(turn, turn.turnId, "thinking", "thinking", thinking, "message.final");
  if (!text) ended = false;
  if (delivered && text) {
    history.push({ role: "assistant", content: text });
    yield* blocks.emit(turn, turn.turnId, "text", "text", text, "message.final");
  }
  const count = usage(protocol, raw);
  if (count) yield { ...turn, type: "usage", scope: "turn", ...count };
  if (!ended && !signal?.aborted) yield* failure(turn, error);
  else yield { ...turn, type: "turn.completed", status: signal?.aborted ? "interrupted" : "completed" };
}

export const direct = {
  run,
  capabilities(routeId: string, route: DirectApiRoute): ProviderCapabilities {
    return { routeId, route: { kind: "direct", protocol: route.protocol }, streaming: "token",
      models: [route.model], features: ["interrupt", "usage"] };
  },
};
