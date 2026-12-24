import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { nullLogger } from "../dist/logging.js";
import { ProjectIconMemory } from "../dist/services/project-icons.js";

const iconFor = async (memory, card) => (await memory.iconsFor([card]))[0];

test("a card whose icon is hidden gets its project's last icon, even after a restart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agentctrl-icons-"));
  const card = (projectIcon, environment = "PC") => ({ project: "Job-Search", environment, projectIcon });
  try {
    const first = new ProjectIconMemory(folder, nullLogger);
    assert.equal(await iconFor(first, card(null)), null, "nothing seen yet");
    assert.equal(await iconFor(first, card("UE5H")), "UE5H");
    assert.equal(await iconFor(first, card(null)), "UE5H");
    assert.equal(await iconFor(first, card(null, "dev-vm")), null, "another backend's project is its own");

    const restarted = new ProjectIconMemory(folder, nullLogger);
    assert.equal(await iconFor(restarted, card(null)), "UE5H");
    assert.equal(await iconFor(restarted, card("AAEC")), "AAEC", "a fresh capture wins");
    assert.equal(await iconFor(new ProjectIconMemory(folder, nullLogger), card(null)), "AAEC");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("cards of one project with different crops do not keep rewriting its saved icon", async () => {
  const folder = await mkdtemp(join(tmpdir(), "agentctrl-icons-"));
  const cards = ["UE5H", "AAEC"].map((projectIcon) => ({ project: "repo", environment: "PC", projectIcon }));
  try {
    const memory = new ProjectIconMemory(folder, nullLogger);
    assert.deepEqual(await memory.iconsFor(cards), ["UE5H", "AAEC"], "each card keeps its own crop");
    const [name] = await readdir(folder);
    await writeFile(join(folder, name), "untouched");
    await memory.iconsFor(cards);
    await memory.iconsFor(cards.toReversed());
    assert.equal(await readFile(join(folder, name), "utf8"), "untouched");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
