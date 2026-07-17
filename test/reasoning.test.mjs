import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_REASONING_LEVEL,
  FAST_MODE_ALLOWED,
  OPENAI_EXECUTION_MODE,
  REASONING_LEVELS,
  dialPressReasoningRequest,
  enforceStandardExecutionOptions,
  finalizeReasoningResult,
  stepReasoning,
} from "../dist/core/reasoning.js";

test("reasoning order and defaults are stable", () => {
  assert.deepEqual(REASONING_LEVELS, ["low", "medium", "high", "xhigh"]);
  assert.equal(DEFAULT_REASONING_LEVEL, "medium");
  assert.equal(dialPressReasoningRequest(), "medium");
  assert.equal(OPENAI_EXECUTION_MODE, "standard");
  assert.equal(FAST_MODE_ALLOWED, false);
});

test("dial steps remain bounded", () => {
  assert.equal(stepReasoning("low", "down"), "low");
  assert.equal(stepReasoning("low", "up"), "medium");
  assert.equal(stepReasoning("medium", "up"), "high");
  assert.equal(stepReasoning("high", "up"), "xhigh");
  assert.equal(stepReasoning("xhigh", "up"), "xhigh");
  assert.equal(stepReasoning(null, "down"), "low");
});

test("unsupported reasoning is visibly rejected or clamped", () => {
  const rejected = finalizeReasoningResult({
    requested: "xhigh",
    supported: ["low", "medium", "high"],
  });
  assert.equal(rejected.outcome, "rejected");
  assert.equal(rejected.effective, null);

  const clamped = finalizeReasoningResult({
    requested: "xhigh",
    supported: ["low", "medium", "high"],
    effective: "high",
    verified: true,
  });
  assert.equal(clamped.outcome, "clamped");
  assert.match(clamped.message, /Requested XHigh.*High/);
});

test("standard execution removes fast options without touching reasoning", () => {
  assert.deepEqual(
    enforceStandardExecutionOptions([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
      { id: "serviceTier", value: "fast" },
    ]),
    [
      { id: "reasoningEffort", value: "high" },
      { id: "serviceTier", value: "default" },
    ],
  );
});
