import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeSessionInstructions, mcpName, productVersion } from "@clef/product";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { systemClock } from "@clef/client-runtime";
import { format, names, Orchestrator } from "@clef/client-runtime/orchestration";
import type { Clock, Engine } from "./ports.ts";
import { instructions, tools } from "./tools.ts";

const callers = new Map([
  ["codex", "Codex"], ["claude", "Claude Code"], ["agy", "Antigravity"],
  ["opencode", "MCP"], ["pi", "MCP"], ["dsh", "MCP"],
]);
const toolName = z.enum(names);

export async function fillMaster(name: string, args: Record<string, unknown>) {
  if (process.env.CLEF_PARENT_ATTEMPT || args.parent_attempt_id || args.master_session_id !== undefined || !["agent_start", "agent_run", "agent_review", "agent_batch"].includes(name)) return;
  const path = join(process.env.HOME ?? homedir(), ".claude", "sessions", process.ppid + ".json");
  const parent = await readFile(path, "utf8").then(JSON.parse).catch(() => undefined);
  const id = parent?.hostSessionId || parent?.sessionId || process.env.CLAUDE_CODE_HOST_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID;
  if (id) args.master_session_id = id;
}

export function createServer(engine: Engine, clock: Clock = systemClock) {
  const client = new Orchestrator(engine, clock);
  const server = new Server({ name: mcpName, version: productVersion }, {
    capabilities: { tools: {} },
    instructions: process.env.CLEF_CALLER === "claude" ? claudeSessionInstructions(instructions) : instructions,
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal, sendNotification }) => {
    const name = params.name;
    const host = server.getClientVersion()?.name ?? "";
    const caller = callers.get(process.env.CLEF_CALLER ?? "") ??
      (/antigravity/i.test(host) ? "Antigravity" : /claude/i.test(host) ? "Claude Code" : /codex/i.test(host) ? "Codex" : "MCP");
    const progressToken = params._meta?.progressToken;
    let cancel: (() => void) | undefined;
    if ((name === "agent_wait" || name === "agent_run" || (name === "agent_review" && !params.arguments?.background)) && progressToken !== undefined) {
      let progress = 0;
      const tick = () => {
        progress += 30;
        void sendNotification({ method: "notifications/progress", params: { progressToken, progress } }).catch(() => {});
        cancel = clock.after(30_000, tick);
      };
      cancel = clock.after(30_000, tick);
    }
    try {
      const args = params.arguments ?? {};
      await fillMaster(name, args);
      if (args.master_session_id && !process.env.CLEF_PARENT_ATTEMPT) args.master_source = caller;
      const text = await client.invoke(toolName.parse(name), args, signal);
      return { content: [{ type: "text", text }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const [code, reason] = error instanceof z.ZodError || error instanceof SyntaxError || message === "unknown-queue-action" ? ["invalid-arguments", "参数无效，请核对工具参数"]
        : message === "nested-delegation" ? [message, "子会话不能再次派发任务，请由主会话派发"]
        : ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException)?.code ?? "") ? ["engine-offline", "无法连接 Clef 引擎"]
        : /协议版本|Incompatible Clef Wire/.test(message) ? ["incompatible", `Clef 已更新，请退出并重新打开 ${caller === "MCP" ? "当前软件" : caller}`]
        : /断开|EPIPE|ECONNRESET|Session closed/.test(message) ? ["disconnected", "引擎连接已断开，请按原游标续接"]
        : name === "agent_workflow" && (error as NodeJS.ErrnoException)?.syscall === "connect" ? ["request-failed", "无法连接工作流服务"]
        : ["request-failed", message || "请求未完成"];
      const text = format({ state: "error", code, reason }, !!params.arguments?.json);
      return { isError: true, content: [{ type: "text", text }] };
    } finally {
      cancel?.();
    }
  });
  return server;
}
