import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { JsonLineLogger, redact } from "../dist/logging.js";

test("redaction recursively removes credentials", () => {
  assert.deepEqual(redact({
    token: "abc",
    nested: { Authorization: "Bearer live-token", safe: "Bearer also-hidden" },
  }), {
    token: "[REDACTED]",
    nested: { Authorization: "[REDACTED]", safe: "Bearer [REDACTED]" },
  });
});

test("a full log moves aside once, so the newest lines and one old file remain", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-log-"));
  try {
    const file = join(directory, "agentctrl.log");
    const logger = new JsonLineLogger({ file, maxBytes: 300 });
    for (let index = 0; index < 20; index += 1) logger.info("line", { index });
    await logger.flush();
    assert.deepEqual((await readdir(directory)).sort(), ["agentctrl.log", "agentctrl.log.old"]);
    const lines = (await Promise.all([`${file}.old`, file].map((path) => readFile(path, "utf8")))).join("").trim().split("\n");
    const kept = lines.map((line) => JSON.parse(line).index);
    assert.deepEqual(kept, Array.from({ length: kept.length }, (_, offset) => 20 - kept.length + offset), "no line is lost in between");
    assert.ok(kept.length > 1 && kept.length < 20);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
