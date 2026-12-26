import { cliName } from '@clef/product'
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import {
  AgentQuery, Command, SessionInfo, localFrame, parseLocalReply, type WireFrame, type Counts, type Cursor, type Hello, type Receipt, type ReceiptLookup,
  type Subscription,
} from "@clef/contracts";
import { type TaskLabel, inboxStream, readLabel, taskLabel, connectUnix, localHost, localSocketPath, localVersions, versions as desktopVersions } from "@clef/wire";
import type { Args, Engine, EngineReply, WaitFrame } from "./ports.ts";

function cursor(stream: string): Cursor {
  return { host: localHost, stream, generation: 0, seq: 0 };
}

function task(args: Args) {
  const { master_session_id, master_title, master_cwd, run_title, workflow_stage, conflict_policy, label: title } = args as Record<string, string>;
  return {
    sessionId: args.session_id, prompt: args.prompt, projectId: args.cwd ?? master_cwd ?? process.cwd(),
    isolation: args.isolation, taskIntent: args.task_intent, parentAttemptId: process.env.CLEF_PARENT_ATTEMPT || args.parent_attempt_id,
    label: taskLabel({ title, master_session_id, master_title, master_source: args.master_source as TaskLabel["master_source"], master_cwd, run_title, workflow_stage, conflict_policy }), dependsOn: args.depends_on, includeUpstream: args.include_upstream,
    execution: {
      routeId: args.custom_provider_id ?? args.provider ?? "codex", profile: args.model_profile, model: args.model,
      effort: args.effort, fast: args.fast, permissionMode: args.read_only ? "read-only" : args.permission_mode,
    },
  };
}

function body(name: string, args: Args) {
  if (process.env.CLEF_PARENT_ATTEMPT && ["agent_start", "agent_run", "agent_review", "agent_batch"].includes(name)) {
    throw new Error("请在 Clef 对话中明确发送派发指令。已有会话不能自行派发。")
  }
  const { session_id: sessionId, run_id: runId, attempt_id: attemptId, prompt, decision, operationId } = args;
  const run = runId ?? (args.master_session_id && args.run_title ? createHash("sha256")
    .update(JSON.stringify([args.master_session_id, args.run_title]))
    .digest("base64url").slice(0, 22) : operationId);
  switch (name) {
    case "agent_review":
    case "agent_start": {
      if (sessionId) return { kind: "continue", sessionId, prompt, runId: args.run_title ? run : runId, runTitle: args.run_title };
      const review = name === "agent_review";
      const options = review ? { ...args, provider: args.provider ?? "claude",
        read_only: args.read_only ?? (args.permission_mode === undefined), task_intent: "review" } : args;
      return { kind: "dispatch", runId: run, taskId: args.task_id ?? operationId, ...task(options) };
    }
    case "agent_batch":
      return { kind: "batch", runId: run, maxParallel: args.max_parallel,
        tasks: (args.tasks as Args[]).map(row => ({ ...task({ ...args, ...row }), taskId: row.task_id })) };
    case "agent_reply":
      return decision ? { kind: "answer", sessionId, decision, answer: args.answer ?? { kind: "reply", text: prompt } }
        : { kind: "continue", sessionId, prompt, runId };
    case "agent_resolve_waiting":
      return { kind: "resolveWaiting", sessionId, decision, note: args.note };
    case "agent_queue":
      if (args.action === "edit") return { kind: "queueEdit", sessionId, messageId: args.message_id, prompt };
      if (args.action === "remove" || args.action === "sendNow") return {
        kind: args.action === "remove" ? "queueRemove" : "queueSendNow", sessionId, messageId: args.message_id };
      throw new Error("unknown-queue-action");
    case "agent_name_session":
      return { kind: "nameSession", sessionId, title: args.title };
    case "agent_interrupt":
      return { kind: "stop", target: attemptId ? { attemptId } : sessionId ? { sessionId } : { runId } };
    case "agent_finish_run":
      return { kind: "finishRun", runId, summary: args.summary };
    case "agent_merge_worktree":
    case "agent_discard_worktree":
      return { kind: "worktree", sessionId, action: name === "agent_merge_worktree" ? "merge" : "discard",
        confirm: args.confirm ?? false, preview: args.preview };
  }
}

function query(name: string, args: Args) {
  const { run_id: runId, attempt_id: attemptId, session_id: sessionId, batch_id: batchId,
    offset, limit, provider, status, detail, ref, cursor } = args;
  switch (name) {
    case "agent_list_sessions": return { kind: "sessions", runId: args.master_session_id
      ? taskLabel({ title: runId as string, master_session_id: String(args.master_session_id) }) : runId,
      provider, status, offset, limit };
    case "agent_view": return detail === "item" ? { kind: "item", ref, offset, limit }
      : { kind: "view", runId, attemptId, sessionId, batchId, detail, offset, limit, cursor };
    case "agent_check_update": return { kind: "update", force: args.force };
  }
}

// Each subscription owns its Unix session. Closing a wait never stops the turn.
export class LocalEngine implements Engine {
  private path: string;
  private client: Hello["client"];

  constructor(path = localSocketPath(), client: Hello["client"] = "cli") {
    this.path = path;
    this.client = client;
  }

  private async *frames(request: WireFrame, signal: AbortSignal, sent?: () => void): AsyncGenerator<WireFrame> {
    signal.throwIfAborted();
    const incoming = new PassThrough({ objectMode: true });
    const link = await connectUnix(this.path, {
      onMessage(value) {
        const frame = localFrame(value);
        if (frame) incoming.write(frame);
      },
    });
    void link.closed.then(() => incoming.end());
    const subscription = request.type === "command" && request.body.kind === "subscribe" ? request.body : null;
    const versions = this.client === "desktop" ? desktopVersions : localVersions;
    let ready = false;
    const close = () => {
      if (subscription && ready && !incoming.writableEnded) {
        link.send({ type: "command", operationId: crypto.randomUUID(),
          body: { kind: "unsubscribe", subscriptionId: subscription.subscriptionId } });
      }
      ready = false;
      link.close();
    };
    signal.addEventListener("abort", close);
    try {
      signal.throwIfAborted();
      link.send({ type: "hello", versions, client: this.client });
      for await (const frame of incoming as AsyncIterable<WireFrame>) {
        if (!ready) {
          if (frame.type === "incompatible" || (frame.type === "welcome" &&
              (frame.version < versions.min || frame.version > versions.max))) throw new Error("Clef 协议版本不匹配");
          if (frame.type !== "welcome" || frame.host !== localHost) throw new Error("Clef 主机不匹配");
          ready = true;
          link.send(request);
          sent?.();
          continue;
        }
        if (subscription && "subscriptionId" in frame && frame.subscriptionId !== subscription.subscriptionId) continue;
        if (frame.type === "receipt.error") throw new Error(frame.code, { cause: frame });
        if (subscription && frame.type === "receipt" && frame.result.status === "rejected") {
          throw new Error(frame.result.reason);
        }
        yield frame;
      }
      signal.throwIfAborted();
      throw new Error("引擎连接已断开");
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  }

  async request(command: Command | ReceiptLookup, signal = new AbortController().signal, sent?: () => void): Promise<Receipt> {
    for await (const frame of this.frames(command, signal, sent)) {
      if (frame.type === "receipt" && frame.operationId === command.operationId) return frame;
    }
    throw new Error("引擎未返回回执");
  }

  async call(name: string, args: Args, signal: AbortSignal): Promise<EngineReply> {
    if (name === "agent_workflow") {
      const { action, id, name: title } = args;
      if (action !== "list" && action !== "get") throw new Error("参数格式无效");
      const socket = createConnection({ path: join(dirname(this.path), "com.clef.workflows.v1.sock"), signal });
      socket.setEncoding("utf8");
      socket.write(JSON.stringify({ op: action, id, name: title }) + "\n");
      let line = "";
      for await (const chunk of socket) {
        line += chunk;
        if (!line.includes("\n")) continue;
        const { value, error } = JSON.parse(line);
        if (error) throw new Error(error);
        return action === "list" ? { workflows: value } : { workflow: value };
      }
      throw new Error("工作流服务连接已断开");
    }
    const tighten = name === "agent_review" && args.session_id && args.read_only === true;
    let resume: Command["body"] | undefined;
    if (tighten || (name === "agent_queue" && args.action === "list")) {
      const session = String(args.session_id);
      const { result } = await this.request({ type: "command", operationId: crypto.randomUUID(),
        body: { kind: "sessionInfo", sessionId: session } }, signal);
      if (result.status !== "accepted" || !result.ref)
        return { session, state: "rejected", summary: result.status === "rejected" ? result.reason : "unknown-session" };
      const parts: Buffer[] = [];
      let offset: number | null = 0;
      while (offset != null) {
        const requestId = crypto.randomUUID();
        for await (const frame of this.frames({ type: "item.get", requestId, ref: result.ref, offset, maxBytes: 65536 }, signal)) {
          if (frame.type !== "item.page" || frame.requestId !== requestId) continue;
          parts.push(Buffer.from(frame.data, "base64"));
          offset = frame.nextOffset;
          break;
        }
      }
      const { turns, queue, attemptId, runId } = parseLocalReply(SessionInfo, JSON.parse(Buffer.concat(parts).toString()));
      if (tighten) {
        const request = body(name, args);
        if (request?.kind !== "continue" || (request.runId && request.runId !== runId) ||
            (args.permission_mode && args.permission_mode !== "read-only") || (args.attempt_id && args.attempt_id !== attemptId))
          return { session, state: "rejected", summary: "permission-restricted" };
        resume = { kind: "resume", sessionId: session, attemptId, prompt: String(args.prompt), requestedPermission: "read-only" };
      } else {
        const queued = turns.filter(t => t.status === "queued").map(t => ({ messageId: t.turnId, prompt: t.input }));
        return { session, queue: [...queued, ...queue].slice(Number(args.offset ?? 0)).map(({ messageId, prompt }) => ({
          message_id: messageId, prompt: prompt.slice(0, 256), truncated: prompt.length > 256 || undefined,
        })) };
      }
    }
    const read = query(name, args);
    if (read) {
      const request = AgentQuery.parse({ type: "agent.query", query: read, requestId: crypto.randomUUID() });
      for await (const frame of this.frames(request, signal)) {
        if (frame.type !== "agent.page" || frame.requestId !== request.requestId) continue;
        if (frame.sessions) {
          const sessions = frame.sessions.map(row => {
            const { title, ...tags } = readLabel(row.title);
            return { ...row, ...tags, title: title ?? row.title };
          });
          return { ...frame, sessions };
        }
        return frame;
      }
      throw new Error("未收到查询结果");
    }
    if (args.fork) return { state: "rejected", summary: "unsupported-fork" };
    const command = Command.parse({ type: "command", operationId: args.operationId, body: resume ?? body(name, args) });
    const { operationId } = command;
    let response: Receipt;
    let recovered: string | undefined;
    let sent = false;
    try {
      response = await this.request(command, signal, () => { sent = true; });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && (error.cause as WireFrame)?.type === "receipt.error") {
        return { operationId, state: error.message };
      }
      if (!sent) throw error;
      // A lost reply does not mean the write failed. Never resend the command.
      const prior = await this.request({ type: "receipt.get", operationId }, signal).catch(() => undefined);
      signal.throwIfAborted();
      if (!prior) return { operationId, state: "unknown" };
      // receipt.get is keyed only by ID. Match the engine's canonical body digest.
      const canonical = JSON.stringify(command.body, (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
      if (createHash("sha256").update(canonical).digest("hex") !== prior.digest) return { operationId, state: "conflict" };
      recovered = operationId;
      response = prior;
    }
    const { result } = response;
    if (result.status === "rejected") return { operationId, state: "rejected", summary: result.reason };
    if (result.status === "alreadyDecided") return { operationId: recovered, state: "alreadyDecided", decided: result.result };
    if (result.status === "pending" && command.body.kind === "worktree") {
      const request: AgentQuery = { type: "agent.query", requestId: crypto.randomUUID(),
        query: { kind: "worktree", decision: result.decision } };
      try {
        for await (const frame of this.frames(request, signal)) {
          if (frame.type === "agent.page" && frame.requestId === request.requestId) {
            return { operationId: recovered, state: frame.state, summary: frame.summary, session: command.body.sessionId, attempt: result.decision.attemptId };
          }
        }
      } catch {
        signal.throwIfAborted();
        return { operationId, state: "pending", decision: result.decision };
      }
    }
    if (result.status === "pending") return { operationId: recovered, state: "pending", decision: result.decision };
    if (result.status !== "accepted") throw new Error("引擎回执类型不匹配");
    const executable = import.meta.url.endsWith(".js") ? fileURLToPath(new URL("./" + cliName, import.meta.url)) : cliName;
    return { operationId: recovered, executable, run: result.runId, state: result.state ?? "accepted", attempt: result.attemptId,
      session: result.sessionId, turn: result.turnId, batch: result.batchId, started: result.started,
      preview: result.preview, pending: result.pending, summary: result.summary, cursor: result.cursor,
      more: result.more, ref: result.ref };
  }

  private subscription(options: Omit<Subscription, "subscriptionId">): Command {
    return Command.parse({ type: "command", operationId: crypto.randomUUID(),
      body: { kind: "subscribe", subscriptionId: crypto.randomUUID(), ...options } });
  }

  async *subscribe(args: Args, signal: AbortSignal): AsyncGenerator<WaitFrame> {
    const sessions = args.session_ids ?? (args.session_id ? [args.session_id] : undefined);
    const runId = args.run_id ?? (args.master_session_id && taskLabel({ master_session_id: String(args.master_session_id) }));
    const after = args.cursor as Cursor | undefined;
    const stream = after?.stream ?? "";
    const target: NonNullable<Subscription["inbox"]>["target"] =
      args.turn_id ? { turnId: String(args.turn_id) } : args.attempt_id ? { attemptId: String(args.attempt_id) }
      : args.batch_id ? { batchId: String(args.batch_id) } : sessions ? { sessionIds: sessions as string[] }
      : args.run_id ? { runId: String(args.run_id) }
      : stream.startsWith("inbox/turn/") ? { turnId: stream.slice(11) }
      : stream.startsWith("inbox/attempt/") ? { attemptId: stream.slice(14) }
      : stream.startsWith("inbox/batch/") ? { batchId: stream.slice(12) }
      : stream.startsWith("inbox/sessions/") ? { sessionIds: JSON.parse(stream.slice(15)) }
      : stream.startsWith("inbox/run/") ? { runId: stream.slice(10) }
      : runId ? { runId: String(runId) } : undefined;
    const request = this.subscription({
      cursor: after ?? { ...cursor(inboxStream(target)), generation: 1, seq: Number(args.after ?? 0) },
      inbox: { consumerId: String(args.consumer), target, since: args.since_ms as number | undefined,
        timeoutMs: args.timeout_sec === undefined ? undefined : Math.round(Number(args.timeout_sec) * 1000) },
    });
    for await (const frame of this.frames(request, signal)) {
      if (frame.type === "wait.timeout") {
        yield { cursor: frame.cursor, pending: frame.pending, expired: true, reason: frame.reason };
        return;
      }
      if (frame.type !== "event" || frame.projection.item.kind !== "delivery") continue;
      const { resultId, summary, ref, payload, sessionId, name, risk, impact, options } = frame.projection.item.value;
      const delivery = "decision" in payload ?
        { kind: payload.kind, risk, impact, options, decision: payload.decision, attemptId: payload.decision.attemptId, question: summary } :
        payload.kind === "escalation" ? { kind: payload.kind, attemptId: payload.attemptId, summary } :
        { kind: payload.kind === "completed" ? "done" as const : "failure" as const,
          attemptId: payload.attemptId, checks: payload.checks, impact, summary, blocking: true };
      yield { cursor: frame.cursor, pending: frame.pending ?? 0, delivery: { resultId, ref, sessionId, name, ...delivery } };
    }
  }

  async acknowledge(consumerId: string, resultId: string, cursor: Cursor, signal: AbortSignal) {
    const { result } = await this.request({ type: "command", operationId: crypto.randomUUID(),
      body: { kind: "acknowledge", consumerId, resultId, cursor } }, signal);
    if (result.status !== "accepted") throw new Error("投递确认失败");
  }

  subscribeCounts(listener: (counts: Counts) => void) {
    const controller = new AbortController();
    const request = this.subscription({ cursor: cursor("counts") });
    const listen = async () => {
      for await (const frame of this.frames(request, controller.signal)) {
        if (frame.type === "event" && frame.projection.item.kind === "counts") listener(frame.projection.item.value);
      }
    };
    void listen().catch(() => {
      if (!controller.signal.aborted) console.warn("Clef 引擎未连接");
    });
    return () => controller.abort();
  }
}
