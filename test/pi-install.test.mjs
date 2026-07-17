import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { installPiExtension } from "../dist/services/pi-install.js";

test("Pi installation copies the compiled extension into the documented directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agentctl-pi-install-"));
  try {
    const result = await installPiExtension(directory);
    assert.equal(result.restartRequired, true);
    assert.match(result.extensionFile, /\.pi[\\/]agent[\\/]extensions[\\/]agentctl\.js$/);
    assert.match(await readFile(result.extensionFile, "utf8"), /agentctl-pi/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
