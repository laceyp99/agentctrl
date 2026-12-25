import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { UiHost } from "../dist/platform/ui-host.js";
import { NativeWindowsPlatform } from "../dist/platform/windows.js";

/** A stand-in for the PowerShell host: `reply(request)` decides each answer, or returns undefined to hang. */
function fakeHost(reply) {
  const spawned = [];
  const spawnHost = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; };
    child.written = [];
    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (chunk) => {
      for (const line of chunk.split("\n").filter(Boolean)) {
        child.written.push(line);
        const request = JSON.parse(line);
        const answer = reply(request, child);
        if (answer !== undefined) child.stdout.write(`${JSON.stringify({ id: request.id, ...answer })}\n`);
      }
    });
    spawned.push(child);
    return child;
  };
  return { spawnHost, spawned };
}

test("the window host matches answers to requests and escapes non-ASCII titles", async () => {
  const { spawnHost, spawned } = fakeHost((request) => (
    request.op === "open" ? { ok: true, data: { opened: true, reason: null } } : { ok: false, error: "no composer" }
  ));
  const host = new UiHost(spawnHost);
  assert.deepEqual(await host.request("open", { title: "Café “quotes”", project: "repo" }), { opened: true, reason: null });
  await assert.rejects(host.request("read-reasoning"), (error) => error.code === "EXTERNAL_FAILURE" && /no composer/.test(error.message));
  assert.equal(spawned.length, 1, "one host serves every request");
  assert.match(spawned[0].written[0], /^[\x00-\x7f]+$/);
  assert.equal(JSON.parse(spawned[0].written[0]).title, "Café “quotes”");
  host.dispose();
});

test("a hung window host times out, is stopped, and the next request starts a fresh one", async () => {
  let hang = true;
  const { spawnHost, spawned } = fakeHost(() => (hang ? undefined : { ok: true, data: true }));
  const host = new UiHost(spawnHost, { timeoutMs: 20 });
  await assert.rejects(host.request("focus"), (error) => error.code === "TIMEOUT");
  assert.equal(spawned[0].killed, true);
  hang = false;
  assert.equal(await host.request("focus"), true);
  assert.equal(spawned.length, 2);
  host.dispose();
});

test("requests waiting on a window host that exits fail instead of hanging", async () => {
  const { spawnHost, spawned } = fakeHost(() => undefined);
  const host = new UiHost(spawnHost);
  const pending = host.request("open", { title: "a", project: "b" });
  spawned[0].emit("exit", 1);
  await assert.rejects(pending, (error) => error.code === "EXTERNAL_FAILURE");
});

function platformAnswering(data, calls = []) {
  return new NativeWindowsPlatform({
    request: async (operation, fields) => { calls.push([operation, fields]); return data; },
    warm: () => undefined,
    dispose: () => undefined,
  });
}

test("composer reads and changes are checked before the controller sees them", async () => {
  const state = { model: "GPT-6.3", level: "High", levels: ["Low", "High"], defaultLevel: "Low", fastMode: "standard" };
  const calls = [];
  assert.deepEqual(await platformAnswering({ before: { ...state, level: "Low" }, after: state }, calls).setT3Reasoning({ level: "High" }), {
    before: { ...state, level: "Low" },
    after: state,
  });
  assert.deepEqual(calls, [["set-reasoning", { level: "High" }]]);
  assert.equal(await platformAnswering(null).readT3Reasoning(), null);
  await assert.rejects(platformAnswering({ model: 3 }).readT3Reasoning(), (error) => error.code === "EXTERNAL_FAILURE");
  await assert.rejects(platformAnswering({ opened: "yes" }).openT3Thread("a", ["b"]), (error) => error.code === "EXTERNAL_FAILURE");
});

test("sidebar cards are checked, and no window means no cards", async () => {
  const card = { title: "Audit", project: "repo", environment: "dev-vm", status: "Working", pinned: false, active: true, projectIcon: null, providerIcon: null };
  const sections = [{ id: "inbox", name: "Inbox", count: 1, expanded: true }];
  const calls = [];
  assert.deepEqual(await platformAnswering({ stale: false, sections, cards: [card] }, calls).readT3Sidebar(4, "inbox"), { stale: false, sections, cards: [card] });
  assert.deepEqual(calls, [["sidebar", { count: 4, section: "inbox", images: true }]]);
  assert.equal(await platformAnswering(null).readT3Sidebar(4, "inbox"), null);
  for (const answer of [{ stale: false, sections, cards: [{ ...card, active: "yes" }] }, { stale: false, sections: [{ id: "inbox" }], cards: [card] }]) {
    await assert.rejects(platformAnswering(answer).readT3Sidebar(4, "inbox"), (error) => error.code === "EXTERNAL_FAILURE");
  }
});

test("a sidebar row matches a thread by its title and project, whatever status T3 shows", () => {
  const row = (title, ...rest) => ({ title, name: [title, ...rest].join(", ") });
  const cases = [
    [[row("Fix", "site")], 1],
    [[row("Fix", "Approval", "site")], 1],
    [[row("Fix", "A label T3 adds later", "site")], 1],
    [[row("Fix", "api"), row("Fix", "Working", "api")], 0],
    [[row("Fix, tests", "site"), row("Fix 2", "site")], 0],
    [[row("Fix", "Working", "owner/site")], 1],
    [[row("site, tests", "site")], 0, "site"],
    [[row("site", "site"), row("site, tests", "site")], 1, "site"],
    [[row("Fix", "site"), row("Fix", "Working", "site")], 2],
  ];
  // Loads only Find-Rows, with stand-ins for the window, so nothing touches T3. Cards hold the
  // project, title, and backend, so a title can equal another of them.
  const command = `
    $source = [System.Management.Automation.Language.Parser]::ParseFile($env:HOST_SCRIPT, [ref]$null, [ref]$null)
    . ([scriptblock]::Create($source.Find({ param($node) $node.Name -eq 'Find-Rows' }, $true).Extent.Text))
    $Scope = [System.Management.Automation.PSObject]
    function Find-Buttons { $rows | ForEach-Object { @{ Cached = @{ Name = $_.name }; title = $_.title } } }
    function Get-CardTexts($Row) { 'site', $Row.title, 'PC' }
    foreach ($case in ($env:CASES | ConvertFrom-Json)) { $rows = $case[0]; $title = if ($case.Count -gt 2) { $case[2] } else { 'Fix' }; (Find-Rows $title @('site', 'owner/site')).Count }`;
  const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOST_SCRIPT: fileURLToPath(new URL("../scripts/windows/t3-ui-host.ps1", import.meta.url)),
      CASES: JSON.stringify(cases),
    },
  });
  assert.deepEqual(output.trim().split(/\r?\n/).map(Number), cases.map(([, matches]) => matches));
});
