import assert from "node:assert/strict";
import test from "node:test";

import { CommandDispatcher, parseCommandLine } from "../dist/dispatcher.js";

test("CLI parsing separates positional arguments and stable options", () => {
  assert.deepEqual(parseCommandLine(["reasoning", "high", "--harness", "pi", "--json"]), {
    command: "reasoning",
    arguments: ["high"],
    options: { harness: "pi", json: true },
  });
});

test("dispatcher invokes only explicitly registered commands", async () => {
  const dispatcher = new CommandDispatcher();
  dispatcher.register("sessions", async (request) => request.arguments.length);
  assert.equal(await dispatcher.dispatch(parseCommandLine(["sessions"])), 0);
  await assert.rejects(dispatcher.dispatch(parseCommandLine(["doctor"])), (error) => error.code === "UNSUPPORTED");
});
