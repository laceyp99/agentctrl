import assert from "node:assert/strict";
import test from "node:test";

import { redact } from "../dist/logging.js";

test("redaction recursively removes credentials", () => {
  assert.deepEqual(redact({
    token: "abc",
    nested: { Authorization: "Bearer live-token", safe: "Bearer also-hidden" },
  }), {
    token: "[REDACTED]",
    nested: { Authorization: "[REDACTED]", safe: "Bearer [REDACTED]" },
  });
});
