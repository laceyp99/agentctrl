import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { resolveAgentctrlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";
import { StateStore } from "../dist/state.js";

async function withStore(run) {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-state-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    await run(new StateStore(paths, nullLogger), paths);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("slot assignments persist without duplicates", async () => {
  await withStore(async (store, paths) => {
    await store.updateSlots(["a", "b", "a", "c", "d", "e"]);
    const reloaded = await new StateStore(paths, nullLogger).load();
    assert.deepEqual(reloaded.slotIds, ["a", "b", "c", "d"]);
  });
});

test("a failed write does not stop later ones", async () => {
  await withStore(async (store, paths) => {
    const blocker = `${paths.stateFile}.${process.pid}.tmp`;
    await mkdir(blocker);
    await assert.rejects(store.updateSlots(["a"]));
    await rmdir(blocker);
    await store.updateSlots(["b"]);
    assert.deepEqual((await store.load()).slotIds, ["b"]);
  });
});

test("state written by the multi-harness version still loads", async () => {
  await withStore(async (store, paths) => {
    await writeFile(paths.stateFile, JSON.stringify({
      schemaVersion: 1,
      pinnedSessionIds: ["pi:old"],
      slotIds: ["t3:x"],
      lastSelectedSessionId: "t3:x",
      focusedHarness: "pi",
      updatedAt: "2026-07-17T12:00:00.000Z",
    }), "utf8");
    const state = await store.load();
    assert.deepEqual(state.slotIds, ["t3:x"]);
    assert.equal("focusedHarness" in state, false);
    assert.equal("lastSelectedSessionId" in state, false);
  });
});

test("corrupt state degrades to safe defaults", async () => {
  await withStore(async (store, paths) => {
    await writeFile(paths.stateFile, "{not json", "utf8");
    const state = await store.load();
    assert.deepEqual(state.slotIds, []);
  });
});
