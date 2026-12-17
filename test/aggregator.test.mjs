import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AdapterRegistry } from "../dist/adapters/registry.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator, deduplicateSessions } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session as sessionFixture } from "./fixtures.mjs";

function adapter(id, sessions) {
  return {
    id,
    capabilities: async () => ({}),
    listSessions: async () => sessions,
    doctor: async () => ({ harness: id, available: true, authenticated: null, liveSessions: 0, warnings: [], details: {} }),
  };
}

test("aggregator globally ranks exactly four slots and persists them", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-aggregate-"));
  const paths = resolveAgentctlPaths(directory);
  const store = new StateStore(paths, nullLogger);
  const now = new Date("2026-07-17T15:00:00.000Z");
  const sessions = [
    sessionFixture({ id: "pi:wait", harness: "pi", state: "waiting", updatedAt: now.toISOString() }),
    sessionFixture({ id: "t3:block", harness: "t3", state: "blocked", updatedAt: now.toISOString() }),
    sessionFixture({ id: "pi:run", harness: "pi", state: "running", updatedAt: now.toISOString() }),
    sessionFixture({ id: "t3:done", harness: "t3", state: "completed", completedAt: now.toISOString(), updatedAt: now.toISOString() }),
    sessionFixture({ id: "pi:idle", harness: "pi", state: "idle", updatedAt: now.toISOString() }),
  ];
  const aggregator = new SessionAggregator({
    registry: new AdapterRegistry([adapter("pi", sessions.filter((item) => item.harness === "pi")), adapter("t3", sessions.filter((item) => item.harness === "t3"))]),
    stateStore: store,
    config: defaultConfig(),
    paths,
    logger: nullLogger,
  });
  try {
    const result = await aggregator.refresh(now);
    assert.deepEqual(result.slots.map((item) => item.id), ["pi:wait", "t3:block", "pi:run", "t3:done"]);
    assert.deepEqual((await store.load()).slotIds, result.slots.map((item) => item.id));
    assert.equal(result.all.length, 5);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("aggregator excludes completed sessions older than ten minutes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-aggregate-"));
  const paths = resolveAgentctlPaths(directory);
  const now = new Date("2026-07-17T15:00:00.000Z");
  const old = sessionFixture({
    id: "pi:old",
    state: "completed",
    updatedAt: "2026-07-17T14:49:59.999Z",
    completedAt: "2026-07-17T14:49:59.999Z",
  });
  const aggregator = new SessionAggregator({
    registry: new AdapterRegistry([adapter("pi", [old])]),
    stateStore: new StateStore(paths, nullLogger),
    config: defaultConfig(),
    paths,
    logger: nullLogger,
  });
  try {
    const result = await aggregator.refresh(now);
    assert.deepEqual(result.slots, []);
    assert.deepEqual(result.all, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("concurrent refreshes share work and slot lookup uses the recent rendered assignment", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-aggregate-"));
  const paths = resolveAgentctlPaths(directory);
  const current = sessionFixture({ id: "pi:current", harness: "pi", state: "waiting" });
  let calls = 0;
  const delayedAdapter = {
    id: "pi",
    capabilities: async () => ({}),
    listSessions: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return [current];
    },
    doctor: async () => ({ harness: "pi", available: true, authenticated: null, liveSessions: 1, warnings: [], details: {} }),
  };
  const aggregator = new SessionAggregator({
    registry: new AdapterRegistry([delayedAdapter]),
    stateStore: new StateStore(paths, nullLogger),
    config: defaultConfig(),
    paths,
    logger: nullLogger,
  });
  try {
    const [first, second] = await Promise.all([aggregator.refresh(), aggregator.refresh()]);
    assert.equal(calls, 1);
    assert.strictEqual(first, second);
    assert.equal((await aggregator.getSlot(1)).id, current.id);
    assert.equal(calls, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("verified live data wins over inferred duplicates", () => {
  const inferred = sessionFixture({ id: "pi:same", confidence: "inferred", state: "completed" });
  const verified = sessionFixture({ id: "pi:same", confidence: "verified", state: "running" });
  assert.deepEqual(deduplicateSessions([inferred, verified]), [verified]);
});
