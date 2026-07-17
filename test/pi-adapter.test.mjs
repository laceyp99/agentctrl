import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { PiAdapter } from "../dist/adapters/pi.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";

function context(paths) {
  return {
    config: defaultConfig(),
    paths,
    logger: nullLogger,
    signal: new AbortController().signal,
  };
}

test("Pi adapter maps fresh heartbeats and focuses their exact Terminal marker", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-pi-adapter-"));
  const paths = resolveAgentctlPaths(join(directory, "data"));
  const focused = [];
  const platform = {
    focusTerminalTab: async (marker) => { focused.push(marker); return true; },
    commandExists: async () => true,
  };
  const adapter = new PiAdapter({ platform, runner: { start() {} }, homeDirectory: directory });
  try {
    await mkdir(paths.piDir, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(join(paths.piDir, `${process.pid}.json`), JSON.stringify({
      schemaVersion: 1,
      pid: process.pid,
      pipeName: `\\\\.\\pipe\\agentctl-test-${process.pid}`,
      terminalMarker: `agentctl-pi:${process.pid}`,
      sessionFile: "C:\\sessions\\live.jsonl",
      title: "Live Pi",
      cwd: "C:\\work\\repo",
      provider: "openai",
      model: "gpt-test",
      state: "running",
      reason: null,
      actionable: false,
      thinkingLevel: "medium",
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      heartbeatAt: now,
    }), "utf8");
    const sessions = await adapter.listSessions(context(paths));
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].confidence, "verified");
    assert.equal(sessions[0].state, "running");
    await adapter.openSession(sessions[0], context(paths));
    assert.deepEqual(focused, [`agentctl-pi:${process.pid}`]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("recent closed Pi JSONL is inferred but never reopened into a duplicate tab", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-pi-history-"));
  const paths = resolveAgentctlPaths(join(directory, "data"));
  const sessionFile = join(directory, ".pi", "agent", "sessions", "--repo--", "recent.jsonl");
  const adapter = new PiAdapter({
    platform: { commandExists: async () => true },
    runner: { start() {} },
    homeDirectory: directory,
  });
  try {
    await mkdir(dirname(sessionFile), { recursive: true });
    await writeFile(sessionFile, `${JSON.stringify({
      type: "session",
      version: 3,
      id: "native-session-id",
      timestamp: new Date().toISOString(),
      cwd: "C:\\work\\repo",
    })}\n`, "utf8");
    const sessions = await adapter.listSessions(context(paths));
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].confidence, "inferred");
    assert.equal(sessions[0].state, "completed");
    assert.equal(sessions[0].canOpen, false);
    assert.match(sessions[0].degradationReason, /Terminal tab/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
