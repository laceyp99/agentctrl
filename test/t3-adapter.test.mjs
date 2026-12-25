import assert from "node:assert/strict";
import test from "node:test";

import { T3Adapter } from "../dist/adapters/t3.js";
import { session, shellProject, shellThread } from "./fixtures.mjs";

function adapter({ threads = [], projects = [shellProject()], platform = {}, environment = async () => ({ label: "PC" }) } = {}) {
  return new T3Adapter({
    client: { shell: async () => ({ schemaVersion: 2, snapshotSequence: 1, projects, threads }), environment },
    platform,
    runner: { start: () => undefined },
    executable: "C:\\missing\\T3 Code (Nightly).exe",
  });
}

const context = { signal: new AbortController().signal };

test("T3 sessions are the sidebar's active top-level threads", async () => {
  const now = new Date("2026-07-17T12:00:00.000Z");
  const sessions = await adapter({
    projects: [shellProject(), shellProject({ id: "archived-project", archivedAt: "2026-07-01T00:00:00.000Z" })],
    threads: [
      shellThread({ id: "active" }),
      shellThread({ id: "settled", settledOverride: "settled", settledAt: "2026-07-17T11:00:00.000Z" }),
      shellThread({ id: "auto-settled", settledAt: "2026-07-17T11:00:00.000Z" }),
      shellThread({ id: "reopened", settledOverride: "unsettled", settledAt: "2026-07-17T11:00:00.000Z" }),
      shellThread({ id: "snoozed", snoozedUntil: "2026-07-17T13:00:00.000Z" }),
      shellThread({ id: "woke", snoozedUntil: "2026-07-17T11:00:00.000Z" }),
      shellThread({ id: "subagent", lineage: { parentThreadId: "active" } }),
      shellThread({ id: "archived", archivedAt: "2026-07-17T11:00:00.000Z" }),
      shellThread({ id: "orphan", projectId: "archived-project" }),
    ],
  }).listSessions(context, now);
  assert.deepEqual(sessions.map((item) => item.id), ["active", "reopened", "woke"]);
  assert.equal(sessions[0].project, "repo");
  assert.equal(sessions[0].workspaceRoot, "C:\\repo");
});

test("T3 sessions name their backend, and still load when T3 does not say", async () => {
  const threads = [shellThread()];
  const named = await adapter({ threads }).listSessions(context);
  assert.equal(named[0].environment, "PC");
  const unnamed = await adapter({ threads, environment: async () => { throw new Error("offline"); } }).listSessions(context);
  assert.deepEqual(unnamed.map((item) => [item.id, item.environment]), [["thread-one", null]]);
});

test("T3 thread state comes from shell status, requests, plans, and error class", async () => {
  const sessions = await adapter({
    threads: [
      shellThread({ id: "input", status: "running", pendingRuntimeRequest: { kind: "approval" } }),
      shellThread({ id: "plan", status: "completed", hasActionableProposedPlan: true }),
      shellThread({ id: "limit", status: "failed", lastErrorClass: "usage_limit" }),
      shellThread({ id: "error", status: "failed", lastErrorClass: "provider_error" }),
      shellThread({ id: "queued", status: "queued" }),
      shellThread({ id: "done", status: "completed" }),
      shellThread({ id: "stopped", status: "interrupted" }),
      shellThread({ id: "pinned", pinnedAt: "2026-07-17T11:00:00.000Z" }),
    ],
  }).listSessions(context);
  const byId = Object.fromEntries(sessions.map((item) => [item.id, item]));
  assert.equal(byId.input.state, "waiting");
  assert.equal(byId.plan.reason, "plan-ready");
  assert.equal(byId.limit.state, "blocked");
  assert.deepEqual([byId.error.state, byId.error.actionable], ["failed", true]);
  assert.equal(byId.queued.state, "running");
  assert.equal(byId.done.state, "completed");
  assert.deepEqual([byId.stopped.state, byId.stopped.actionable], ["failed", false]);
  assert.equal(byId.pinned.pinned, true);
});

test("T3 opens a thread by its sidebar title and project, failing visibly when the row is missing", async () => {
  const calls = [];
  let result = { opened: true, reason: null };
  const t3 = adapter({
    platform: { openT3Thread: async (...arguments_) => { calls.push(arguments_); return result; } },
  });
  const target = session({ title: "Fix \"quotes\"", project: "repo" });
  assert.equal((await t3.openSession(target)).verified, true);
  await t3.openSession({ ...target, repository: "owner/repo" });
  assert.deepEqual(calls, [["Fix \"quotes\"", ["repo"]], ["Fix \"quotes\"", ["repo", "owner/repo"]]]);

  result = { opened: false, reason: "not-in-sidebar" };
  await assert.rejects(t3.openSession(target), (error) => error.code === "NOT_FOUND");
});

function composer(level, extra = {}) {
  return { model: "Claude Opus 5.5", level, levels: ["Low", "Medium", "High"], defaultLevel: "Medium", fastMode: null, ...extra };
}

test("T3 reasoning maps dial actions to picker targets and reports the read-back level", async () => {
  const targets = [];
  let level = "High";
  const t3 = adapter({
    platform: {
      readT3Reasoning: async () => composer(level),
      setT3Reasoning: async (target) => {
        targets.push(target);
        const before = composer(level);
        if (target.default) level = "Medium";
        if (target.level) level = target.level;
        return { before, after: composer(level) };
      },
    },
  });
  const pressed = await t3.reasoning("press");
  assert.equal(pressed.effective, "Medium");
  assert.equal(pressed.outcome, "applied");
  assert.equal((await t3.reasoning("press")).outcome, "unchanged");
  assert.equal((await t3.reasoning("set", "Low")).display, "Low");
  await t3.reasoning("up");
  await t3.reasoning("down");
  assert.deepEqual(targets, [{ default: true }, { default: true }, { level: "Low" }, { delta: 1 }, { delta: -1 }]);
  await assert.rejects(t3.reasoning("set"), (error) => error.code === "INVALID_ARGUMENT");
  const read = await t3.reasoning("get");
  assert.equal(read.display, "Low");
  assert.equal(read.defaultLevel, "Medium");
});

test("T3 reasoning is rejected when no composer or no levels are visible", async () => {
  const noWindow = await adapter({ platform: { setT3Reasoning: async () => null } }).reasoning("up");
  assert.equal(noWindow.outcome, "rejected");
  assert.equal(noWindow.display, "Unknown");

  const noLevels = await adapter({
    platform: { setT3Reasoning: async () => ({ before: composer("Medium"), after: composer(null, { levels: null }) }) },
  }).reasoning("up");
  assert.equal(noLevels.outcome, "rejected");
  assert.equal(noLevels.display, "N/A");
});

function steppingAdapter({ ignoreKeys = false } = {}) {
  const calls = [];
  let level = "Low";
  const files = {
    modelLevels: async (model) => model === "Claude Opus 5.5" ? { levels: ["Low", "Medium", "High", "Max"], defaultLevel: "Medium" } : null,
    effortKeys: async () => ({ up: "{F13}", down: "{F14}" }),
  };
  const t3 = new T3Adapter({
    client: {},
    runner: {},
    executable: "",
    files,
    platform: {
      readT3Reasoning: async () => composer(level, { levels: null, defaultLevel: null }),
      stepT3Reasoning: async (keys, count, expected) => {
        calls.push(["step", keys, count, expected]);
        const before = composer(level, { levels: null });
        if (!ignoreKeys) level = expected;
        return { before, after: composer(level, { levels: null }) };
      },
      setT3Reasoning: async (target) => {
        calls.push(["picker", target]);
        const before = composer(level, { levels: null });
        level = target.level;
        return { before, after: composer(level, { levels: null }) };
      },
    },
  });
  return { t3, calls };
}

test("T3 reasoning steps with the bound effort keys and knows levels from T3's caches", async () => {
  const { t3, calls } = steppingAdapter();
  const read = await t3.reasoning("get");
  assert.deepEqual(read.levels, ["Low", "Medium", "High", "Max"]);
  assert.equal((await t3.reasoning("set", "Max")).effective, "Max");
  assert.equal((await t3.reasoning("press")).effective, "Medium");
  assert.equal((await t3.reasoning("up")).effective, "High");
  assert.equal((await t3.reasoning("set", "High")).outcome, "unchanged");
  assert.deepEqual(calls, [["step", "{F13}", 3, "Max"], ["step", "{F14}", 2, "Medium"], ["step", "{F13}", 1, "High"]]);
});

test("T3 reasoning finishes a step T3 ignored with the picker, at the level it was stepping to", async () => {
  const { t3, calls } = steppingAdapter({ ignoreKeys: true });
  assert.equal((await t3.reasoning("up")).effective, "Medium");
  assert.deepEqual(calls, [["step", "{F13}", 1, "Medium"], ["picker", { level: "Medium" }]]);
});
