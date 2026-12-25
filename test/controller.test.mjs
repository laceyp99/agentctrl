import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, resolveAgentctrlPaths } from "../dist/config.js";
import { AgentController } from "../dist/controller.js";
import { parseCommandLine } from "../dist/dispatcher.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session } from "./fixtures.mjs";

function card(overrides = {}) {
  return { title: "Session one", project: "repo", environment: "PC", status: null, pinned: false, active: false, projectIcon: null, providerIcon: null, ...overrides };
}

async function withController(sessions, cards, run) {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-controller-"));
  const paths = resolveAgentctrlPaths(directory);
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
  const platform = {
    readT3Sidebar: async () => cards && { stale: false, sections: [{ id: "inbox", name: "Inbox", count: cards.length, expanded: true }], cards },
  };
  const aggregator = new SessionAggregator({ adapter, platform, stateStore, config, paths, logger: nullLogger });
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

test("slots follow T3's sidebar, including threads on a remote backend", async () => {
  const waiting = session({ id: "waiting", state: "waiting", title: "Waiting thread" });
  const running = session({ id: "running", state: "running", title: "Running thread" });
  const cards = [
    card({ title: "Running thread", active: true, projectIcon: "UE5H" }),
    card({ title: "Remote thread", project: "owner/other", environment: "dev-vm", status: "Awaiting Input" }),
    card({ title: "Waiting thread" }),
  ];
  await withController([running, waiting], cards, async ({ dispatch, calls }) => {
    const listed = await dispatch("sessions");
    assert.deepEqual(listed.slots.map((slot) => slot.session.title), ["Running thread", "Remote thread", "Waiting thread"]);
    assert.equal(listed.activeSessionId, "running", "the card T3 marks as open is the active one");
    assert.equal(listed.slots[0].projectIcon, undefined, "icons only come with --images");
    const remote = listed.slots[1].session;
    assert.equal(remote.environment, "dev-vm");
    assert.equal(remote.state, "waiting", "the card's status stands in for the thread's state");

    assert.equal((await dispatch("sessions", "--images")).slots[0].projectIcon, "UE5H");
    await dispatch("open-session", remote.id);
    assert.deepEqual(calls, [["open", remote.id]]);
  });
});

test("a remote thread keeps its own id when a local thread has the same title and project", async () => {
  const local = session({ id: "local", environment: "PC" });
  await withController([local], [card({ environment: "dev-vm" }), card()], async ({ dispatch }) => {
    const listed = await dispatch("sessions");
    const [remote, mine] = listed.slots.map((slot) => slot.session);
    assert.equal(remote.environment, "dev-vm");
    assert.notEqual(remote.id, "local");
    assert.equal(mine.id, "local");
  });
});

test("a slot is unread only while T3's card says Completed", async () => {
  const seen = session({ id: "seen", state: "completed", title: "Seen result" });
  const unseen = session({ id: "unseen", state: "completed", title: "New result" });
  const cards = [card({ title: "Seen result" }), card({ title: "New result", status: "Completed" })];
  await withController([seen, unseen], cards, async ({ dispatch }) => {
    const listed = await dispatch("sessions");
    assert.deepEqual(listed.slots.map((slot) => slot.unread), [false, true]);
  });
});

test("without a T3 window the slots rank this PC's threads by what needs attention", async () => {
  const waiting = session({ id: "waiting", state: "waiting" });
  const running = session({ id: "running", state: "running" });
  await withController([running, waiting], null, async ({ dispatch, calls }) => {
    const listed = await dispatch("sessions");
    assert.deepEqual(listed.slots.map((slot) => slot.session.id), ["waiting", "running"]);
    assert.equal(listed.activeSessionId, null);

    await dispatch("session-slot", "2", "open");
    assert.deepEqual(calls, [["open", "running"]]);
  });
});

test("reasoning forwards dial actions and rejects anything else", async () => {
  await withController([], null, async ({ dispatch, calls }) => {
    await dispatch("reasoning", "up");
    await dispatch("reasoning");
    await dispatch("reasoning", "set", "Extra", "High");
    assert.deepEqual(calls, [["reasoning", "up", undefined], ["reasoning", "get", undefined], ["reasoning", "set", "Extra High"]]);
    await assert.rejects(dispatch("reasoning", "xhigh"), (error) => error.code === "INVALID_ARGUMENT");
  });
});
