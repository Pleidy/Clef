import { systemClock } from "./index.ts";
import type { Args, Clock, Cursor, Engine, WaitFrame } from "./ports.ts";
import { bytes, deliveries, format, receipt, view } from "./presentation.ts";

export type { Args, Cursor, Delivery, Engine, EngineReply, WaitFrame, ViewEvent } from "./ports.ts";
export { budget, bytes, format } from "./presentation.ts";

export const names = [
  "agent_start", "agent_reply", "agent_batch", "agent_wait", "agent_view", "agent_finish_run",
  "agent_run", "agent_review", "agent_resolve_waiting", "agent_list_sessions", "agent_interrupt",
  "agent_queue", "agent_name_session", "agent_merge_worktree", "agent_discard_worktree", "agent_check_update",
] as const;
export type ToolName = typeof names[number];

const debounceMs = 200;
type WaitCursor = Cursor & { resultId?: string; ack?: [number, string][]; more?: boolean };

export class Orchestrator {
  private clock: Pick<Clock, "after">;
  private engine: Engine;
  private consumed = new Map<string, Map<string, "received" | "confirmed">>();

  constructor(engine: Engine, clock: Pick<Clock, "after"> = systemClock) {
    this.clock = clock;
    this.engine = engine;
  }

  async invoke(name: ToolName, input: Args, signal = new AbortController().signal) {
    const { json, ...args } = input;
    if (name === "agent_wait") return this.wait(args, !!json, signal);
    if (name === "agent_view" || name === "agent_list_sessions" || name === "agent_check_update") {
      if (name === "agent_view" && args.full) {
        const ref = args.ref ?? ("session/" + args.session_id);
        let offset = 0, text = "";
        for (;;) {
          const page = await this.engine.call(name, { detail: "item", ref, offset }, signal);
          if (!page.item) return receipt(name, args, page, !!json);
          if (!("text" in page.item)) throw new Error("报告分页错误");
          text += page.item.text;
          if (!page.more) return json ? JSON.stringify({ ref, text }) : text;
          offset += bytes(page.item.text);
        }
      }
      const data = await this.engine.call(name, args, signal);
      if (name === "agent_view" && !data.started && data.state !== "rejected") return view(args, data, !!json);
      return receipt(name, args, data, !!json);
    }

    // Use the same operation ID when replaying a request after a lost response.
    args.operationId ??= crypto.randomUUID();
    if (name === "agent_reply") args.background = true;
    const r = await this.engine.call(name === "agent_run" ? "agent_start" : name, args, signal);
    if (name === "agent_reply" && (r.state === "accepted" || r.state === "started" || r.state === "queued")) {
      return receipt(name, args, { ...r, state: "pending" }, !!json);
    }
    if ((name === "agent_run" || (name === "agent_review" && !args.background)) && r.attempt && (r.state === "started" || r.state === "queued")) {
      try {
        return await this.wait({ attempt_id: r.attempt, turn_id: r.state === "queued" ? r.turn : undefined, cursor: r.cursor, timeout_sec: args.timeout_sec,
          consumer: args.consumer }, !!json, signal, r.operationId);
      } catch {
        signal.throwIfAborted();
        return receipt(name, args, { ...r, operationId: String(args.operationId), summary: "等待断开，请续等" }, !!json);
      }
    }
    return receipt(name, args, r, !!json);
  }

  private async wait(args: Args, json: boolean, signal: AbortSignal, operationId?: string) {
    const consumer = String(args.consumer ?? args.master_session_id ?? "current");
    const seen = this.consumed.get(consumer) ?? new Map<string, "received" | "confirmed">();
    this.consumed.set(consumer, seen);
    const next = args.cursor as WaitCursor | undefined;
    if (next) {
      const { resultId, ack, more, ...cursor } = next;
      // Confirm only the IDs in the applied page. The stream may interleave unrelated targets.
      if (!args.peek) {
        for (const [seq, id] of ack ?? (resultId ? [[cursor.seq, resultId] as const] : [])) {
          if (seen.get(id) === "confirmed") continue;
          await this.engine.acknowledge(consumer, id, { ...cursor, seq }, signal);
          seen.set(id, "confirmed");
        }
      }
      args.cursor = cursor;
      if (more) args.timeout_sec = 0;
    }

    const ready = new Map<string, WaitFrame>();
    const completed = new Set<string>();
    const window = new AbortController();
    const subscription = AbortSignal.any([signal, window.signal]);
    let cancel: (() => void) | undefined;
    try {
      for await (const frame of this.engine.subscribe({ ...args, consumer }, subscription)) {
        signal.throwIfAborted();
        if (frame.expired) {
          if (ready.size) break;
          return format({ operationId, state: frame.reason, pending: frame.pending, next: frame.cursor }, json);
        }
        const d = frame.delivery;
        if (!d || d.kind === "progress" || (d.kind === "failure" && !d.blocking) ||
            seen.has(d.resultId) || ready.has(d.resultId)) continue;
        if (args.all || args.after !== undefined) {
          // A post-completion worktree preview is separate from a running worker asking for input.
          if (d.kind === "question" && completed.has(d.attemptId)) continue;
          ready.set(d.resultId, frame);
          if (d.kind !== "done") break;
          completed.add(d.attemptId);
          if (completed.size >= Number(args.all ?? 1)) break;
          continue;
        }
        ready.set(d.resultId, frame);
        // A zero timeout drains the current publication without opening another debounce window.
        if (args.timeout_sec === 0) {
          if (!frame.pending) break;
          continue;
        }
        cancel?.();
        cancel = this.clock.after(debounceMs, () => window.abort());
      }
    } catch (error) {
      if (!window.signal.aborted) throw error;
    } finally {
      cancel?.();
    }
    signal.throwIfAborted();
    if (!ready.size) throw new Error("等待订阅已断开");
    const frames = [...ready.values()];
    const page = deliveries(frames, !!args.peek, json, operationId);
    if (!args.peek) {
      for (const frame of frames.slice(0, page.count)) seen.set(frame.delivery!.resultId, "received");
    }
    return page.text;
  }
}
