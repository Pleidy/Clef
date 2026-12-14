import { createServer } from "node:http";
import { isIP } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import { challenge, verify } from "./auth.js";
import { FRAME_BYTES } from "./outbox.js";
import { systemClock, type Clock, type RelayLimits, type RelayLog } from "./ports.js";
import { Revocations } from "./revocations.js";
import { RemoteRooms } from "./remote-rooms.js";
import { Rooms } from "./rooms.js";

export const AUTH_MS = 6_000;
export const AUTH_BYTES = 1024;

export function createRelay(
  root: string,
  database: string,
  clock: Clock = systemClock,
  {
    sourceAttempts = 8,
    handshakes,
    roomConnections = 16,
    remoteRoomBytes = 2 * 1024 * 1024,
    roomBytes = 512 * 1024,
  }: RelayLimits = {},
  log: RelayLog = () => {},
) {
  if (!/^[0-9a-fA-F]{64}$/.test(root)) throw new Error("Expected a 256-bit relay secret");
  const state = new Revocations(database);
  const remoteRooms = new RemoteRooms(state, clock, { roomConnections, roomBytes: remoteRoomBytes }, log);
  const rooms = new Rooms(state, clock, { roomConnections, roomBytes }, log, (room, device, n) =>
    remoteRooms.kickRevoked(room, device, n),
  );
  const server = createServer((_req, res) => res.writeHead(404).end());
  function endpoint(maxPayload: number) {
    const sockets = new WebSocketServer({ noServer: true, maxPayload });
    const sources = new Map<string, { attempts: number; cancel: () => void }>();
    return { sockets, sources, pending:0 };
  }
  const normal = endpoint(FRAME_BYTES),
    remote = endpoint(256 * 1024);
  server.on("upgrade", (req, socket, head) => {
    const route = req.url === "/clef-remote" ? remote : normal;
    const { sockets, sources } = route;
    // The trusted proxy overwrites the source header on the private Unix socket.
    const source = req.socket.remoteAddress ?? req.headers["x-clef-source"];
    if ((route === normal && req.url !== "/clef") || typeof source !== "string" || !isIP(source)) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    let bucket = sources.get(source);
    if (!bucket) {
      bucket = { attempts: 0, cancel: clock.after(AUTH_MS, () => sources.delete(source)) };
      sources.set(source, bucket);
    }
    if ((handshakes && route.pending >= handshakes) || bucket.attempts >= sourceAttempts) {
      log({ event: "limited" });
      socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      return;
    }
    bucket.attempts++;
    sockets.handleUpgrade(req, socket, head, (ws) => {
      route.pending++;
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
        route.pending--;
        cancel();
        socket.off("data", count);
        ws.off("close", endHandshake);
        if (!receive && !forward) log({ event: "rejected" });
      };
      ws.once("close", endHandshake);
      ws.on("error", () => ws.terminate());
      let forward: ReturnType<RemoteRooms["join"]>;
      let receive: ReturnType<Rooms["join"]>;
      ws.on("message", (data, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (forward) return binary && Buffer.isBuffer(data) ? forward(data) : ws.terminate();
        if (binary) return ws.terminate();
        try {
          const msg = JSON.parse(data.toString());
          if (!msg || typeof msg !== "object" || Array.isArray(msg)) return ws.terminate();
          if (receive) return receive(msg);
          const now = clock.now();
          if (now >= deadline || Buffer.byteLength(data.toString()) > AUTH_BYTES) return ws.terminate();
          const identity = verify(root, request, msg, now);
          if (!identity) return ws.terminate();
          if (route === remote) forward = remoteRooms.join(ws, identity);
          else receive = rooms.join(ws, identity);
          if (!forward && !receive) return ws.terminate();
          bucket.attempts--;
          endHandshake();
        } catch {
          // Malformed input or a failed durable write cannot produce an ACK.
          log({ event: "failed" });
          ws.terminate();
        }
      });
      if (head.length > AUTH_BYTES) return ws.terminate();
      ws.send(JSON.stringify(request));
    });
  });

  async function close() {
    for (const { sources, sockets } of [normal, remote]) {
      for (const bucket of sources.values()) bucket.cancel();
      for (const socket of sockets.clients) socket.terminate();
    }
    await Promise.all([
      ...[remote, normal].map(({ sockets }) => new Promise<void>((resolve) => sockets.close(() => resolve()))),
      new Promise<void>((resolve) => server.close(() => resolve())),
    ]);
    state.close();
  }

  return { server, close };
}
