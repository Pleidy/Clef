import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";

type Grant = {
  familyId: string;
  resource: string;
  access: string;
  refresh: string;
  accessUntil: number;
  refreshUntil: number;
  rotated: string[];
  authorizedAt: number;
  lastActive: number;
};
type Client = {
  clientId: string;
  name: string;
  redirects: string[];
  secretHash?: string;
  grants: Grant[];
};
type Code = { client: Client; redirect: string; challenge: string; resource: string; expires: number };
export type OAuthOptions = {
  directory: string;
  origin: string;
  allowedHosts?: string[];
  accessMode(): Promise<string>;
  consumeCode(code: string): Promise<boolean>;
};

const random = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const day = 86_400_000;

export function oauth({ directory, origin, accessMode, consumeCode,
  allowedHosts = ["chatgpt.com", "chat.openai.com", "platform.openai.com"] }: OAuthOptions) {
  const resource = origin + "/mcp";
  const file = join(directory, "connector-oauth.json");
  let clients: Client[] = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const codes = new Map<string, Code>();
  function save() {
    writeFileSync(file + ".tmp", JSON.stringify(clients), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  }
  function revoke(clientId?: string) {
    clients = clients.filter(c => clientId && c.clientId !== clientId);
    save();
  }
  function authenticate(header?: string) {
    const token = /^Bearer ([\w-]+)$/i.exec(header ?? "")?.[1];
    if (!token) return false;
    const digest = hash(token);
    for (const client of clients) {
      const grant = client.grants.find(g => g.access === digest && g.resource === resource && g.accessUntil > Date.now());
      if (grant) {
        grant.lastActive = Date.now();
        save();
        return true;
      }
    }
    return false;
  }
  function validRedirect(uri: string) {
    if (typeof uri !== "string" || !/^https:\/\//i.test(uri) || !URL.canParse(uri)) return false;
    const url = new URL(uri);
    return !url.username && !url.password && !uri.includes("#") && allowedHosts.includes(url.hostname);
  }

  async function handle(method: string, path: string, input: Record<string, unknown>, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    function send(body: object, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    }
    const fail = (error: string) => send({ error }, 400);
    const scopes_supported = ["clef"];
    const grant_types_supported = ["authorization_code", "refresh_token"];
    if (method === "GET" && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"].includes(path)) {
      return send({ resource, authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported });
    }
    if (method === "GET" && path === "/.well-known/oauth-authorization-server") {
      return send({ issuer: origin, authorization_endpoint: origin + "/oauth/authorize", token_endpoint: origin + "/oauth/token",
        registration_endpoint: origin + "/oauth/register", response_types_supported: ["code"], grant_types_supported,
        code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none", "client_secret_post"], scopes_supported });
    }
    if (method === "POST" && path === "/oauth/register") {
      const { redirect_uris, client_name, token_endpoint_auth_method = "none" } = input;
      if (!Array.isArray(redirect_uris) || !redirect_uris.length || !redirect_uris.every(validRedirect)) return fail("invalid_redirect_uri");
      if (token_endpoint_auth_method !== "none" && token_endpoint_auth_method !== "client_secret_post") return fail("invalid_client_metadata");
      const secret = token_endpoint_auth_method === "client_secret_post" ? random() : undefined;
      const client: Client = { clientId: random(), redirects: redirect_uris, name: typeof client_name === "string" ? client_name : "ChatGPT",
        secretHash: secret && hash(secret), grants: [] };
      clients.push(client);
      save();
      return send({ client_id: client.clientId, client_name: client.name, redirect_uris, token_endpoint_auth_method,
        client_secret: secret, client_secret_expires_at: secret ? 0 : undefined, grant_types: grant_types_supported, response_types: ["code"] }, 201);
    }
    const client = clients.find(c => c.clientId === input.client_id);
    const { redirect_uri, code_challenge, state } = input;
    if (path === "/oauth/authorize" && (method === "GET" || method === "POST")) {
      if (!client || typeof redirect_uri !== "string" || !client.redirects.includes(redirect_uri) || input.response_type !== "code" ||
          typeof code_challenge !== "string" || !/^[\w-]{43}$/.test(code_challenge) || input.code_challenge_method !== "S256" ||
          (state !== undefined && typeof state !== "string")) return fail("invalid_request");
      if (input.resource !== undefined && input.resource !== resource) return fail("invalid_target");
      if (input.scope !== undefined && input.scope !== "clef") return fail("invalid_scope");
      if (method === "GET") {
        const mode = await accessMode();
        const hidden = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource", "scope"]
          .filter(key => input[key] !== undefined).map(key => `<input type="hidden" name="${key}" value="${escape(String(input[key]))}">`).join("");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" });
        res.end(`<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>授权连接 Clef</title><style>body{font:16px/1.6 system-ui;max-width:25rem;margin:12vh auto;padding:1.5rem;color:#192739;overflow-wrap:anywhere}
input,button{box-sizing:border-box;width:100%;padding:12px;margin-top:12px;border:1px solid #bbc6d2;border-radius:9px;font:inherit}
input{text-align:center;letter-spacing:.4em;font-size:24px}button{background:#215ed1;color:white;border:0;cursor:pointer}</style>
<h1>授权连接 Clef</h1><p>允许 <strong>${escape(client.name)}</strong> 读取会话并派发任务？</p>
<p>工作区权限 · ${mode === "projects" ? "仅已添加项目目录" : "完全访问本机目录"}</p>
<form method="post" action="/oauth/authorize">${hidden}<label>输入 Clef 桌面端生成的 6 位一次性配对码
<input name="pairing_code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required></label><button>批准连接</button></form></html>`);
        return;
      }
      if (!await consumeCode(typeof input.pairing_code === "string" ? input.pairing_code : "")) return fail("access_denied");
      const code = random();
      codes.set(code, { client, redirect: redirect_uri, challenge: code_challenge, resource, expires: Date.now() + 60_000 });
      setTimeout(() => codes.delete(code), 60_000).unref();
      const redirect = new URL(redirect_uri);
      redirect.searchParams.set("code", code);
      if (state !== undefined) redirect.searchParams.set("state", state);
      res.writeHead(302, { Location: redirect.href });
      res.end();
      return;
    }
    if (method !== "POST" || path !== "/oauth/token") return send({ error: "not_found" }, 404);
    if (!client || (client.secretHash && (typeof input.client_secret !== "string" || hash(input.client_secret) !== client.secretHash))) return fail("invalid_client");
    const now = Date.now();
    let previous: Grant | undefined;
    if (input.grant_type === "authorization_code") {
      const key = String(input.code);
      const code = codes.get(key);
      codes.delete(key);
      if (!code || code.expires <= now || code.client !== client || code.redirect !== redirect_uri ||
          typeof input.code_verifier !== "string" || !/^[\w.~-]{43,128}$/.test(input.code_verifier) ||
          hash(input.code_verifier) !== code.challenge) return fail("invalid_grant");
      if (input.resource !== undefined && input.resource !== code.resource) return fail("invalid_target");
    } else if (input.grant_type === "refresh_token") {
      if (typeof input.refresh_token !== "string") return fail("invalid_grant");
      const digest = hash(input.refresh_token);
      const replay = client.grants.find(g => g.rotated.includes(digest));
      if (replay) {
        client.grants = client.grants.filter(g => g.familyId !== replay.familyId);
        save();
        return fail("invalid_grant");
      }
      previous = client.grants.find(g => g.refresh === digest);
      if (!previous || previous.refreshUntil <= now || previous.resource !== resource) return fail("invalid_grant");
      if (input.resource !== undefined && input.resource !== previous.resource) return fail("invalid_target");
      previous.rotated.push(digest);
    } else return fail("unsupported_grant_type");

    const access_token = random(), refresh_token = random();
    const grant: Grant = { familyId: previous?.familyId ?? random(), authorizedAt: previous?.authorizedAt ?? now,
      lastActive: now, resource, rotated: previous?.rotated ?? [], access: hash(access_token), refresh: hash(refresh_token),
      accessUntil: now + day, refreshUntil: now + 30 * day };
    if (previous) Object.assign(previous, grant);
    else client.grants.push(grant);
    save();
    send({ access_token, refresh_token, expires_in: day / 1000, token_type: "Bearer", scope: "clef" });
  }
  return { handle, authenticate, revoke };
}
