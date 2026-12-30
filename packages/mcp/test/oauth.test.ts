import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixture, origin, resource } from "./gateway.ts";

it("discovers both metadata documents and registers only exact HTTPS callback hosts", async () => {
  using f = await fixture();
  for (const suffix of ["", "/mcp"]) {
    expect(await (await fetch(f.base + "/.well-known/oauth-protected-resource" + suffix)).json()).toEqual({
      resource, authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["clef"],
    });
  }
  expect(await (await fetch(f.base + "/.well-known/oauth-authorization-server")).json()).toMatchObject({
    issuer: origin, authorization_endpoint: origin + "/oauth/authorize", registration_endpoint: origin + "/oauth/register",
    token_endpoint: origin + "/oauth/token", code_challenge_methods_supported: ["S256"], grant_types_supported: ["authorization_code", "refresh_token"],
  });
  for (const redirect_uris of [[], ["https://chatgpt.com.evil.test/"], ["http://chatgpt.com"], [f.params.redirect_uri, "https://evil.test"]]) {
    expect(await (await f.post("/oauth/register", { redirect_uris })).json()).toEqual({ error: "invalid_redirect_uri" });
  }
  const html = await (await fetch(f.base + "/oauth/authorize?" + new URLSearchParams(f.params))).text();
  expect(html).toContain("&lt;ChatGPT&gt;");
  expect(html).toContain("仅已添加项目目录");
  expect(html).toContain('name="state"');
  expect((await f.authorize(undefined, { redirect_uri: "https://chatgpt.com/other" })).status).toBe(400);
  expect((await f.authorize(undefined, { resource: origin })).status).toBe(400);
  expect((await f.authorize(undefined, { code_challenge_method: "plain" })).status).toBe(400);
});

it("expires pairing after two minutes or five failures, consumes once and echoes state", async () => {
  using f = await fixture();
  const { code } = f.pair.create();
  const wrong = code === "000000" ? "111111" : "000000";
  for (let n = 0; n < 5; n++) expect((await f.authorize(wrong)).status).toBe(400);
  expect((await f.authorize(code)).status).toBe(400);
  const stale = f.pair.create();
  using clock = vi.spyOn(Date, "now").mockReturnValue(stale.expires);
  expect((await f.authorize(stale.code)).status).toBe(400);
  clock.mockRestore();
  const fresh = f.pair.create();
  const result = await f.authorize(fresh.code);
  expect(result.status).toBe(302);
  expect(new URL(result.headers.get("location")!).searchParams.get("state")).toBe(f.params.state);
  expect((await f.authorize(fresh.code)).status).toBe(400);
});

it("binds single-use codes to S256, redirect, expiry and resource", async () => {
  using f = await fixture();
  for (const patch of [{ code_verifier: "x".repeat(48) }, { redirect_uri: origin }, { resource: origin }]) {
    const grant = await f.grant();
    expect((await f.post("/oauth/token", { ...grant, ...patch })).status).toBe(400);
    expect(await (await f.post("/oauth/token", grant)).json()).toEqual({ error: "invalid_grant" });
  }
  const expired = await f.grant();
  using clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  expect((await f.post("/oauth/token", expired)).status).toBe(400);
  clock.mockRestore();
});

it("rotates refresh tokens and revokes only the replayed family", async () => {
  using f = await fixture();
  const a = await f.token(), b = await f.token();
  const file = join(f.directory, "connector-oauth.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  for (const secret of [a.access_token, a.refresh_token]) expect(readFileSync(file, "utf8")).not.toContain(secret);
  const refresh = { grant_type: "refresh_token", client_id: f.params.client_id, refresh_token: a.refresh_token, resource };
  expect((await f.post("/oauth/token", { ...refresh, resource: origin })).status).toBe(400);
  const next = await (await fetch(f.base + "/oauth/token", { method: "POST", body: new URLSearchParams(refresh) })).json() as typeof a;
  expect(next.refresh_token).not.toBe(a.refresh_token);
  expect((await f.rpc(next.access_token, "tools/list")).status).toBe(200);
  expect(await (await f.post("/oauth/token", refresh)).json()).toEqual({ error: "invalid_grant" });
  expect((await f.rpc(next.access_token, "tools/list")).status).toBe(401);
  expect((await f.post("/oauth/token", { ...refresh, refresh_token: next.refresh_token })).status).toBe(400);
  expect((await f.rpc(b.access_token, "tools/list")).status).toBe(200);
  f.revoke(f.params.client_id);
  expect((await f.rpc(b.access_token, "tools/list")).status).toBe(401);
});
