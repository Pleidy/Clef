import { randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { mkdtempSync, rmdirSync, unlinkSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { computerAuth, issuePhoneCredential, LEASE_MS, phoneAuth } from "../src/auth.js";
import { systemClock, type Challenge, type PhoneCredential, type RelayLimits, type RelayReply } from "../src/ports.js";
import { PING_MS as REMOTE_PING_MS } from "../src/remote-rooms.js";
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

async function connect(autoPong = true, remote = false) {
  const ws = new WebSocket(remote ? url+"-remote" : url, { autoPong, headers: { "X-Clef-Source": randomUUID() } });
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
  return { ws, closed, challenge, read, raw: async()=> (await events.next()).value?.[0] as Buffer, send: (msg: unknown) => ws.send(JSON.stringify(msg)) };
}

async function computer(roomId = "room", deviceId = "device", autoPong = true, remote=false) {
  const client = await connect(autoPong,remote);
  const scope = { deploymentId: client.challenge.deploymentId, roomId, deviceId };
  client.send(computerAuth(root, scope, client.challenge.nonce));
  const ready = await client.read();
  if (ready.type !== "ready" || ready.role !== "computer") throw new Error("Expected computer");
  return { ...client, scope, revokedThrough: ready.revokedThrough };
}

async function phone(credential: PhoneCredential,remote=false) {
  const client = await connect(true,remote);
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

it("terminates an unresponsive remote peer without a close handshake", async () => {
  const host = await computer("room", "device", false, true);
  const ping = once(host.ws, "ping");
  vi.advanceTimersByTime(REMOTE_PING_MS);
  await ping;
  const closed = once(host.ws, "close");
  vi.advanceTimersByTime(REMOTE_PING_MS);
  expect((await closed)[0]).toBe(1006);
});

it("uses the deployment's source and room overrides", async () => {
  await stop();
  await start({ sourceAttempts: SOURCE_ATTEMPTS + 1, roomConnections: ROOM_CONNECTIONS + 1 });
  for (let i = 0; i <= SOURCE_ATTEMPTS; i++) await reject(() => frame());
  vi.advanceTimersByTime(AUTH_MS);
  for (let i = 0; i <= ROOM_CONNECTIONS; i++) await computer("room", String(i));
});

it("routes remote binary only, fences sessions and synchronously revokes across rooms", async()=>{
  const normal=await computer()
  const host=await computer("room","device",true,true)
  const ticket=issuePhoneCredential(root,host.scope,2,Date.now())
  const old=await phone(ticket,true)
  await host.read()
  const close=once(old.ws,"close")
  const client=await phone(ticket,true)
  expect((await close)[0]).toBe(4002)
  expect(await host.read()).toMatchObject({online:true,sessionId:client.sessionId})
  const packet=(id:string)=>Buffer.concat([Buffer.of(0),Buffer.from(id.replaceAll("-",""),"hex"),Buffer.alloc(192*1024)])
  host.ws.send(packet(old.sessionId))
  const data=packet(client.sessionId)
  host.ws.send(data)
  expect((await client.raw()).equals(data)).toBe(true)
  client.ws.send(data)
  expect((await host.raw()).equals(data)).toBe(true)
  const kicked=once(client.ws,"close")
  normal.send({type:"revoke",generation:2})
  expect(await normal.read()).toMatchObject({revokedThrough:2})
  expect((await kicked)[0]).toBe(4000)
  expect(await host.read()).toMatchObject({online:false})
  const denied=await connect(true,true)
  denied.send(phoneAuth(ticket,denied.challenge.nonce,Date.now()))
  await denied.closed
})
it("keeps /clef operational during video load and closes remote phones on computer loss",async()=>{
  const host=await computer("room","device",true,true)
  const ticket=issuePhoneCredential(root,host.scope,3,Date.now()-LEASE_MS)
  const client=await phone(ticket,true)
  await host.read()
  const pc=await computer()
  const app=await phone(ticket)
  await pc.read()
  const data=Buffer.concat([Buffer.of(1),Buffer.from(client.sessionId.replaceAll("-",""),"hex"),Buffer.alloc(128*1024)])
  for(let i=0;i<60;i++) host.ws.send(data)
  const msg=frame(app.sessionId)
  app.send(msg)
  expect(await pc.read()).toEqual(msg)
  const ended=once(client.ws,"close")
  host.ws.close()
  expect((await ended)[0]).toBe(4001)
})
it("refuses text after remote ready",async()=>{
  const c=await computer("room","device",true,true)
  c.send(frame())
  await c.closed
})
it("isolates pending handshakes and partial auth bytes on the remote endpoint", async()=>{
 await stop()
 await start({sourceAttempts:1,handshakes:1})
 const pending=await connect(true,true)
 await denied(url+"-remote",429)
 const normal=await computer()
 expect(normal.revokedThrough).toBe(-1)
 pending.ws.send("x".repeat(AUTH_BYTES+1),{fin:false})
 await pending.closed
 vi.advanceTimersByTime(AUTH_MS)
 const idle=await connect(true,true)
 vi.advanceTimersByTime(AUTH_MS)
 await idle.closed
})
