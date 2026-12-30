import { realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { isAbsolute, join, relative, sep } from "node:path";
import { connectUnix, LocalEngine } from "@clef/client-runtime/local";
import { format, names, Orchestrator, type Args, type Engine } from "@clef/client-runtime/orchestration";
import type { Json } from "@clef/client-runtime";
import { mcpName, productVersion } from "@clef/product";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { oauth } from "./oauth.ts";
import { instructions, tools } from "./tools.ts";

const remoteInstructions = "ChatGPT 6 Pro 请先用 clef_projects 获取项目路径，明确指定 cwd。优先 agent_start / agent_batch 异步派发，推荐 isolation: \"worktree\"。" +
  "按返回的会话或批次 ID 循环 agent_wait(timeout_sec: 45)，用 agent_view(detail: \"changes\") 和 agent_view(detail: \"item\") 收集 diff 与验证证据卡，用户确认后才合并。" + instructions;
const readOnly = new Set(["agent_view", "agent_list_sessions", "agent_wait", "agent_workflow", "agent_check_update", "clef_projects"]);
const remoteTools: Tool[] = [...tools, {
  name: "clef_projects", description: "列出 Clef 已添加项目的绝对路径与当前工作区权限模式",
  inputSchema: { type: "object" as const, properties: {} },
}].map(tool => ({ ...tool, annotations: { readOnlyHint: readOnly.has(tool.name),
  destructiveHint: ["agent_merge_worktree", "agent_discard_worktree"].includes(tool.name) } }));

type Projects = { projects: string[]; accessMode: "projects" | "full" };
type Control = {
  projects(): Promise<Projects>;
  sessionOwner(target: Args): Promise<{ project: string | null; projects?: string[] }>;
  consumeCode(code: string): Promise<boolean>;
};
function control(directory: string): Control {
  async function ask<T>(message: Args) {
    const result = Promise.withResolvers<T>();
    const link = await connectUnix(join(directory, "com.clef.connector.v1.sock"), {
      onMessage(data) { result.resolve(data as T); },
    });
    void link.closed.then(() => result.reject(Error("connector disconnected")));
    link.send(message as Json);
    return result.promise.finally(() => link.close());
  }
  return {
    projects: () => ask({ method: "projects" }),
    sessionOwner: target => ask({ method: "sessionOwner", ...target }),
    consumeCode: code => ask({ method: "consumeCode", code }),
  };
}

const dispatch = new Set(["agent_start", "agent_run", "agent_review", "agent_batch"]);
const toolName = z.enum(names);
class AccessError extends Error {}
const denied = () => new AccessError("仅允许操作 Clef 已添加项目，可在 Clef 扩展页切换为「完全访问」。");
function directory(path: unknown) {
  if (typeof path === "string" && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory())
    return realpathSync.native(path);
}

async function invoke(client: Orchestrator, channel: Control, name: string, args: Args, signal: AbortSignal) {
  const catalog = await channel.projects();
  if (name === "clef_projects") return JSON.stringify(catalog);
  const limited = catalog.accessMode === "projects";
  const roots = limited ? catalog.projects.map(directory).filter(p => p !== undefined) : [];
  function allowed(path: string) {
    return roots.some(root => {
      const tail = relative(root, path);
      return tail !== ".." && !tail.startsWith(".." + sep) && !isAbsolute(tail);
    });
  }
  async function owns(target: Args) {
    const { project, projects } = await channel.sessionOwner(target);
    const paths = projects ?? (project ? [project] : []);
    return paths.length > 0 && paths.every(path => {
      const real = directory(path);
      return real && roots.includes(real);
    });
  }
  async function check(target: Args) {
    if (!await owns(target)) throw denied();
  }
  const batch = name === "agent_batch" ? args.tasks as Args[] : [];
  for (const row of [args, ...batch]) {
    for (const field of ["cwd", "master_cwd"]) {
      if (row[field] === undefined) continue;
      const real = directory(row[field]);
      if (!real) throw new AccessError("请指定已存在的本机绝对目录。");
      if (limited && !allowed(real)) throw denied();
      row[field] = real;
    }
    if (dispatch.has(name)) {
      if ((row !== args || !batch.length) && !(row.cwd ?? args.cwd))
        throw new AccessError("请先调用 clef_projects 并指定 cwd。");
      row.master_source = "MCP";
      if (!String(row.master_title ?? args.master_title ?? "").trim()) row.master_title = "ChatGPT 6 Pro";
    }
    if (!limited) continue;
    for (const [key, id] of Object.entries({
      sessionId: row.session_id, runId: row.run_id, attemptId: row.attempt_id, batchId: row.batch_id,
      turnId: row.turn_id, ref: row.ref, parent: row.parent_attempt_id, decision: (row.decision as Args)?.attemptId,
    })) {
      if (id !== undefined) await check({ [key === "parent" || key === "decision" ? "attemptId" : key]: id });
    }
    for (const sessionId of (row.session_ids as string[] ?? [])) await check({ sessionId });
  }
  if (limited) {
    const cursor = args.cursor as { stream?: string; ack?: [number, string][]; resultId?: string };
    if (cursor?.stream) await check({ stream: cursor.stream, wait: name === "agent_wait" });
    for (const [, ref] of cursor?.ack ?? []) await check({ ref });
    if (cursor?.resultId) await check({ ref: cursor.resultId });
    if (name === "agent_wait" && !args.session_id && !args.session_ids && !args.attempt_id && !args.run_id &&
        !args.turn_id && !args.batch_id && !cursor?.stream) {
      if (!args.master_session_id) throw new AccessError("请指定等待的会话、批次或任务 ID。");
      await check({ masterSessionId: args.master_session_id });
    }
    if (name === "agent_list_sessions") {
      const page = JSON.parse(await client.invoke(name, { ...args, json: true }, signal));
      const rows = page.sessions as { session: string }[];
      const visible = await Promise.all(rows.map(row => owns({ sessionId: row.session })));
      page.sessions = rows.filter((_, i) => visible[i]);
      return format(page, !!args.json);
    }
  }
  if (name === "agent_wait" || name === "agent_run" || (name === "agent_review" && !args.background))
    args.timeout_sec = Math.max(1, Math.min(45, typeof args.timeout_sec === "number" ? args.timeout_sec : 40));
  return client.invoke(toolName.parse(name), args, signal);
}

function remoteServer(engine: Engine, channel: Control) {
  const client = new Orchestrator(engine);
  const server = new Server({ name: mcpName, version: productVersion }, {
    capabilities: { tools: {} }, instructions: remoteInstructions,
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: remoteTools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    try {
      const text = await invoke(client, channel, params.name, params.arguments ?? {}, signal);
      return { content: [{ type: "text", text }] };
    } catch (error) {
      const text = error instanceof AccessError ? error.message : "请求未完成，请核对工具参数与 Clef 引擎状态。";
      return { isError: true, content: [{ type: "text", text }] };
    }
  });
  return server;
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 256 * 1024) throw new RangeError();
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString();
  if (req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(raw));
  return JSON.parse(raw);
}

export function gateway(options: { directory: string; origin: string; allowedHosts?: string[] },
  channel = control(options.directory), engine: Engine = new LocalEngine(undefined, "mcp")) {
  const auth = oauth({ ...options, accessMode: async () => (await channel.projects()).accessMode, consumeCode: channel.consumeCode });
  const http = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, options.origin);
      const mcp = url.pathname === "/mcp";
      if (mcp && !auth.authenticate(req.headers.authorization)) {
        res.writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${options.origin}/.well-known/oauth-protected-resource"` });
        res.end();
        return;
      }
      const body = req.method === "POST" ? await readBody(req) : undefined;
      if (!mcp) return await auth.handle(req.method!, url.pathname, body ?? Object.fromEntries(url.searchParams), res);
      const server = remoteServer(engine, channel);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.once("close", () => void server.close());
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error instanceof RangeError ? 413 : 400, { "Content-Type": "application/json" });
      res.end('{"error":"invalid_request"}');
    }
  });
  return { http, revoke: auth.revoke };
}

if (import.meta.main) {
  const [directory, origin, port] = process.argv.slice(2);
  const { http, revoke } = gateway({ directory, origin });
  process.on("disconnect", () => process.exit());
  process.on("message", ({ clientId }: { clientId?: string }) => {
    revoke(clientId);
    process.send!("revoked");
  });
  http.listen(Number(port), "127.0.0.1", () => process.send?.("ready"));
}
