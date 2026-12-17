import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, loadConfig, resolveAgentctlPaths, writeJsonAtomic } from "../dist/config.js";

test("config defaults are safe for the installed Windows workflow", () => {
  const config = defaultConfig({ LOCALAPPDATA: "C:\\Data", USERPROFILE: "C:\\Users\\Test" });
  assert.equal(config.editor.command, "code.cmd");
  assert.equal(config.adapters.t3.runtimeFile, "C:\\Users\\Test\\.t3\\userdata\\server-runtime.json");
  assert.equal(config.adapterTimeoutMs, 3_000);
  assert.equal(config.adapters.t3.timeoutMs, 30_000);
});

test("config loading merges only known validated fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-config-"));
  const paths = resolveAgentctlPaths(directory);
  try {
    await writeJsonAtomic(paths.configFile, {
      schemaVersion: 1,
      pollIntervalMs: 750,
      unknown: "ignored",
      adapters: { pi: { enabled: false } },
    });
    const config = await loadConfig(paths, { USERPROFILE: "C:\\Users\\Test" });
    assert.equal(config.pollIntervalMs, 750);
    assert.equal(config.adapters.pi.enabled, false);
    assert.equal(config.adapters.t3.enabled, true);
    assert.equal("unknown" in config, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("invalid JSON is a typed configuration failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-config-"));
  const paths = resolveAgentctlPaths(directory);
  try {
    await writeFile(paths.configFile, "not-json", "utf8");
    await assert.rejects(loadConfig(paths), (error) => error.code === "CONFIGURATION");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
