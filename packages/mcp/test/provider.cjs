#!/usr/bin/env node
const { createInterface } = require("node:readline");
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");
const record = (name, line) => appendFileSync(join(process.env.HOME, name), line + "\n");
record("pids", process.pid + " " + process.ppid);
const send = value => console.log(JSON.stringify(value));
const item = item => send({ method: "item/completed", params: { item } });
const turn = (status, error) => send({ method: "turn/" + (status === "running" ? "started" : "completed"),
  params: { turn: { id: "n", status, error } } });
function finish(text) {
  item({ type: "agentMessage", id: "m", text });
  turn("completed");
}
let resumed = false;
let thread;
createInterface({ input: process.stdin }).on("line", line => {
  const msg = JSON.parse(line);
  if (msg.request_id === "initialize") return send({ type: "control_response", response: { subtype: "success", request_id: "initialize" } });
  if (msg.type === "user") {
    record("claude-env", JSON.stringify({ native: !process.env.CLAUDE_CONFIG_DIR, home: process.env.HOME }));
    send({ type: "system", subtype: "init", session_id: "claude-thread" });
    return send({ type: "result", subtype: "success", uuid: "m", result: "审查完成，测试发现问题" });
  }
  if (msg.method === "initialize") return send({ id: msg.id, result: {} });
  if (msg.method === "thread/start" || msg.method === "thread/resume") {
    resumed = msg.method === "thread/resume" && msg.params.threadId === "native-thread";
    return send({ id: msg.id, result: { thread: { id: "native-thread" } } });
  }
  if (msg.id === 9 && msg.result?.answers?.q?.answers[0] === "保留") return finish("保留分支");
  if (msg.id === 8 && msg.result?.decision === "accept") return finish("已批准");
  if (msg.method !== "turn/start") return;
  // The same resident process can continue its native thread without a new handshake.
  resumed ||= thread === "native-thread" && msg.params.threadId === thread;
  thread = msg.params.threadId;
  const prompt = msg.params.input[0].text;
  const { model, effort, serviceTier, sandboxPolicy, approvalPolicy } = msg.params;
  record("launches", JSON.stringify({ prompt, cwd: process.cwd(), resumed, access: sandboxPolicy.type, approvalPolicy, model, effort, serviceTier }));
  turn("running");
  if (prompt === "提问") {
    return send({ method: "item/tool/requestUserInput", id: 9, params: {
      questions: [{ id: "q", question: "保留分支？", options: [{ label: "保留" }, { label: "放弃" }] }],
    } });
  }
  if (prompt === "低风险") return send({ method: "item/commandExecution/requestApproval", id: 8,
    params: { command: "/bin/pwd", cwd: process.cwd() } });
  if (prompt === "批准") return send({ method: "item/commandExecution/requestApproval", id: 8,
    params: { command: "example", reason: "合成审批" } });
  if (prompt === "失败") {
    item({ type: "commandExecution", status: "failed", aggregatedOutput: "命令输出" });
    return turn("failed", { message: "开头🙂".repeat(200) + "失败尾部" });
  }
  if (prompt === "中断进程") return process.exit(1);
  if (prompt === "乙" || prompt === "丙") appendFileSync(prompt + ".txt", prompt + "\n");
  if (prompt === "文件") {
    item({ type: "fileChange", id: "edit", changes: [{ path: "src/a.ts" }] });
    item({ type: "commandExecution", id: "check", command: "npm test", exitCode: 0, durationMs: 145, status: "completed" });
    item({ type: "fileChange", id: "edit2", changes: [{ path: "src/a.ts" }] });
  }
  finish(resumed ? "续接完成" : "已完成");
});
