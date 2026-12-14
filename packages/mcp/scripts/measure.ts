import assert from "node:assert/strict";
import { bytes, type Args, type ToolName } from "@clef/client-runtime/orchestration";
import { tools } from "../src/tools.ts";
import { fixture } from "../test/fixture.ts";

// 139b25b mcp/server.mjs TOOLS with six built-in providers, compact UTF-8 JSON.
const legacy = {"tools":15,"discovery":14012};

const tasks = Array.from({ length: 17 }, (_, i) => ({ label: "任务" + (i + 1),
  prompt: i === 0 ? "批准" : i === 1 ? "失败" : "核对" + (i + 1) }));

// Estimate legacy result text from formatBgResult and agent_batch (mcp/server.mjs),
// summarizeEntry and waitForTargets (core/wait.mjs). Use equal-length synthetic IDs,
// one early high-risk wake and its replay with the other 16 tasks still running.
// Omit native IDs, durations, Git details, images and optional notices.
function estimateLegacy() {
  const id = "a".repeat(36);
  const session = "session_id: " + id;
  const monitor = "https://relay.example.com/" + id;
  const start = [
    "已后台启动子会话（脱离 MCP 运行，重启不中断）。", session, "turn_id: " + id, "provider: codex",
    "title: 核对", "cwd: /tmp/project", `[桌面端打开](clef://session/${id}) · [浏览器查看](${monitor})`,
    "0-token 等待（先在右侧浏览器打开上方监听链接，再调用单次 MCP 工具，严禁循环轮询）：",
    `agent_wait({ session_id: "${id}:${id}" })`,
  ].join("\n");
  const batch = [
    `Agent batch ${id}: 共 17 个任务（最大并行 17）。`,
    ...tasks.map(t => `- [codex] ${t.label} · ${session} · turn_id: ${id}: 启动中 · 只读 · /tmp/project`),
    "monitor: " + monitor, "", `0-token 等待全部完成（先打开上方监听链接，再调用单次 MCP 工具）：\nagent_wait({ batch_id: "${id}" })`,
  ].join("\n");
  const final = (n: number, done: number, waiting: number, failed: number, running: number) =>
    `\n=== AGENT_WAIT_DONE sessions=${n} done=${done} waiting_input=${waiting} failed=${failed} running=${running}`;
  const line = (label: string, status: string) => `## ${label ? "[" + label + "] " : ""}核对\n${session} · provider: codex · ${status}`;
  const early = [
    "⚠ 子任务触发高风险待确认或工作区阻塞者待确认，已提前唤醒主会话处理：\n",
    tasks.map((t, i) => line(t.label, i ? "仍在运行" : "待用户确认（高风险）\n❓ 等待确认 | riskLevel=high | recommendedAction=ask_user\n询问：合成审批\n用 agent_reply 续接；若已自行处理请调用 agent_resolve_waiting 结案。高风险问题须先经用户确认。")).join("\n\n"),
    final(17, 0, 1, 0, 16) + " early_high_risk=1",
  ].join("\n");
  const done = tasks.map((t, i) => line(t.label, i === 1 ? "失败\n错误：执行端未完成本轮" :
    "已完成\n回复：\n" + (i ? "已完成" : "已批准"))).join("\n\n") + "\n" + final(17, 16, 0, 1, 0);
  const single = (text: string) => line("", "已完成\n回复：\n" + text) + "\n" + final(1, 1, 0, 0, 0);
  const results = [start, single("已完成"), batch, early, early, start, done, start, single("续接完成"), "已结束任务 r"];
  return { version: "1.x estimate", ...legacy,
    wakes: 5, resultBytes: results.reduce((sum, text) => sum + bytes(text), 0), replayBytes: bytes(early) };
}

async function measure() {
  const engine = await fixture();
  const run_id = "r";
  const common = { cwd: engine.cwd, run_id, read_only: true };
  let resultBytes = 0, wakes = 0, replayBytes = 0;
  async function call(name: ToolName, args: Args) {
    const text = await engine.callText(name, args);
    const result = JSON.parse(text);
    const size = bytes(text);
    assert.ok(size <= (name === "agent_batch" || result.items ? 4096 : name === "agent_wait" ? 1024 : 512));
    resultBytes += size;
    if (name === "agent_wait") wakes++;
    return result;
  }
  try {
    const start = await call("agent_start", { ...common, prompt: "启动" });
    const first = await call("agent_wait", { attempt_id: start.attempt });
    assert.equal(first.summary, "已完成");
    const batch = await call("agent_batch", { ...common, tasks });
    assert.equal(batch.started.length, 17);
    const completed = new Set();
    let cursor = batch.cursor;
    let approvals = 0, failures = 0;
    while (completed.size < tasks.length) {
      const args = { batch_id: batch.batch, cursor };
      const page = await call("agent_wait", args);
      cursor = page.cursor ?? page.next;
      for (const [i, result] of (page.items ?? [page]).entries()) {
        const id = page.items ? page.next.ack[i][1] : result.result;
        assert.ok(id);
        if (page.items) assert.equal(result.result, undefined);
        if (result.state === "question") {
          approvals++;
          assert.equal(result.risk, "high");
          await engine.connect();
          const replay = await call("agent_wait", args);
          assert.deepEqual(replay, page);
          replayBytes = bytes(JSON.stringify(replay));
          const answer = await call("agent_reply", { session_id: result.session,
            decision: result.decision, answer: { kind: "approve", scope: "once" } });
          assert.equal(answer.state, "pending");
        } else {
          if (result.state === "failure") {
            failures++;
            assert.equal(result.next.detail, "item");
          } else {
            assert.equal(result.state, "done");
          }
          assert.ok(!completed.has(result.attempt));
          completed.add(result.attempt);
        }
      }
    }
    assert.deepEqual(completed, new Set(batch.started));
    assert.deepEqual([approvals, failures], [1, 1]);
    const reply = await call("agent_reply", { session_id: start.session, prompt: "收尾" });
    const resumed = await call("agent_wait", { attempt_id: start.attempt, cursor: reply.cursor });
    assert.equal(resumed.summary, "续接完成");
    const finish = await call("agent_finish_run", { run_id, summary: "已核对" });
    assert.equal(finish.state, "completed");
    return { version: "2.0 measured JSON", tools: tools.length, discovery: bytes(JSON.stringify(tools)),
      wakes, resultBytes, replayBytes };
  } finally {
    await engine.close();
  }
}

console.log("UTF-8 bytes, compact tools/list array and result text only. Wakes count wait returns including one lost response.");
const baseline = estimateLegacy();
const measured = await measure();
console.table([baseline, measured]);
assert.ok(measured.wakes <= baseline.wakes);
assert.ok(measured.discovery <= 6230);
assert.ok(measured.resultBytes <= 10050);
