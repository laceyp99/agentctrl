import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { T3Client } from "../dist/adapters/t3-client.js";
import { defaultConfig, resolveAgentctrlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";

async function withT3Server(handler, run) {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-t3-client-"));
  const paths = resolveAgentctrlPaths(join(directory, "agentctrl"));
  const runtimeFile = join(directory, "server-runtime.json");
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await mkdir(dirname(paths.secretFile), { recursive: true });
    await writeFile(paths.secretFile, JSON.stringify({ schemaVersion: 1, t3BearerToken: "test-secret" }), "utf8");
    await writeFile(runtimeFile, JSON.stringify({
      version: 1,
      pid: process.pid,
      port,
      origin: `http://127.0.0.1:${port}`,
      startedAt: new Date().toISOString(),
    }), "utf8");
    const config = { ...defaultConfig(), t3: { ...defaultConfig().t3, runtimeFile } };
    await run({ config, paths, logger: nullLogger, signal: new AbortController().signal });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

test("T3 client reads the shell with the token and protocol header, sharing concurrent reads", async () => {
  const seen = [];
  const shell = { schemaVersion: 2, snapshotSequence: 7, projects: [], threads: [] };
  await withT3Server((request, response) => {
    seen.push({ url: request.url, authorization: request.headers.authorization, protocol: request.headers["x-t3-orchestration-protocol"] });
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(shell));
  }, async (context) => {
    const client = new T3Client();
    const [first, concurrent] = await Promise.all([client.shell(context), client.shell(context)]);
    const cached = await client.shell(context);
    assert.equal(first.snapshotSequence, 7);
    assert.strictEqual(first, concurrent);
    assert.strictEqual(first, cached);
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /^\/api\/orchestration\/shell\?/);
    assert.equal(seen[0].authorization, "Bearer test-secret");
    assert.equal(seen[0].protocol, "2");
  });
});

test("T3 client reports a moved route when T3 answers with its web page", async () => {
  await withT3Server((_request, response) => {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end("<!doctype html><html></html>");
  }, async (context) => {
    await assert.rejects(new T3Client().shell(context), (error) => (
      error.code === "EXTERNAL_FAILURE" && /web page/.test(error.message)
    ));
  });
});

test("T3 client turns a rejected token into an authorize hint", async () => {
  await withT3Server((_request, response) => {
    response.statusCode = 401;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ reason: "session_revoked" }));
  }, async (context) => {
    await assert.rejects(new T3Client().shell(context), (error) => (
      error.code === "AUTH_REQUIRED" && /authorize t3/.test(error.message)
    ));
  });
});

test("T3 client refuses non-loopback runtime origins before loading credentials", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-t3-client-"));
  const paths = resolveAgentctrlPaths(join(directory, "agentctrl"));
  const runtimeFile = join(directory, "server-runtime.json");
  try {
    await writeFile(runtimeFile, JSON.stringify({
      version: 1,
      pid: process.pid,
      port: 80,
      origin: "http://example.com",
      startedAt: new Date().toISOString(),
    }), "utf8");
    await assert.rejects(new T3Client().shell({
      config: { ...defaultConfig(), t3: { ...defaultConfig().t3, runtimeFile } },
      paths,
      logger: nullLogger,
      signal: new AbortController().signal,
    }), (error) => error.code === "CONFIGURATION");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
