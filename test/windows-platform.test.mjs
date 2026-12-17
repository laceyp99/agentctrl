import assert from "node:assert/strict";
import test from "node:test";

import { NativeWindowsPlatform } from "../dist/platform/windows.js";

function platformReturning(stdout, calls = []) {
  return new NativeWindowsPlatform({
    run: async (command, arguments_) => {
      calls.push([command, arguments_]);
      return { exitCode: 0, stdout, stderr: "" };
    },
  });
}

test("thread titles reach the sidebar helper base64-encoded so quotes cannot break arguments", async () => {
  const calls = [];
  const platform = platformReturning(JSON.stringify({ opened: false, reason: "not-in-sidebar" }), calls);
  const result = await platform.openT3Thread("T3 Code (Nightly)", "Fix \"quoted\" title", "repo");
  assert.deepEqual(result, { opened: false, reason: "not-in-sidebar" });
  const args = calls[0][1];
  const title = args[args.indexOf("-TitleBase64") + 1];
  assert.equal(Buffer.from(title, "base64").toString("utf8"), "Fix \"quoted\" title");
});

test("composer reasoning parses the helper's read-back and treats null as no window", async () => {
  const state = { model: "GPT-6.3", level: "High", levels: ["Low", "Medium", "High"], fastMode: "standard" };
  const calls = [];
  assert.deepEqual(await platformReturning(JSON.stringify(state), calls).t3Reasoning("T3 Code (Nightly)", "up"), state);
  assert.deepEqual(calls[0][1].slice(-2), ["-Action", "up"]);
  assert.equal(await platformReturning("null").t3Reasoning("T3 Code (Nightly)", "read"), null);
  await assert.rejects(
    platformReturning(JSON.stringify({ model: 3 })).t3Reasoning("T3 Code (Nightly)", "read"),
    (error) => error.code === "EXTERNAL_FAILURE",
  );
});

test("focus sends an optional shortcut in the same helper call", async () => {
  const calls = [];
  assert.equal(await platformReturning("true", calls).focusProcess("T3 Code (Nightly)", "^n"), true);
  assert.deepEqual(calls[0][1].slice(-4), ["-ProcessName", "T3 Code (Nightly)", "-Shortcut", "^n"]);
});
