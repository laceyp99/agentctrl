import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";
import { StateStore } from "../dist/state.js";

test("pins, stable slots, and the last pressed session persist", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-state-"));
  const paths = resolveAgentctlPaths(directory);
  const store = new StateStore(paths, nullLogger);
  try {
    await store.pin("pi:one");
    await store.pin("pi:one");
    await store.pin("t3:two");
    await store.updateSlots(["pi:one", "t3:two", "pi:one"]);
    await store.recordSelection("t3:two", "t3");
    const state = await store.load();
    assert.deepEqual(state.pinnedSessionIds, ["pi:one", "t3:two"]);
    assert.deepEqual(state.slotIds, ["pi:one", "t3:two"]);
    assert.equal(state.lastSelectedSessionId, "t3:two");
    assert.equal(state.focusedHarness, "t3");
    await store.unpin("pi:one");
    assert.deepEqual((await store.load()).pinnedSessionIds, ["t3:two"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("corrupt internal state degrades to safe defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-state-"));
  const paths = resolveAgentctlPaths(directory);
  const store = new StateStore(paths, nullLogger);
  try {
    await writeFile(paths.stateFile, "{bad", "utf8");
    const state = await store.load();
    assert.deepEqual(state.pinnedSessionIds, []);
    assert.deepEqual(state.slotIds, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
