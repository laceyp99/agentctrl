import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { defaultConfig, resolveAgentctrlPaths } from "../dist/config.js";
import { nullLogger } from "../dist/logging.js";
import { SessionAggregator } from "../dist/services/aggregator.js";
import { StateStore } from "../dist/state.js";
import { session } from "./fixtures.mjs";

async function withAggregator(listSessions, run, cards = null, platform = null) {
  const directory = await mkdtemp(join(tmpdir(), "agentctrl-aggregate-"));
  const paths = resolveAgentctrlPaths(directory);
  try {
    const aggregator = new SessionAggregator({
      adapter: { listSessions },
      platform: platform ?? { readT3Sidebar: async () => cards && { stale: false, sections: [], cards } },
      stateStore: new StateStore(paths, nullLogger),
      config: defaultConfig(),
      paths,
      logger: nullLogger,
    });
    await run(aggregator, paths);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("four slots come from one ranking and the rest stay in the full list", async () => {
  const sessions = ["a", "b", "c", "d", "e"].map((id, index) => session({
    id,
    updatedAt: new Date(Date.UTC(2026, 6, 17, 12, index)).toISOString(),
  }));
  await withAggregator(async () => sessions, async (aggregator, paths) => {
    const result = await aggregator.refresh();
    assert.deepEqual(result.slots.map((item) => item.session.id), ["e", "d", "c", "b"]);
    assert.equal(result.all.length, 5);
    assert.deepEqual((await new StateStore(paths, nullLogger).load()).slotIds, ["e", "d", "c", "b"]);
  });
});

test("the keys still get their threads when the slot assignment cannot be saved", async () => {
  await withAggregator(async () => [session({ id: "shown" })], async (aggregator, paths) => {
    await mkdir(`${paths.stateFile}.${process.pid}.tmp`);
    assert.deepEqual((await aggregator.refresh()).slots.map((item) => item.session.id), ["shown"]);
  });
});

test("concurrent refreshes share work and a key press uses the assignment the keys show", async () => {
  let calls = 0;
  let current = [session({ id: "shown", state: "waiting" })];
  await withAggregator(async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return current;
  }, async (aggregator) => {
    const [first, second] = await Promise.all([aggregator.refresh(), aggregator.refresh()]);
    assert.equal(calls, 1);
    assert.strictEqual(first, second);
    current = [session({ id: "newer", state: "waiting" })];
    assert.equal((await aggregator.getSlot(1)).id, "shown");
    assert.equal(calls, 1);
    await assert.rejects(aggregator.getSlot(2), (error) => error.code === "NOT_FOUND");
  });
});

test("the keys come from the sidebar without asking T3's server", async () => {
  const card = { title: "Session one", project: "repo", environment: "PC", status: "Working", pinned: false, active: true, projectIcon: null, providerIcon: null };
  let calls = 0;
  await withAggregator(async () => {
    calls += 1;
    return [session({ id: "local" }), session({ id: "fifth", title: "Below the keys" })];
  }, async (aggregator) => {
    const [slot] = (await aggregator.refreshSlots()).slots;
    assert.equal(slot.session.state, "running");
    assert.equal(await aggregator.find(slot.session.id), slot.session);
    assert.equal(calls, 0);
    assert.equal((await aggregator.find("fifth")).title, "Below the keys", "a thread id still finds threads without a key");
  }, [card]);
});

test("without a sidebar the keys come from T3's server", async () => {
  await withAggregator(async () => [session({ id: "local" })], async (aggregator) => {
    assert.deepEqual((await aggregator.refreshSlots()).slots.map((item) => item.session.id), ["local"]);
  });
});

test("opening by id uses the list the keys were drawn from and only asks T3 for unknown ids", async () => {
  let calls = 0;
  await withAggregator(async () => {
    calls += 1;
    return [session({ id: "shown" })];
  }, async (aggregator) => {
    await aggregator.refresh();
    assert.equal((await aggregator.find("shown")).id, "shown");
    assert.equal(calls, 1);
    await assert.rejects(aggregator.find("gone"), (error) => error.code === "NOT_FOUND");
    assert.equal(calls, 2);
  });
});

/** T3's sidebar with one thread per section, whose groups start collapsed. */
function fakeSidebar() {
  const sections = new Map([["inbox", true], ["working", true], ["group:Docs refresh", false], ["group:Setup", false]]);
  const card = (title) => ({ title, project: "repo", environment: "PC", status: null, pinned: false, active: false, projectIcon: null, providerIcon: null });
  return {
    sections,
    readT3Sidebar: async (_count, section) => ({
      stale: false,
      sections: [...sections].map(([id, expanded]) => ({ id, name: id, count: 1, expanded })),
      cards: sections.get(section) ? [card(`in ${section}`)] : [],
    }),
    setT3Section: async (id, expanded) => {
      if (!sections.has(id)) return { found: false, changed: false };
      const changed = sections.get(id) !== expanded;
      sections.set(id, expanded);
      return { found: true, changed };
    },
  };
}

test("the keys follow the chosen section, and only sections agentctrl expanded are collapsed again", async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    const shown = async () => {
      const { section, slots } = await aggregator.refreshSlots();
      return [section, slots.map((slot) => slot.session.title)];
    };
    assert.deepEqual(await shown(), ["inbox", ["in inbox"]]);
    await aggregator.selectSection("group:Docs refresh");
    assert.deepEqual(await shown(), ["group:Docs refresh", ["in group:Docs refresh"]]);
    await aggregator.selectSection("group:Setup");
    assert.deepEqual([sidebar.sections.get("group:Docs refresh"), sidebar.sections.get("group:Setup")], [false, true]);
    await aggregator.selectSection("working");
    await aggregator.selectSection("inbox");
    assert.deepEqual([sidebar.sections.get("group:Setup"), sidebar.sections.get("working")], [false, true]);
    assert.deepEqual(await shown(), ["inbox", ["in inbox"]]);
  }, null, sidebar);
});

test("the keys keep their section and threads while T3 hides its thread list", async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    await aggregator.selectSection("group:Setup");
    const before = await aggregator.refreshSlots();
    const read = sidebar.readT3Sidebar;
    // A helper that started on such a page has no earlier list to repeat.
    sidebar.readT3Sidebar = async () => ({ stale: true, sections: [], cards: [] });
    assert.deepEqual([before.stale, (await aggregator.refreshSlots()).stale], [false, true]);
    sidebar.readT3Sidebar = read;
    const after = await aggregator.refreshSlots();
    assert.deepEqual([after.stale, after.section, after.slots], [false, "group:Setup", before.slots]);
  }, null, sidebar);
});

test("the keys return to the inbox when their section closes or disappears in T3", async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    await aggregator.selectSection("group:Setup");
    sidebar.sections.set("group:Setup", false);
    assert.equal((await aggregator.refreshSlots()).section, "inbox");
    await aggregator.selectSection("working");
    sidebar.sections.delete("working");
    const result = await aggregator.refreshSlots();
    assert.deepEqual([result.section, result.slots[0].session.title], ["inbox", "in inbox"]);
    await assert.rejects(aggregator.selectSection("working"), (error) => error.code === "NOT_FOUND");
  }, null, sidebar);
});

for (const [cause, found] of [["T3 hid its list", false], ["T3 ignored the request", true]]) test(`a group left open because ${cause} is collapsed on the next read`, async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    await aggregator.selectSection("group:Setup");
    const { setT3Section } = sidebar;
    sidebar.setT3Section = async () => ({ found, changed: found });
    await aggregator.selectSection("inbox");
    sidebar.setT3Section = setT3Section;
    assert.equal(sidebar.sections.get("group:Setup"), true);
    await aggregator.refreshSlots();
    assert.equal(sidebar.sections.get("group:Setup"), false);
  }, null, sidebar);
});

test("a group T3 expanded for a request that failed is collapsed again", async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    await aggregator.refreshSlots();
    const { setT3Section } = sidebar;
    sidebar.setT3Section = async (...request) => {
      await setT3Section(...request);
      throw new Error("timed out");
    };
    await assert.rejects(aggregator.selectSection("group:Setup"));
    sidebar.setT3Section = setT3Section;
    assert.equal((await aggregator.refreshSlots()).section, "inbox");
    assert.equal(sidebar.sections.get("group:Setup"), false);
  }, null, sidebar);
});

test("a section change keeps the drawn keys working but never brings the old section back", async () => {
  const sidebar = fakeSidebar();
  await withAggregator(async () => [], async (aggregator) => {
    const [drawn] = (await aggregator.refreshSlots()).slots;
    const read = sidebar.readT3Sidebar;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    sidebar.readT3Sidebar = async (...request) => {
      const answer = await read(...request);
      await held;
      return answer;
    };
    const old = aggregator.refreshSlots();
    sidebar.readT3Sidebar = read;
    await aggregator.selectSection("working");
    assert.equal(await aggregator.find(drawn.session.id), drawn.session, "a key still showing the inbox opens its thread");
    const next = aggregator.refreshSlots();
    release();
    assert.deepEqual([(await old).section, (await next).section], ["inbox", "working"]);
    assert.equal((await aggregator.getSlot(1)).title, "in working");
  }, null, sidebar);
});
