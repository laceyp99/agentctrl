import assert from "node:assert/strict";
import test from "node:test";

import { rankSessions } from "../dist/core/ranking.js";
import { session } from "./fixtures.mjs";

test("sessions rank by what needs attention first", () => {
  const ranked = rankSessions([
    session({ id: "idle", state: "idle" }),
    session({ id: "done", state: "completed" }),
    session({ id: "running", state: "running" }),
    session({ id: "stopped", state: "failed", actionable: false }),
    session({ id: "blocked", state: "blocked", actionable: true }),
    session({ id: "waiting", state: "waiting", actionable: true }),
  ]);
  assert.deepEqual(ranked.map((item) => item.id), ["waiting", "blocked", "running", "done", "stopped", "idle"]);
});

test("T3 pins rise within their state class but not above more urgent work", () => {
  const ranked = rankSessions([
    session({ id: "recent-running", state: "running", updatedAt: "2026-07-17T12:10:00.000Z" }),
    session({ id: "pinned-running", state: "running", pinned: true, updatedAt: "2026-07-17T11:00:00.000Z" }),
    session({ id: "waiting", state: "waiting", updatedAt: "2026-07-17T10:00:00.000Z" }),
  ]);
  assert.deepEqual(ranked.map((item) => item.id), ["waiting", "pinned-running", "recent-running"]);
});

test("updates inside one stability window keep the previous slot order", () => {
  const ranked = rankSessions([
    session({ id: "a", updatedAt: "2026-07-17T12:00:01.000Z" }),
    session({ id: "b", updatedAt: "2026-07-17T12:00:05.000Z" }),
  ], { previousSlotIds: ["a", "b"], stabilityWindowMs: 20_000 });
  assert.deepEqual(ranked.map((item) => item.id), ["a", "b"]);
});
