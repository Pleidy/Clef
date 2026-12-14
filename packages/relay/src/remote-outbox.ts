import { WebSocket } from "ws";
import type { RelayReply } from "./ports.js";

interface Write {
  data: Buffer | string;
  size: number;
  order: number;
  video: boolean;
}
export class RemoteBudget {
  bytes = 0;
  reliable = 0;
  sequence = 0;
  readonly queues = new Set<RemoteOutbox>();
  constructor(readonly limit: number) {}
  evict(size: number) {
    while (this.bytes + size > this.limit) {
      let oldest: RemoteOutbox | undefined;
      for (const q of this.queues) {
        if (q.first < (oldest?.first ?? Infinity)) oldest = q;
      }
      if (!oldest) return false;
      oldest.drop();
    }
    return true;
  }
}

export class RemoteOutbox {
  private readonly high: Write[] = [];
  private readonly video: Write[] = [];
  private active?: Write;
  constructor(
    private socket: WebSocket,
    private budget: RemoteBudget,
  ) {
    budget.queues.add(this);
  }
  get first() {
    return this.video[0]?.order ?? Infinity;
  }
  drop() {
    this.release(this.video.shift()!);
  }
  send(message: RelayReply | Buffer) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const data = Buffer.isBuffer(message) ? message : JSON.stringify(message);
    const size = Buffer.byteLength(data);
    const video = typeof data !== "string" && data[0] === 1;
    const b = this.budget;
    if (video && size > b.limit) return;
    if (!video && b.reliable + size > b.limit) return this.socket.terminate();
    // A video already handed to ws cannot be recalled. Never break ch0 for it.
    if (!b.evict(size) && video) return;
    b.bytes += size;
    if (!video) b.reliable += size;
    (video ? this.video : this.high).push({ data, size, video, order: b.sequence++ });
    this.flush();
  }
  private release(item: Write) {
    this.budget.bytes -= item.size;
    if (!item.video) this.budget.reliable -= item.size;
  }
  private flush() {
    if (this.active || this.socket.readyState !== WebSocket.OPEN) return;
    const item = this.high.shift() ?? this.video.shift();
    if (!item) return;
    this.active = item;
    this.socket.send(item.data, (error) => {
      if (this.active !== item) return;
      this.active = undefined;
      this.release(item);
      if (error) this.socket.terminate();
      else this.flush();
    });
  }
  discardFrames() {
    for (const item of this.video.splice(0)) this.release(item);
    for (let i = this.high.length - 1; i >= 0; i--) {
      if (Buffer.isBuffer(this.high[i]!.data)) this.release(this.high.splice(i, 1)[0]!);
    }
  }
  close() {
    this.budget.queues.delete(this);
    this.discardFrames();
    for (const item of this.high.splice(0)) this.release(item);
    if (this.active) this.release(this.active);
    this.active = undefined;
  }
}
