import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { defaultConfig, resolveAgentctrlPaths } from "../dist/config.js";
import { authorizeT3 } from "../dist/services/t3-auth.js";

test("T3 authorization stores the token without returning it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-t3-auth-"));
  const localAppData = join(directory, "local");
  const installation = join(localAppData, "Programs", "t3code");
  const electron = join(installation, "T3 Code (Nightly).exe");
  const archive = join(installation, "resources", "server.asar");
  const paths = resolveAgentctrlPaths(join(directory, "agentctrl"));
  const calls = [];
  const runner = {
    run: async (file, args, options) => {
      calls.push({ file, args, environment: options.environment });
      return { exitCode: 0, stdout: "x".repeat(64), stderr: "" };
    },
  };
  try {
    await mkdir(dirname(archive), { recursive: true });
    await writeFile(electron, "", "utf8");
    await writeFile(archive, "", "utf8");
    const result = await authorizeT3({
      config: defaultConfig({ USERPROFILE: join(directory, "user") }),
      paths,
      runner,
      localAppData,
      childEnvironment: {},
    });
    assert.equal("token" in result, false);
    assert.equal(result.authorized, true);
    assert.equal(calls[0].environment.ELECTRON_RUN_AS_NODE, "1");
    assert.ok(calls[0].args.includes("--token-only"));
    assert.ok(calls[0].args[0].includes("server.asar"));
    const scopes = calls[0].args.flatMap((value, index, all) => (all[index - 1] === "--scope" ? [value] : []));
    assert.deepEqual(scopes, ["orchestration:read", "orchestration:operate"]);
    const secrets = JSON.parse(await readFile(paths.secretFile, "utf8"));
    assert.equal(secrets.t3BearerToken, "x".repeat(64));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
