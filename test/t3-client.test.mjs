import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { T3Client } from "../dist/adapters/t3-client.js";
import { defaultConfig, resolveAgentctlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";

test("T3 client uses a bearer session only against the published loopback runtime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-t3-client-"));
  const paths = resolveAgentctlPaths(join(directory, "agentctl"));
  const runtimeFile = join(directory, "server-runtime.json");
  const seen = [];
  const snapshot = { snapshotSequence: 7, projects: [], threads: [], updatedAt: new Date().toISOString() };
  const server = createServer((request, response) => {
    seen.push({ url: request.url, authorization: request.headers.authorization });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(snapshot));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await mkdir(dirname(paths.secretFile), { recursive: true });
    await writeFile(paths.secretFile, JSON.stringify({ schemaVersion: 1, t3BearerToken: "test-secret" }), "utf8");
    await writeFile(runtimeFile, JSON.stringify({
      version: 1,
      pid: process.pid,
      port: address.port,
      origin: `http://127.0.0.1:${address.port}`,
      startedAt: new Date().toISOString(),
    }), "utf8");
    const client = new T3Client();
    const result = await client.snapshot({
      config: { ...defaultConfig(), adapters: { ...defaultConfig().adapters, t3: { enabled: true, runtimeFile } } },
      paths,
      logger: nullLogger,
      signal: new AbortController().signal,
    });
    assert.equal(result.snapshotSequence, 7);
    assert.deepEqual(seen, [{ url: "/api/orchestration/snapshot", authorization: "Bearer test-secret" }]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("T3 client refuses non-loopback runtime origins before loading credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-t3-client-"));
  const paths = resolveAgentctlPaths(join(directory, "agentctl"));
  const runtimeFile = join(directory, "server-runtime.json");
  try {
    await writeFile(runtimeFile, JSON.stringify({
      version: 1,
      pid: process.pid,
      port: 80,
      origin: "http://example.com",
      startedAt: new Date().toISOString(),
    }), "utf8");
    const client = new T3Client();
    await assert.rejects(client.snapshot({
      config: { ...defaultConfig(), adapters: { ...defaultConfig().adapters, t3: { enabled: true, runtimeFile } } },
      paths,
      logger: nullLogger,
      signal: new AbortController().signal,
    }), (error) => error.code === "CONFIGURATION");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
