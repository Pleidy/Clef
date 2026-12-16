// Runs in a separate Node process with an empty HOME and synthetic providers first on PATH.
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
const engine = await startEngine(join(process.cwd(), "data"), undefined, undefined, {
  clock: process.env.CLEF_TEST_TIMEOUTS === "real" ? undefined : clock,
  checkUpdate: async () => "3.0.0",
});
process.send(engine.path);
process.once("message", async () => {
  await engine.close();
  process.disconnect();
});
