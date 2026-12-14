import { mcpName, productVersion } from "@clef/product";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { systemClock } from "@clef/client-runtime";
import { names, Orchestrator } from "@clef/client-runtime/orchestration";
import type { Clock, Engine } from "./ports.ts";
import { instructions, tools } from "./tools.ts";

const callers = new Map([
  ["codex", "Codex"], ["claude", "Claude Code"], ["agy", "Antigravity"],
  ["opencode", "MCP"], ["pi", "MCP"], ["dsh", "MCP"],
]);
const toolName = z.enum(names);

export function createServer(engine: Engine, clock: Clock = systemClock) {
  const client = new Orchestrator(engine, clock);
  const server = new Server({ name: mcpName, version: productVersion }, {
    capabilities: { tools: {} }, instructions,
  });
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal, sendNotification }) => {
    const name = toolName.parse(params.name);
    const progressToken = params._meta?.progressToken;
    let cancel: (() => void) | undefined;
    if ((name === "agent_wait" || name === "agent_run" || (name === "agent_review" && !params.arguments?.background)) && progressToken !== undefined) {
      let progress = 0;
      const tick = () => {
        progress += 30;
        void sendNotification({ method: "notifications/progress", params: { progressToken, progress } });
        cancel = clock.after(30_000, tick);
      };
      cancel = clock.after(30_000, tick);
    }
    try {
      const args = params.arguments ?? {};
      if (args.master_session_id) {
        const host = server.getClientVersion()?.name ?? "";
        args.master_source = callers.get(process.env.CLEF_CALLER ?? "") ??
          (/antigravity/i.test(host) ? "Antigravity" : /claude/i.test(host) ? "Claude Code" : /codex/i.test(host) ? "Codex" : "MCP");
      }
      const text = await client.invoke(name, args, signal);
      return { content: [{ type: "text", text }] };
    } catch {
      const text = params.arguments?.json ? '{"state":"error"}' : "state=error";
      return { isError: true, content: [{ type: "text", text }] };
    } finally {
      cancel?.();
    }
  });
  return server;
}
