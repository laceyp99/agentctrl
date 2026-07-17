import assert from "node:assert/strict";
import test from "node:test";

import { rankSessions } from "../dist/core/ranking.js";
import { session } from "./fixtures.mjs";

const now = new Date("2026-07-17T12:10:00.000Z");

test("global ranking follows actionable state priority", () => {
  const ranked = rankSessions(
    [
      session({ id: "completed", state: "completed", actionable: false, completedAt: "2026-07-17T12:09:00.000Z" }),
      session({ id: "running", state: "running" }),
      session({ id: "blocked", state: "blocked", reason: "rate_limit" }),
      session({ id: "waiting", state: "waiting", reason: "approval" }),
      session({ id: "failed", state: "failed", actionable: false, completedAt: "2026-07-17T12:09:30.000Z" }),
    ],
    { now, limit: 10 },
  );
  assert.deepEqual(ranked.map(({ id }) => id), [
    "waiting",
    "blocked",
    "running",
    "completed",
    "failed",
  ]);
});

test("pins act within a state class", () => {
  const ranked = rankSessions(
    [
      session({ id: "running-new", updatedAt: "2026-07-17T12:09:00.000Z" }),
      session({ id: "running-pinned", updatedAt: "2026-07-17T11:00:00.000Z" }),
      session({ id: "waiting", state: "waiting" }),
    ],
    { now, limit: 10, pinnedSessionIds: new Set(["running-pinned"]) },
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["waiting", "running-pinned", "running-new"]);
});

test("completed sessions expire after ten minutes", () => {
  const ranked = rankSessions(
    [
      session({ id: "inside", state: "completed", actionable: false, completedAt: "2026-07-17T12:00:00.001Z" }),
      session({ id: "boundary", state: "completed", actionable: false, completedAt: "2026-07-17T12:00:00.000Z" }),
      session({ id: "expired", state: "completed", actionable: false, completedAt: "2026-07-17T11:59:59.999Z" }),
    ],
    { now, limit: 10 },
  );
  assert.deepEqual(new Set(ranked.map(({ id }) => id)), new Set(["inside", "boundary"]));
  assert.equal(ranked.some(({ id }) => id === "expired"), false);
});

test("previous slots remain stable inside the same update bucket", () => {
  const ranked = rankSessions(
    [
      session({ id: "a", updatedAt: "2026-07-17T12:09:45.000Z" }),
      session({ id: "b", updatedAt: "2026-07-17T12:09:50.000Z" }),
      session({ id: "c", updatedAt: "2026-07-17T12:09:55.000Z" }),
    ],
    {
      now,
      limit: 3,
      stabilityWindowMs: 60_000,
      previousSlotIds: ["a", "b", "c"],
    },
  );
  assert.deepEqual(ranked.map(({ id }) => id), ["a", "b", "c"]);
});
