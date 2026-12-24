import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const pipe = `\\\\.\\pipe\\agentctrl-test-${process.pid}`;
process.env.AGENTCTRL_PIPE = pipe;
const { requestBridge } = await import("../streamdeck/plugin/src/bridge.ts");

/** A bridge that drops its first request without answering, like one that dies, then recovers. */
async function withDroppingBridge(run) {
  const received = [];
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (line) => {
      received.push(JSON.parse(line).argv);
      if (received.length === 1) socket.destroy();
      else socket.end(`${JSON.stringify({ ok: true, data: "answered" })}\n`);
    });
  });
  await new Promise((resolve) => server.listen(pipe, resolve));
  // A retry also starts `../../dist/cli.js`; from an empty folder there is none to start.
  const root = await mkdtemp(join(tmpdir(), "agentctrl-bridge-"));
  const workingDirectory = process.cwd();
  await mkdir(join(root, "a", "b"), { recursive: true });
  process.chdir(join(root, "a", "b"));
  try {
    await run(received);
  } finally {
    process.chdir(workingDirectory);
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("a read the bridge drops is asked again instead of hanging", { timeout: 10_000 }, async () => {
  await withDroppingBridge(async (received) => {
    assert.equal(await requestBridge(["reasoning", "get"]), "answered");
    assert.equal(received.length, 2);
  });
});

test("an action the bridge drops fails without running twice", { timeout: 10_000 }, async () => {
  await withDroppingBridge(async (received) => {
    await assert.rejects(requestBridge(["new"]), /closed without answering/);
    assert.deepEqual(received, [["new"]]);
  });
});
