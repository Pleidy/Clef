import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ToolName } from "@clef/client-runtime/orchestration";

const receipt = "列 session_id title [桌面端打开](clef://session/<session_id>)"
const sessionLink = '简明列出每个子会话的 session_id 和 title，附 [桌面端打开](clef://session/<session_id>)，用实际会话 ID 替换 <session_id>。'
const batchLookup = 'agent_batch 回执的 started 仅含 attempt ID。用 run_id 调用 agent_list_sessions，按 attempt 匹配 session 和 title 后生成链接。'

export const instructions =
  '普通聊天不派发。每次启动、批量派发或续接子会话后，' + sessionLink + batchLookup + '外部主会话调用 agent_start、agent_run、agent_review、agent_batch 时应传入 master_session_id、master_title、master_cwd。用 session_id 续接已有会话时保持原归属不变。用户明确要求时默认一个子会话，多项先列分工、依赖、独立工作树和额度并获确认，合并另行确认。agent_queue 列出队列，按 message_id 编辑、撤回或立即发送。排队按 turn_id 等待。长结果 itemCursor 读正文，ackCursor 交给 wait 确认。同需求沿用 run_id。断线沿用 operationId。start 和 reply 异步，后台执行 wait，全文用 report。json=true 单行。FIFO items 的 ID 在 next.ack[i][1]，单条及 peek 用 result，缺 ref 用 ID。回传 next 作 cursor，more 补页。读全再答，原样传 decision。文字用 prompt，表单和审批用 answer，批准 {"kind":"approve","scope":"once"}，不支持 session 时仅本次，拒绝 {"kind":"reject"}。run 同步，review 默认同步。工作树确认带原 preview。';

const str = { type: "string" };
const bool = { type: "boolean" };
const num = { type: "number" };
const obj = { type: "object" };
const run = { run_id: str };
const session = { session_id: str };
const target = { ...run, ...session, attempt_id: str, batch_id: str };
const prompt = { ...session, prompt: str };
const group = { master_title: str, master_session_id: str, master_cwd: str, run_title: str };
const execution = {
  conflict_policy: str, workflow_stage: str, custom_provider_id: str,
  provider: str, cwd: str, model_profile: str, model: str, effort: str, label: str,
  isolation: str, task_intent: str, permission_mode: str, read_only: bool, fast: bool, parent_attempt_id: str,
};
const task = { ...prompt, ...execution, task_id: str, depends_on: { type: "array", items: str } };
const dispatch = { ...group, ...run, ...task };
const wait = { timeout_sec: num, consumer: str };
const sync = { ...group, ...run, ...prompt, ...execution, ...wait };
const operation = { operationId: str };
const worktree = { ...session, confirm: bool, preview: obj, ...operation };

function tool(name: ToolName, properties: Record<string, object>, required?: string[], description?: string): Tool {
  return { name, description, inputSchema: { type: "object", properties: { ...properties, json: bool }, required } };
}

export const tools: Tool[] = [
  tool("agent_start", { ...dispatch, ...operation }, ["prompt"], "派发后" + receipt),
  tool("agent_reply", { ...run, ...prompt, decision: obj, answer: obj, ...operation }, ["session_id"], "续接后" + receipt),
  tool("agent_batch", {
    ...group, ...run, ...execution, ...operation, max_parallel: num,
    tasks: { type: "array", items: { type: "object", properties: task, required: ["prompt"] } },
  }, ["tasks"], "started 仅 attempt ID，agent_list_sessions(run_id) 按 attempt 查 session/title。" + receipt),
  tool("agent_wait", {
    ...target, ...wait, turn_id: str, all: num, master_session_id: str, session_ids: { type: "array", items: str }, since_ms: num, cursor: obj, peek: bool,
  }),
  tool("agent_view", {
    ...target, cursor: obj, detail: { type: "string", enum: ["summary", "changes", "item"] },
    ref: str, offset: num, limit: num, full: bool,
  }),
  tool("agent_finish_run", { ...run, summary: str, ...operation }, ["run_id"]),
  tool("agent_run", { ...sync, ...operation }, ["prompt"]),
  tool("agent_review", { ...sync, ...operation, background: bool }, ["prompt"]),
  tool("agent_resolve_waiting", { ...session, decision: obj, note: str, ...operation }, ["session_id", "decision"]),
  tool("agent_list_sessions", { ...run, master_session_id: str, provider: str, status: str, offset: num, limit: num }),
  tool("agent_interrupt", { ...session, ...run, attempt_id: str, ...operation }),
  tool("agent_queue", { ...session, message_id: str, action: { type: "string", enum: ["list", "edit", "remove", "sendNow"] }, offset: num, prompt: str, ...operation }, ["session_id", "action"]),
  tool("agent_name_session", { ...session, title: str, ...operation }, ["session_id", "title"]),
  tool("agent_merge_worktree", worktree, ["session_id"]),
  tool("agent_discard_worktree", worktree, ["session_id"]),
  tool("agent_check_update", { force: bool }),
];
