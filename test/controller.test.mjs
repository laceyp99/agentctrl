import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { AgentController } from "../dist/controller.js";
import { parseCommandLine } from "../dist/dispatcher.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session } from "./fixtures.mjs";

async function withController(sessions, run) {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-controller-"));
  const paths = resolveAgentctlPaths(directory);
  const calls = [];
  const adapter = {
    listSessions: async () => sessions,
    openSession: async (target) => {
      calls.push(["open", target.id]);
      return { action: "open-session", message: "opened", verified: true };
    },
    reasoning: async (action, level) => {
      calls.push(["reasoning", action, level]);
      return { action, effective: "Medium", outcome: "applied" };
    },
  };
  const stateStore = new StateStore(paths, nullLogger);
  const config = defaultConfig();
  const aggregator = new SessionAggregator({ adapter, stateStore, config, paths, logger: nullLogger });
  const platform = {
    readT3WindowTitle: async () => "repo / Running thread",
    commandExists: async () => true,
    openWorkspace: (path) => calls.push(["workspace", path]),
  };
  const controller = new AgentController({
    adapter, aggregator, stateStore, config, paths, logger: nullLogger, platform, runner: {}, environment: {},
  });
  const dispatch = (...argv) => controller.dispatcher.dispatch(parseCommandLine(argv));
  try {
    await run({ dispatch, calls, stateStore });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("a slot press opens that thread and makes it the workspace context", async () => {
  const waiting = session({ id: "waiting", state: "waiting", workspaceRoot: "C:\\waiting" });
  const running = session({ id: "running", state: "running", title: "Running thread", project: "repo", workspaceRoot: "C:\\running" });
  await withController([running, waiting], async ({ dispatch, calls, stateStore }) => {
    const listed = await dispatch("sessions");
    assert.deepEqual(listed.slots.map((slot) => slot.session.id), ["waiting", "running"]);
    assert.equal(listed.activeSessionId, "running", "the thread in T3's window title is the active one");

    await dispatch("session-slot", "2", "open");
    assert.equal((await stateStore.load()).lastSelectedSessionId, "running");

    await dispatch("workspace", "open");
    assert.deepEqual(calls, [["open", "running"], ["workspace", "C:\\running"]]);
  });
});

test("reasoning forwards dial actions and rejects anything else", async () => {
  await withController([], async ({ dispatch, calls }) => {
    await dispatch("reasoning", "up");
    await dispatch("reasoning");
    await dispatch("reasoning", "set", "Extra", "High");
    assert.deepEqual(calls, [["reasoning", "up", undefined], ["reasoning", "get", undefined], ["reasoning", "set", "Extra High"]]);
    await assert.rejects(dispatch("reasoning", "xhigh"), (error) => error.code === "INVALID_ARGUMENT");
  });
});
