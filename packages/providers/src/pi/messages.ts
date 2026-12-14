import { Blocks, type ProviderEvent, type Turn } from "../events.ts";
import { addUsage, tokens, type Tokens } from "../exec/turn.ts";

export interface PiMessage {
  type: string;
  assistantMessageEvent?: { type: string; contentIndex: number; delta: string };
  message?: {
    role: string;
    content?: { type: string; text?: string; thinking?: string }[];
    usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number; totalTokens?: number };
    stopReason?: string; errorMessage?: string;
  };
}

export function piMessages() {
  const blocks = new Blocks();
  let sequence = 0;
  let usage: Tokens | undefined;
  let error: string | undefined;
  let aborted = false;
  return {
    get usage() { return usage; },
    get error() { return error; },
    get aborted() { return aborted; },
    receive(turn: Turn, { type, message, assistantMessageEvent: part }: PiMessage): ProviderEvent[] {
      if (type === "message_start" && message?.role === "assistant") sequence++;
      const id = "pi-" + sequence;
      if (type === "message_update" && part && (part.type === "text_delta" || part.type === "thinking_delta")) {
        return blocks.emit(turn, id, String(part.contentIndex), part.type === "text_delta" ? "text" : "thinking",
          part.delta, "message.delta");
      }
      if (type !== "message_end" || message?.role !== "assistant") return [];
      const u = message.usage;
      if (u) {
        const read = u.cacheRead ?? 0, write = u.cacheWrite ?? 0;
        usage = addUsage(usage, tokens(u.input + read + write, u.output, read, write, 0, u.totalTokens));
      }
      error = message.stopReason === "error" ? message.errorMessage ?? "pi 请求失败" : undefined;
      aborted = message.stopReason === "aborted";
      return (message.content ?? []).flatMap((part, i) => {
        if (part.type !== "text" && part.type !== "thinking") return [];
        return blocks.emit(turn, id, String(i), part.type, part.text ?? part.thinking ?? "", "message.final");
      });
    },
  };
}
