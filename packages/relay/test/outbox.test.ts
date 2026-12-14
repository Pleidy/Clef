import { expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { FRAME_BYTES, Outbox } from "../src/outbox.js";
import type { Frame } from "../src/ports.js";

const ROOM_BYTES = 512 * 1024;

function stalledSocket() {
  const writes: Frame[] = [];
  const callbacks: (() => void)[] = [];
  const socket = {
    readyState: WebSocket.OPEN,
    terminate: vi.fn(),
    send(data: string, done: () => void) {
      writes.push(JSON.parse(data));
      callbacks.push(done);
    },
  };
  return { socket: socket as unknown as WebSocket, writes, complete: () => callbacks.shift()!() };
}

it("accounts for queued and active writes across recipients and reclaims them once", () => {
  const room = { bytes: 0, limit: ROOM_BYTES };
  const a = stalledSocket();
  const b = stalledSocket();
  const first = new Outbox(a.socket, room);
  const second = new Outbox(b.socket, room);
  const payload: Frame = { type: "frame", sessionId: "session", lane: "bulk", ciphertext: "" };
  payload.ciphertext = "x".repeat(FRAME_BYTES - Buffer.byteLength(JSON.stringify(payload)));
  for (let i = 0; i < ROOM_BYTES / FRAME_BYTES; i++) (i % 2 ? first : second).send(payload);
  expect(room.bytes).toBe(ROOM_BYTES);
  expect(a.writes).toHaveLength(1);
  expect(b.writes).toHaveLength(1);
  first.send(payload);
  expect(a.socket.terminate).toHaveBeenCalledOnce();
  expect(b.socket.terminate).not.toHaveBeenCalled();
  first.close();
  a.complete();
  expect(room.bytes).toBe(ROOM_BYTES / 2);
  second.close();
  expect(room.bytes).toBe(0);
});

it("allows control to pass queued bulk and preserves order within each lane", () => {
  const room = { bytes: 0, limit: ROOM_BYTES };
  const { socket, writes, complete } = stalledSocket();
  const outbox = new Outbox(socket, room);
  const bulk: Frame = { type: "frame", sessionId: "session", lane: "bulk", ciphertext: "AAAA" };
  const control: Frame = { type: "frame", sessionId: "session", lane: "control", ciphertext: "BBBB" };
  const tail = { ...bulk, ciphertext: "CCCC" };
  outbox.send(bulk);
  outbox.send(tail);
  outbox.send(control);
  complete();
  complete();
  complete();
  expect(writes).toEqual([bulk, control, tail]);
  expect(room.bytes).toBe(0);
});
