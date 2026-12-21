import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BOTS_KEY,
  BotStore,
  DEFAULT_BOT_ID,
  LEADER_KEY,
  MEMORY_KEY,
  SETTINGS_KEY,
  TASKS_KEY,
  normalizeBot,
  normalizeMemory,
  normalizeTask,
} from "../src/bot/store.ts";
import {
  MEMORY_SHARED_KEY,
  MEMORY_VERSION,
  MEMORY_VERSION_KEY,
  memoryBotKey,
  normalizeObservation,
} from "../src/bot/memory.ts";
import type { BotTask, MemoryObservation } from "../src/bot/types.ts";
import { MemoryKV } from "./helpers.ts";

function makeTask(id: string, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id,
    botId: "default",
    title: `Task ${id}`,
    goal: `Goal ${id}`,
    status: "queued",
    createdAt: 1,
    updatedAt: 1,
    attempts: 0,
    ...overrides,
  };
}

// ----- bots ----------------------------------------------------------------

test("bots round-trip and malformed entries are dropped", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  assert.deepEqual(await store.readBots(), []);

  await store.writeBots([
    {
      id: "default",
      name: "Muse",
      model: "opencode/big-pickle",
      system: "Be brief.",
      color: "#7c9cff",
      icon: "spark",
      sessionID: "ses_1",
      createdAt: 10,
      updatedAt: 20,
    },
    { id: "" } as never,
    "garbage" as never,
    { id: "default", name: "duplicate" } as never,
    { id: "b_work", name: "  ", model: 5 } as never,
  ]);
  const bots = await store.readBots();
  assert.deepEqual(bots, [
    {
      id: "default",
      name: "Muse",
      model: "opencode/big-pickle",
      system: "Be brief.",
      color: "#7c9cff",
      icon: "spark",
      sessionID: "ses_1",
      createdAt: 10,
      updatedAt: 20,
    },
    {
      id: "b_work",
      name: "b_work",
      model: null,
      system: null,
      color: null,
      icon: null,
      sessionID: null,
      createdAt: 0,
      updatedAt: 0,
    },
  ]);
  assert.deepEqual(await store.readBots(), bots);
  assert.deepEqual(JSON.parse(JSON.stringify(kv.data.get(BOTS_KEY))), bots);
});

test("bots normalize and persist the optional icon", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await kv.set(BOTS_KEY, [
    { id: "b_legacy", name: "Legacy", createdAt: 1, updatedAt: 1 },
    { id: "b_icon", name: "Icon", icon: "  bolt  ", createdAt: 2, updatedAt: 2 },
    { id: "b_bad", name: "Bad", icon: 42, createdAt: 3, updatedAt: 3 },
  ]);
  const bots = await store.readBots();
  assert.deepEqual(
    bots.map((bot) => [bot.id, bot.icon]),
    [
      ["b_legacy", null],
      ["b_icon", "bolt"],
      ["b_bad", null],
    ],
  );
  assert.equal(normalizeBot({ id: "x", icon: "   " })?.icon, null);
  await store.writeBots(bots);
  const stored = JSON.parse(JSON.stringify(kv.data.get(BOTS_KEY))) as Array<{ icon: unknown }>;
  assert.deepEqual(stored.map((bot) => bot.icon), [null, "bolt", null]);
});

// ----- settings ------------------------------------------------------------

test("settings store only notify, paused and activeBotId", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  assert.deepEqual(await store.readSettings(), {});

  await store.writeSettings({ notify: false, paused: true, activeBotId: "b_x" });
  assert.deepEqual(await store.readSettings(), { notify: false, paused: true, activeBotId: "b_x" });
  assert.deepEqual(Object.keys(kv.data.get(SETTINGS_KEY) as object).sort(), ["activeBotId", "notify", "paused"]);

  await kv.set(SETTINGS_KEY, { notify: "yes", paused: 1, activeBotId: 42 });
  assert.deepEqual(await store.readSettings(), {});
});

// ----- tasks ---------------------------------------------------------------

test("tasks save, list, get and upsert (botId defaults to default)", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  assert.deepEqual(await store.listTasks(), []);
  assert.equal(await store.getTask("missing"), null);

  await store.saveTasks([
    makeTask("a"),
    makeTask("b", { botId: "b_work", status: "running", startedAt: 10 }),
  ]);
  const tasks = await store.listTasks();
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].botId, "default");
  assert.equal(tasks[1].botId, "b_work");
  assert.equal(tasks[1].status, "running");
  assert.equal(tasks[1].startedAt, 10);
  assert.equal((await store.getTask("b"))?.title, "Task b");

  await store.upsertTask(makeTask("b", { botId: "b_work", status: "done", result: "ok" }));
  assert.equal((await store.getTask("b"))?.status, "done");
  assert.equal((await store.listTasks()).length, 2);

  await store.upsertTask(makeTask("c"));
  assert.deepEqual((await store.listTasks()).map((task) => task.id), ["a", "b", "c"]);

  const legacy = { id: "old", title: "Old", goal: "g", status: "done" };
  const normalized = normalizeTask(legacy);
  assert.equal(normalized?.botId, "default");
  assert.equal(normalizeTask({ id: "x", title: "t", goal: "g", status: "weird" }), null);
});

test("normalizeTask preserves delegation lineage (fromBotId/parentTaskId) and drops blanks", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  const normalized = normalizeTask({
    id: "t_delegated",
    botId: "b_worker",
    title: "Delegated",
    goal: "Research",
    status: "running",
    createdAt: 1,
    updatedAt: 2,
    fromBotId: "  b_caller  ",
    parentTaskId: "  t_parent  ",
  });
  assert.equal(normalized?.fromBotId, "b_caller");
  assert.equal(normalized?.parentTaskId, "t_parent");

  const blank = normalizeTask({
    id: "t_plain",
    botId: "default",
    title: "Plain",
    goal: "g",
    status: "queued",
    createdAt: 1,
    updatedAt: 1,
    fromBotId: "   ",
    parentTaskId: "",
  });
  assert.equal(blank?.fromBotId, undefined);
  assert.equal(blank?.parentTaskId, undefined);
  assert.equal("fromBotId" in (blank ?? {}), false);
  assert.equal("parentTaskId" in (blank ?? {}), false);

  await store.saveTasks([normalized!, makeTask("b_plain")]);
  const stored = await store.listTasks();
  assert.equal(stored[0].fromBotId, "b_caller");
  assert.equal(stored[0].parentTaskId, "t_parent");
  assert.equal(stored[1].fromBotId, undefined);
  assert.equal((await store.getTask("t_delegated"))?.parentTaskId, "t_parent");
});

test("stored tasks are JSON-safe and malformed entries are ignored", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await store.saveTasks([
    makeTask("a", { status: "failed", error: "boom", finishedAt: 5, lastModel: "opencode-go/model-a" }),
    { broken: true } as unknown as BotTask,
    makeTask("a", { title: "duplicate id" }),
    makeTask("b"),
  ]);
  const stored = kv.data.get(TASKS_KEY) as unknown[];
  assert.equal(stored.length, 2);
  for (const entry of stored) {
    for (const value of Object.values(entry as Record<string, unknown>)) {
      assert.notEqual(value, undefined);
    }
  }
  const tasks = await store.listTasks();
  assert.deepEqual(tasks.map((task) => task.id), ["a", "b"]);

  await kv.set(TASKS_KEY, { not: "an array" });
  assert.deepEqual(await store.listTasks(), []);
});

test("pruneTasks drops the oldest terminal tasks and keeps active ones", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await store.saveTasks([
    makeTask("done-old", { status: "done", finishedAt: 100 }),
    makeTask("failed-mid", { status: "failed", finishedAt: 200 }),
    makeTask("cancelled-new", { status: "cancelled", finishedAt: 300 }),
    makeTask("queued-old", { createdAt: 1 }),
    makeTask("running", { status: "running", startedAt: 150 }),
    makeTask("scheduled", { status: "scheduled", routine: { everyMs: 1000, nextRunAt: 5000 } }),
  ]);

  const kept = await store.pruneTasks(4);
  assert.deepEqual(
    kept.map((task) => task.id),
    ["cancelled-new", "queued-old", "running", "scheduled"],
  );
  assert.equal((await store.listTasks()).length, 4);
  assert.equal(await store.getTask("done-old"), null);

  const keptAgain = await store.pruneTasks(1);
  assert.deepEqual(
    keptAgain.map((task) => task.id),
    ["queued-old", "running", "scheduled"],
  );
});

// ----- memory buckets (v0.3) ----------------------------------------------

function obs(id: string, overrides: Partial<MemoryObservation> = {}): MemoryObservation {
  return {
    id,
    scope: "bot",
    kind: "note",
    title: `Title ${id}`,
    content: `Content ${id}`,
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    duplicates: 0,
    hash: "hash",
    ...overrides,
  };
}

test("memory buckets read/write per bot and shared, defaulting to empty", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  assert.deepEqual(await store.readMemoryBucket("bot", "default"), []);
  assert.deepEqual(await store.readMemoryBucket("shared"), []);
  assert.equal(await store.readMemoryVersion(), 0);

  await store.writeMemoryBucket("bot", "default", [
    obs("mem_a", { hash: "ha" }),
    obs("mem_b", { scope: "shared", hash: "hb" }), // bucket scope wins on write
    { id: "bad" } as never,
    obs("mem_a", { title: "duplicate id" }),
  ]);
  await store.writeMemoryBucket("bot", "b_work", [obs("mem_c", { hash: "hc" })]);
  await store.writeMemoryBucket("shared", undefined, [obs("mem_s", { scope: "shared", hash: "hs" })]);

  const def = await store.readMemoryBucket("bot", "default");
  assert.deepEqual(def.map((o) => o.id), ["mem_a", "mem_b"]);
  assert.equal(def[0].title, "Title mem_a");
  assert.equal(def[1].scope, "bot");
  assert.equal((await store.readMemoryBucket("bot", "b_work")).length, 1);
  const shared = await store.readMemoryBucket("shared");
  assert.deepEqual(shared.map((o) => [o.id, o.scope]), [["mem_s", "shared"]]);
  // A shared observation stored with scope bot still reads as shared.
  await store.writeMemoryBucket("shared", undefined, [obs("mem_x")]);
  assert.equal((await store.readMemoryBucket("shared"))[0].scope, "shared");

  await store.removeMemoryBucket("bot", "b_work");
  assert.deepEqual(await store.readMemoryBucket("bot", "b_work"), []);
  await store.removeMemoryBucket("shared");
  assert.deepEqual(await store.readMemoryBucket("shared"), []);
});

test("normalizeObservation is defensive and fail-closed", () => {
  assert.equal(normalizeObservation(null), null);
  assert.equal(normalizeObservation({ content: "no id" }), null);
  assert.equal(normalizeObservation({ id: "mem_1", content: "   " }), null);
  const fixed = normalizeObservation({
    id: "mem_1",
    kind: "weird",
    scope: "elsewhere",
    title: "",
    content: "  <private>secret</private> hello  ",
    revision: 0,
    duplicates: -2,
    hash: "ignored",
    pinned: "yes",
    source: { type: "engram", observationId: 7 },
  });
  assert.ok(fixed);
  assert.equal(fixed.kind, "note");
  assert.equal(fixed.scope, "bot");
  assert.equal(fixed.content, "[redacted] hello");
  assert.equal(fixed.title, "[redacted] hello");
  assert.equal(fixed.revision, 1);
  assert.equal(fixed.duplicates, 0);
  assert.equal(fixed.pinned, undefined);
  assert.notEqual(fixed.hash, "ignored");
  assert.deepEqual(fixed.source, { type: "engram" });
});

test("legacy memory helpers still normalize old v0.1/v0.2 shapes", () => {
  assert.deepEqual(normalizeMemory([{ at: 1, text: "old note" }, { at: 2, text: " " }]), {
    default: [{ at: 1, text: "old note" }],
  });
  assert.deepEqual(normalizeMemory("garbage"), {});
});

// ----- leader lease --------------------------------------------------------

test("leader lease round-trips", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  assert.equal(await store.readLeader(), null);
  await store.writeLeader({ id: "inst_a", until: 1234 });
  assert.deepEqual(await store.readLeader(), { id: "inst_a", until: 1234 });
  assert.deepEqual(kv.data.get(LEADER_KEY), { id: "inst_a", until: 1234 });
  await kv.set(LEADER_KEY, { id: 42, until: "soon" });
  assert.equal(await store.readLeader(), null);
});

// ----- migration -----------------------------------------------------------

test("migrate creates a default bot from v0.1 settings and assigns legacy tasks/memory", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  // v0.1 storage: settings with name/model, tasks without botId, memory array.
  await kv.set(SETTINGS_KEY, { name: "OldName", model: "opencode-go/legacy", notify: false, paused: true });
  await kv.set(TASKS_KEY, [
    { id: "t1", title: "Old done", goal: "g", status: "done", createdAt: 1, updatedAt: 2, attempts: 1, result: "r" },
    { id: "t2", title: "Old done routine", goal: "g2", status: "done", createdAt: 3, updatedAt: 4, attempts: 2, routine: { everyMs: 1000, nextRunAt: 99 } },
  ]);
  await kv.set(MEMORY_KEY, [{ at: 5, text: "legacy note" }, { at: 6, text: "second" }]);

  await store.migrate({ name: "OptionName", model: "opencode/option", notify: true, now: 500 });

  const bots = await store.readBots();
  assert.deepEqual(bots, [
    {
      id: "default",
      name: "OldName",
      model: "opencode-go/legacy",
      system: null,
      color: null,
      icon: null,
      sessionID: null,
      createdAt: 500,
      updatedAt: 500,
    },
  ]);
  const tasks = await store.listTasks();
  assert.deepEqual(tasks.map((task) => task.botId), ["default", "default"]);
  assert.equal(tasks[0].result, "r");
  assert.deepEqual(tasks[1].routine, { everyMs: 1000, nextRunAt: 99 });

  // Legacy array memory migrates to observations for the default bot.
  const defaultMemory = await store.readMemoryBucket("bot", "default");
  assert.equal(defaultMemory.length, 2);
  assert.deepEqual(
    defaultMemory.map((o) => ({
      scope: o.scope,
      kind: o.kind,
      title: o.title,
      content: o.content,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      revision: o.revision,
      duplicates: o.duplicates,
      source: o.source,
    })),
    [
      { scope: "bot", kind: "note", title: "legacy note", content: "legacy note", createdAt: 5, updatedAt: 5, revision: 1, duplicates: 0, source: { type: "import" } },
      { scope: "bot", kind: "note", title: "second", content: "second", createdAt: 6, updatedAt: 6, revision: 1, duplicates: 0, source: { type: "import" } },
    ],
  );
  assert.ok(defaultMemory[0].id.startsWith("mem_"));
  assert.equal(await store.readMemoryVersion(), MEMORY_VERSION);
  assert.deepEqual(await store.readMemoryBucket("shared"), []);
  // The legacy key is left in place (ignored from now on) for crash safety.
  assert.deepEqual(kv.data.get(MEMORY_KEY), [{ at: 5, text: "legacy note" }, { at: 6, text: "second" }]);
  const settings = await store.readSettings();
  assert.deepEqual(settings, { notify: false, paused: true, activeBotId: "default" });
  const rawSettings = kv.data.get(SETTINGS_KEY) as Record<string, unknown>;
  assert.deepEqual(Object.keys(rawSettings).sort(), ["activeBotId", "notify", "paused"]);
});

test("migrate seeds defaults from options when no old settings exist", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await store.migrate({ name: "Muse", model: "opencode/big-pickle", notify: false, now: 42 });
  const bots = await store.readBots();
  assert.equal(bots.length, 1);
  assert.equal(bots[0].id, DEFAULT_BOT_ID);
  assert.equal(bots[0].name, "Muse");
  assert.equal(bots[0].model, "opencode/big-pickle");
  assert.equal(bots[0].createdAt, 42);
  assert.deepEqual(await store.readSettings(), { notify: false, paused: false, activeBotId: "default" });
  assert.deepEqual(await store.readMemoryBucket("bot", "default"), []);
  assert.deepEqual(await store.readMemoryBucket("shared"), []);
  assert.deepEqual(kv.data.get(MEMORY_SHARED_KEY), []);
  assert.equal(kv.data.get(MEMORY_VERSION_KEY), MEMORY_VERSION);
  assert.deepEqual(await store.listTasks(), []);
});

test("migrate keeps existing bots, normalizes empty bot lists and invalid active ids", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);

  // Existing v0.2 bots are preserved; stale activeBotId falls back to default/first.
  await store.writeBots([
    { id: "b_x", name: "X", model: null, system: null, color: null, icon: null, sessionID: null, createdAt: 1, updatedAt: 1 },
    { id: "default", name: "D", model: null, system: null, color: null, icon: null, sessionID: null, createdAt: 2, updatedAt: 2 },
  ]);
  await store.writeSettings({ notify: true, paused: false, activeBotId: "gone" });
  await store.migrate({ name: "Bot", model: null, notify: true, now: 10 });
  assert.equal((await store.readBots()).length, 2);
  assert.equal((await store.readSettings()).activeBotId, "default");

  // Empty bots array gets a default bot; activeBotId follows.
  await kv.set(BOTS_KEY, []);
  await kv.set(SETTINGS_KEY, { notify: true, paused: true, activeBotId: "b_x" });
  await store.migrate({ name: "Fresh", model: null, notify: true, now: 20 });
  const bots = await store.readBots();
  assert.equal(bots.length, 1);
  assert.equal(bots[0].id, "default");
  assert.equal(bots[0].name, "Fresh");
  assert.deepEqual(await store.readSettings(), { notify: true, paused: true, activeBotId: "default" });

  // Already-normalized storage is left byte-identical (no rewrite).
  const before = JSON.stringify([...kv.data.entries()]);
  await store.migrate({ name: "Ignored", model: "ignored/model", notify: false, now: 999 });
  assert.equal(JSON.stringify([...kv.data.entries()]), before);
});

test("migrate converts the v0.2 memory map per bot into v0.3 observation buckets", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await kv.set(MEMORY_KEY, {
    default: [{ at: 10, text: "  User prefers dark mode  " }, { at: 11, text: "<private>token</private> visible" }, { at: 12, text: "   " }],
    b_work: [{ at: 20, text: "Work uses Jira" }],
  });
  await store.migrate({ name: "Bot", model: null, notify: true, now: 100 });

  const def = await store.readMemoryBucket("bot", "default");
  assert.equal(def.length, 2);
  assert.deepEqual(def.map((o) => o.content), ["User prefers dark mode", "[redacted] visible"]);
  assert.equal(def[0].kind, "note");
  assert.equal(def[0].scope, "bot");
  assert.equal(def[0].createdAt, 10);
  assert.deepEqual(def[0].source, { type: "import" });
  const work = await store.readMemoryBucket("bot", "b_work");
  assert.deepEqual(work.map((o) => o.content), ["Work uses Jira"]);
  assert.equal(await store.readMemoryVersion(), MEMORY_VERSION);
  assert.deepEqual(await store.readMemoryBucket("shared"), []);
  // Legacy key untouched; ids unique.
  assert.ok(kv.data.has(MEMORY_KEY));
  assert.notEqual(def[0].id, def[1].id);

  // Idempotent: a second migrate (e.g. another location booting) changes nothing.
  const before = JSON.stringify([...kv.data.entries()]);
  await store.migrate({ name: "Other", model: "x/y", notify: false, now: 999 });
  assert.equal(JSON.stringify([...kv.data.entries()]), before);
});

test("migrate never clobbers existing v0.3 buckets and migrates the rest", async () => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await store.writeMemoryBucket("bot", "default", [obs("mem_keep", { content: "Already migrated", title: "Kept", hash: "h" })]);
  await kv.set(MEMORY_KEY, { default: [{ at: 1, text: "old default note" }], b_work: [{ at: 2, text: "old work note" }] });
  await store.migrate({ name: "Bot", model: null, notify: true, now: 50 });
  assert.deepEqual((await store.readMemoryBucket("bot", "default")).map((o) => o.id), ["mem_keep"]);
  assert.deepEqual((await store.readMemoryBucket("bot", "b_work")).map((o) => o.content), ["old work note"]);
  assert.equal(await store.readMemoryVersion(), MEMORY_VERSION);
  assert.ok(kv.data.has(memoryBotKey("default")));
});
