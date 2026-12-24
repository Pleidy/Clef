import { editTarget, splitAgyModel } from "@clef/product";
import { orderedEfforts } from "../efforts.ts";
import type { Capability, ProviderCapabilities } from "@clef/contracts";
import { Blocks, type JsonObject, type ProviderEvent, type Turn } from "../events.ts";
import { cliRoute } from "../direct/routes.ts";
import { proxyName, type DriverOptions } from "../exec/launch.ts";
import { checkImages, failure, tokens, type ImageInput, type Send, type SessionOptions } from "../exec/turn.ts";

export const geminiUpgrade = "请升级 Gemini CLI 以恢复会话";

export const geminiInitialize = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } } };
export const geminiAuthError = "Gemini ACP 认证失败";

type Driver = "gemini" | "agy" | "opencode" | "dsh";
type Options = SessionOptions & DriverOptions & { mcpServers?: JsonObject[] };
type Choice = { value: string } | { options: Choice[] };
type Config = { id: string; category?: string; currentValue: string; options?: Choice[] };
type Permission = { kind: string; optionId: string };
type ToolCall = { locations?: { path: string }[]; kind?: string; status?: string; content?: JsonObject[]; toolCallId?: string; title?: string; toolName?: string; rawInput?: JsonObject };
interface Agent {
  loadSession?: boolean;
  promptCapabilities?: { image?: boolean };
  sessionCapabilities?: { resume?: object; fork?: object; close?: object };
}
interface AcpFrame {
  id?: string | number;
  method?: string;
  error?: { code?: number; message: string };
  params?: {
    sessionId: string;
    update?: Omit<ToolCall, "content"> & { sessionUpdate: string; messageId?: string; content?: { type: string; text: string } | JsonObject[];
      configOptions?: Config[]; availableCommands?: { name: string }[]; used?: number; size?: number };
    toolCall?: ToolCall;
    options?: Permission[];
  };
  result?: {
    authMethods?: { id: string }[]; protocolVersion?: number; agentInfo?: { version: string }; agentCapabilities?: Agent;
    sessionId?: string; configOptions?: Config[]; stopReason?: string;
    models?: { currentModelId: string; availableModels: { modelId: string }[] };
    usage?: { inputTokens: number; outputTokens: number; totalTokens: number; thoughtTokens?: number;
      cachedReadTokens?: number; cachedWriteTokens?: number };
  };
}

function values(options: Choice[] = []): string[] {
  return options.flatMap(o => "options" in o ? values(o.options) : [o.value]);
}

function createSession(driver: Driver, options: Options, send: Send) {
  const { attemptId, routeId, cwd, resumeSessionId, fork, proxy, profile, mcpServers = [] } = options;
  const route = cliRoute(driver, "acp", proxy);
  const features = new Set<Capability>();
  let agent: Agent | undefined;
  let config: Config[] = [];
  let commands: string[] = [];
  let contextUsage: { used: number; limit: number } | undefined;
  let sessionId = "";
  let legacyModels: string[] = [];
  let legacyCurrent: string | undefined;
  let combinedEffort = false;
  let version: string | undefined;
  let loading = false;
  const permissions = (choices: Permission[]) => driver === "gemini"
    ? choices.filter(o => o.kind === "allow_once" || o.kind === "reject_once" || o.kind === "reject") : choices;
  let pending: { id: string; value: string } | undefined;
  let turn: Turn | undefined;
  let started = false;
  let blocks = new Blocks();
  const partial = new Map<string, { messageId: string; kind: "thinking" | "text"; text: string }>();
  const requests = new Map<string | number, Permission[]>();
  const tools = new Map<string, ToolCall>();
  const rpc = (id: string, method: string, params: object) => send({ jsonrpc: "2.0", id, method, params });
  const modelConfig = () => config.find(c => c.id === "model" || c.category === "model");
  const effortConfig = () => config.find(c => /variant|thinking|reasoning|effort/i.test(c.id + " " + c.category));
  const imageInput = () => agent?.promptCapabilities?.image === true;
  function capabilities(): ProviderCapabilities {
    const choices = modelConfig() ? values(modelConfig()?.options) : legacyModels;
    const variants = driver === "agy" ? choices.map(splitAgyModel) : [];
    const current = modelConfig()?.currentValue ?? legacyCurrent;
    const active = current && splitAgyModel(current).model;
    const levels = variants.flatMap(v => v.model === active && v.effort ? [v.effort] : []);
    return { routeId, route, features: [...features], commands,
      models: variants.length ? [...new Set(variants.map(v => v.model))] : choices,
      efforts: orderedEfforts(levels.length ? levels : values(effortConfig()?.options)),
      ...(sessionId && { streaming: driver === "dsh" ? "block" : "token" }),
      permissionModes: driver === "agy" || driver === "gemini" ? ["full-access", "ask"] : ["full-access", "ask", "read-only"] };
  }

  async function open(result: NonNullable<AcpFrame["result"]>) {
    if (result.protocolVersion !== 1 || (!result.agentInfo && driver !== "gemini") || !result.agentCapabilities) {
      throw new Error("ACP 握手缺少版本或能力声明");
    }
    agent = result.agentCapabilities;
    version = result.agentInfo?.version;
    if (driver === "dsh") features.add("authStatus");
    const caps = agent.sessionCapabilities;
    const resume = driver !== "gemini" && caps?.resume;
    if (resume || agent.loadSession) features.add("resume");
    if (driver === "gemini") {
      if (agent.loadSession) features.add("takeover");
      features.add("toolEvents");
      features.add("commandOutput");
      features.add("fileChanges");
    }
    if (caps?.fork) features.add("fork");
    if (imageInput()) features.add("imageInput");
    if (fork && (!resumeSessionId || !caps?.fork)) throw new Error("ACP 未声明分叉能力或缺少原会话");
    if (resumeSessionId && !fork && !features.has("resume")) throw new Error(
      driver === "gemini" ? geminiUpgrade : "ACP 未声明续接能力");
    if (driver === "gemini" && resumeSessionId && !fork && (options.apiKeyRef || options.geminiAuth)) {
      const methodId = options.geminiAuth ?? "gemini-api-key";
      if (!result.authMethods?.some(m => m.id === methodId)) throw new Error(geminiAuthError);
      await rpc("authenticate", "authenticate", { methodId });
      return;
    }
    await openSession();
  }

  async function openSession() {
    const resume = driver !== "gemini" && agent?.sessionCapabilities?.resume;
    const method = fork ? "session/fork" : !resumeSessionId ? "session/new"
      : resume ? "session/resume" : "session/load";
    loading = method === "session/load";
    await rpc(resumeSessionId && !fork ? "resume" : "open", method,
      { cwd, mcpServers, ...(resumeSessionId && { sessionId: resumeSessionId }) });
  }

  async function configure(id: string, result: NonNullable<AcpFrame["result"]>): Promise<ProviderEvent[]> {
    if (id === "open" || id === "resume") {
      loading = false;
      sessionId = result.sessionId ?? (id === "resume" ? resumeSessionId! : "");
      if (driver === "gemini" && id === "resume" && sessionId !== resumeSessionId) throw new Error("Gemini 会话 ID 不匹配");
      if (!sessionId) throw new Error("ACP 未返回会话 ID");
    }
    if (result.configOptions) config = result.configOptions;
    const model = modelConfig();
    let selected = proxy ? proxyName(proxy) + "/" + proxy.model : profile?.model;
    if (id === "open" || id === "resume") {
      if (driver === "agy" || driver === "gemini") {
        legacyModels = result.models?.availableModels.map(m => m.modelId) ?? [];
        legacyCurrent = result.models?.currentModelId ?? (driver === "gemini" ? selected : undefined);
      }
      if (driver === "agy") {
        const choices = model ? values(model.options) : legacyModels;
        const current = model?.currentValue ?? legacyCurrent;
        const requested = splitAgyModel(selected ?? current ?? "");
        const level = profile?.effort || requested.effort;
        const matches = choices.filter(value => {
          const variant = splitAgyModel(value);
          return (variant.model === requested.model || variant.model.endsWith("/" + requested.model)) &&
            variant.effort && (!level || variant.effort === level);
        });
        if (matches.length && (level || !choices.includes(requested.model))) {
          selected = current && matches.includes(current) ? current : matches[0];
          combinedEffort = true;
        }
      }
      if (selected && model) {
        let value = selected;
        if (driver === "dsh") {
          const index = proxy ? proxyName(proxy).length : selected.indexOf("/");
          value = JSON.stringify([index < 0 ? "deepseek-official" : selected.slice(0, index), selected.slice(index + 1)]);
        }
        if (value !== model.currentValue) {
          const choices = values(model.options);
          if (!choices.includes(value)) {
            const matches = choices.filter(c => c.endsWith("/" + value));
            if (proxy || matches.length !== 1) throw new Error("ACP 未提供所选模型");
            value = matches[0];
          }
          pending = { id: model.id, value };
          await rpc("select", "session/set_config_option", { sessionId, configId: model.id, value });
          return [];
        }
      } else if (selected && (result.models?.currentModelId ?? legacyCurrent) !== selected) {
        if (!result.models?.availableModels.some(m => m.modelId === selected)) throw new Error("ACP 未提供所选模型");
        if (driver === "agy" || driver === "gemini") legacyCurrent = selected;
        await rpc("select", "session/set_model", { sessionId, modelId: selected });
        return [];
      }
    }
    const expected = pending;
    if (expected && !config.some(c => c.id === expected.id && c.currentValue === expected.value)) {
      throw new Error("ACP 未确认所选配置");
    }
    pending = undefined;
    if (profile?.effort && !combinedEffort && id !== "effort" && (driver !== "dsh" || effortConfig())) {
      const effort = effortConfig();
      if (!effort || !values(effort.options).includes(profile.effort)) throw new Error("ACP 未提供所选思考强度");
      if (effort.currentValue !== profile.effort) {
        pending = { id: effort.id, value: profile.effort };
        await rpc("effort", "session/set_config_option", { sessionId, configId: effort.id, value: profile.effort });
        return [];
      }
    }
    features.add("interrupt");
    if (driver === "opencode" && version === "1.19.6") features.add("compact");
    return [{ type: resumeSessionId && !fork ? "session.resumed" : "session.started", attemptId, sessionId }];
  }

  function begin(): ProviderEvent[] {
    if (started || !turn) return [];
    started = true;
    return [{ ...turn, type: "turn.started" }];
  }
  function finish(result?: AcpFrame["result"], error?: string): ProviderEvent[] {
    const active = turn!;
    const events = error ? [] : begin();
    for (const { messageId, kind, text } of partial.values()) {
      events.push(...blocks.emit(active, messageId, kind, kind, text, "message.final"));
    }
    for (const requestId of requests.keys()) events.push({ ...active, type: "decision.closed", requestId, revision: 1 });
    requests.clear();
    turn = undefined;
    const u = result?.usage;
    if (u) {
      features.add("usage");
      const read = u.cachedReadTokens ?? 0, write = u.cachedWriteTokens ?? 0;
      events.push({ ...active, type: "usage", scope: "turn",
        ...tokens(u.inputTokens + read + write, u.outputTokens, read, write, u.thoughtTokens, u.totalTokens) });
    }
    if (error) return [...events, ...failure(active, error)];
    const status = result?.stopReason === "cancelled" ? "interrupted"
      : result?.stopReason === "end_turn" ? "completed" : "failed";
    return [...events, { ...active, type: "turn.completed", status }];
  }
  async function receive(frame: AcpFrame): Promise<ProviderEvent[]> {
    const { method, id, params, result, error } = frame;
    if (method === undefined) {
      if (turn && id === "prompt:" + turn.turnId) return finish(result, error?.message);
      if (id === "authenticate" && driver === "gemini") {
        if (error) throw new Error(geminiAuthError);
        await openSession();
      } else if (id === "initialize" || id === "open" || id === "resume" || id === "select" || id === "effort") {
        if (error) throw Object.assign(new Error(error.message), { code: error.code });
        if (id === "initialize") await open(result!);
        else return configure(id, result!);
      }
      return [];
    }
    if (id !== undefined && (method !== "session/request_permission" || !params?.toolCall || !turn ||
        (sessionId && params.sessionId !== sessionId))) {
      const error = method === "session/request_permission" ? { code: -32602, message: "Invalid params" }
        : { code: -32601, message: "Method not found" };
      await send({ jsonrpc: "2.0", id, error });
      return [];
    }
    if (!params || (sessionId && params.sessionId !== sessionId)) return [];
    const { update, toolCall } = params;
    if (method === "session/request_permission" && turn && id !== undefined && toolCall) {
      const choices = permissions(params.options ?? []);
      const tool = { ...tools.get(toolCall.toolCallId ?? ""), ...toolCall };
      requests.set(id, choices);
      features.add("approval");
      if (choices.some(c => c.kind === "allow_always")) features.add("sessionApproval");
      // Only a structured tool name and an unambiguous one-time choice can
      // identify a plain file read. A display title alone proves nothing.
      const raw = tool.rawInput;
      const { path, edit } = editTarget(tool.kind, tool.toolName ?? tool.title, raw);
      const paths = new Set<string>();
      if (edit) {
        if (typeof path === "string") paths.add(path);
        for (const file of tool.locations ?? []) paths.add(file.path);
      }
      for (const block of tool.content ?? []) {
        if (block.type === "diff" && typeof block.path === "string") paths.add(block.path);
      }
      const readPath = raw && Object.keys(raw).length === 1 && choices.some(c => c.kind === "allow_once" && c.optionId) &&
        (tool.toolName === "read" ? raw.filePath : tool.toolName === "read_file" ? raw.path : undefined);
      return [...begin(), { ...turn, type: "decision.requested", requestId: id, revision: 1, kind: "approval",
        ...(typeof toolCall.toolCallId === "string" && toolCall.toolCallId && { stepId: toolCall.toolCallId }),
        ...(paths.size && { writePaths: [...paths] }),
        ...(typeof readPath === "string" && { readPath }),
        tool: tool.toolName ?? tool.title ?? "Tool", input: { rawInput: tool.rawInput ?? {}, options: choices } }];
    }
    if (method !== "session/update" || !update || loading) return [];
    const { sessionUpdate, content, used, size } = update;
    if (turn && update.toolCallId && (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update")) {
      const { toolCallId } = update;
      const last = tools.get(toolCallId);
      tools.set(toolCallId, { ...last, ...update, content: Array.isArray(content) ? content : last?.content });
      return begin();
    }
    if (sessionUpdate === "config_option_update") config = update.configOptions ?? [];
    if (sessionUpdate === "available_commands_update") {
      commands = (update.availableCommands ?? []).map(c => c.name);
      if (commands.includes("compact")) features.add("compact");
      else if (!(driver === "opencode" && version === "1.19.6")) features.delete("compact");
    }
    if (sessionUpdate === "usage_update" && used !== undefined && size && size > 0) {
      contextUsage = { used, limit: size };
      features.add("contextUsage");
    }
    if (!turn || Array.isArray(content) || content?.type !== "text" ||
        (sessionUpdate !== "agent_message_chunk" && sessionUpdate !== "agent_thought_chunk")) return [];
    const kind = sessionUpdate === "agent_message_chunk" ? "text" : "thinking";
    const messageId = update.messageId ?? turn.turnId;
    const key = JSON.stringify([messageId, kind]);
    const block = partial.get(key) ?? { messageId, kind, text: "" };
    block.text += content.text;
    partial.set(key, block);
    return [...begin(), ...blocks.emit(turn, messageId, kind, kind, content.text, "message.delta")];
  }

  async function startTurn(turnId: string, text: string, images: ImageInput[] = []) {
    checkImages(imageInput(), images);
    turn = { attemptId, sessionId, turnId };
    started = false;
    partial.clear();
    tools.clear();
    blocks = new Blocks();
    await rpc("prompt:" + turnId, "session/prompt", { sessionId, prompt: [{ type: "text", text }, ...images] });
  }

  return {
    initialize: () => rpc("initialize", "initialize", driver === "gemini" ? geminiInitialize : { protocolVersion: 1, clientCapabilities: { session: { compaction: {} } } }),
    receive, startTurn, capabilities,
    restore(active: Turn, id: string | number, options: Permission[]) {
      turn = active;
      sessionId = active.sessionId;
      started = true;
      requests.set(id, permissions(options));
    },
    get model() {
      const value = modelConfig()?.currentValue ?? legacyCurrent;
      return driver === "agy" && value ? splitAgyModel(value).model : value;
    },
    get contextUsage() { return contextUsage; },
    interrupt: () => send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }),
    compact: (turnId: string) => {
      if (!features.has("compact")) throw new Error("ACP 未声明压缩能力");
      return startTurn(turnId, "/compact");
    },
    async approve(id: number | string, decision: "once" | "session" | "deny") {
      const kind = { once: "allow_once", session: "allow_always", deny: "reject_once" }[decision];
      const option = requests.get(id)?.find(o => o.kind === kind || (driver === "gemini" && decision === "deny" && o.kind === "reject"));
      if (!turn || !requests.has(id) || (!option && decision !== "deny")) throw new Error("当前请求未提供该权限选项");
      const outcome = option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" };
      await send({ jsonrpc: "2.0", id, result: { outcome } });
      requests.delete(id);
      return { ...turn, type: "decision.closed", requestId: id, revision: 1 } as const;
    },
  };
}

export function acp(id: Driver) {
  return { id, available: true, createSession: (options: Options, send: Send) => createSession(id, options, send) };
}
