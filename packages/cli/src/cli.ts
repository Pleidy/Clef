import { cliName } from "@clef/product";
import { parseArgs } from "node:util";
import { format, names, Orchestrator, type Args } from "@clef/client-runtime/orchestration";
import type { Engine } from "./ports.ts";

const aliases: Record<string, string> = {
  batch: "batch_id", run: "run_id", attempt: "attempt_id", timeout: "timeout_sec",
  since: "since_ms", operation_id: "operationId",
};
const numbers = new Set(["after", "all", "timeout_sec", "since_ms", "offset", "limit", "max_parallel"]);
const encoded = new Set(["tasks", "cursor", "decision", "session_ids", "answer", "preview", "depends_on", "include_upstream"]);
const strings = [
  "id", "name", "after", "all", "batch", "run", "attempt", "timeout", "since", "operation-id",
  "session-id", "session-ids", "run-id", "attempt-id", "batch-id", "consumer",
  "provider", "cwd", "model-profile", "model", "effort", "label", "isolation",
  "master-title", "master-source", "message-id", "turn-id", "action", "master-session-id", "master-cwd", "run-title", "workflow-stage", "conflict-policy", "custom-provider-id",
  "task-intent", "permission-mode", "prompt", "tasks", "max-parallel", "timeout-sec",
  "since-ms", "cursor", "detail", "ref", "offset", "limit", "summary", "decision",
  "note", "status", "title", "answer", "preview", "task-id", "depends-on", "include-upstream", "parent-attempt-id",
];
const flag = { type: "boolean" } as const;

function approval(text: string) {
  const { tool, input } = JSON.parse(text);
  if (!tool) return;
  const labels: Record<string, string> = {
    command: "命令", cwd: "工作目录", grantRoot: "路径", path: "路径", file_path: "路径", reason: "理由",
  };
  return ["审批 " + tool, ...Object.entries(input).filter(([, value]) => value !== "").map(([key, value]) =>
    (labels[key] ?? key) + "  " + (typeof value === "string" ? value : JSON.stringify(value, null, 2)),
  )].join("\n");
}

export async function cli(argv: string[], engine: Engine, signal = new AbortController().signal) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
      ...Object.fromEntries(strings.map(key => [key, { type: "string" }])),
      full: flag, help: flag, json: flag, peek: flag, background: flag, confirm: flag, force: flag,
      "read-only": flag, fast: flag, approve: flag, reject: flag,
    },
  });
  const [command, ...sessions] = positionals;
  if (values.help || !command) {
    return cliName + " <" + names.map(n => n.slice(6).replaceAll("_", "-")).join("|") + "> [--json]\n" +
      cliName + " workflow list | workflow show <名称或 ID> [--id ID | --name 名称] [--json]\n" +
      cliName + " wait [SESSION ...] [--batch ID | --run ID | --attempt ID] [--cursor JSON] [--timeout SEC] [--peek] [--after SEQ] [--all N]\n" +
      cliName + " wait --turn-id ID [--timeout SEC]\n" +
      cliName + " queue SESSION --action list|edit|remove|sendNow [--message-id ID] [--prompt TEXT]\n" +
      cliName + " view [SESSION] [--full] [--ref REF]\n" +
      cliName + " reply SESSION (--approve | --reject) [--decision JSON]";
  }
  const name = names.find(n => n === "agent_" + command.replaceAll("-", "_"));
  if (!name) throw new Error("未知命令");
  const args: Args = {};
  for (const [key, value] of Object.entries(values)) {
    const param = key.replaceAll("-", "_");
    const field = aliases[param] ?? param;
    try {
      if (numbers.has(field) && (!Number.isSafeInteger(Number(value)) || Number(value) < 0)) throw new Error();
      args[field] = numbers.has(field) ? Number(value)
        : encoded.has(field) ? JSON.parse(String(value)) : value;
    } catch { throw new Error("参数格式无效"); }
  }
  if (name === "agent_workflow") {
    const [action, key] = sessions;
    if (action === "list") args.action = "list";
    else if (action === "show" && (key || args.id || args.name)) {
      args.action = "get";
      if (!args.id && !args.name) args.id = args.name = key;
    } else throw new Error("参数格式无效");
  } else if (name === "agent_wait" && sessions.length > 1) args.session_ids = sessions;
  else if (name === "agent_finish_run" && sessions.length) args.run_id = sessions[0];
  else if (sessions.length) args.session_id = sessions[0];
  const client = new Orchestrator(engine);
  const reply = name === "agent_reply" && (args.approve || args.reject);
  const view = name === "agent_view" && !args.json && !args.cursor && !args.detail && !args.ref;
  if (args.session_id && (view || (reply && !args.decision))) {
    const inbox = { session_id: args.session_id, consumer: "cli-approval", timeout_sec: 0 };
    for await (const { delivery } of engine.subscribe(inbox, signal)) {
      if (delivery?.risk !== "high" || !delivery.question) continue;
      const text = approval(delivery.question);
      if (!text) continue;
      if (view) return text + "\n" + format({ decision: delivery.decision });
      args.decision = delivery.decision;
      break;
    }
  }
  if (reply) {
    if (!args.decision) return format({ state: "rejected", summary: "没有待处理的审批" }, !!args.json);
    args.answer = args.reject ? { kind: "reject" } : { kind: "approve", scope: "once" };
  }
  if (name === "agent_view" && args.ref && !args.json && !args.offset && !args.limit) {
    if (!args.full) {
      const page = JSON.parse(await client.invoke(name, { ...args, detail: "item", json: true }, signal));
      if (!page.text?.includes('"prompt":{"kind":"approval"')) return format(page);
    }
    const text = await client.invoke(name, { ...args, full: true }, signal);
    if (text.startsWith("{") && text.includes('"prompt":{"kind":"approval"')) {
      const item = JSON.parse(text);
      if (item.prompt?.kind === "approval") return approval(item.prompt.text) + "\n" + format({
        state: item.state.status, decision: { requestId: item.requestId, attemptId: item.attemptId, revision: item.revision },
      });
    }
    return text;
  }
  return client.invoke(name, args, signal);
}
