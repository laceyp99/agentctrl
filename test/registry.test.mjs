import assert from "node:assert/strict";
import test from "node:test";

import { AdapterRegistry, runWithTimeout } from "../dist/adapters/registry.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";

function adapter(id, listSessions) {
  return {
    id,
    capabilities: async () => ({}),
    listSessions,
    doctor: async () => ({ harness: id, available: true, authenticated: null, liveSessions: 0, warnings: [], details: {} }),
  };
}

test("one failed adapter does not suppress healthy sessions", async () => {
  const expected = { id: "pi:1" };
  const registry = new AdapterRegistry([
    adapter("pi", async () => [expected]),
    adapter("t3", async () => { throw new Error("offline"); }),
  ]);
  const collection = await registry.collectSessions({
    config: { ...defaultConfig(), adapterTimeoutMs: 100 },
    paths: resolveAgentctlPaths("C:\\agentctl-test"),
    logger: nullLogger,
  });
  assert.deepEqual(collection.sessions, [expected]);
  assert.equal(collection.failures.length, 1);
  assert.equal(collection.failures[0].harness, "t3");
});

test("adapter operations receive cancellation and produce typed timeouts", async () => {
  let aborted = false;
  await assert.rejects(runWithTimeout((signal) => new Promise((_resolve) => {
    signal.addEventListener("abort", () => { aborted = true; });
  }), 10, "slow"), (error) => error.code === "TIMEOUT");
  assert.equal(aborted, true);
});
