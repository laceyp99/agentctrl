import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import piExtension from "../dist/integrations/pi-extension.js";
import { requestPi } from "../dist/adapters/pi.js";

test("Pi extension publishes live state and verifies reasoning readback", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-pi-extension-"));
  const previousDataDirectory = process.env.AGENTCTL_DATA_DIR;
  process.env.AGENTCTL_DATA_DIR = directory;
  const handlers = new Map();
  let thinkingLevel = "low";
  const pi = {
    on(event, handler) { handlers.set(event, handler); },
    getThinkingLevel() { return thinkingLevel; },
    setThinkingLevel(level) { thinkingLevel = level === "xhigh" ? "high" : level; },
    getSessionName() { return "Controlled Pi"; },
  };
  const context = {
    mode: "print",
    cwd: "C:\\work\\repo",
    model: { provider: "openai", id: "gpt-test" },
    sessionManager: { getSessionFile: () => "C:\\sessions\\one.jsonl" },
  };
  try {
    piExtension(pi);
    await handlers.get("session_start")({ type: "session_start" }, context);
    const heartbeatPath = join(directory, "pi", `${process.pid}.json`);
    const initial = JSON.parse(await readFile(heartbeatPath, "utf8"));
    assert.equal(initial.state, "idle");
    assert.equal(initial.title, "Controlled Pi");
    assert.equal(initial.terminalMarker, `agentctl-pi:${process.pid}`);

    await handlers.get("agent_start")({ type: "agent_start" }, context);
    await handlers.get("after_provider_response")({ status: 429 }, context);
    await handlers.get("agent_end")({ type: "agent_end", messages: [] }, context);
    const blocked = JSON.parse(await readFile(heartbeatPath, "utf8"));
    assert.equal(blocked.state, "blocked");
    assert.equal(blocked.reason, "rate-limit");

    const response = await requestPi(initial.pipeName, {
      command: "set_reasoning",
      level: "xhigh",
    }, new AbortController().signal);
    assert.equal(response.requested, "xhigh");
    assert.equal(response.effective, "high");
  } finally {
    if (handlers.has("session_shutdown")) {
      await handlers.get("session_shutdown")({ type: "session_shutdown" }, context);
    }
    if (previousDataDirectory === undefined) delete process.env.AGENTCTL_DATA_DIR;
    else process.env.AGENTCTL_DATA_DIR = previousDataDirectory;
    await rm(directory, { recursive: true, force: true });
  }
});
