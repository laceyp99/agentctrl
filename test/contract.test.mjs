import assert from "node:assert/strict";
import test from "node:test";

import { AgentctrlError, EXIT_CODES } from "../dist/core/errors.js";
import { PUBLIC_COMMANDS, jsonSuccess } from "../dist/core/contract.js";

test("public command names remain Stream Deck safe", () => {
  assert.ok(PUBLIC_COMMANDS.includes("session-slot"));
  assert.ok(PUBLIC_COMMANDS.includes("doctor"));
  for (const command of PUBLIC_COMMANDS) {
    assert.match(command, /^[a-z][a-z-]*$/);
  }
});

test("typed errors carry stable exit codes", () => {
  const error = new AgentctrlError("AUTH_REQUIRED", "Pair T3 first.");
  assert.equal(error.exitCode, EXIT_CODES.authRequired);
  assert.equal(error.code, "AUTH_REQUIRED");
});

test("JSON success envelopes carry the data and no warnings", () => {
  assert.deepEqual(jsonSuccess({ value: 1 }), { ok: true, data: { value: 1 }, warnings: [] });
});
