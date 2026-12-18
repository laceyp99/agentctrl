import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { nullLogger } from "../dist/logging.js";
import { ProjectIconMemory } from "../dist/services/project-icons.js";

test("a card whose icon is hidden gets its project's last icon, even after a restart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agentctrl-icons-"));
  const card = (projectIcon, environment = "PC") => ({ project: "Job-Search", environment, projectIcon });
  try {
    const first = new ProjectIconMemory(folder, nullLogger);
    assert.equal(await first.iconFor(card(null)), null, "nothing seen yet");
    assert.equal(await first.iconFor(card("UE5H")), "UE5H");
    assert.equal(await first.iconFor(card(null)), "UE5H");
    assert.equal(await first.iconFor(card(null, "dev-vm")), null, "another backend's project is its own");

    const restarted = new ProjectIconMemory(folder, nullLogger);
    assert.equal(await restarted.iconFor(card(null)), "UE5H");
    assert.equal(await restarted.iconFor(card("AAEC")), "AAEC", "a fresh capture wins");
    assert.equal(await new ProjectIconMemory(folder, nullLogger).iconFor(card(null)), "AAEC");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
