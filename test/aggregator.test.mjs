import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, resolveAgentctrlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session } from "./fixtures.mjs";

async function withAggregator(listSessions, run, cards = null) {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-aggregate-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    const aggregator = new SessionAggregator({
      adapter: { listSessions },
      platform: { readT3Sidebar: async () => cards },
      stateStore: new StateStore(paths, nullLogger),
      config: defaultConfig(),
      paths,
      logger: nullLogger,
    });
    await run(aggregator, paths);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("four slots come from one ranking and the rest stay in the full list", async () => {
  const sessions = ["a", "b", "c", "d", "e"].map((id, index) => session({
    id,
    updatedAt: new Date(Date.UTC(2026, 6, 17, 12, index)).toISOString(),
  }));
  await withAggregator(async () => sessions, async (aggregator, paths) => {
    const result = await aggregator.refresh();
    assert.deepEqual(result.slots.map((item) => item.session.id), ["e", "d", "c", "b"]);
    assert.equal(result.all.length, 5);
    assert.deepEqual((await new StateStore(paths, nullLogger).load()).slotIds, ["e", "d", "c", "b"]);
  });
});

test("the keys still get their threads when the slot assignment cannot be saved", async () => {
  await withAggregator(async () => [session({ id: "shown" })], async (aggregator, paths) => {
    await mkdir(`${paths.stateFile}.${process.pid}.tmp`);
    assert.deepEqual((await aggregator.refresh()).slots.map((item) => item.session.id), ["shown"]);
  });
});

test("concurrent refreshes share work and a key press uses the assignment the keys show", async () => {
  let calls = 0;
  let current = [session({ id: "shown", state: "waiting" })];
  await withAggregator(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return current;
  }, async (aggregator) => {
    const [first, second] = await Promise.all([aggregator.refresh(), aggregator.refresh()]);
    assert.equal(calls, 1);
    assert.strictEqual(first, second);
    current = [session({ id: "newer", state: "waiting" })];
    assert.equal((await aggregator.getSlot(1)).id, "shown");
    assert.equal(calls, 1);
    await assert.rejects(aggregator.getSlot(2), (error) => error.code === "NOT_FOUND");
  });
});

test("the keys come from the sidebar without asking T3's server", async () => {
  const card = { title: "Session one", project: "repo", environment: "PC", status: "Working", pinned: false, active: true, projectIcon: null, providerIcon: null };
  let calls = 0;
  await withAggregator(async () => {
    calls += 1;
    return [session({ id: "local" }), session({ id: "fifth", title: "Below the keys" })];
  }, async (aggregator) => {
    const [slot] = (await aggregator.refreshSlots()).slots;
    assert.equal(slot.session.state, "running");
    assert.equal(await aggregator.find(slot.session.id), slot.session);
    assert.equal(calls, 0);
    assert.equal((await aggregator.find("fifth")).title, "Below the keys", "a thread id still finds threads without a key");
  }, [card]);
});

test("without a sidebar the keys come from T3's server", async () => {
  await withAggregator(async () => [session({ id: "local" })], async (aggregator) => {
    assert.deepEqual((await aggregator.refreshSlots()).slots.map((item) => item.session.id), ["local"]);
  });
});

test("opening by id uses the list the keys were drawn from and only asks T3 for unknown ids", async () => {
  let calls = 0;
  await withAggregator(async () => {
    calls += 1;
    return [session({ id: "shown" })];
  }, async (aggregator) => {
    await aggregator.refresh();
    assert.equal((await aggregator.find("shown")).id, "shown");
    assert.equal(calls, 1);
    await assert.rejects(aggregator.find("gone"), (error) => error.code === "NOT_FOUND");
    assert.equal(calls, 2);
  });
});
