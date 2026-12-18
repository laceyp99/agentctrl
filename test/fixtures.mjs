export function session(overrides = {}) {
  return {
    id: "thread-one",
    provider: "codex",
    title: "Session one",
    project: "repo",
    environment: null,
    worktreePath: null,
    workspaceRoot: "C:\\repo",
    state: "running",
    reason: null,
    actionable: false,
    pinned: false,
    updatedAt: "2026-07-17T12:05:00.000Z",
    ...overrides,
  };
}

/** A T3 orchestration shell thread with only the fields agentctrl reads. */
export function shellThread(overrides = {}) {
  return {
    id: "thread-one",
    projectId: "project-one",
    title: "Session one",
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt", options: [] },
    worktreePath: null,
    lineage: { parentThreadId: null },
    status: "idle",
    lastErrorClass: null,
    usageLimitResetAt: null,
    pendingRuntimeRequest: null,
    hasActionableProposedPlan: false,
    updatedAt: "2026-07-17T12:05:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    pinnedAt: null,
    ...overrides,
  };
}

export function shellProject(overrides = {}) {
  return {
    id: "project-one",
    title: "repo",
    workspaceRoot: "C:\\repo",
    repositoryIdentity: null,
    archivedAt: null,
    ...overrides,
  };
}
