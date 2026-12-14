import { randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { computerAuth, issuePhoneCredential, LEASE_MS, phoneAuth } from "../src/auth.js";
import { systemClock, type Challenge, type PhoneCredential, type RelayLimits, type RelayReply } from "../src/ports.js";
import { PING_MS } from "../src/rooms.js";
import { AUTH_BYTES, AUTH_MS, createRelay } from "../src/server.js";

const local = Object.values(networkInterfaces()).flat()
  .find(item => item?.internal && item.family === "IPv4")!.address;
const secret = () => randomBytes(32).toString("hex");
const SOURCE_ATTEMPTS = 8;
const ROOM_CONNECTIONS = 16;
const frame = (sessionId = randomUUID().toString()) => ({ type: "frame", sessionId, lane: "control", ciphertext: randomBytes(32).toString("base64url") });

let root: string;
let dir: string;
let database: string;
let url: string;
let relay: ReturnType<typeof createRelay>;
let clients: Promise<void>[];

async function start(limits: RelayLimits = {}) {
  relay = createRelay(root, database, systemClock, limits);
  relay.server.listen(0, local);
  await once(relay.server, "listening");
  const address = relay.server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  url = `ws://${local}:${address.port}/clef`;
  clients = [];
}

async function stop() {
  await relay.close();
  await Promise.all(clients);
  expect(relay.server.listening).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  dir = mkdtempSync(join(tmpdir(), "clef-relay-"));
  database = join(dir, "relay.sqlite");
  root = secret();
  await start();
});

afterEach(async () => {
  try {
    await stop();
  } finally {
    vi.useRealTimers();
    unlinkSync(database);
    rmdirSync(dir);
  }
});

async function connect(autoPong = true) {
  const ws = new WebSocket(url, { autoPong, headers: { "X-Clef-Source": randomUUID() } });
  const events = on(ws, "message", { close: ["close"] });
  const closed = new Promise<void>(resolve => ws.once("close", () => resolve()));
  clients.push(closed);
  const read = async (): Promise<RelayReply> => {
    const next = await events.next();
    if (next.done) throw new Error("Relay closed before reply");
    return JSON.parse(next.value[0].toString());
  };
  const challenge = await read() as Challenge;
  expect(challenge.type).toBe("challenge");
  return { ws, closed, challenge, read, send: (msg: unknown) => ws.send(JSON.stringify(msg)) };
}

async function computer(roomId = "room", deviceId = "device", autoPong = true) {
  const client = await connect(autoPong);
  const scope = { deploymentId: client.challenge.deploymentId, roomId, deviceId };
  client.send(computerAuth(root, scope, client.challenge.nonce));
  const ready = await client.read();
  if (ready.type !== "ready" || ready.role !== "computer") throw new Error("Expected computer");
  return { ...client, scope, revokedThrough: ready.revokedThrough };
}

async function phone(credential: PhoneCredential) {
  const client = await connect();
  const proof = phoneAuth(credential, client.challenge.nonce, Date.now());
  client.send(proof);
  const ready = await client.read();
  if (ready.type !== "ready" || ready.role !== "phone") throw new Error("Expected phone");
  expect(ready).toEqual({
    type: "ready", role: "phone", sessionId: expect.any(String),
    expiresAt: proof.type === "renew" ? Date.now() + LEASE_MS : credential.expiresAt,
  });
  return { ...client, proof, sessionId: ready.sessionId };
}

async function reject(response: (nonce: string) => unknown) {
  const client = await connect();
  client.send(response(client.challenge.nonce));
  await client.closed;
}

async function denied(path: string, code: number) {
  const ws = new WebSocket(path, { headers: { "X-Clef-Source": randomUUID() } });
  const [error] = await once(ws, "error");
  expect(error.message).toContain(String(code));
  expect(ws.readyState).toBe(WebSocket.CLOSED);
}

it("requires a computer proof before allocating a room and rejects credentials in URLs", async () => {
  await denied(url + "?ticket=redacted", 400);
  const attacker = await connect();
  const scope = { deploymentId: attacker.challenge.deploymentId, roomId: "room", deviceId: "device" };
  attacker.send(computerAuth(secret(), scope, attacker.challenge.nonce));
  await attacker.closed;
  const credential = issuePhoneCredential(root, scope, 0, Date.now());
  await reject(nonce => phoneAuth(credential, nonce, Date.now()));
  const host = await computer();
  const mobile = await phone(credential);
  expect(await host.read()).toEqual({ type: "peer", online: true, sessionId: mobile.sessionId });
  await reject(() => frame());
  await reject(nonce => computerAuth(credential.deviceKey, scope, nonce));
  await reject(() => mobile.proof);
  const payload = frame(mobile.sessionId);
  mobile.send(payload);
  expect(await host.read()).toEqual(payload);
  host.send(payload);
  expect(await mobile.read()).toEqual(payload);
});

it("binds each phone proof to deployment, room, device, role, expiry and generation", async () => {
  const host = await computer();
  const credential = issuePhoneCredential(root, host.scope, 0, Date.now());
  const mobile = await phone(credential);
  await host.read();
  await computer("another");
  await computer("room", "another");
  for (const change of [
    { deploymentId: randomUUID() }, { roomId: "another" }, { deviceId: "another" },
    { role: "computer" }, { expiresAt: credential.expiresAt - 1 }, { generation: 1 },
  ]) {
    await reject(nonce => ({ ...phoneAuth(credential, nonce, Date.now()), ...change }));
  }
  const payload = frame(mobile.sessionId);
  host.send(payload);
  expect(await mobile.read()).toEqual(payload);
  mobile.send({ ...payload, roomId: "another" });
  await mobile.closed;
  expect(await host.read()).toEqual({ type: "peer", online: false });
});

it("persists monotone revocations before ACK and rejects revoked tickets and renewals after restart", async () => {
  const host = await computer();
  const old = issuePhoneCredential(root, host.scope, 2, Date.now());
  const mobile = await phone(old);
  await host.read();
  host.send({ type: "revoke", generation: 2 });
  await mobile.closed;
  expect(await host.read()).toEqual({ type: "peer", online: false });
  expect(await host.read()).toEqual({ type: "revoked", revokedThrough: 2 });
  await stop();
  await start();
  const restored = await computer();
  expect(restored.revokedThrough).toBe(2);
  const current = await phone(issuePhoneCredential(root, restored.scope, 3, Date.now()));
  await restored.read();
  await reject(nonce => phoneAuth(old, nonce, Date.now()));
  await reject(nonce => phoneAuth(old, nonce, old.expiresAt));
  restored.send({ type: "revoke", generation: 1 });
  expect(await restored.read()).toEqual({ type: "revoked", revokedThrough: 2 });
  const payload = frame(current.sessionId);
  current.send(payload);
  expect(await restored.read()).toEqual(payload);
  current.send({ type: "revoke", generation: 3 });
  await current.closed;
  expect(await restored.read()).toEqual({ type: "peer", online: false });
});

it("rotating the deployment root invalidates computer, ticket and device proofs", async () => {
  const host = await computer();
  const oldRoot = root;
  const old = issuePhoneCredential(root, host.scope, 0, Date.now());
  await stop();
  root = secret();
  await start();
  const current = await computer();
  expect(current.scope).toEqual(host.scope);
  await reject(nonce => computerAuth(oldRoot, host.scope, nonce));
  await reject(nonce => phoneAuth(old, nonce, Date.now()));
  await reject(nonce => phoneAuth(old, nonce, old.expiresAt));
  await phone(issuePhoneCredential(root, current.scope, 0, Date.now()));
});

it("expires a lease, then renews using only a fresh device proof", async () => {
  const host = await computer();
  const credential = issuePhoneCredential(root, host.scope, 0, Date.now() - LEASE_MS + 250);
  const first = await phone(credential);
  await host.read();
  vi.advanceTimersByTime(250);
  await first.closed;
  expect(await host.read()).toEqual({ type: "peer", online: false });
  await reject(nonce => phoneAuth(credential, nonce, credential.expiresAt - 1));
  const second = await phone(credential);
  expect(second.proof.type).toBe("renew");
  await reject(() => second.proof);
  expect(second.ws.readyState).toBe(WebSocket.OPEN);
});

it("limits unverified bytes including fragmented messages and times out after six seconds", async () => {
  const partial = await connect();
  partial.ws.send("x".repeat(AUTH_BYTES + 1), { fin: false });
  await partial.closed;
  const idle = await connect();
  vi.advanceTimersByTime(AUTH_MS - 1);
  expect(idle.ws.readyState).toBe(WebSocket.OPEN);
  vi.advanceTimersByTime(1);
  await idle.closed;
});

it("counts failed admissions by transport source despite spoofed headers and releases the window", async () => {
  for (let i = 0; i < SOURCE_ATTEMPTS; i++) await reject(() => frame());
  await denied(url, 429);
  vi.advanceTimersByTime(AUTH_MS);
  await computer();
});

it("counts both roles against the room cap, allowing authenticated replacement at capacity", async () => {
  const host = await computer();
  const credential = issuePhoneCredential(root, host.scope, 0, Date.now());
  const first = await phone(credential);
  await host.read();
  for (let i = 2; i < ROOM_CONNECTIONS; i++) await computer("room", String(i));
  await reject(nonce => computerAuth(root, { ...host.scope, deviceId: "extra" }, nonce));
  const second = await phone(credential);
  await first.closed;
  expect(await host.read()).toEqual({ type: "peer", online: true, sessionId: second.sessionId });
  host.send(frame(first.sessionId));
  const payload = frame(second.sessionId);
  host.send(payload);
  expect(await second.read()).toEqual(payload);
  second.send(payload);
  expect(await host.read()).toEqual(payload);
  await computer("another");
});

it("uses protocol ping and disconnects an unresponsive peer", async () => {
  const host = await computer("room", "device", false);
  const ping = once(host.ws, "ping");
  vi.advanceTimersByTime(PING_MS);
  await ping;
  vi.advanceTimersByTime(PING_MS);
  await host.closed;
});

it("uses the deployment's source and room overrides", async () => {
  await stop();
  await start({ sourceAttempts: SOURCE_ATTEMPTS + 1, roomConnections: ROOM_CONNECTIONS + 1 });
  for (let i = 0; i <= SOURCE_ATTEMPTS; i++) await reject(() => frame());
  vi.advanceTimersByTime(AUTH_MS);
  for (let i = 0; i <= ROOM_CONNECTIONS; i++) await computer("room", String(i));
});
