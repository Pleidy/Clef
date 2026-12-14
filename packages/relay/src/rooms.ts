import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { isGeneration, type Principal } from "./auth.js";
import { Outbox } from "./outbox.js";
import type { Clock, RelayLog } from "./ports.js";
import type { Revocations } from "./revocations.js";

export const PING_MS = 30_000;

interface Member {
  identity: Principal;
  sessionId: string;
  socket: WebSocket;
  outbox: Outbox;
  disconnect(): void;
}

interface Room {
  members: Map<string, Member>;
  bytes: number;
  limit: number;
}

export class Rooms {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly revocations: Revocations, private readonly clock: Clock,
    private readonly limits: { roomConnections: number; roomBytes: number }, private readonly log: RelayLog,
    private readonly revoked?: (roomId:string, deviceId:string, through:number)=>void,
  ) {}

  join(socket: WebSocket, identity: Principal) {
    const { roomId, deviceId, role } = identity;
    const key = role + ":" + deviceId;
    const opposite = (role === "computer" ? "phone:" : "computer:") + deviceId;
    const revokedThrough = this.revocations.through(identity);
    let room = this.rooms.get(roomId);
    if (role === "phone" && (identity.generation <= revokedThrough ||
        room?.members.get(opposite)?.socket.readyState !== WebSocket.OPEN)) return;

    if (!room) {
      room = { members: new Map(), bytes: 0, limit: this.limits.roomBytes };
      this.rooms.set(roomId, room);
    }
    const { members } = room;
    const previous = members.get(key);
    if (!previous && members.size >= this.limits.roomConnections) return;

    const outbox = new Outbox(socket, room);
    const peer = () => members.get(opposite);
    const disconnect = () => {
      socket.off("close", cleanup);
      socket.terminate();
      cleanup();
    };
    let alive = true;
    const heartbeat = () => {
      if (!alive || socket.readyState !== WebSocket.OPEN) return disconnect();
      alive = false;
      socket.ping();
      cancelPing = this.clock.after(PING_MS, heartbeat);
    };
    let cancelPing = this.clock.after(PING_MS, heartbeat);
    socket.on("pong", () => { alive = true; });
    const cancelExpiry = identity.role === "phone"
      ? this.clock.after(identity.expiresAt - this.clock.now(), disconnect)
      : undefined;
    const cleanup = () => {
      this.log({ event: "disconnected", role });
      cancelPing();
      cancelExpiry?.();
      outbox.close();
      if (members.get(key) !== member) return;
      members.delete(key);
      if (role === "computer") peer()?.disconnect();
      else {
        peer()?.outbox.discardFrames();
        peer()?.outbox.send({ type: "peer", online: false });
      }
      if (members.size === 0) this.rooms.delete(roomId);
    };

    const sessionId = role === "phone" ? randomUUID() : "";
    const member: Member = { sessionId, identity, socket, outbox, disconnect };
    socket.once("close", cleanup);
    members.set(key, member);
    previous?.disconnect();
    this.log({ event: "connected", role });
    if (role === "computer") {
      // A replacement computer starts a fresh end-to-end session.
      outbox.send({ type: "ready", role, revokedThrough });
      if (previous) peer()?.disconnect();
    } else {
      peer()!.outbox.discardFrames();
      peer()!.outbox.send({ type: "peer", online: true, sessionId });
      outbox.send({ type: "ready", role, sessionId, expiresAt: identity.expiresAt });
    }

    return (msg: Record<string, unknown>) => {
      const target = peer();
      if (identity.role === "phone" && this.clock.now() >= identity.expiresAt) return disconnect();
      if (msg.type === "revoke" && role === "computer" &&
          Object.keys(msg).length === 2 && isGeneration(msg.generation)) {
        const through = this.revocations.revoke(identity, msg.generation);
        this.revoked?.(roomId, deviceId, through);
        if (target?.identity.role === "phone" && target.identity.generation <= through) {
          target.disconnect();
        }
        this.log({ event: "revoked" });
        outbox.send({ type: "revoked", revokedThrough: through });
        return;
      }
      // Routing is fixed by the two proofs. A sender cannot supply a destination.
      // A late write from the old phone session must never enter its replacement.
      if (role === "computer" && msg.type === "frame" && (!target || msg.sessionId !== target.sessionId)) return;
      if (!target || msg.type !== "frame" || Object.keys(msg).length !== 4 ||
          msg.sessionId !== (role === "phone" ? sessionId : target.sessionId) ||
          (msg.lane !== "bulk" && msg.lane !== "control") ||
          typeof msg.ciphertext !== "string" ||
          !/^[A-Za-z0-9_-]+$/.test(msg.ciphertext) ||
          Buffer.from(msg.ciphertext, "base64url").toString("base64url") !== msg.ciphertext) return disconnect();
      if (target.identity.role === "phone" && this.clock.now() >= target.identity.expiresAt) {
        return target.disconnect();
      }
      target.outbox.send({ type: "frame", lane: msg.lane, sessionId: msg.sessionId, ciphertext: msg.ciphertext });
    };
  }
}
