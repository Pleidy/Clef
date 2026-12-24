import type { Capability, ProviderCapabilities } from "@clef/contracts";
import { cliRoute } from "../direct/routes.ts";
import type { JsonObject, ProviderEvent, Turn } from "../events.ts";
import { proxyName, type DriverOptions } from "../exec/launch.ts";
import { checkImages, failure, type ImageInput, type Send, type SessionOptions } from "../exec/turn.ts";
import { piLaunch } from "./launch.ts";
import { piMessages, type PiMessage } from "./messages.ts";

interface Frame extends PiMessage {
  id?: string; command?: string; success?: boolean; error?: string; title?: string;
  method?: string; options?: string[];
  data?: {
    model?: { id: string; provider: string; input?: string[]; reasoning?: boolean };
    sessionId?: string; sessionFile?: string; isStreaming?: boolean; autoCompactionEnabled?: boolean;
    steeringMode?: string; contextUsage?: { tokens: number | null; contextWindow: number };
    disposition?: string; cancelled?: boolean;
  };
}

function createSession(options: DriverOptions & SessionOptions, send: Send) {
  const { routeId, attemptId, resumeSessionId, proxy } = options;
  const route = cliRoute("pi", "rpc", proxy);
  const features = new Set<Capability>();
  let sessionId = "";
  let turn: Turn | undefined;
  let messages = piMessages();
  let model: NonNullable<Frame["data"]>["model"];
  let contextUsage: { used: number; limit: number } | undefined;
  const requests = new Map<string, { method?: string; approval: boolean }>();
  const rpc = (type: string, params: object = {}) => send({ type, id: type, ...params });
  let cloning = false;
  let started = false;
  function capabilities(): ProviderCapabilities {
    return { routeId, route, features: [...features], models: model ? [model.provider + "/" + model.id] : [],
      permissionModes: ["full-access", "ask", "read-only"], ...(sessionId && { streaming: "token" }) };
  }
  function begin(): ProviderEvent[] {
    if (!turn || started) return [];
    started = true;
    return [{ ...turn, type: "turn.started" }];
  }
  function finish(error?: string): ProviderEvent[] {
    const active = turn!;
    const events: ProviderEvent[] = [];
    if (messages.usage) {
      features.add("usage");
      events.push({ ...active, type: "usage", scope: "turn", ...messages.usage });
    }
    for (const requestId of requests.keys()) events.push({ ...active, type: "decision.closed", requestId, revision: 1 });
    requests.clear();
    turn = undefined;
    if (error) return [...events, ...failure(active, error)];
    return [...events, { ...active, type: "turn.completed", status: messages.aborted ? "interrupted" : "completed" }];
  }

  async function receive(frame: Frame): Promise<ProviderEvent[]> {
    const { type, id, method, command, data } = frame;
    if (type === "response") {
      if (command === "get_session_stats") {
        const usage = data?.contextUsage;
        if (usage && usage.tokens !== null && usage.contextWindow > 0) {
          contextUsage = { used: usage.tokens, limit: usage.contextWindow };
          features.add("contextUsage");
        } else {
          contextUsage = undefined;
          features.delete("contextUsage");
        }
        return turn ? finish(messages.error) : [];
      }
      if (!frame.success) {
        if (command === "clear_queue") return [];
        if (turn && command === "prompt") return finish(frame.error ?? "pi 请求失败");
        throw new Error(frame.error ?? "pi RPC 请求失败");
      }
      if (command === "clone") {
        if (data?.cancelled) throw new Error("pi 已取消分叉");
        cloning = true;
        await rpc("get_state");
      }
      if (command === "get_state") {
        if (!data?.sessionId || typeof data.isStreaming !== "boolean") throw new Error("pi RPC 握手缺少会话状态");
        if (!cloning && resumeSessionId && data.sessionId !== resumeSessionId) throw new Error("pi 未续接所选会话");
        if (options.fork && !cloning && !sessionId) {
          await rpc("clone");
          return [];
        }
        sessionId = data.sessionId;
        model = data.model;
        if (proxy && (model?.id !== proxy.model || model.provider !== proxyName(proxy))) {
          throw new Error("pi 未选择代理端模型");
        }
        features.add("interrupt");
        if (data.sessionFile) { features.add("resume"); features.add("fork"); }
        if (data.steeringMode) features.add("steer");
        if (typeof data.autoCompactionEnabled === "boolean") features.add("compact");
        if (model?.input?.includes("image")) features.add("imageInput");
        else features.delete("imageInput");
        const resumed = !!resumeSessionId && !cloning;
        cloning = false;
        return [{ type: resumed ? "session.resumed" : "session.started", attemptId, sessionId }];
      }
      if (command === "prompt" && turn) {
        const events = begin();
        return data?.disposition === "handled" ? [...events, ...finish()] : events;
      }
      return [];
    }
    if (!turn) return [];
    if (type === "agent_start") return begin();
    if (type === "agent_settled") {
      if (messages.aborted) return finish();
      await rpc("get_session_stats");
      return [];
    }
    if (type === "extension_ui_request" && id && method && ["select", "confirm", "input", "editor"].includes(method)) {
      const title = frame.title ?? "";
      let input: { clefApproval?: boolean; toolCallId?: string; toolName: string; input: JsonObject } | undefined;
      if (method === "select" && title.startsWith('{"clefApproval":true,')) input = JSON.parse(title);
      const key = { ...turn, type: "decision.requested", requestId: id, revision: 1 } as const;
      requests.set(id, { method, approval: !!input?.clefApproval });
      if (input?.clefApproval) {
        features.add("approval");
        const readPath = input.toolName === "read" && input.input && Object.keys(input.input).length === 1 && input.input.path;
        const file = (input.toolName === "edit" || input.toolName === "write") && input.input.path;
        return [{ ...key, kind: "approval", ...(typeof input.toolCallId === "string" && input.toolCallId && { stepId: input.toolCallId }), tool: input.toolName, input: input.input,
          ...(typeof file === "string" && { writePaths: [file] }),
          ...(typeof readPath === "string" && { readPath }) }];
      }
      features.add("question");
      const choices = method === "confirm" ? ["是", "否"] : frame.options;
      return [{ ...key, kind: "question", method, questions: [{ id, question: title,
        options: choices?.map(label => ({ label })) }] }];
    }
    return messages.receive(turn, frame);
  }

  async function submit(type: "steer" | "prompt", message: string, images: ImageInput[] = [], id: string = type) {
    checkImages(features.has("imageInput"), images);
    await rpc(type, { id, message, ...(images.length && { images }) });
  }

  return {
    capabilities, receive, initialize: () => rpc("get_state"),
    restore(active: Turn, id: string, approval: boolean, method?: string) {
      turn = active;
      sessionId = active.sessionId;
      started = true;
      requests.set(id, { method, approval });
    },
    get contextUsage() { return contextUsage; },
    startTurn(turnId: string, prompt: string, images?: ImageInput[]) {
      turn = { attemptId, sessionId, turnId };
      started = false;
      messages = piMessages();
      return submit("prompt", prompt, images);
    },
    steer: (text: string, images?: ImageInput[], id?: string) => submit("steer", text, images, id),
    interrupt: async () => { await rpc("abort"); await rpc("clear_queue").catch(() => {}); },
    compact: () => rpc("compact"),
    fork: () => rpc("clone"),
    async answer(id: string, value?: string) {
      const request = requests.get(id);
      if (!request || !turn) throw new Error("pi 请求已关闭");
      if (request.approval && value !== "once" && value !== undefined && value !== "deny") throw new Error("pi 未提供该权限选项");
      const response = request.approval ? { value: value === "once" ? "允许一次" : "拒绝" }
        : value === undefined ? { cancelled: true } : request.method === "confirm" ? { confirmed: value === "是" } : { value };
      await send({ type: "extension_ui_response", id, ...response });
      requests.delete(id);
      return { ...turn, type: "decision.closed", requestId: id, revision: 1 } as const;
    },
  };
}

export const pi = {
  id: "pi", available: true, createSession,
  buildLaunch: (options: DriverOptions) => piLaunch(options, "rpc"),
} as const;
