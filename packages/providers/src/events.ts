import type { Json } from "@clef/wire";
export type { Json };
export type JsonObject = { [key: string]: Json };

export interface Turn {
  attemptId: string;
  sessionId: string;
  turnId: string;
}

export interface Decision {
  requestId: string | number;
  attemptId: string;
  revision: number;
}

export interface Question {
  id: string;
  question: string;
  header?: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  isSecret?: boolean;
}

export type DecisionRequest = Turn & Decision & { type: "decision.requested"; stepId?: string } & (
  | { kind: "approval"; tool: string; input: JsonObject; simpleCommand?: true; readPath?: string; writePaths?: string[] }
  | { kind: "question"; questions: Question[]; method?: string }
  | { kind: "form"; message: string; schema: JsonObject }
);

export interface MessageBlock extends Turn {
  type: "message.delta" | "message.final";
  messageId: string;
  blockId: string;
  version: number;
  kind: "text" | "thinking" | "commentary";
  text: string;
}

export type ProviderEvent =
  | MessageBlock
  | DecisionRequest
  | { type: "request.unsupported"; response: JsonObject; message: string }
  | (Turn & Decision & { type: "decision.closed" })
  | { type: "session.started" | "session.resumed"; sessionId: string; attemptId: string }
  | (Turn & { type: "turn.started" })
  | (Turn & { type: "turn.completed"; status: "completed" | "interrupted" | "failed" })
  | (Turn & { type: "subagent"; id: string; title?: string; status: "started" | "completed" | "failed" })
  | (Turn & { type: "usage"; scope: "last" | "session" | "turn"; input: number; output: number;
              cacheRead: number; cacheWrite: number; reasoning: number; total: number })
  | (Turn & { type: "error"; message: string; retryable: boolean });

// One instance per attempt. Versions count received frames, never distinct strings.
export class Blocks {
  private versions = new Map<string, number>();
  private final = new Set<string>();

  emit(turn: Turn, messageId: string, blockId: string, kind: MessageBlock["kind"],
       text: string, type: MessageBlock["type"]): MessageBlock[] {
    const key = JSON.stringify([turn.sessionId, turn.turnId, messageId, blockId]);
    if (this.final.has(key)) return [];
    const version = (this.versions.get(key) ?? 0) + 1;
    this.versions.set(key, version);
    if (type === "message.final") this.final.add(key);
    return [{ ...turn, type, messageId, blockId, kind, text, version }];
  }
}

export interface ParserContext {
  attemptId: string;
  turnId: string;
  resumeSessionId?: string;
}
