import assert from "node:assert/strict";
import test from "node:test";

import { T3Adapter, normalizeT3Thread } from "../dist/adapters/t3.js";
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
  const shortcuts = [];
  const platform = {
    focusProcess: async () => true,
    sendShortcut: async (shortcut) => { shortcuts.push(shortcut); },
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
  assert.deepEqual(shortcuts, ["^1"]);
});

test("T3 exact open fails visibly when no navigation contract is available", async () => {
  const client = { snapshot: async () => ({ snapshotSequence: 1, projects: [project], threads: [thread()], updatedAt: NOW }) };
  const adapter = new T3Adapter({ client, platform: { focusProcess: async () => true } });
  const sessions = await adapter.listSessions(context());
  assert.equal(sessions[0].canOpen, false);
  await assert.rejects(adapter.openSession(sessions[0], context()), (error) => error.code === "UNSUPPORTED");
});
