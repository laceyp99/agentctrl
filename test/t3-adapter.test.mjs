import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { T3Adapter, normalizeT3Thread, visibleT3ThreadIds } from "../dist/adapters/t3.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";

const NOW = "2026-07-17T15:00:00.000Z";
const project = {
  id: "project-1",
  title: "agentctl",
  workspaceRoot: "C:\\repo",
  repositoryIdentity: { rootPath: "C:\\repo" },
  createdAt: NOW,
  updatedAt: NOW,
  deletedAt: null,
};

function thread(overrides = {}) {
  return {
    id: "thread-1",
    projectId: project.id,
    title: "Implement controller",
    modelSelection: {
      instanceId: "codex",
      model: "gpt-test",
      options: [{ id: "reasoningEffort", value: "low" }, { id: "fastMode", value: true }],
    },
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    activities: [],
    proposedPlans: [],
    session: { status: "idle", providerName: "codex", lastError: null, updatedAt: NOW },
    ...overrides,
  };
}

function activity(kind, requestId, createdAt = NOW) {
  return { id: `${kind}:${requestId}`, tone: "approval", kind, summary: kind, payload: { requestId }, turnId: "turn-1", createdAt };
}

function context() {
  return {
    config: defaultConfig(),
    paths: resolveAgentctlPaths("C:\\agentctl-test"),
    logger: nullLogger,
    signal: new AbortController().signal,
  };
}

test("T3 maps approvals and explicit user input to Waiting", () => {
  const approval = normalizeT3Thread(thread({
    activities: [activity("approval.requested", "approval-1")],
  }), project, false);
  const input = normalizeT3Thread(thread({
    activities: [activity("user-input.requested", "input-1")],
  }), project, false);
  assert.deepEqual([approval.state, approval.reason], ["waiting", "approval"]);
  assert.deepEqual([input.state, input.reason], ["waiting", "user-input"]);
});

test("T3 launch starts the installed application instead of requiring an existing window", async () => {
  const starts = [];
  const executable = fileURLToPath(import.meta.url);
  const adapter = new T3Adapter({
    client: {},
    platform: {},
    runner: { start: (file, arguments_) => starts.push([file, arguments_]) },
    executable,
  });
  const result = await adapter.launch(context());
  assert.equal(result.action, "launch");
  assert.equal(result.verified, false);
  assert.deepEqual(starts, [[executable, []]]);
});

test("T3 maps rate limits and outages to Blocked, not Waiting", () => {
  const rateLimited = normalizeT3Thread(thread({
    latestTurn: { turnId: "turn-1", state: "error", requestedAt: NOW, startedAt: NOW, completedAt: NOW },
    session: { status: "error", providerName: "codex", lastError: { message: "429 rate limit" }, updatedAt: NOW },
  }), project, false);
  assert.equal(rateLimited.state, "blocked");
  assert.equal(rateLimited.reason, "rate-limit");
});

test("resolved requests do not leave a T3 thread Waiting", () => {
  const resolved = normalizeT3Thread(thread({
    activities: [
      activity("approval.requested", "approval-1", "2026-07-17T14:59:00.000Z"),
      activity("approval.resolved", "approval-1", NOW),
    ],
  }), project, false);
  assert.equal(resolved.state, "idle");
});

test("T3 reasoning changes always disable Fast and verify effective readback", async () => {
  let current = thread();
  const snapshot = () => ({ snapshotSequence: 1, projects: [project], threads: [current], updatedAt: NOW });
  const client = {
    snapshot: async () => snapshot(),
    dispatch: async (command) => {
      current = { ...current, modelSelection: command.modelSelection };
      return { sequence: 2 };
    },
  };
  const focusCalls = [];
  const platform = {
    focusProcess: async (...arguments_) => { focusCalls.push(arguments_); return true; },
  };
  const adapter = new T3Adapter({
    client,
    platform,
    visibleThreadResolver: async () => [current.id],
  });
  const sessions = await adapter.listSessions(context());
  assert.equal(sessions[0].canOpen, true);
  const result = await adapter.setReasoning("xhigh", sessions[0], context());
  assert.equal(result.outcome, "applied");
  assert.equal(result.effective, "xhigh");
  assert.deepEqual(current.modelSelection.options, [
    { id: "serviceTier", value: "default" },
    { id: "reasoningEffort", value: "xhigh" },
  ]);
  await adapter.openSession(sessions[0], context());
  assert.deepEqual(focusCalls, [["T3 Code (Nightly)", "^1"]]);
});

test("T3 reasoning follows the foreground composer before stored thread metadata", async () => {
  const calls = [];
  let foreground = { title: "New thread", reasoning: "low", executionMode: "standard" };
  const adapter = new T3Adapter({
    client: { snapshot: async () => { throw new Error("stored threads should not be read"); } },
    platform: {
      readT3Reasoning: async () => foreground,
      setT3Reasoning: async (level) => {
        calls.push(level);
        foreground = { ...foreground, reasoning: level };
        return foreground;
      },
    },
  });
  const readback = await adapter.getReasoning(null, context());
  assert.equal(readback.effective, "low");
  const result = await adapter.setReasoning("xhigh", null, context());
  assert.equal(result.effective, "xhigh");
  assert.equal(result.verified, true);
  assert.deepEqual(calls, ["xhigh"]);
});

test("T3 reasoning resolves the visible running thread by title when its composer is hidden", async () => {
  const visible = thread({ id: "visible", title: "Visible running thread" });
  const selected = thread({ id: "selected", title: "Previously selected thread" });
  let changedThreadId = null;
  let current = [visible, selected];
  const client = {
    snapshot: async () => ({ snapshotSequence: 1, projects: [project], threads: current, updatedAt: NOW }),
    dispatch: async (command) => {
      changedThreadId = command.threadId;
      current = current.map((candidate) => candidate.id === command.threadId
        ? { ...candidate, modelSelection: command.modelSelection }
        : candidate);
      return { sequence: 2 };
    },
  };
  const platform = {
    setT3Reasoning: async () => null,
    readT3Reasoning: async () => ({ title: visible.title, reasoning: null, executionMode: null }),
  };
  const adapter = new T3Adapter({ client, platform });
  const selectedSession = normalizeT3Thread(selected, project, false);
  const result = await adapter.setReasoning("high", selectedSession, context());
  assert.equal(result.effective, "high");
  assert.equal(changedThreadId, visible.id);
});

test("T3 reasoning waits for fresh effective readback instead of accepting a stale snapshot", async () => {
  const original = thread();
  let current = original;
  let freshReads = 0;
  const client = {
    snapshot: async (_context, options = {}) => {
      if (options.fresh && ++freshReads === 3) {
        current = {
          ...current,
          modelSelection: {
            ...current.modelSelection,
            options: [{ id: "serviceTier", value: "default" }, { id: "reasoningEffort", value: "high" }],
          },
        };
      }
      return { snapshotSequence: freshReads, projects: [project], threads: [current], updatedAt: NOW };
    },
    dispatch: async () => ({ sequence: 2 }),
  };
  const adapter = new T3Adapter({ client, platform: { focusProcess: async () => true } });
  const sessions = await adapter.listSessions(context());
  const result = await adapter.setReasoning("high", sessions[0], context());
  assert.equal(result.outcome, "applied");
  assert.equal(result.effective, "high");
  assert.equal(freshReads, 3);
});

test("T3 exact open fails visibly when no navigation contract is available", async () => {
  const client = { snapshot: async () => ({ snapshotSequence: 1, projects: [project], threads: [thread()], updatedAt: NOW }) };
  const adapter = new T3Adapter({ client, platform: { focusProcess: async () => true } });
  const sessions = await adapter.listSessions(context());
  assert.equal(sessions[0].canOpen, false);
  await assert.rejects(adapter.openSession(sessions[0], context()), (error) => error.code === "UNSUPPORTED");
});

test("T3 visible shortcut order follows active threads by most recent update", async () => {
  const older = thread({ id: "older", updatedAt: "2026-07-17T14:00:00.000Z" });
  const newer = thread({ id: "newer", updatedAt: "2026-07-17T16:00:00.000Z" });
  const archived = thread({ id: "archived", updatedAt: "2026-07-17T17:00:00.000Z", archivedAt: NOW });
  assert.deepEqual(await visibleT3ThreadIds({
    snapshotSequence: 1,
    projects: [project],
    threads: [older, archived, newer],
    updatedAt: NOW,
  }), ["newer", "older"]);
});
