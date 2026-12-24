import { Blocks, type JsonObject, type ProviderEvent, type Turn } from "./events.ts";

interface AcpFrame {
  method?: string;
  id?: number | string;
  params?: {
    sessionId: string;
    update?: { sessionUpdate: string; messageId?: string; content?: { type: string; text: string } };
    toolCall?: { toolCallId?: string; title: string; rawInput: JsonObject };
    options?: JsonObject[];
  };
  result?: { stopReason?: string };
  error?: { message: string };
}

export function createAcpParser(turn: Turn) {
  const blocks = new Blocks();
  return ({ method, id, params, result, error }: AcpFrame): ProviderEvent[] => {
    if (error) return [{ ...turn, type: "error", message: error.message, retryable: false }];
    if (result?.stopReason) {
      return [{ ...turn, type: "turn.completed",
        status: result.stopReason === "cancelled" ? "interrupted" : "completed" }];
    }
    if (!params) return [];
    const scope = { ...turn, sessionId: params.sessionId };
    const { update, toolCall } = params;
    if (method === "session/request_permission" && id !== undefined && toolCall) {
      return [{ ...scope, type: "decision.requested", kind: "approval", requestId: id, revision: 1,
        ...(typeof toolCall.toolCallId === "string" && toolCall.toolCallId && { stepId: toolCall.toolCallId }), tool: toolCall.title, input: { rawInput: toolCall.rawInput, options: params.options ?? [] } }];
    }
    if (method === "session/update" && update?.content?.type === "text" &&
        ["agent_message_chunk", "agent_thought_chunk"].includes(update.sessionUpdate)) {
      const kind = update.sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
      return blocks.emit(scope, update.messageId ?? turn.turnId, kind, kind, update.content.text, "message.delta");
    }
    return [];
  };
}
