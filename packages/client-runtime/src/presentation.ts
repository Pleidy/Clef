import { handoffStatus } from "@clef/product";
import type { Args, Cursor, EngineReply, ViewEvent, WaitFrame } from "./ports.ts";

export const budget = { start: 512, ordinary: 1024, batch: 4096 };
export const bytes = (s: string) => new TextEncoder().encode(s).byteLength;

export function format(fields: Args, json = false): string {
  if (json) return JSON.stringify(fields);
  return Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) =>
    k + "=" + (typeof v === "string" && !/\s/.test(v) ? v : JSON.stringify(v)),
  ).join(" ");
}

const item = (ref: string) => ({ detail: "item", ref, offset: 0 });

function page<T>(base: Args, key: string, rows: T[], limit: number, json: boolean,
  continuation: (count: number) => object | undefined, end: Args) {
  const render = (n: number) => format({
    ...base, [key]: rows.slice(0, n), ...(n < rows.length ? { more: true, next: continuation(n) } : end),
  }, json);
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const n = Math.ceil((lo + hi) / 2);
    if (bytes(render(n)) <= limit) lo = n;
    else hi = n - 1;
  }
  if (!lo && rows.length) {
    const row = rows[0];
    const { session, attempt, id, ref, message_id } = row as Args;
    return format({ [key]: [typeof row === "string" ? row : { session, attempt, id, ref, message_id, truncated: true }],
      ...(rows.length > 1 ? { more: true, next: continuation(1) } : end) }, json);
  }
  return render(lo);
}

export function receipt(name: string, args: Args, r: EngineReply, json: boolean) {
  if (name === "agent_workflow") return format({ workflows: r.workflows, workflow: r.workflow }, json);
  const { operationId, run, batch, attempt, turn, session, state, checks, ref, cursor, decision, summary } = r;
  const offset = Number(args.offset ?? 0);
  const bin = r.executable === "clef" ? r.executable : r.executable && "'" + r.executable.replaceAll("'", "'\\''") + "'";
  const commands = (target: string, ref: string) => bin && cursor ? {
    wait: bin + " wait " + target, report: bin + " view --full --ref " + ref,
  } : {};
  if (r.started) {
    const next = (n: number) => ({ batch_id: batch, offset: offset + n, limit: args.limit });
    const hints = batch && name === "agent_batch" ? commands(`--batch ${batch} --all ${(args.tasks as Args[] | undefined)?.length ?? r.started.length}`, "batch/" + batch) : {};
    return page({ operationId, run, batch, state, ...hints }, "started", r.started, budget.batch, json, next,
      r.more ? { more: true, next: next(r.started.length) } : { cursor });
  }
  if (r.queue) return page({ session }, "queue", r.queue, budget.batch, json,
    n => ({ session_id: session, action: "list", limit: args.limit, offset: offset + n }), {});
  if (r.sessions) {
    const next = (n: number) => ({ run_id: run, master_session_id: args.master_session_id, provider: args.provider, status: args.status, limit: args.limit, offset: offset + n });
    return page({ run }, "sessions", r.sessions,
      budget.batch, json, next, r.more ? { more: true, next: next(r.sessions.length) } : { cursor });
  }
  const { decided, pending, preview, currentVersion, latestVersion } = r;
  const base = { operationId, run, attempt, session, turn, state, decision, decided, checks, ref, pending, currentVersion, latestVersion, preview };
  const limit = ["agent_start", "agent_run", "agent_reply", "agent_review"].includes(name) ? budget.start : budget.ordinary;
  const hints = attempt && turn && cursor ? commands(cursor.stream.startsWith("inbox/turn/") ? `--turn-id ${turn} --after ${cursor.seq}` : `--attempt ${attempt} --after ${cursor.seq}`, "report/" + turn) : {};
  // Measure after quoting executable paths and escaping the final output.
  for (const fields of [
    { ...base, summary, cursor, ...hints },
    { ...base, summary, cursor },
    { ...base, run: undefined, summary, cursor },
    { operationId, state, session, attempt, turn, ref, cursor, more: true, next: item(ref ?? (turn ? "report/" + turn : attempt!)) },
  ]) {
    const text = format(fields, json);
    if (bytes(text) <= limit) return text;
  }
  return format({ operationId, state, session, attempt, turn, cursor }, json);
}

function deliveryFields(frame: WaitFrame) {
  const d = frame.delivery!;
  const result = d.resultId;
  const ref = d.ref ?? result;
  const completion = d.kind === "done" || d.kind === "failure";
  const outcome = completion ? handoffStatus(d.kind === "failure" ? "failed" : "succeeded", d.checks, d.summary ?? "", !!d.impact) : undefined;
  const base = {
    result, attempt: d.attemptId, session: d.sessionId, name: d.name, state: d.kind,
    status: outcome?.status, reason: (outcome?.reason ?? (completion ? d.impact : undefined) ?? (d.kind === "failure" ? d.summary : undefined))?.slice(0, 100),
    checks: d.checks === "notRun" ? "not-run" : d.checks, ref, decision: d.decision, risk: d.risk,
  };
  const body = { summary: d.summary, question: d.question, options: d.options, impact: completion ? undefined : d.impact };
  const next = d.kind === "failure" ? { detail: "item", ref } : item(ref);
  return { base, body, next };
}

export function deliveries(frames: WaitFrame[], peek: boolean, json: boolean, operationId?: string) {
  if (frames.length === 1) {
    const [frame] = frames;
    const { base, body, next } = deliveryFields(frame);
    const cursor = peek ? undefined : { ...frame.cursor, resultId: base.result };
    const pending = frame.pending;
    const short = format({ operationId, ...base, pending, ...body, next: cursor }, json);
    // Never present a partial decision as actionable.
    if (bytes(short) <= budget.ordinary) return { text: short, count: 1 };
    const detail = { operationId, pending, ackCursor: cursor, itemCursor: next, more: true };
    const text = format({ ...base, name: undefined, ...detail }, json);
    return { text: bytes(text) <= budget.ordinary ? text : format({ state: base.state, risk: base.risk, ...detail }, json), count: 1 };
  }

  const items = [];
  const ack: [number, string][] = [];
  let text = "";
  let count = 0;
  for (const frame of frames) {
    const { base, body, next: detail } = deliveryFields(frame);
    // The result ID doubles as the item reference unless the engine supplies a separate one.
    const row = { ...base, result: peek ? base.result : undefined, ref: base.ref === base.result ? undefined : base.ref };
    const full = { ...row, ...body };
    items.push(bytes(JSON.stringify(full)) <= budget.ordinary ? full :
      { ...row, name: undefined, more: true, next: { ...detail, ref: undefined } });
    if (!peek) ack.push([frame.cursor.seq, base.result]);
    const pending = frames.length - items.length;
    const more = pending > 0 || undefined;
    const next = peek && !more ? undefined : { ...frame.cursor, ack: peek ? undefined : ack, more };
    const candidate = format({ operationId, items, pending, more, next }, json);
    if (bytes(candidate) > budget.batch) break;
    text = candidate;
    count++;
  }
  return { text, count };
}

function fragment(r: EngineReply, json: boolean) {
  const { ref, offset } = r.item!;
  if ("data" in r.item!) {
    const data = r.item!.data;
    const next = { ...item(ref), offset: offset + atob(data).length };
    return format({ ref, offset, data, ...(r.more ? { more: true, next } : {}) }, json);
  }
  const { text } = r.item!;
  const chars = Array.from(text);
  const render = (count: number) => {
    const body = chars.slice(0, count).join("");
    const next = { ...item(ref), offset: offset + bytes(body) };
    return format({ ref, offset, text: body, ...(count < chars.length || r.more ? { more: true, next } : {}) }, json);
  };
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bytes(render(mid)) <= budget.ordinary) lo = mid;
    else hi = mid - 1;
  }
  return render(lo);
}

function visible(event: ViewEvent, changes: boolean) {
  const { id, revision, kind, state, ref } = event;
  const base = { id, revision, kind, state, ref };
  switch (kind) {
    // The phone reconciles checkpoint sets. Keep MCP's paged view scoped to tool evidence.
    case "file": return changes && event.path && !id.startsWith("change/") ? { ...base, path: event.path } : undefined;
    case "result":
    case "state": return changes ? undefined : base;
    case "check":
    case "error": return base;
  }
}

export function view(args: Args, r: EngineReply, json: boolean) {
  if (args.detail === "item") return fragment(r, json);
  const after = args.cursor as Cursor | undefined;
  const latest = new Map<string, ViewEvent>();
  for (const event of r.events ?? []) {
    const c = event.cursor;
    if (!r.snapshot && after && (c.host !== after.host || c.stream !== after.stream ||
        c.generation !== after.generation || c.seq <= after.seq)) continue;
    const prev = latest.get(event.id);
    if (!prev || prev.revision < event.revision) latest.set(event.id, event);
  }
  const events = Array.from(latest.values()).sort((a, b) => a.cursor.seq - b.cursor.seq);
  const rows = [];
  const cursors: Cursor[] = [];
  for (const event of events) {
    const row = visible(event, args.detail === "changes");
    if (!row) continue;
    rows.push(bytes(JSON.stringify(row)) > budget.ordinary / 2
      ? { id: row.id, revision: row.revision, kind: row.kind, ref: row.ref ?? row.id } : row);
    cursors.push(event.cursor);
  }
  return page({ state: r.state, snapshot: r.snapshot }, "items", rows, budget.ordinary, json,
    n => cursors[n - 1] ?? after, { more: r.more, next: r.cursor });
}
