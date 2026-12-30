import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { Engine } from "@clef/client-runtime";
import { gateway } from "../src/http.ts";

export const origin = "https://example.test";
export const resource = origin + "/mcp";
const redirect_uri = "https://chatgpt.com/connector/oauth/callback";
const verifier = "V".repeat(48);
const challenge = createHash("sha256").update(verifier).digest("base64url");

export async function fixture() {
  const dir = mkdtempDisposableSync(join(tmpdir(), "clef-http-"));
  const cwd = join(dir.path, "project"), outside = cwd + "-other";
  mkdirSync(cwd);
  mkdirSync(outside);
  const { pairing } = await import(new URL("../../engine/src/extensions/connector/index.ts", import.meta.url).href);
  const pair = pairing();
  const catalog: { projects: string[]; accessMode: "projects" | "full" } = { projects: [cwd], accessMode: "projects" };
  const engine = {
    call: vi.fn<Engine["call"]>(async () => ({ state: "started" })),
    subscribe: vi.fn<Engine["subscribe"]>(async function* () {
      yield { expired: true, pending: 1, cursor: { stream: "attempt/a", host: "h", generation: 1, seq: 1 } };
    }),
    acknowledge: vi.fn<Engine["acknowledge"]>(),
  };
  const { http, revoke } = gateway({ directory: dir.path, origin }, {
    projects: async () => catalog,
    sessionOwner: async target => ({ project: Object.values(target).includes("safe") ? cwd : outside }),
    consumeCode: async code => pair.consume(code),
  }, engine);
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const base = "http://127.0.0.1:" + (http.address() as AddressInfo).port;
  const post = (path: string, body: object) => fetch(base + path, {
    method: "POST", redirect: "manual", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const response = await post("/oauth/register", { client_name: "<ChatGPT>", redirect_uris: [redirect_uri] });
  const { client_id } = await response.json() as { client_id: string };
  const params = { client_id, redirect_uri, state: 's&+ /"中文', response_type: "code",
    code_challenge_method: "S256", code_challenge: challenge, resource };
  const authorize = (pairing_code = pair.create().code, changes = {}) => fetch(base + "/oauth/authorize", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ ...params, pairing_code, ...changes }),
  });
  async function grant() {
    const approved = await authorize();
    const url = new URL(approved.headers.get("location")!);
    const code = url.searchParams.get("code")!;
    return { grant_type: "authorization_code", client_id, redirect_uri, code, code_verifier: verifier, resource };
  }
  async function token() {
    const response = await post("/oauth/token", await grant());
    return await response.json() as { access_token: string; refresh_token: string };
  }
  const rpc = (access: string, method: string, params = {}) => fetch(base + "/mcp", {
    method: "POST", headers: { authorization: "Bearer " + access, accept: "application/json, text/event-stream",
      "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { base, post, rpc, params, authorize, grant, token, pair, catalog, engine, cwd, outside, directory: dir.path, revoke,
    [Symbol.dispose]() { http.close(); http.closeAllConnections(); dir.remove(); },
  };
}
