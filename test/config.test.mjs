import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, loadConfig, resolveAgentctrlPaths, writeJsonAtomic } from "../dist/config.js";

test("config defaults point at the T3 runtime", () => {
  const config = defaultConfig({ USERPROFILE: "C:\\Users\\Test" });
  assert.equal(config.t3.runtimeFile, "C:\\Users\\Test\\.t3\\userdata\\server-runtime.json");
  assert.equal(config.t3.timeoutMs, 10_000);
});

test("config loading merges only known validated fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-config-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    await writeJsonAtomic(paths.configFile, {
      schemaVersion: 2,
      unknown: "ignored",
      t3: { timeoutMs: 5_000, runtimeFile: 42 },
      editor: { command: "code.cmd" },
    });
    const config = await loadConfig(paths, { USERPROFILE: "C:\\Users\\Test" });
    assert.equal(config.t3.timeoutMs, 5_000);
    assert.equal(config.t3.runtimeFile, "C:\\Users\\Test\\.t3\\userdata\\server-runtime.json");
    assert.equal("unknown" in config, false);
    assert.equal("editor" in config, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("multi-harness config files are rejected with a pointer to the example", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-config-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    await writeJsonAtomic(paths.configFile, { schemaVersion: 1, adapters: { pi: { enabled: true } } });
    await assert.rejects(loadConfig(paths), (error) => error.code === "CONFIGURATION" && /config\.example/.test(error.message));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid JSON is a typed configuration failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-config-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    await writeFile(paths.configFile, "not-json", "utf8");
    await assert.rejects(loadConfig(paths), (error) => error.code === "CONFIGURATION");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
