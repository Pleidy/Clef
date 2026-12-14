import { join } from "node:path";
import type { RelayLog } from "./ports.js";
import { createRelay } from "./server.js";

const log: RelayLog = entry => console.log(JSON.stringify({ at: Date.now(), ...entry }));

function limit(name: string) {
  const value = process.env[name];
  if (!value) return;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("Invalid relay limit");
  return n;
}

const { CLEF_RELAY_SECRET, STATE_DIRECTORY, RUNTIME_DIRECTORY } = process.env;
if (!CLEF_RELAY_SECRET || !STATE_DIRECTORY || !RUNTIME_DIRECTORY) {
  throw new Error("Missing relay secret or service directories");
}
const relay = createRelay(CLEF_RELAY_SECRET, join(STATE_DIRECTORY, "relay.sqlite"), undefined, {
  sourceAttempts: limit("CLEF_RELAY_SOURCE_ATTEMPTS"),
  handshakes: limit("CLEF_RELAY_HANDSHAKES"),
  roomConnections: limit("CLEF_RELAY_ROOM_CONNECTIONS"),
  remoteRoomBytes: limit("CLEF_RELAY_REMOTE_ROOM_BYTES"),
  roomBytes: limit("CLEF_RELAY_ROOM_BYTES"),
}, log);
relay.server.once("error", () => {
  log({ event: "failed" });
  process.exitCode = 1;
  void relay.close();
});
relay.server.listen(join(RUNTIME_DIRECTORY, "relay.sock"), () => log({ event: "listening" }));
process.once("SIGTERM", async () => {
  await relay.close();
  log({ event: "stopped" });
});
