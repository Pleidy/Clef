import { createServer } from "node:http";
import { isIP } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { challenge, verify } from "./auth.js";
import { FRAME_BYTES } from "./outbox.js";
import { systemClock, type Clock, type RelayLimits, type RelayLog } from "./ports.js";
import { Revocations } from "./revocations.js";
import { Rooms } from "./rooms.js";

export const AUTH_MS = 6_000;
export const AUTH_BYTES = 1024;

export function createRelay(
  root: string, database: string, clock: Clock = systemClock,
  { sourceAttempts = 8, handshakes, roomConnections = 16, roomBytes = 512 * 1024 }: RelayLimits = {}, log: RelayLog = () => {},
) {
  if (!/^[0-9a-fA-F]{64}$/.test(root)) throw new Error("Expected a 256-bit relay secret");
  const state = new Revocations(database);
  const rooms = new Rooms(state, clock, { roomConnections, roomBytes }, log);
  const server = createServer((_req, res) => res.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: FRAME_BYTES });
  const sources = new Map<string, { attempts: number; cancel: () => void }>();
  let pending = 0;

  server.on("upgrade", (req, socket, head) => {
    // The trusted proxy overwrites the source header on the private Unix socket.
    const source = req.socket.remoteAddress ?? req.headers["x-clef-source"];
    if (req.url !== "/clef" || typeof source !== "string" || !isIP(source)) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    let bucket = sources.get(source);
    if (!bucket) {
      bucket = { attempts: 0, cancel: clock.after(AUTH_MS, () => sources.delete(source)) };
      sources.set(source, bucket);
    }
    if ((handshakes && pending >= handshakes) || bucket.attempts >= sourceAttempts) {
      log({ event: "limited" });
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    bucket.attempts++;
    sockets.handleUpgrade(req, socket, head, ws => {
      pending++;
      const request = challenge(state.deploymentId);
      const deadline = clock.now() + AUTH_MS;
      const cancel = clock.after(AUTH_MS, () => ws.terminate());
      let received = 0;
      const count = (chunk: Buffer) => {
        // Bound partial/fragmented messages and control frames before ws
        // assembles a message. Only switch to the larger limit after proof.
        received += chunk.length;
        if (received > AUTH_BYTES) ws.terminate();
      };
      socket.prependListener("data", count);
      const endHandshake = () => {
        pending--;
        cancel();
        socket.off("data", count);
        ws.off("close", endHandshake);
        if (!receive) log({ event: "rejected" });
      };
      ws.once("close", endHandshake);
      ws.on("error", () => ws.terminate());
      let receive: ReturnType<Rooms["join"]>;
      ws.on("message", (data, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (binary) return ws.terminate();
        try {
          const msg = JSON.parse(data.toString());
          if (!msg || typeof msg !== "object" || Array.isArray(msg)) return ws.terminate();
          if (receive) return receive(msg);
          const now = clock.now();
          if (now >= deadline || Buffer.byteLength(data.toString()) > AUTH_BYTES) return ws.terminate();
          const identity = verify(root, request, msg, now);
          if (!identity) return ws.terminate();
          receive = rooms.join(ws, identity);
          if (!receive) return ws.terminate();
          bucket.attempts--;
          endHandshake();
        } catch {
          // Malformed input or a failed durable write cannot produce an ACK.
          log({ event: "failed" });
          ws.terminate();
        }
      });
      ws.send(JSON.stringify(request));
    });
  });

  async function close() {
    for (const bucket of sources.values()) bucket.cancel();
    for (const socket of sockets.clients) socket.terminate();
    await Promise.all([
      new Promise<void>(resolve => sockets.close(() => resolve())),
      new Promise<void>(resolve => server.close(() => resolve())),
    ]);
    state.close();
  }

  return { server, close };
}
