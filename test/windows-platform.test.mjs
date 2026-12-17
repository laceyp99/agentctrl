import assert from "node:assert/strict";
import test from "node:test";

import { NativeWindowsPlatform } from "../dist/platform/windows.js";

test("Windows platform parses foreground T3 reasoning state and forwards changes", async () => {
  const calls = [];
  const runner = {
    run: async (command, arguments_) => {
      calls.push([command, arguments_]);
      const levelIndex = arguments_.indexOf("-Level");
      const reasoning = levelIndex >= 0 ? arguments_[levelIndex + 1] : "low";
      return {
        exitCode: 0,
        stdout: JSON.stringify({ title: "New thread", reasoning, executionMode: "standard" }),
        stderr: "",
      };
    },
  };
  const platform = new NativeWindowsPlatform(runner);
  assert.deepEqual(await platform.readT3Reasoning(), {
    title: "New thread",
    reasoning: "low",
    executionMode: "standard",
  });
  assert.equal((await platform.setT3Reasoning("xhigh")).reasoning, "xhigh");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1][1].slice(-2), ["-Level", "xhigh"]);
});

test("Windows platform accepts a foreground T3 thread with a temporarily hidden composer", async () => {
  const runner = {
    run: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ title: "Running thread", reasoning: null, executionMode: null }),
      stderr: "",
    }),
  };
  const platform = new NativeWindowsPlatform(runner);
  assert.deepEqual(await platform.readT3Reasoning(), {
    title: "Running thread",
    reasoning: null,
    executionMode: null,
  });
});

test("Windows platform sends a shortcut through the same focus helper invocation", async () => {
  const calls = [];
  const runner = {
    run: async (command, arguments_) => {
      calls.push([command, arguments_]);
      return { exitCode: 0, stdout: "true", stderr: "" };
    },
  };
  const platform = new NativeWindowsPlatform(runner);
  assert.equal(await platform.focusProcess("T3 Code (Nightly)", "^1"), true);
  assert.deepEqual(calls[0][1].slice(-4), ["-ProcessName", "T3 Code (Nightly)", "-Shortcut", "^1"]);
});
