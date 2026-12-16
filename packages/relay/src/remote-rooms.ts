import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { type Principal } from "./auth.js";
import { RemoteOutbox, RemoteBudget } from "./remote-outbox.js";
import type { Clock, RelayLog } from "./ports.js";
import type { Revocations } from "./revocations.js";

export const PING_MS = 30_000;

interface Member {
  identity: Principal;
  sessionId: string;
  socket: WebSocket;
  outbox: RemoteOutbox;
  disconnect(code?: number,reason?:string): void;
}

interface Room {
  members: Map<string, Member>;
  budget: RemoteBudget;
}

export class RemoteRooms {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly revocations: Revocations,
    private readonly clock: Clock,
    private readonly limits: { roomConnections: number; roomBytes: number },
    private readonly log: RelayLog,
  ) {}

  join(socket: WebSocket, identity: Principal) {
    const { roomId, deviceId, role } = identity;
    const key = role + ":" + deviceId;
    const opposite = (role === "computer" ? "phone:" : "computer:") + deviceId;
    const revokedThrough = this.revocations.through(identity);
    let room = this.rooms.get(roomId);
    if (
      role === "phone" &&
      (identity.generation <= revokedThrough || room?.members.get(opposite)?.socket.readyState !== WebSocket.OPEN)
    )
      return;

    if (!room) {
      room = { members: new Map(), budget: new RemoteBudget(this.limits.roomBytes) };
      this.rooms.set(roomId, room);
    }
    const { members } = room;
    const previous = members.get(key);
    if (!previous && members.size >= this.limits.roomConnections) return;

    const outbox = new RemoteOutbox(socket, room.budget);
    const peer = () => members.get(opposite);
    const disconnect = (code = role === "phone" ? 4000 : 4001, reason = "", force = false) => {
      socket.off("close", cleanup);
      if (force || socket.readyState !== WebSocket.OPEN) {
        socket.terminate();
      } else {
        socket.close(code, reason);
        const deadline = this.clock.after(1000, () => {
          if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
        });
        socket.once("close", deadline);
      }
      cleanup();
    };
    let alive = true;
    const heartbeat = () => {
      if (!alive || socket.readyState !== WebSocket.OPEN) return disconnect(undefined, "", true);
      alive = false;
      socket.ping();
      cancelPing = this.clock.after(PING_MS, heartbeat);
    };
    let cancelPing = this.clock.after(PING_MS, heartbeat);
    socket.on("pong", () => {
      alive = true;
    });
    const cancelExpiry =
      identity.role === "phone" ? this.clock.after(identity.expiresAt - this.clock.now(), disconnect) : undefined;
    const cleanup = () => {
      this.log({ event: "disconnected", role });
      cancelPing();
      cancelExpiry?.();
      outbox.close();
      if (members.get(key) !== member) return;
      members.delete(key);
      if (role === "computer") peer()?.disconnect(4001);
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
    previous?.disconnect(4002);
    this.log({ event: "connected", role });
    if (role === "computer") {
      // A replacement computer starts a fresh end-to-end session.
      outbox.send({ type: "ready", role, revokedThrough });
      if (previous) peer()?.disconnect(4001);
    } else {
      peer()!.outbox.discardFrames();
      peer()!.outbox.send({ type: "peer", online: true, sessionId });
      outbox.send({ type: "ready", role, sessionId, expiresAt: identity.expiresAt });
    }

    return (msg: Buffer) => {
      if (members.get(key) !== member) return;
      if (identity.role === "phone" && this.clock.now() >= identity.expiresAt) return disconnect();
      if (msg.length <= 17 || msg[0]! > 1) return disconnect();
      const target = peer();
      const id = msg.subarray(1, 17).toString("hex");
      if (role === "computer" && (!target || id !== target.sessionId.replaceAll("-", ""))) return;
      if (!target || (role === "phone" && id !== sessionId.replaceAll("-", ""))) return disconnect();
      if (target.identity.role === "phone" && this.clock.now() >= target.identity.expiresAt) return target.disconnect();
      target.outbox.send(msg);
    };
  }
  kickRevoked(roomId: string, deviceId: string, through: number) {
    const phone = this.rooms.get(roomId)?.members.get("phone:" + deviceId);
    if (phone?.identity.role === "phone" && phone.identity.generation <= through) phone.disconnect(4000,"revoked");
  }
}
