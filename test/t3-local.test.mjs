import assert from "node:assert/strict";
import test from "node:test";

import { effortKeysFromBindings, modelLevelsFromCache, sendKeysFor } from "../dist/adapters/t3-local.js";

test("model levels come from T3's provider cache, without lowercase modifiers", () => {
  const cache = {
    models: [
      {
        name: "GPT-6.3-Astra",
        capabilities: { optionDescriptors: [{ id: "reasoningEffort", label: "Reasoning", options: [
          { id: "low", label: "Low", isDefault: true }, { id: "xhigh", label: "Extra High" }, { id: "persistent", label: "persistent" },
        ] }] },
      },
      { name: "No Reasoning", capabilities: { optionDescriptors: [] } },
    ],
  };
  assert.deepEqual(modelLevelsFromCache(cache), [["GPT-6.3-Astra", { levels: ["Low", "Extra High"], defaultLevel: "Low" }]]);
});

test("effort keys are the last binding for each step command, as SendKeys strings", () => {
  const bindings = [
    { key: "f9", command: "composer.increaseEffort" },
    { key: "mod+shift+f13", command: "composer.increaseEffort" },
    { key: "alt+arrowdown", command: "composer.decreaseEffort", when: "!terminalFocus" },
  ];
  assert.deepEqual(effortKeysFromBindings(bindings), { up: "^+{F13}", down: "%{DOWN}" });
  assert.equal(effortKeysFromBindings(bindings.slice(0, 2)), null, "both directions need a key");
  assert.equal(sendKeysFor("f20"), null, "SendKeys stops at F16");
  assert.equal(sendKeysFor("cmd+e"), null);
  assert.equal(sendKeysFor("mod+["), "^{[}");
});
