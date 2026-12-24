import { expect, it } from "vitest";
import { claude, codex, buildDriverLaunch, exec, resolveProfile, startProvider, type Command } from "../src/index.js";

const options = { home: "test-home", stateDir: "test-state", cwd: "test-work" };

it("uses native full access by default and sends prompts over stdin", () => {
  expect(codex.buildLaunch(options).args).toEqual(["app-server", "--stdio"]);
  expect(codex.openThread(options)).toMatchObject({
    method: "thread/start", params: { sandbox: "danger-full-access", approvalsReviewer: "user" },
  });
  expect(codex.startTurn(options, "s1", "t1", "hi").params).toMatchObject({
    threadId: "s1", sandboxPolicy: { type: "dangerFullAccess" }, input: [{ type: "text", text: "hi" }],
  });
  const { args } = claude.buildLaunch(options);
  expect(args.slice(args.indexOf("--permission-mode"), args.indexOf("--permission-mode") + 2))
    .toEqual(["--permission-mode", "bypassPermissions"]);
  expect(claude.startTurn("s1", "t1", "hi")).toMatchObject({
    type: "user", uuid: "t1", message: { content: [{ type: "text", text: "hi" }] },
  });
  expect(codex.interrupt("s1", "t1")).toMatchObject({
    method: "turn/interrupt", params: { threadId: "s1", turnId: "t1" },
  });
  expect(claude.interrupt("t1")).toMatchObject({ request_id: "interrupt:t1", request: { subtype: "interrupt" } });
});

it("maps caller-defined profiles to native permission, resume and model options", () => {
  const profile = resolveProfile([{
    id: "example", alias: "63A", model: "fixture-model", effort: "high", fast: true, permissionMode: "ask",
  }], "63a");
  const resume = { ...options, profile, resumeSessionId: "s1" };
  expect(codex.openThread(resume)).toMatchObject({
    method: "thread/resume", params: { threadId: "s1", excludeTurns: true, model: "fixture-model", approvalPolicy: "on-request" },
  });
  expect(codex.startTurn(resume, "s1", "t2", "hi").params).toMatchObject({
    model: "fixture-model", effort: "high", serviceTier: "fast", sandboxPolicy: { type: "workspaceWrite" },
  });
  expect(claude.buildLaunch(resume).args.slice(-10)).toEqual([
    "--permission-mode", "default", "--resume", "s1", "--model", "fixture-model", "--effort", "high",
    "--settings", '{"fastMode":true}',
  ]);
  const proxyEnv = { https_proxy: "http://localhost:1234" };
  for (const launch of [claude.buildLaunch({ ...resume, proxyEnv }), exec.buildLaunch("claude", { ...options, proxyEnv, profile: { ...profile, permissionMode: "read-only" } }, "review")]) {
    expect(launch.args.filter(arg => arg === "--settings")).toHaveLength(1);
    expect(JSON.parse(launch.args[launch.args.indexOf("--settings") + 1])).toEqual({ fastMode: true, env: proxyEnv });
  }
  expect(() => resolveProfile([profile], "absent")).toThrow();
  expect(claude.capabilities.permissionModes).toContain("read-only");
  expect(codex.capabilities.permissionModes).not.toContain("auto-review");
});

it("keeps read-only launch restrictions and rejects unsupported transports", () => {
  const profile = { id: "r", alias: "r", permissionMode: "read-only" } as const;
  const read = { ...options, profile };
  for (const launch of [claude.buildLaunch(read), exec.buildLaunch("claude", read, "review")]) {
    expect(launch.args.slice(-4)).toEqual(["--permission-mode", "plan", "--tools", "Read,Grep,Glob"]);
  }
  expect(codex.openThread(read).params).toMatchObject({ sandbox: "read-only", approvalPolicy: "never" });
  const plan = { ...options, profile: { ...profile, permissionMode: "plan" as const } };
  for (const driver of ["codex", "agy", "pi", "dsh"] as const) expect(() => buildDriverLaunch(driver, plan)).toThrow();
  expect(exec.buildLaunch("agy", plan, "hi").args).toContain("plan");
  expect(() => exec.buildLaunch("agy", read, "hi")).toThrow();
});

it("lists only visible local models and Claude aliases without starting a CLI", () => {
  expect(codex.listModels({ models: [
    { slug: "m", visibility: "list", supported_reasoning_levels: [{ effort: "high" }] },
    { slug: "hidden", visibility: "hide" },
  ] })).toEqual([{ id: "m", label: "m", efforts: ["high"] }]);
  expect(claude.listModels({ catalog: { config: { models: [
    { id: "m", runtime: { effort_levels: ["low"] } },
  ] } } }).map(m => m.id)).toEqual(["m", "opus", "sonnet", "haiku"]);
});

for (const provider of [claude, codex]) {
  it(`${provider.id} probes only version and native login status`, async () => {
    const calls: Command[] = [];
    const health = await provider.health({
      async run(command) {
        calls.push(command);
        if (command.args[0] === "--version") return { stdout: "1.0\n", stderr: "", exitCode: 0 };
        return provider === codex
          ? { stdout: "", stderr: "Logged in using ChatGPT", exitCode: 0 }
          : { stdout: '{"loggedIn":true}', stderr: "", exitCode: 0 };
      },
    }, options);
    expect(health).toEqual({ version: "1.0", installed: true, loggedIn: true });
    expect(calls.map(c => c.args)).toEqual([["--version"], [provider === codex ? "login" : "auth", "status"]]);
    expect(calls.every(c => c.env.HOME === options.home && Object.values(c.env).includes(options.stateDir))).toBe(true);
    expect(provider.login({ exitCode: 1, stdout: '{"loggedIn":false}', stderr: "Not logged in" })).toBe(false);
  });

  it(`${provider.id} resolves a key reference only at spawn`, async () => {
    const spec = provider.buildLaunch({ ...options, apiKeyRef: "keychain-id" });
    if (provider === codex) expect(spec.args.slice(2, 4)).toEqual(["--disable", "shell_snapshot"]);
    const envKey = provider === codex ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    const started: Command[] = [];
    await startProvider(spec, {
      async resolveSecret(ref) {
        expect(ref).toBe("keychain-id");
        return "sample-value";
      },
      async start(command) {
        started.push(command);
        return { async writeStdin() {}, stdout: (async function* () {})() };
      },
    });
    expect(started[0].env[envKey]).toBe("sample-value");
    expect(started[0].args.join(" ")).not.toContain("sample-value");
    expect(JSON.stringify(spec)).not.toContain("sample-value");
  });
}
