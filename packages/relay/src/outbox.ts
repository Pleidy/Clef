import { WebSocket } from "ws";
import type { RelayReply } from "./ports.js";

export const FRAME_BYTES = 64 * 1024;

interface Write {
  data: string;
  size: number;
  frame: boolean;
}

// One outstanding ws.send per recipient. Include it in the shared room budget
// until the write completes, even while other senders are filling their queues.
export class Outbox {
  private readonly control: Write[] = [];
  private readonly bulk: Write[] = [];
  private active?: Write;

  constructor(private readonly socket: WebSocket, private readonly room: { bytes: number; limit: number }) {}

  send(reply: RelayReply) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const data = JSON.stringify(reply);
    const size = Buffer.byteLength(data);
    if (this.room.bytes + size > this.room.limit) {
      this.socket.terminate();
      return;
    }
    this.room.bytes += size;
    const queue = reply.type === "frame" && reply.lane === "bulk" ? this.bulk : this.control;
    queue.push({ data, size, frame: reply.type === "frame" });
    this.flush();
  }

  private flush() {
    if (this.active || this.socket.readyState !== WebSocket.OPEN) return;
    const write = this.control.shift() ?? this.bulk.shift();
    if (!write) return;
    this.active = write;
    this.socket.send(write.data, error => {
      if (this.active !== write) return;
      this.active = undefined;
      this.room.bytes -= write.size;
      if (error) this.socket.terminate();
      else this.flush();
    });
  }

  // Never send queued ciphertext from a previous phone connection.
  discardFrames() {
    for (const item of this.bulk.splice(0)) this.room.bytes -= item.size;
    for (let i = this.control.length - 1; i >= 0; i--) {
      if (this.control[i]!.frame) this.room.bytes -= this.control.splice(i, 1)[0]!.size;
    }
  }

  close() {
    for (const item of this.bulk.splice(0)) this.room.bytes -= item.size;
    for (const item of this.control.splice(0)) this.room.bytes -= item.size;
    if (this.active) this.room.bytes -= this.active.size;
    this.active = undefined;
  }
}
