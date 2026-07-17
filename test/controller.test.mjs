import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AdapterRegistry } from "../dist/adapters/registry.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { AgentController } from "../dist/controller.js";
import { parseCommandLine } from "../dist/dispatcher.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session as sessionFixture } from "./fixtures.mjs";

function adapter(id, sessions, calls) {
  return {
    id,
    capabilities: async () => ({}),
    listSessions: async () => sessions,
    openSession: async (session) => {
      calls.push(["open", session.id]);
      return { harness: id, action: "open-session", message: "opened", verified: true };
    },
    setReasoning: async (level, session) => {
      calls.push(["reasoning", level, session?.id]);
      return { requested: level, effective: level, outcome: "applied", verified: true };
    },
    doctor: async () => ({ harness: id, available: true, authenticated: null, liveSessions: sessions.length, warnings: [], details: {} }),
  };
}

test("slot presses become workspace context and dial presses always request Medium", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-controller-"));
  const paths = resolveAgentctlPaths(directory);
  const calls = [];
  const openedWorkspaces = [];
  const pi = sessionFixture({ id: "pi:first", harness: "pi", state: "waiting", cwd: "C:\\pi", repositoryRoot: "C:\\pi" });
  const t3 = sessionFixture({ id: "t3:second", harness: "t3", state: "running", cwd: "C:\\t3", repositoryRoot: "C:\\t3" });
  const registry = new AdapterRegistry([adapter("pi", [pi], calls), adapter("t3", [t3], calls)]);
  const store = new StateStore(paths, nullLogger);
  const config = defaultConfig();
  const aggregator = new SessionAggregator({ registry, stateStore: store, config, paths, logger: nullLogger });
  const platform = {
    commandExists: async () => true,
    openWorkspace: (path) => openedWorkspaces.push(path),
  };
  const controller = new AgentController({
    registry,
    aggregator,
    stateStore: store,
    config,
    paths,
    logger: nullLogger,
    platform,
    runner: {},
    environment: {},
    homeDirectory: directory,
  });
  try {
    await controller.dispatcher.dispatch(parseCommandLine(["session-slot", "2"]));
    assert.equal((await store.load()).lastSelectedSessionId, "t3:second");
    const workspace = await controller.dispatcher.dispatch(parseCommandLine(["workspace"]));
    assert.equal(workspace.source, "last-selected");
    assert.deepEqual(openedWorkspaces, ["C:\\t3"]);

    await controller.dispatcher.dispatch(parseCommandLine(["reasoning", "press", "--slot", "1"]));
    assert.deepEqual(calls.at(-1), ["reasoning", "medium", "pi:first"]);
    await controller.dispatcher.dispatch(parseCommandLine(["reasoning", "set", "high", "--slot", "1"]));
    assert.deepEqual(calls.at(-1), ["reasoning", "high", "pi:first"]);

    await store.recordFocusedHarness("pi");
    const started = [];
    registry.get("pi").newSession = async () => {
      started.push("pi");
      return { harness: "pi", action: "new", message: "started", verified: false };
    };
    await controller.dispatcher.dispatch(parseCommandLine(["new"]));
    assert.deepEqual(started, ["pi"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Fast mode is visibly rejected at the controller boundary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-controller-"));
  const paths = resolveAgentctlPaths(directory);
  const registry = new AdapterRegistry([]);
  const store = new StateStore(paths, nullLogger);
  const config = defaultConfig();
  const aggregator = new SessionAggregator({ registry, stateStore: store, config, paths, logger: nullLogger });
  const controller = new AgentController({
    registry,
    aggregator,
    stateStore: store,
    config,
    paths,
    logger: nullLogger,
    platform: {},
    runner: {},
    environment: {},
    homeDirectory: directory,
  });
  try {
    await assert.rejects(
      controller.dispatcher.dispatch(parseCommandLine(["execution-mode", "fast"])),
      (error) => error.code === "INVALID_ARGUMENT" && /Fast is disabled/.test(error.message),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
