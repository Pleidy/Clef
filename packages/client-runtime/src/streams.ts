import type { Clock, Connection, Cursor, Frame, Json } from "./ports.ts";

export interface Window {
  data: Record<string, Json>;
  cursor?: Cursor;
  syncedAt?: number;
  fresh: boolean;
  more: boolean;
}

type Listener = (window: Window) => void;
interface Stream {
  window: Window;
  listeners: Set<Listener>;
  stop?: () => void;
}

const maxSnapshotBytes = 64 * 1024;

export class Streams {
  private host: string;
  private clock: Clock;
  private link?: Connection;
  private streams = new Map<string, Stream>();

  constructor(host: string, clock: Clock) {
    this.host = host;
    this.clock = clock;
  }

  watch(name: string, listener: Listener) {
    let stream = this.streams.get(name);
    if (!stream) {
      stream = { window: { data: {}, fresh: false, more: false }, listeners: new Set() };
      this.streams.set(name, stream);
    }
    stream.listeners.add(listener);
    listener(stream.window);
    if (stream.listeners.size === 1 && this.link) this.start(this.link, name, stream);
    return () => {
      stream.listeners.delete(listener);
      if (!stream.listeners.size) this.stop(stream);
    };
  }

  disconnect() {
    this.link = undefined;
    for (const stream of this.streams.values()) this.stop(stream);
  }

  resume(link: Connection) {
    this.link = link;
    for (const [name, stream] of this.streams) {
      if (stream.listeners.size) this.start(link, name, stream);
    }
  }

  private stop(stream: Stream) {
    stream.stop?.();
    stream.stop = undefined;
    if (stream.window.fresh) {
      stream.window = { ...stream.window, fresh: false };
      stream.listeners.forEach(listener => listener(stream.window));
    }
  }

  private start(link: Connection, name: string, stream: Stream) {
    let active = true;
    const unsubscribe = link.subscribe({
      host: this.host, stream: name, after: stream.window.cursor, maxSnapshotBytes,
    }, (frame: Frame) => {
      const { cursor, data, kind } = frame;
      if (!active || this.link !== link || cursor.host !== this.host || cursor.stream !== name) return;
      const prev = stream.window.cursor;
      if (prev?.generation === cursor.generation && cursor.seq < prev.seq) return;
      if (kind === "delta") {
        if (prev?.generation !== cursor.generation || cursor.seq === prev.seq) return;
        if (cursor.seq > prev.seq + 1) {
          // Repair a gap from the last applied cursor, not from the late frame.
          this.stop(stream);
          this.start(link, name, stream);
          return;
        }
      }
      if (kind === "snapshot" && new TextEncoder().encode(JSON.stringify(data)).byteLength > maxSnapshotBytes) {
        return;
      }
      stream.window = {
        data: kind === "snapshot" ? data : { ...stream.window.data, ...data },
        cursor, syncedAt: this.clock.now(), fresh: frame.caughtUp,
        more: frame.more ?? (kind === "delta" && stream.window.more),
      };
      stream.listeners.forEach(listener => listener(stream.window));
    });
    stream.stop = () => {
      active = false;
      unsubscribe();
    };
  }
}
