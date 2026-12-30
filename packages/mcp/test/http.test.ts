import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fixture, origin } from "./gateway.ts";

async function tools(f: Awaited<ReturnType<typeof fixture>>) {
  const { access_token } = await f.token();
  return async (name: string, args = {}) => {
    const response = await f.rpc(access_token, "tools/call", { name, arguments: { json: true, ...args } });
    const { result } = await response.json() as { result: { isError?: boolean; content: { text: string }[] } };
    return result;
  };
}

it("challenges every MCP method and serves independent authenticated requests", async () => {
  using f = await fixture();
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await fetch(f.base + "/mcp", { method });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`);
  }
  const { access_token } = await f.token();
  expect((await f.rpc("wrong", "tools/list")).status).toBe(401);
  for (let i = 0; i < 2; i++) {
    const response = await f.rpc(access_token, "tools/list");
    const { result } = await response.json() as { result: { tools: { name: string }[] } };
    expect(result.tools).toHaveLength(18);
    expect(result.tools.find(t => t.name === "clef_projects")).toMatchObject({ annotations: { readOnlyHint: true, destructiveHint: false } });
    expect(result.tools.find(t => t.name === "agent_merge_worktree")).toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: true } });
  }
  const call = await tools(f);
  expect(JSON.parse((await call("clef_projects")).content[0].text)).toEqual(f.catalog);
});

it("caps synchronous waits and sets the MCP master source", async () => {
  using f = await fixture();
  const call = await tools(f);
  for (const [value, expected] of [[100, 45], [0, 1], [undefined, 40]]) {
    await call("agent_wait", { session_id: "safe", timeout_sec: value });
    expect(f.engine.subscribe.mock.lastCall?.[0].timeout_sec).toBe(expected);
  }
  for (const name of ["agent_run", "agent_review"]) {
    await call(name, { cwd: f.cwd, prompt: "test", timeout_sec: 80 });
    expect(f.engine.call.mock.lastCall?.[1]).toMatchObject({ timeout_sec: 45, master_source: "MCP", master_title: "ChatGPT 6 Pro" });
  }
});

it("enforces canonical roots, batch and target ownership, filters listings and permits full access", async () => {
  using f = await fixture();
  const call = await tools(f);
  symlinkSync(f.outside, join(f.cwd, "link"));
  for (const args of [{}, { cwd: f.outside }, { cwd: f.cwd + "/../project-other" }, { cwd: join(f.cwd, "link") },
    { cwd: f.cwd, master_cwd: f.outside }, { cwd: f.cwd, session_id: "other" }]) {
    expect((await call("agent_start", { prompt: "test", ...args })).isError).toBe(true);
  }
  for (const row of [{ cwd: f.outside }, { session_id: "other" }])
    expect((await call("agent_batch", { cwd: f.cwd, tasks: [{ prompt: "ok" }, { prompt: "test", ...row }] })).isError).toBe(true);
  expect((await call("agent_reply", { session_id: "other" })).isError).toBe(true);
  expect((await call("agent_interrupt", { attempt_id: "other" })).isError).toBe(true);
  expect((await call("agent_view", { run_id: "other" })).isError).toBe(true);
  expect((await call("agent_view", { detail: "item", ref: "session/other", session_id: "safe" })).isError).toBe(true);
  expect(f.engine.call).not.toHaveBeenCalled();
  f.engine.call.mockResolvedValueOnce({ sessions: ["safe", "other"].map(session => ({
    session, attempt: "a", title: "test", run: "r", provider: "codex", state: "started",
  })) });
  const page = await call("agent_list_sessions");
  expect(JSON.parse(page.content[0].text).sessions).toMatchObject([{ session: "safe" }]);
  f.catalog.accessMode = "full";
  expect((await call("agent_start", { cwd: f.outside, prompt: "test" })).isError).toBeFalsy();
  expect((await call("agent_start", { cwd: ".", prompt: "test" })).isError).toBe(true);
  expect((await call("agent_start", { cwd: join(f.outside, "missing"), prompt: "test" })).isError).toBe(true);
});
