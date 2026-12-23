// Runs in a separate Node process with an empty HOME and synthetic providers first on PATH.
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import { startEngine } from "../../engine/src/server.ts";

const clock = {
  now: () => 1000,
  schedule(ms, callback) {
    // Only accelerate the explicit ten-second agent_wait in the fixture.
    const timer = setTimeout(callback, ms === 10_000 ? 0 : ms);
    return () => clearTimeout(timer);
  },
};
const data = join(process.cwd(), "data");
mkdirSync(data);
writeFileSync(join(data, "settings.json"), JSON.stringify({ providers: { claude: { network: JSON.parse(process.env.EXIT_NETWORK) } } }));
https.request = (target, options, cb) => http.request(process.env.TRACE_URL + "/" + new URL(target).hostname, { signal: options.signal }, cb);
const engine = await startEngine(data, undefined, undefined, {
  clock: process.env.CLEF_TEST_TIMEOUTS === "real" ? undefined : clock,
  checkUpdate: async () => "3.0.0",
});
process.send(engine.path);
process.once("message", async () => {
  await engine.close();
  process.disconnect();
});
