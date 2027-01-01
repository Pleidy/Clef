import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixture } from "./fixture.ts";

it("uses the local engine for the orchestration API, preserving threads, decisions and inbox ownership", async () => {
  const { call, cwd: home, read, connect, close } = await fixture();
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  const run_id = "r";
  try {
    const input = { run_id, prompt: "提问", cwd, label: "编译", operationId: "start" };
    const start = await call("agent_start", input);
    expect(start).toMatchObject({ state: "started", run: run_id });
    expect(Buffer.byteLength(JSON.stringify(start))).toBeLessThanOrEqual(512);
    expect(await call("agent_start", input)).toEqual(start);
    const session_id = start.session;
    const scope = { attempt_id: start.attempt };
    const peek = await call("agent_wait", { ...scope, peek: true });
    expect(peek).toMatchObject({ state: "question", name: "编译", question: "保留分支？", options: ["保留", "放弃"] });
    expect(peek.next).toBeUndefined();
    const question = await call("agent_wait", scope);
    expect(question.result).toBe(peek.result);
    await connect();
    expect(await call("agent_wait", scope)).toEqual(question);
    const { decision } = question;
    expect(await call("agent_finish_run", { run_id })).toMatchObject({ state: "pending", pending: 1 });
    const answer = { session_id, decision, prompt: "保留" };
    expect(await call("agent_reply", answer)).toMatchObject({ state: "pending", attempt: start.attempt });
    expect(await call("agent_reply", answer)).toMatchObject({ state: "alreadyDecided", decided: { choice: { text: "保留" } } });
    const done = await call("agent_wait", { ...scope, cursor: question.next });
    expect(done).toMatchObject({ state: "done", summary: "保留分支" });
    const confirm = { ...scope, timeout_sec: 10, cursor: done.next };
    const expired = await call("agent_wait", confirm);
    expect(expired).toEqual({ pending: 0, next: expect.objectContaining({ seq: done.next.seq }) });
    await connect();
    expect(await call("agent_wait", { ...scope, timeout_sec: 10 })).toMatchObject({ pending: 0, next: { seq: 0 } });
    const before = await call("agent_view", { session_id });
    const resume = await call("agent_reply", { session_id, prompt: "文件" });
    // The preceding turn may still hold the workspace while its checkpoint finishes.
    expect(resume).toMatchObject({ session: session_id, state: expect.stringMatching(/^(pending|queued)$/), attempt: start.attempt });
    const resumed = await call("agent_wait", { session_id, cursor: resume.cursor });
    expect(resumed).toMatchObject({ summary: "续接完成", checks: "not-run", status: "unverified", reason: "验证后又改了文件" });
    expect((await call("agent_view", { session_id, full: true })).text).toContain("npm test · 验证通过 · 145 ms");
    const launches = read("launches").trim().split("\n").map(s => JSON.parse(s));
    expect(launches).toHaveLength(2);
    expect(launches[1]).toMatchObject({ resumed: true, cwd: launches[0].cwd, prompt: "文件" });
    // Checkpoint confirmation adds a final turn revision after provider completion.
    await vi.waitFor(async () => {
      expect(await call("agent_finish_run", { run_id, summary: "交付" })).toMatchObject({ state: "completed" });
    }, { timeout: 3000 });
    const view = await call("agent_view", { session_id, cursor: before.next });
    expect(view.items).toContainEqual(expect.objectContaining({ ref: resumed.ref }));
    expect(JSON.stringify(view)).not.toContain("续接完成");
    expect((await call("agent_view", { session_id, cursor: view.next })).items).toEqual([]);
    const changes = await call("agent_view", { session_id, detail: "changes" });
    expect(changes.items).toContainEqual(expect.objectContaining({ kind: "file", path: "src/a.ts" }));
    expect(await call("agent_name_session", { session_id, title: "验证" })).toMatchObject({ state: "named" });
    const sessions = await call("agent_list_sessions", { run_id, provider: "codex" });
    expect(sessions.sessions).toEqual([expect.objectContaining({ session: session_id, title: "验证", state: "succeeded" })]);
    expect((await call("agent_view", { run_id })).state).toBe("completed");
    const review = await call("agent_review", { cwd, run_id, prompt: "审查" });
    expect(review).toMatchObject({ state: "done", summary: "审查完成，测试发现问题" });
    expect(JSON.parse(read("claude-env"))).toEqual({ native: true, home });
    const failed = await call("agent_run", { cwd, run_id, prompt: "失败" });
    expect(failed).toMatchObject({ state: "failure", more: true });
    const detail = { detail: "item", ref: failed.ref };
    expect(await call("agent_view", { ...detail, limit: 12 })).toMatchObject({ text: "失败尾部" });
    const first = await call("agent_view", { ...detail, offset: 0, limit: 9 });
    expect(first).toMatchObject({ text: "开头", more: true, next: { offset: 6 } });
    expect(await call("agent_view", { ...first.next, limit: 4 })).toMatchObject({ text: "🙂" });
    expect(await call("agent_run", { cwd, read_only: true, prompt: "中断进程" })).toMatchObject({ state: "failure" });
    expect(await call("agent_check_update")).toMatchObject({ state: "available", latestVersion: "3.0.0" });
  } finally {
    await close();
  }
}, 20000);

it("dispatches once, scopes batches and binds merge and discard to the previewed heads", async () => {
  const { call, cwd: root, local, read, connect, close } = await fixture();
  const cwd = join(root, "project");
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    mkdirSync(cwd);
    git("init", "-q", "-b", "main");
    git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "base");
    const run_id = "batch-run";
    const input = { cwd, operationId: "dispatch", run_id, max_parallel: 2,
      tasks: [{ task_id: "first", prompt: "甲" }, { prompt: "乙", isolation: "worktree" },
        { prompt: "丙", isolation: "worktree", depends_on: ["first"], include_upstream: false }] };
    const batch = await call("agent_batch", input);
    expect(batch.started).toHaveLength(3);
    expect(batch.wait).toBe(`clef wait --batch ${batch.batch} --all 3`);
    expect(batch.report).toBe(`clef view --full --ref batch/${batch.batch}`);
    expect(await call("agent_batch", input)).toEqual(batch);
    expect(await call("agent_view", { batch_id: batch.batch, offset: 1 })).toMatchObject({ started: batch.started.slice(1) });
    const scope = { batch_id: batch.batch, cursor: batch.cursor };
    // Wait for both durable checkpoint decisions, independent of the duration of Git commands.
    let checkpoints = 0;
    for await (const frame of local.subscribe({ ...scope, consumer: "observer" }, AbortSignal.timeout(12000))) {
      if (frame.delivery?.kind === "question" && ++checkpoints === 2) break;
    }
    const all = await call("agent_wait", { ...scope, all: 3, peek: true });
    expect(all.items.map((item: { state: string }) => item.state)).toEqual(["done", "done", "done"]);
    const order = all.items.map((item: { attempt: string }) => item.attempt);
    expect(order.indexOf(batch.started[2])).toBeGreaterThan(order.indexOf(batch.started[0]));
    const reports = await call("agent_view", { full: true, batch_id: batch.batch });
    expect(reports.text.match(/已完成/g)).toHaveLength(3);
    const peek = await call("agent_wait", { ...scope, peek: true });
    const page = await call("agent_wait", scope);
    expect(page.items).toEqual(peek.items.map((item: object) => ({ ...item, result: undefined })));
    expect(page.next.ack.map(([, id]: [number, string]) => id)).toEqual(peek.items.map((item: { result: string }) => item.result));
    expect(page.items).toHaveLength(5);
    const results = new Map(page.items.map((item: { attempt: string; session: string }) => [item.attempt, item.session]));
    const cursor = page.next;
    expect(results.size).toBe(3);
    const launches = read("launches").trim().split("\n").map(s => JSON.parse(s));
    expect(new Set(launches.map(l => l.cwd)).size).toBe(3);
    // A read-only turn starts immediately and provides a barrier after the preceding capture effects.
    await call("agent_run", { run_id, cwd, prompt: "核对", read_only: true });
    expect(await call("agent_wait", { batch_id: batch.batch, cursor, timeout_sec: 0 })).toMatchObject({ pending: 0 });
    await connect();
    expect(await call("agent_wait", { ...scope, timeout_sec: 0 })).toMatchObject({ pending: 0, next: { seq: batch.cursor.seq } });
    for (const [index, action] of (["agent_merge_worktree", "agent_discard_worktree"] as const).entries()) {
      const session_id = results.get(batch.started[index + 1]);
      const { preview } = await call(action, { session_id });
      expect(preview).toMatchObject({ branch: "clef/" + (index ? "丙" : "乙") + "-" + batch.started[index + 1].slice(0, 12), targetBranch: "main",
        targetHead: git("rev-parse", "HEAD"), head: git("rev-parse", "refs/clef/checkpoints/" + preview.artifactId) });
      expect(git("show", preview.head + ":" + (index ? "丙" : "乙") + ".txt")).toBe(index ? "丙" : "乙");
      expect(await call(action, { session_id, confirm: true, preview: { ...preview, targetHead: "old" } }))
        .toMatchObject({ state: "rejected", summary: "stale-preview" });
      const args = { session_id, confirm: true, preview, operationId: action };
      const applied = await call(action, args);
      expect(applied.state).toBe(index ? "discarded" : "merged");
      expect(await call(action, args)).toEqual(applied);
    }
    expect(readFileSync(join(cwd, "乙.txt"), "utf8")).toBe("乙\n");
    expect(existsSync(join(cwd, "丙.txt"))).toBe(false);
    expect(git("show", "clef/丙-" + batch.started[2].slice(0, 12) + ":丙.txt")).toBe("丙");
  } finally {
    await close();
  }
}, 20000);

it("runs a child and reuses it alongside a new task in the parent run", async () => {
  const { call, cwd, close } = await fixture();
  try {
    vi.stubEnv("CLEF_PARENT_ATTEMPT", undefined);
    const parent = await call("agent_start", { cwd, prompt: "提问", read_only: true });
    vi.stubEnv("CLEF_PARENT_ATTEMPT", parent.attempt);
    const child = await call("agent_run", { cwd, provider: "claude", prompt: "核对" });
    expect(child.state).toBe("done");
    const batch = await call("agent_batch", { cwd, tasks: [
      { session_id: child.session, prompt: "续接" }, { prompt: "新任务" },
    ] });
    expect(batch).toMatchObject({ run: parent.run, started: [child.attempt, expect.any(String)] });
  } finally {
    vi.unstubAllEnvs();
    await close();
  }
}, 15000);

it("requires explicit approvals and cascades stops while keeping read-only children restricted", async () => {
  const { call, cwd, read, close } = await fixture();
  try {
    const run_id = "family";
    const base = { run_id, cwd, read_only: true };
    const parent = await call("agent_start", { ...base, prompt: "提问" });
    const question = await call("agent_wait", { attempt_id: parent.attempt });
    const child = await call("agent_start", { cwd, run_id, prompt: "批准", parent_attempt_id: parent.attempt,
      permission_mode: "full-access", label: "审查员" });
    const approval = await call("agent_wait", { attempt_id: child.attempt });
    expect(approval).toMatchObject({ name: "审查员", risk: "high" });
    const key = { session_id: child.session, decision: approval.decision };
    expect(await call("agent_reply", { ...key, prompt: "是" })).toMatchObject({ state: "rejected" });
    const answer = { ...key, answer: { kind: "approve", scope: "session" } };
    expect(await call("agent_reply", answer)).toMatchObject({ state: "pending", summary: expect.stringContaining("仅批准本次") });
    expect(await call("agent_reply", answer)).toMatchObject({ state: "alreadyDecided", decided: { choice: { scope: "once" } } });
    expect(await call("agent_wait", { attempt_id: child.attempt, cursor: approval.next })).toMatchObject({ summary: "已批准" });
    const pending = await call("agent_start", { ...base, parent_attempt_id: parent.attempt, prompt: "提问" });
    const other = await call("agent_wait", { attempt_id: pending.attempt });
    expect(read("launches")).not.toContain("dangerFullAccess");
    expect(await call("agent_interrupt", { session_id: parent.session })).toMatchObject({ state: "accepted" });
    const stopped = await call("agent_list_sessions", { run_id, status: "stopped" });
    expect(stopped.sessions.map((s: {session: string}) => s.session)).toEqual([parent.session, pending.session]);
    for (const q of [question, other]) {
      expect(await call("agent_reply", { session_id: q.session, decision: q.decision, prompt: "保留" })).toMatchObject({ state: "rejected" });
    }
    const idle = await call("agent_run", { ...base, prompt: "提问" });
    const resolve = { session_id: idle.session, decision: idle.decision };
    expect(await call("agent_resolve_waiting", { ...resolve, note: "主会话已处理" })).toMatchObject({ state: "resolved" });
    expect(await call("agent_reply", { ...resolve, prompt: "保留" })).toMatchObject({ state: "rejected" });
  } finally {
    await close();
  }
}, 20000);

it("resolves profiles, groups by master and scopes background commands to one turn", async () => {
  const { call, cwd: home, read, connect, close } = await fixture();
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  try {
    writeFileSync(join(home, "data/settings.json"), JSON.stringify({
      providers: { codex: { modelProfiles: [
        { id: "default", alias: "默认", permissionMode: "ask" },
        { id: "worker", alias: "63A", model: "fixture-model", effort: "high", fast: false, permissionMode: "full-access" },
      ] } },
    }));
    const group = { master_session_id: "external", master_cwd: cwd, run_title: "同一需求" };
    const base = { ...group, label: "执行", workflow_stage: "execute", provider: "codex" };
    expect(await call("agent_start", { ...base, prompt: "核对", model_profile: "不存在" }))
      .toMatchObject({ state: "rejected", summary: "unknown-model-profile" });
    const first = await call("agent_start", { ...base, prompt: "失败", model_profile: "63a", task_intent: "analysis" });
    expect(first.wait).toBe(`clef wait --attempt ${first.attempt} --after 0`);
    expect(first.report).toBe(`clef view --full --ref report/${first.turn}`);
    expect(await call("agent_wait", { attempt_id: first.attempt, after: 0 })).toMatchObject({ state: "failure" });
    await connect();
    const session_id = first.session;
    const next = await call("agent_start", { session_id, prompt: "核对" });
    expect(next.wait).toBe(`clef wait --attempt ${first.attempt} --after 1`);
    expect(await call("agent_wait", { attempt_id: next.attempt, after: 1 })).toMatchObject({ summary: "续接完成" });
    expect(await call("agent_view", { ref: "report/" + first.turn, full: true }))
      .toMatchObject({ text: "开头🙂".repeat(200) + "失败尾部" });
    expect(await call("agent_view", { session_id, full: true })).toMatchObject({ text: "续接完成" });
    const second = await call("agent_run", { ...base, prompt: "乙", model_profile: "默认", effort: "low", conflict_policy: "queue" });
    expect(second).toMatchObject({ checks: "not-run", status: "unverified", reason: "检查点有改动，无法确认改动时间" });
    const launches = read("launches").trim().split("\n").map(line => JSON.parse(line));
    expect(launches).toMatchObject([
      { model: "fixture-model", effort: "high", access: "dangerFullAccess", approvalPolicy: "never", serviceTier: "default" },
      { model: "fixture-model", resumed: true, effort: "high", approvalPolicy: "never" },
      { effort: "low", access: "workspaceWrite", approvalPolicy: "on-request" },
    ]);
    await call("agent_name_session", { session_id, title: "改名" });
    const list = await call("agent_list_sessions", { master_session_id: group.master_session_id });
    expect(list.sessions).toMatchObject([
      { ...group, session: session_id, title: "改名", run: first.run, workflow_stage: "execute" },
      { ...group, session: second.session, run: first.run },
    ]);
    expect((await call("agent_list_sessions", { master_session_id: "other" })).sessions).toEqual([]);
    expect(await call("agent_wait", { master_session_id: "other", timeout_sec: 0 })).toMatchObject({ pending: 0, next: { seq: 0 } });
  } finally {
    await close();
  }
}, 15000);

it("queues conflicting writes but allows shared work and analysis with configured permissions", async () => {
  const { call, cwd, close } = await fixture();
  try {
    const first = await call("agent_start", { cwd, prompt: "提问" });
    await call("agent_wait", { attempt_id: first.attempt });
    const opts = { cwd, prompt: "核对", conflict_policy: "queue" };
    const queued = await call("agent_start", opts);
    expect(queued.state).toBe("queued");
    expect(await call("agent_run", { ...opts, isolation: "shared" })).toMatchObject({ state: "done" });
    expect(await call("agent_run", { ...opts, task_intent: "analysis" })).toMatchObject({ state: "done" });
    await call("agent_interrupt", { session_id: first.session });
    expect(await call("agent_wait", { attempt_id: queued.attempt })).toMatchObject({ state: "done" });
  } finally {
    await close();
  }
}, 15000);

it("binds queue edits, withdrawal and completion to the submitted turn", async () => {
  const {call, cwd, close} = await fixture(true);
  try {
    const parent = await call("agent_start", { cwd, prompt: "提问" });
    const session_id = parent.session;
    const ask = await call("agent_wait", { session_id, timeout_sec: 4 });
    const item = await call("agent_reply", { session_id, prompt: "排队一" });
    const second = await call("agent_reply", { session_id, prompt: "排队二" });
    expect(item.state).toBe("queued");
    expect(item.turn).toBeTruthy();
    expect(await call("agent_wait", { attempt_id: parent.attempt, timeout_sec: 1.001,
      cursor: { ...item.cursor, seq: 999 } })).toMatchObject({ result: ask.result });
    expect(item.cursor.stream).toBe("inbox/turn/" + item.turn);
    expect(await call("agent_queue", { session_id, message_id: item.turn, action: "edit", prompt: "改写一" })).toMatchObject({ state: "edited" });
    expect(await call("agent_queue", { session_id, message_id: second.turn, action: "remove" })).toMatchObject({ state: "removed" });
    expect(await call("agent_queue", { session_id, action: "list" })).toMatchObject({
      queue: [{ message_id: item.turn, prompt: "改写一" }],
    });
    expect(await call("agent_wait", { turn_id: second.turn, timeout_sec: 2 })).toMatchObject({ state: "withdrawn" });
    await call("agent_reply", { session_id, decision: ask.decision, prompt: "保留" });
    expect(await call("agent_wait", { cursor: item.cursor, timeout_sec: 5 })).toMatchObject({ state: "done", summary: "续接完成" });
  } finally { await close() }
}, 20000);

it("uses interactive approval and only answers the verified native callback", async () => {
  const {call, cwd, read, close} = await fixture(true);
  try {
    const first = await call("agent_start", { cwd, prompt: "低风险", permission_mode: "assisted" });
    const result = await call("agent_wait", { session_id: first.session, timeout_sec: 4 });
    expect(result).toMatchObject({ state: "done", summary: "已批准" });
    expect(read("launches")).toContain("on-request");
    const second = await call("agent_start", { cwd, prompt: "批准", permission_mode: "assisted" });
    expect(await call("agent_wait", { session_id: second.session, timeout_sec: 4 })).toMatchObject({ state: "question" });
    await call("agent_interrupt", { session_id: second.session });
  } finally { await close() }
}, 20000);

it("recognizes an external merge on the original branch without deleting the worktree", async () => {
  const { call, cwd: home, local, close } = await fixture(true);
  const cwd = join(home, "project");
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  try {
    mkdirSync(cwd);
    git("init", "-q", "-b", "main");
    git("-c", "user.name=Test", "-c", "user.email=test@localhost", "commit", "--allow-empty", "-qm", "base");
    const { session: session_id, attempt } = await call("agent_start", { cwd, isolation: "worktree", prompt: "乙" });
    for await (const frame of local.subscribe({ session_id, consumer: "observer" }, AbortSignal.timeout(12000))) {
      if (frame.delivery?.kind === "question") break;
    }
    const { preview } = await call("agent_merge_worktree", { session_id });
    const tree = join(cwd, ".clef/worktrees/乙-" + attempt.slice(0, 12));
    expect(git("worktree", "list", "--porcelain")).toContain(tree);
    expect(git("status", "--porcelain")).toBe("");
    git("merge", "--ff-only", preview.head);
    writeFileSync(join(tree, "untracked.txt"), "keep");
    expect(await call("agent_merge_worktree", { session_id })).toMatchObject({ state: "merged" });
    expect(git("worktree", "list", "--porcelain")).toContain(tree);
    expect(readFileSync(join(tree, "untracked.txt"), "utf8")).toBe("keep");
  } finally { await close() }
}, 20000);
