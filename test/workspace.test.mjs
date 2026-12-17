import assert from "node:assert/strict";
import test from "node:test";

import { resolveWorkspaceContext } from "../dist/core/workspace.js";
import { session } from "./fixtures.mjs";

test("workspace context prefers the last pressed session, then the top-ranked one", () => {
  const sessions = [
    session({ id: "top", workspaceRoot: "C:\\top" }),
    session({ id: "pressed", workspaceRoot: "C:\\pressed" }),
  ];
  assert.equal(resolveWorkspaceContext({ sessions, lastSelectedSessionId: "pressed" }).path, "C:\\pressed");
  const fallback = resolveWorkspaceContext({ sessions, lastSelectedSessionId: "gone" });
  assert.deepEqual([fallback.path, fallback.source], ["C:\\top", "top-ranked"]);
});

test("workspace path prefers the thread worktree over the project folder", () => {
  const resolved = resolveWorkspaceContext({
    sessions: [session({ worktreePath: "C:\\worktree", workspaceRoot: "C:\\repo" })],
  });
  assert.deepEqual([resolved.path, resolved.kind], ["C:\\worktree", "worktree"]);
});

test("workspace resolution fails clearly when no session has a folder", () => {
  assert.throws(
    () => resolveWorkspaceContext({ sessions: [session({ workspaceRoot: null })] }),
    (error) => error.code === "NOT_FOUND",
  );
});
