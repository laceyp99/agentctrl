import assert from "node:assert/strict";
import test from "node:test";

import { resolveWorkspaceContext } from "../dist/core/workspace.js";
import { session } from "./fixtures.mjs";

test("workspace context prefers last selected, focused harness, then top ranked", () => {
  const sessions = [
    session({ id: "top", harness: "pi", cwd: "C:\\top" }),
    session({ id: "focused", harness: "t3", cwd: "C:\\focused" }),
    session({ id: "selected", harness: "claude", cwd: "C:\\selected" }),
  ];

  assert.equal(
    resolveWorkspaceContext({
      sessions,
      lastSelectedSessionId: "selected",
      focusedHarness: "t3",
    }).session.id,
    "selected",
  );
  assert.equal(resolveWorkspaceContext({ sessions, focusedHarness: "t3" }).session.id, "focused");
  assert.equal(resolveWorkspaceContext({ sessions }).session.id, "top");
});

test("workspace path prefers worktree, cwd, then repository root", () => {
  const resolved = resolveWorkspaceContext({
    sessions: [
      session({
        worktreePath: "C:\\repo-wt",
        cwd: "C:\\repo-wt\\nested",
        repositoryRoot: "C:\\repo",
      }),
    ],
  });
  assert.equal(resolved.path, "C:\\repo-wt");
  assert.equal(resolved.kind, "worktree");
});

test("workspace resolution ignores stale selected sessions without a target", () => {
  const resolved = resolveWorkspaceContext({
    sessions: [
      session({ id: "stale", worktreePath: null, cwd: null, repositoryRoot: null }),
      session({ id: "fallback", cwd: "C:\\fallback" }),
    ],
    lastSelectedSessionId: "stale",
  });
  assert.equal(resolved.session.id, "fallback");
});
