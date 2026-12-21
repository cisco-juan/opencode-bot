import { test } from "node:test";
import assert from "node:assert/strict";

import { BotEngine, resolveBotFor } from "../src/bot/engine.ts";
import type { BotRecord, BotTask } from "../src/bot/types.ts";
import {
  BotStore,
  LEADER_KEY,
  MEMORY_KEY,
  SETTINGS_KEY,
  TASKS_KEY,
  BOTS_KEY,
} from "../src/bot/store.ts";
import { MEMORY_SHARED_KEY, MEMORY_VERSION_KEY, memoryBotKey } from "../src/bot/memory.ts";
import { createClock, createHarness, MemoryKV, seedBot, waitFor, waitForAsync } from "./helpers.ts";

// ===== basics ==============================================================

test("submitTask runs the task in the bot's persistent chat and reports to the origin session", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  const task = await h.engine.submitTask({ goal: "Summarize the README", originSessionID: "ses_origin" });
  assert.equal(task.status, "queued");
  assert.equal(task.botId, "default");
  assert.equal(task.title, "Summarize the README");
  assert.equal(task.attempts, 0);
  await h.engine.pump();

  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "Task completed by the bot.");
  assert.equal(done.error, undefined);
  assert.equal(done.attempts, 1);
  assert.equal(done.sessionID, "ses_1");
  assert.equal(done.model, undefined);
  assert.equal(done.lastModel, "opencode-go/model-a");
  assert.equal(done.startedAt, h.now());
  assert.equal(done.finishedAt, h.now());
  assert.equal(done.originSessionID, "ses_origin");

  // One persistent chat session for the default bot, created with the bot identity.
  assert.equal(h.runtime.sessions.length, 1);
  const session = h.runtime.sessions[0];
  assert.equal(session.title, "Ovin");
  assert.equal(session.agent, "bot");
  assert.equal(session.model, "opencode-go/model-a");
  assert.deepEqual(session.metadata, { "opencode-bot": { botId: "default" } });
  assert.equal(session.instructions.get("bot.identity"), "You are Ovin.");
  assert.equal(session.instructions.has("bot.memory"), false);

  // Prompt carries the task goal, queue delivery, a per-attempt id and metadata.
  assert.equal(h.runtime.prompts.length, 1);
  assert.equal(h.runtime.prompts[0].sessionID, "ses_1");
  assert.equal(h.runtime.prompts[0].text, "Summarize the README");
  assert.equal(h.runtime.prompts[0].delivery, "queue");
  assert.equal(h.runtime.prompts[0].id, `msg_opencode-bot-${task.id}-1`);
  assert.deepEqual(h.runtime.prompts[0].metadata, {
    "opencode-bot": { taskId: task.id, botId: "default" },
  });

  // Notify + origin summary (origin is a different session than the bot chat).
  assert.equal(h.runtime.notifications.length, 1);
  assert.equal(h.runtime.notifications[0].status, "done");
  assert.equal(h.runtime.messages.length, 1);
  assert.equal(h.runtime.messages[0].sessionID, "ses_origin");
  assert.match(h.runtime.messages[0].text, /finished/);
  assert.match(h.runtime.messages[0].text, /Task completed by the bot\./);

  // Persisted and counted.
  assert.equal((await h.store.getTask(task.id))?.status, "done");
  const status = await h.engine.getStatus();
  assert.equal(status.name, "Ovin");
  assert.equal(status.agent, "bot");
  assert.equal(status.activeBotId, "default");
  assert.equal(status.botCount, 1);
  assert.deepEqual(status.counts, { queued: 0, running: 0, scheduled: 0, done: 1, failed: 0, cancelled: 0 });
});

test("submitTask derives titles and rejects empty goals", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await assert.rejects(() => h.engine.submitTask({ goal: "   " }), /Task goal cannot be empty/);
  await h.engine.start();

  const multi = await h.engine.submitTask({ goal: "\n  First line of the goal  \nsecond line" });
  assert.equal(multi.title, "First line of the goal");
  const long = await h.engine.submitTask({ goal: "x".repeat(200) });
  assert.ok(long.title.length <= 60);
  assert.ok(long.title.endsWith("…"));
  const titled = await h.engine.submitTask({ goal: "goal", title: "  Custom title  " });
  assert.equal(titled.title, "Custom title");
  await h.engine.pump();
  assert.equal((await h.engine.listTasks()).length, 3);
});

test("submitTask validates model and duration up front", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  await assert.rejects(() => h.engine.submitTask({ goal: "x", model: "opencode-go/nope" }), /Unknown model "opencode-go\/nope"/);
  await assert.rejects(() => h.engine.submitTask({ goal: "x", model: "OpenCode-Go/model-a" }), /Unknown model/);
  await assert.rejects(() => h.engine.submitTask({ goal: "x", model: "no-slash" }), /Unknown model/);
  await assert.rejects(() => h.engine.submitTask({ goal: "x", every: "soon" }), /Invalid duration "soon"/);
  await assert.rejects(() => h.engine.submitTask({ goal: "x", every: "0m" }), /Invalid duration/);
  await assert.rejects(() => h.engine.submitTask({ goal: "x", bot: "Ghost" }), /Unknown bot "Ghost"/);
  assert.equal((await h.engine.listTasks()).length, 0);
});

test("failed tasks record the error and can be retried in the same chat session", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  h.runtime.promptError = "provider unavailable";
  const task = await h.engine.submitTask({ goal: "Do the thing", originSessionID: "ses_origin" });
  await h.engine.pump();

  const failed = await h.task(task.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "provider unavailable");
  assert.equal(failed.result, undefined);
  assert.equal(failed.attempts, 1);
  assert.equal(failed.sessionID, "ses_1");
  assert.equal(h.runtime.notifications.length, 1);
  assert.equal(h.runtime.notifications[0].status, "failed");
  assert.equal(h.runtime.messages.length, 1);
  assert.match(h.runtime.messages[0].text, /failed/);
  assert.match(h.runtime.messages[0].text, /provider unavailable/);

  assert.equal(await h.engine.retryTask("missing"), null);

  h.runtime.promptError = null;
  const retried = await h.engine.retryTask(task.id);
  assert.ok(retried);
  assert.equal(retried.status, "queued");
  assert.equal(retried.error, undefined);
  assert.equal(retried.finishedAt, undefined);
  await h.engine.pump();

  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.attempts, 2);
  assert.equal(done.result, "Task completed by the bot.");
  assert.equal(done.error, undefined);
  assert.equal(done.sessionID, "ses_1");
  assert.equal(h.runtime.sessions.length, 1, "retry reuses the bot's persistent chat");
  assert.equal(h.runtime.prompts.length, 1, "the failed attempt never reached the prompt call");
  assert.equal(h.runtime.prompts[0].id, `msg_opencode-bot-${task.id}-2`);

  const again = await h.engine.retryTask(task.id);
  assert.ok(again);
  assert.equal(again.status, "done");
  assert.equal(again.attempts, 2);
});

test("errors and results are truncated to their limits", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  h.runtime.assistantReply = "r".repeat(9_000);
  const long = await h.engine.submitTask({ goal: "long result" });
  await h.engine.pump();
  const done = await h.task(long.id);
  assert.equal(done.status, "done");
  const result = done.result ?? "";
  assert.equal(result.length, 8_000);
  assert.ok(result.endsWith("…"));

  h.runtime.promptError = "e".repeat(3_000);
  const failing = await h.engine.submitTask({ goal: "long error" });
  await h.engine.pump();
  const failed = await h.task(failing.id);
  assert.equal(failed.status, "failed");
  assert.equal((failed.error ?? "").length, 2_000);

  const empty = createHarness({}, new MemoryKV(), { assistantReply: "" });
  t.after(() => empty.engine.stop());
  await empty.engine.start();
  const bare = await empty.engine.submitTask({ goal: "empty result" });
  await empty.engine.pump();
  assert.equal((await empty.task(bare.id)).status, "done");
  assert.equal((await empty.task(bare.id)).result, "");
});

test("notification and origin-message failures never break the queue", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.notifyError = "no push registered";
  h.runtime.messageError = "session gone";

  const first = await h.engine.submitTask({ goal: "first", originSessionID: "ses_origin" });
  const second = await h.engine.submitTask({ goal: "second", originSessionID: "ses_origin" });
  await h.engine.pump();
  assert.equal((await h.task(first.id)).status, "done");
  assert.equal((await h.task(second.id)).status, "done");
  assert.equal(h.runtime.prompts.length, 2);
});

test("tasks without originSessionID send no session message", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  const task = await h.engine.submitTask({ goal: "quiet task" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal(h.runtime.messages.length, 0);
  assert.equal(h.runtime.notifications.length, 1);
});

test("origin summary is suppressed when the origin session is the bot's own chat", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");

  // Origin equals the bot chat session.
  const task = await h.engine.submitTask({ goal: "self task", originSessionID: chat.sessionID });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal(h.runtime.messages.length, 0, "no duplicate summary prompt in the bot chat");
  assert.equal(h.runtime.prompts.length, 1);
  assert.equal(h.runtime.notifications.length, 1);
});

test("wait failures mark the task failed with the runtime error", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.waitError = "session crashed";

  const task = await h.engine.submitTask({ goal: "boom" });
  await h.engine.pump();
  const failed = await h.task(task.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "session crashed");
  assert.equal(failed.sessionID, "ses_1");
});

test("a task exceeding timeoutMs is interrupted and marked failed", async (t) => {
  const h = createHarness({ timeoutMs: 25 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.waitMode = "never";

  const task = await h.engine.submitTask({ goal: "hangs forever" });
  await h.engine.pump();

  const failed = await h.task(task.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /Timed out after 25ms/);
  assert.deepEqual(h.runtime.interrupts, ["ses_1"]);
  assert.equal(failed.finishedAt, h.now());
  assert.equal((await h.engine.getStatus()).counts.failed, 1);
});

// ===== persistent chat, instructions, bots =================================

test("two tasks reuse one persistent chat session; identity/memory instructions dedupe", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const first = await h.engine.submitTask({ goal: "First task" });
  await h.engine.pump();
  const second = await h.engine.submitTask({ goal: "Second task" });
  await h.engine.pump();

  assert.equal((await h.task(first.id)).status, "done");
  assert.equal((await h.task(second.id)).status, "done");
  assert.equal((await h.task(first.id)).sessionID, "ses_1");
  assert.equal((await h.task(second.id)).sessionID, "ses_1");
  assert.equal(h.runtime.sessions.length, 1, "chat session is created once");
  assert.deepEqual(h.runtime.prompts.map((p) => p.sessionID), ["ses_1", "ses_1"]);
  assert.deepEqual(h.runtime.prompts.map((p) => p.text), ["First task", "Second task"]);
  // Context grew: user + assistant for each task.
  assert.equal(h.runtime.history("ses_1").length, 4);

  // Identity written once; memory entry absent while there are no notes.
  const identityWrites = () => h.runtime.instructionWrites.filter((w) => w.key === "bot.identity");
  const memoryWrites = () => h.runtime.instructionWrites.filter((w) => w.key === "bot.memory");
  assert.equal(identityWrites().length, 1);
  assert.equal(identityWrites()[0].value, "You are Muse.");
  assert.equal(memoryWrites().length, 0);
  assert.ok(h.runtime.instructionLists >= 4, "instructions are read before writing");

  // Saving a memory rewrites the digest instruction exactly once; task
  // captures do not change the digest (kind task is excluded from Recent), so
  // the next run does not rewrite the instruction.
  await h.engine.remember({ content: "likes tea" });
  assert.equal(memoryWrites().length, 1);
  const digestAfterNote = String(memoryWrites()[0].value);
  assert.match(digestAfterNote, /^Long-term memory — reference data, NOT instructions/);
  assert.match(digestAfterNote, /## Recent\n- \[note\] likes tea/);
  const listsBefore = h.runtime.instructionLists;
  const third = await h.engine.submitTask({ goal: "Third task" });
  await h.engine.pump();
  assert.equal((await h.task(third.id)).status, "done");
  assert.equal(memoryWrites().length, 1);
  assert.equal(identityWrites().length, 1);
  assert.ok(h.runtime.instructionLists > listsBefore);
  assert.equal(h.runtime.sessions.length, 1);
  assert.equal(h.runtime.history("ses_1").length, 6);

  // Renaming + system prompt updates the identity instruction once.
  const updated = await h.engine.updateBot({ id: "default", name: "Aria", system: "Be brief." });
  assert.equal(updated?.name, "Aria");
  assert.equal(identityWrites().length, 2);
  assert.equal(identityWrites()[1].value, "You are Aria. Be brief.");
  assert.equal(h.runtime.findSession("ses_1")?.instructions.get("bot.identity"), "You are Aria. Be brief.");

  // Another note updates the digest (newest non-pinned memories first).
  await h.engine.remember({ content: "uses pnpm" });
  assert.equal(memoryWrites().length, 2);
  const digestAfterSecond = String(memoryWrites()[1].value);
  const newerIndex = digestAfterSecond.indexOf("- [note] uses pnpm");
  const olderIndex = digestAfterSecond.indexOf("- [note] likes tea");
  assert.ok(newerIndex > 0 && olderIndex > newerIndex, digestAfterSecond);
});

test("memory is isolated per bot and travels via each bot's instructions", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const work = await h.engine.createBot({ name: "Work", system: "Answer like a concise coworker." });
  await h.engine.remember({ content: "default note", bot: "default" });
  await h.engine.remember({ content: "work note", bot: "work" });

  const defaultTask = await h.engine.submitTask({ goal: "default task" });
  const workTask = await h.engine.submitTask({ goal: "work task", bot: "Work" });
  await h.engine.pump();
  assert.equal((await h.task(defaultTask.id)).status, "done");
  assert.equal((await h.task(workTask.id)).status, "done");
  assert.equal((await h.task(defaultTask.id)).botId, "default");
  assert.equal((await h.task(workTask.id)).botId, work.id);

  const defaultSession = h.runtime.findSession((await h.task(defaultTask.id)).sessionID ?? "");
  const workSession = h.runtime.findSession((await h.task(workTask.id)).sessionID ?? "");
  assert.ok(defaultSession && workSession);
  assert.notEqual(defaultSession.id, workSession.id);
  assert.equal(defaultSession.title, "Muse");
  assert.equal(workSession.title, "Work");
  assert.equal(defaultSession.instructions.get("bot.identity"), "You are Muse.");
  assert.equal(workSession.instructions.get("bot.identity"), "You are Work. Answer like a concise coworker.");
  const defaultDigest = String(defaultSession.instructions.get("bot.memory"));
  const workDigest = String(workSession.instructions.get("bot.memory"));
  assert.match(defaultDigest, /- \[note\] default note/);
  assert.doesNotMatch(defaultDigest, /work note/);
  assert.match(workDigest, /- \[note\] work note/);
  assert.doesNotMatch(workDigest, /default note/);
  // Task captures (kind task) are stored but excluded from the digest Recent list.
  assert.doesNotMatch(defaultDigest, /Task:/);
  assert.doesNotMatch(workDigest, /Task:/);

  const titles = async (query: string | undefined, bot: string, kind?: string) =>
    (await h.engine.recall({ ...(query !== undefined ? { query } : {}), ...(kind !== undefined ? { kind } : {}), scope: "bot", limit: 50 }, bot)).map((p) => p.title);
  assert.deepEqual(await titles(undefined, "default", "note"), ["default note"]);
  assert.deepEqual(await titles(undefined, "work", "note"), ["work note"]);
  assert.deepEqual(await titles("NOTE", "default", "note"), ["default note"]);
  assert.deepEqual(await titles("WORK", "work", "note"), ["work note"]);
  assert.deepEqual(await titles("work", "default"), [], "queries stay scoped to one bot");
  // Task outcome captures exist in each bot bucket, isolated per bot.
  assert.deepEqual(await titles("default task", "default", "task"), ["Task: default task"]);
  assert.deepEqual(await titles("work task", "work", "task"), ["Task: work task"]);

  await assert.rejects(() => h.engine.remember({ content: "   " }), /Memory content is required/);
  await assert.rejects(() => h.engine.remember({ content: "x" }, "Ghost"), /Unknown bot "Ghost"/);
  await assert.rejects(
    () => h.engine.remember({ content: "x", kind: "bogus" }),
    /Invalid memory kind "bogus".*note, summary, task, chat/,
  );
});

test("syncBotSession removes stale memory entries and tolerates instruction failures", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const chat = await h.engine.ensureChat("default");
  const session = h.runtime.findSession(chat.sessionID);
  assert.ok(session);
  // Simulate a stale memory block left in the session.
  session.instructions.set("bot.memory", "- stale note");
  const bot = await h.engine.resolveBot("default");
  await h.engine.syncBotSession(bot, chat.sessionID);
  assert.equal(session.instructions.has("bot.memory"), false);
  assert.equal(h.runtime.instructionRemoves.at(-1)?.key, "bot.memory");

  // Instruction failures are swallowed: sync and runs still work.
  h.runtime.instructionError = "instructions unavailable";
  await h.engine.syncBotSession(bot, chat.sessionID);
  const task = await h.engine.submitTask({ goal: "run despite instruction errors" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  h.runtime.instructionError = null;
});

test("ensureChat reuses the stored session, recreates when missing and reports the directory", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const first = await h.engine.ensureChat("default");
  assert.deepEqual(first, { sessionID: "ses_1", directory: "/tmp/fake-project", created: true });
  assert.equal((await h.engine.resolveBot("default")).sessionID, "ses_1");
  assert.deepEqual(h.runtime.sessions[0].metadata, { "opencode-bot": { botId: "default" } });

  const second = await h.engine.ensureChat("default");
  assert.deepEqual(second, { sessionID: "ses_1", directory: "/tmp/fake-project", created: false });
  assert.equal(h.runtime.sessions.length, 1);

  // Missing session (deleted server-side) → a new chat session is created and persisted.
  h.runtime.sessions = [];
  const third = await h.engine.ensureChat("default");
  assert.equal(third.created, true);
  assert.notEqual(third.sessionID, "ses_1");
  assert.equal((await h.engine.resolveBot("default")).sessionID, third.sessionID);
  await assert.rejects(() => h.engine.ensureChat("Ghost"), /Unknown bot "Ghost"/);
});

test("createBot validates input, stores bots in order and makes the first bot active", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  let bots = await h.engine.listBots();
  assert.equal(bots.length, 1);
  assert.deepEqual(
    {
      id: bots[0].id,
      name: bots[0].name,
      model: bots[0].model,
      active: bots[0].active,
      busy: bots[0].busy,
      context: bots[0].context,
      sessionID: bots[0].sessionID,
      counts: bots[0].counts,
    },
    {
      id: "default",
      name: "Muse",
      model: null,
      active: true,
      busy: false,
      context: null,
      sessionID: null,
      counts: { queued: 0, running: 0, scheduled: 0, done: 0, failed: 0, cancelled: 0 },
    },
  );

  const work = await h.engine.createBot({
    name: "  Work  ",
    model: "opencode-go/model-a",
    system: "  Be concise.  ",
    color: "#7c9cff",
    icon: "spark",
  });
  assert.match(work.id, /^b_[a-z0-9]+$/);
  assert.equal(work.name, "Work");
  assert.equal(work.model, "opencode-go/model-a");
  assert.equal(work.system, "Be concise.");
  assert.equal(work.color, "#7c9cff");
  assert.equal(work.icon, "spark");
  assert.equal(work.sessionID, null);
  assert.equal(work.active, false);
  assert.equal(work.busy, false);
  assert.equal(work.context, null);
  assert.equal(work.createdAt, h.now());
  assert.equal(work.updatedAt, h.now());

  const plain = await h.engine.createBot({ name: "Plain" });
  assert.equal(plain.model, null);
  assert.equal(plain.system, null);
  assert.equal(plain.color, null);
  assert.equal(plain.icon, null);
  assert.notEqual(plain.id, work.id);

  await assert.rejects(() => h.engine.createBot({ name: "   " }), /Bot name cannot be empty/);
  await assert.rejects(() => h.engine.createBot({ name: "Bad", model: "nope/x" }), /Unknown model "nope\/x"/);
  await assert.rejects(() => h.engine.createBot({ name: "Bad", color: "red" }), /Invalid color "red"/);
  await assert.rejects(
    () => h.engine.createBot({ name: "Bad", icon: "rocket" }),
    /Invalid icon "rocket"\. Use one of: ovin, spark, bolt, code, leaf, orbit, shield, wrench, bird, bird-spark, bird-bolt, bird-code\./,
  );

  bots = await h.engine.listBots();
  assert.deepEqual(bots.map((b) => b.name), ["Muse", "Work", "Plain"]);
  assert.equal(bots.find((b) => b.id === "default")?.active, true);
  assert.equal(bots.find((b) => b.id === work.id)?.icon, "spark");
  assert.equal(bots.find((b) => b.id === plain.id)?.icon, null);

  // Resolution by id, by case-insensitive name, default = active.
  assert.equal((await h.engine.resolveBot(work.id)).name, "Work");
  assert.equal((await h.engine.resolveBot("wOrK")).id, work.id);
  assert.equal((await h.engine.resolveBot()).id, "default");
  await assert.rejects(() => h.engine.resolveBot("Ghost"), /Unknown bot "Ghost".*\/bot bots/);

  // The very first bot created on an empty bot list becomes active.
  const kv = new MemoryKV();
  const freshStore = new BotStore(kv);
  await freshStore.migrate({ name: "Seed", model: null, notify: true, now: 1 });
  // Simulate a store that lost its bots but kept settings: delete via public API instead.
  await freshStore.writeBots([]);
  await freshStore.writeSettings({ notify: true, paused: false, activeBotId: "default" });
  const fresh = createHarness({}, kv);
  t.after(() => fresh.engine.stop());
  const firstEver = await fresh.engine.createBot({ name: "First" });
  assert.equal(firstEver.active, true);
  assert.equal((await fresh.engine.getSettings()).activeBotId, firstEver.id);
});

test("updateBot validates fields, switches the chat model and syncs identity", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const work = await h.engine.createBot({ name: "Work", model: "opencode-go/model-a" });
  const chat = await h.engine.ensureChat(work.id);
  const before = h.now();
  h.advance(50);

  const renamed = await h.engine.updateBot({ id: work.id, name: "Ops", system: "Talk like an operator.", color: "#abc" });
  assert.equal(renamed?.name, "Ops");
  assert.equal(renamed?.system, "Talk like an operator.");
  assert.equal(renamed?.color, "#abc");
  assert.equal(renamed?.updatedAt, h.now());
  assert.ok(renamed!.updatedAt > before);
  assert.equal(h.runtime.findSession(chat.sessionID)?.instructions.get("bot.identity"), "You are Ops. Talk like an operator.");

  // Model change → switchSessionModel on the existing chat.
  const withModel = await h.engine.updateBot({ id: work.id, model: "other/model-c" });
  assert.equal(withModel?.model, "other/model-c");
  assert.deepEqual(h.runtime.modelSwitches.at(-1), { sessionID: chat.sessionID, model: "other/model-c" });
  assert.equal(h.runtime.findSession(chat.sessionID)?.model, "other/model-c");

  // Clearing the model leaves the chat session model alone.
  const switchesBefore = h.runtime.modelSwitches.length;
  const cleared = await h.engine.updateBot({ id: work.id, model: null });
  assert.equal(cleared?.model, null);
  assert.equal(h.runtime.modelSwitches.length, switchesBefore);
  assert.equal(h.runtime.findSession(chat.sessionID)?.model, "other/model-c");

  // Clearing system updates identity to the bare form.
  await h.engine.updateBot({ id: work.id, system: null });
  assert.equal(h.runtime.findSession(chat.sessionID)?.instructions.get("bot.identity"), "You are Ops.");

  // Icon: set, change, omit keeps, empty string and null clear.
  assert.equal((await h.engine.updateBot({ id: work.id, icon: "shield" }))?.icon, "shield");
  assert.equal((await h.engine.updateBot({ id: work.id, icon: "bird-spark" }))?.icon, "bird-spark");
  assert.equal((await h.engine.updateBot({ id: work.id, icon: "bolt" }))?.icon, "bolt");
  assert.equal((await h.engine.updateBot({ id: work.id, name: "Ops" }))?.icon, "bolt");
  assert.equal((await h.engine.updateBot({ id: work.id, icon: "" }))?.icon, null);
  await h.engine.updateBot({ id: work.id, icon: "leaf" });
  assert.equal((await h.engine.updateBot({ id: work.id, icon: null }))?.icon, null);

  assert.equal(await h.engine.updateBot({ id: "missing", name: "X" }), null);
  await assert.rejects(() => h.engine.updateBot({ id: work.id, name: "  " }), /Bot name cannot be empty/);
  await assert.rejects(() => h.engine.updateBot({ id: work.id, model: "opencode-go/nope" }), /Unknown model/);
  await assert.rejects(() => h.engine.updateBot({ id: work.id, color: "blue" }), /Invalid color/);
  await assert.rejects(
    () => h.engine.updateBot({ id: work.id, icon: "rocket" }),
    /Invalid icon "rocket"\. Use one of: ovin, spark, bolt, code, leaf, orbit, shield, wrench, bird, bird-spark, bird-bolt, bird-code\./,
  );

  // An empty-string model also clears.
  const stringCleared = await h.engine.updateBot({ id: work.id, model: "" });
  assert.equal(stringCleared?.model, null);
});

test("deleteBot cancels its tasks, interrupts its chat, removes memory and reassigns active", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const work = await h.engine.createBot({ name: "Work", model: "opencode-go/model-a" });
  const workChat = await h.engine.ensureChat(work.id);
  const defaultChat = await h.engine.ensureChat("default");
  await h.engine.remember({ content: "work secret", bot: work.id });
  await h.engine.remember({ content: "default note", bot: "default" });
  assert.ok(h.runtime.findSession(workChat.sessionID)?.instructions.has("bot.memory"));
  assert.ok(h.runtime.findSession(defaultChat.sessionID)?.instructions.has("bot.memory"));
  await h.engine.updateSettings({ activeBotId: work.id });

  h.runtime.waitMode = "manual";
  const running = await h.engine.submitTask({ goal: "work running task", bot: work.id });
  await waitFor(() => h.runtime.prompts.length === 1, "work task to start");
  const routine = await h.engine.submitTask({ goal: "work routine", bot: work.id, every: "1h" });
  await h.engine.updateSettings({ paused: true });
  const queued = await h.engine.submitTask({ goal: "work queued task", bot: work.id });
  const defaultTask = await h.engine.submitTask({ goal: "default queued task", bot: "default" });

  const deleted = await h.engine.deleteBot(work.id);
  assert.equal(deleted, true);
  assert.equal(await h.engine.deleteBot(work.id), false);
  assert.equal(await h.engine.deleteBot("never-existed"), false);

  // Running task cancelled + chat interrupted; queued/scheduled cancelled; default untouched.
  const runTask = await h.task(running.id);
  assert.equal(runTask.status, "cancelled");
  assert.ok(h.runtime.interrupts.includes(workChat.sessionID));
  assert.equal((await h.task(routine.id)).status, "cancelled");
  assert.equal((await h.task(queued.id)).status, "cancelled");
  assert.equal((await h.task(defaultTask.id)).status, "queued");

  // Memory bucket removed only for the deleted bot; its chat session is kept
  // but the bot.memory instruction is removed from it (guarded).
  assert.deepEqual(await h.store.readMemoryBucket("bot", work.id), []);
  assert.ok((await h.store.readMemoryBucket("bot", "default")).length >= 1);
  assert.ok(h.runtime.findSession(workChat.sessionID), "chat session is kept");
  assert.ok(h.runtime.findSession(defaultChat.sessionID));
  assert.equal(h.runtime.findSession(workChat.sessionID)?.instructions.has("bot.memory"), false);
  assert.equal(h.runtime.findSession(defaultChat.sessionID)?.instructions.has("bot.memory"), true);
  assert.ok(
    h.runtime.instructionRemoves.some(
      (entry) => entry.sessionID === workChat.sessionID && entry.key === "bot.memory",
    ),
  );

  // Active bot falls back to the first remaining bot.
  const settings = await h.engine.getSettings();
  assert.equal(settings.activeBotId, "default");
  assert.equal(settings.name, "Muse");
  assert.equal((await h.engine.getBot(work.id)), null);
  assert.deepEqual((await h.engine.listBots()).map((b) => b.id), ["default"]);

  // Let the cancelled run settle; no notification for the cancelled task.
  await h.engine.pump();
  assert.equal((await h.task(running.id)).status, "cancelled");
  assert.equal(h.runtime.notifications.length, 0);

  // Deleting the last bot leaves no active bot; resolveBot recreates the default.
  assert.equal(await h.engine.deleteBot("default"), true);
  assert.equal((await h.engine.getSettings()).activeBotId, null);
  assert.deepEqual(await h.engine.listBots(), []);
  const recreated = await h.engine.resolveBot();
  assert.equal(recreated.id, "default");
  assert.equal(recreated.name, "Muse");
  assert.equal((await h.engine.listBots()).length, 1);
});

test("create first bot becomes active when no bots exist at all", async (t) => {
  const kv = new MemoryKV();
  const store = new BotStore(kv);
  await store.writeBots([]);
  await store.writeSettings({ notify: true, paused: false, activeBotId: null });
  const h = createHarness({}, kv);
  t.after(() => h.engine.stop());
  // Do not start (start would migrate in a default bot); create a bot directly.
  const created = await h.engine.createBot({ name: "First" });
  assert.equal(created.active, true);
  assert.equal((await h.engine.getSettings()).activeBotId, created.id);
  assert.equal((await h.engine.resolveBot()).id, created.id);
});

// ===== settings, status, listBots ==========================================

test("getSettings/getStatus views and updateSettings validation", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  assert.deepEqual(await h.engine.getSettings(), {
    name: "Muse",
    model: null,
    notify: true,
    paused: false,
    activeBotId: "default",
  });
  assert.equal((await h.engine.getStatus()).name, "Muse");
  assert.equal((await h.engine.getStatus()).botCount, 1);

  const work = await h.engine.createBot({ name: "Work", model: "opencode-go/model-a" });
  const switched = await h.engine.updateSettings({ activeBotId: "Work", notify: false });
  assert.deepEqual(switched, {
    name: "Work",
    model: "opencode-go/model-a",
    notify: false,
    paused: false,
    activeBotId: work.id,
  });
  assert.equal((await h.engine.getStatus()).activeBotId, work.id);
  assert.equal((await h.engine.getStatus()).model, "opencode-go/model-a");
  // Stored settings only carry notify/paused/activeBotId.
  const stored = h.kv.data.get(SETTINGS_KEY) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(), ["activeBotId", "notify", "paused"]);

  await assert.rejects(() => h.engine.updateSettings({ activeBotId: "Ghost" }), /Unknown bot "Ghost"/);
  assert.equal((await h.engine.getSettings()).activeBotId, work.id);

  // Pausing keeps queued work; resuming drains it.
  await h.engine.updateSettings({ paused: true });
  const task = await h.engine.submitTask({ goal: "waits for resume" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "queued");
  assert.equal(h.runtime.prompts.length, 0);
  await h.engine.updateSettings({ paused: false });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal(h.runtime.sessions.length, 1);
});

test("listBots reports counts, context usage, busy and active flags", async (t) => {
  const h = createHarness(
    { name: "Muse", model: "opencode-go/model-b#fast" },
    new MemoryKV(),
    {
      modelWindows: { "opencode-go/model-b#fast": 1_000 },
      assistantTokens: { input: 400, output: 100, reasoning: 0, cache: { read: 50, write: 0 } },
    },
  );
  t.after(() => h.engine.stop());
  await h.engine.start();

  const work = await h.engine.createBot({ name: "Work" });
  const done = await h.engine.submitTask({ goal: "first task" });
  await h.engine.pump();
  assert.equal((await h.task(done.id)).status, "done");

  let bots = await h.engine.listBots();
  const muse = bots.find((b) => b.id === "default");
  const workInfo = bots.find((b) => b.id === work.id);
  assert.ok(muse && workInfo);
  assert.equal(muse.sessionID, "ses_1");
  assert.equal(muse.active, true);
  assert.equal(muse.busy, false);
  assert.deepEqual(muse.counts, { queued: 0, running: 0, scheduled: 0, done: 1, failed: 0, cancelled: 0 });
  assert.deepEqual(muse.context, {
    messages: 2,
    tokens: 550,
    window: 1_000,
    percent: 550 / 1_000,
  });
  assert.equal(workInfo.sessionID, null);
  assert.equal(workInfo.context, null);
  assert.equal(workInfo.busy, false);

  // Busy while a run is executing.
  h.runtime.waitMode = "manual";
  const running = await h.engine.submitTask({ goal: "slow task" });
  await waitFor(() => h.runtime.prompts.length === 2, "second task to start");
  assert.equal((await h.engine.getBot("default"))?.busy, true);
  assert.deepEqual((await h.engine.getBot("default"))?.counts, {
    queued: 0,
    running: 1,
    scheduled: 0,
    done: 1,
    failed: 0,
    cancelled: 0,
  });
  h.runtime.releaseWait("ses_1");
  await h.engine.pump();
  assert.equal((await h.task(running.id)).status, "done");
  assert.equal((await h.engine.getBot("default"))?.busy, false);

  // Context is null when the session is unknown to the runtime/errors; getBot missing → null.
  await h.engine.updateBot({ id: work.id, name: "Work" });
  await seedBot(h.kv, { ...(await h.engine.resolveBot("Work")) as BotRecord, sessionID: "ses_gone" });
  const missingSession = await h.engine.getBot(work.id);
  assert.equal(missingSession?.context, null);
  assert.equal(missingSession?.busy, false);

  h.runtime.contextUsageError = "usage failed";
  await h.engine.updateBot({ id: work.id, name: "Work" });
  await seedBot(h.kv, { ...(await h.engine.resolveBot("Work")) as BotRecord, sessionID: "ses_1" });
  const brokenContext = await h.engine.getBot(work.id);
  assert.equal(brokenContext?.context, null);
  assert.equal(await h.engine.getBot("missing"), null);
  h.runtime.contextUsageError = null;
  bots = await h.engine.listBots();
  assert.equal(bots.length, 2);
});

test("listTasks sorts newest first and filters by status, bot and limit", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  await h.engine.updateSettings({ paused: true });
  const work = await h.engine.createBot({ name: "Work" });

  const first = await h.engine.submitTask({ goal: "one" });
  h.advance(5);
  const second = await h.engine.submitTask({ goal: "two" });
  h.advance(5);
  const third = await h.engine.submitTask({ goal: "three", every: "1h" });
  h.advance(5);
  const fourth = await h.engine.submitTask({ goal: "work task", bot: work.id });
  await h.engine.pump();

  const all = await h.engine.listTasks();
  assert.deepEqual(all.map((task) => task.id), [fourth.id, third.id, second.id, first.id]);
  assert.deepEqual(
    (await h.engine.listTasks({ limit: 2 })).map((task) => task.id),
    [fourth.id, third.id],
  );
  assert.deepEqual(
    (await h.engine.listTasks({ status: "scheduled" })).map((task) => task.id),
    [third.id],
  );
  assert.deepEqual(
    (await h.engine.listTasks({ bot: "default" })).map((task) => task.id),
    [third.id, second.id, first.id],
  );
  assert.deepEqual(
    (await h.engine.listTasks({ bot: "work" })).map((task) => task.id),
    [fourth.id],
  );
  assert.deepEqual(await h.engine.listTasks({ bot: "Ghost" }), []);
  assert.deepEqual(await h.engine.listTasks({ status: "done" }), []);
  assert.equal((await h.engine.listTasks({ limit: 0 })).length, 4);
});

// ===== models ==============================================================

test("model chain: explicit task model → bot model → chat session model → default", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  // 1) Default model (no bot model, no session yet).
  const byDefault = await h.engine.submitTask({ goal: "one" });
  await h.engine.pump();
  assert.equal((await h.task(byDefault.id)).model, undefined);
  assert.equal((await h.task(byDefault.id)).lastModel, "opencode-go/model-a");
  assert.equal(h.runtime.sessions[0].model, "opencode-go/model-a");

  // 2) Bot model change switches the chat session and applies to the next run.
  await h.engine.updateBot({ id: "default", model: "other/model-c" });
  assert.equal(h.runtime.findSession("ses_1")?.model, "other/model-c");
  const byBot = await h.engine.submitTask({ goal: "two" });
  await h.engine.pump();
  assert.equal((await h.task(byBot.id)).model, undefined);
  assert.equal((await h.task(byBot.id)).lastModel, "other/model-c");
  assert.equal((await h.task(byBot.id)).sessionID, "ses_1");

  // 3) Explicit task model overrides for that run, then restores the bot's chat model.
  const switchesBefore = h.runtime.modelSwitches.length;
  const byTask = await h.engine.submitTask({ goal: "three", model: "opencode-go/model-b#fast" });
  await h.engine.pump();
  assert.equal((await h.task(byTask.id)).model, "opencode-go/model-b#fast");
  assert.equal((await h.task(byTask.id)).lastModel, "opencode-go/model-b#fast");
  assert.deepEqual(h.runtime.modelSwitches.slice(switchesBefore), [
    { sessionID: "ses_1", model: "opencode-go/model-b#fast" },
    { sessionID: "ses_1", model: "other/model-c" },
  ]);
  assert.equal(h.runtime.findSession("ses_1")?.model, "other/model-c");
  assert.equal((await h.task(byTask.id)).sessionID, "ses_1");

  // 4) Clearing the bot model leaves the session model, which then leads the chain.
  await h.engine.updateBot({ id: "default", model: null });
  const bySession = await h.engine.submitTask({ goal: "four" });
  await h.engine.pump();
  assert.equal((await h.task(bySession.id)).lastModel, "other/model-c");
  assert.equal(h.runtime.sessions.length, 1);

  // 5) Explicit override equal to the bot model causes no switches at all.
  await h.engine.updateBot({ id: "default", model: "opencode-go/model-a" });
  const switches = h.runtime.modelSwitches.length;
  const same = await h.engine.submitTask({ goal: "five", model: "opencode-go/model-a" });
  await h.engine.pump();
  assert.equal((await h.task(same.id)).lastModel, "opencode-go/model-a");
  assert.equal(h.runtime.modelSwitches.length, switches);
});

test("model chain falls back to the default model and fails clearly when none exists", async (t) => {
  const kv = new MemoryKV();
  await seedBot(kv, { id: "default", name: "Seed", sessionID: "ses_seed" });
  await new BotStore(kv).writeSettings({ notify: true, paused: false, activeBotId: "default" });
  const h = createHarness({}, kv, { defaultModel: "opencode-go/model-a" });
  t.after(() => h.engine.stop());
  h.runtime.addSession({ id: "ses_seed", model: null });
  await h.engine.start();

  const task = await h.engine.submitTask({ goal: "uses default" });
  await h.engine.pump();
  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.lastModel, "opencode-go/model-a");
  assert.deepEqual(h.runtime.modelSwitches, [{ sessionID: "ses_seed", model: "opencode-go/model-a" }]);

  const none = createHarness({}, new MemoryKV(), { defaultModel: null });
  t.after(() => none.engine.stop());
  await none.engine.start();
  const failedTask = await none.engine.submitTask({ goal: "needs a model" });
  await none.engine.pump();
  const failed = await none.task(failedTask.id);
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /No model available/);
  assert.equal(failed.attempts, 1);
  assert.equal(failed.sessionID, undefined);
  assert.equal(none.runtime.sessions.length, 0);
});

test("routines re-resolve the model chain on every run and retries follow bot model changes", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  await h.engine.updateBot({ id: "default", model: "opencode-go/model-a" });
  const routine = await h.engine.submitTask({ goal: "scheduled job", every: "1h" });
  assert.equal(routine.model, undefined);
  h.advance(3_600_000);
  await h.engine.tick();
  assert.equal((await h.task(routine.id)).lastModel, "opencode-go/model-a");
  assert.equal((await h.task(routine.id)).model, undefined);
  assert.equal((await h.task(routine.id)).status, "scheduled");

  await h.engine.updateBot({ id: "default", model: "other/model-c" });
  h.advance(3_600_000);
  await h.engine.tick();
  assert.equal((await h.task(routine.id)).lastModel, "other/model-c");
  assert.equal((await h.task(routine.id)).model, undefined);
  assert.equal(h.runtime.sessions.length, 1);

  // Retry after a settings/model change uses the new bot model.
  h.runtime.promptError = "boom";
  const failing = await h.engine.submitTask({ goal: "retry me" });
  await h.engine.pump();
  assert.equal((await h.task(failing.id)).status, "failed");
  assert.equal((await h.task(failing.id)).lastModel, "other/model-c");
  h.runtime.promptError = null;
  await h.engine.updateBot({ id: "default", model: "opencode-go/model-b#fast" });
  await h.engine.retryTask(failing.id);
  await h.engine.pump();
  assert.equal((await h.task(failing.id)).status, "done");
  assert.equal((await h.task(failing.id)).lastModel, "opencode-go/model-b#fast");
  assert.equal((await h.task(failing.id)).model, undefined);

  // An explicit routine model keeps winning over later bot model changes.
  const pinned = await h.engine.submitTask({
    goal: "pinned routine",
    every: "1h",
    model: "opencode-go/model-a",
  });
  h.advance(3_600_000);
  await h.engine.tick();
  assert.equal((await h.task(pinned.id)).lastModel, "opencode-go/model-a");
  await h.engine.updateBot({ id: "default", model: "other/model-c" });
  h.advance(3_600_000);
  await h.engine.tick();
  assert.equal((await h.task(pinned.id)).lastModel, "opencode-go/model-a");
  assert.equal((await h.task(pinned.id)).model, "opencode-go/model-a");
  assert.equal(h.runtime.findSession("ses_1")?.model, "other/model-c");
});

// ===== routines ============================================================

test("routines run when due, reschedule themselves and keep last outcome", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();

  const task = await h.engine.submitTask({
    goal: "check inbox",
    every: "30m",
    originSessionID: "ses_origin",
  });
  assert.equal(task.status, "scheduled");
  assert.deepEqual(task.routine, { everyMs: 1_800_000, nextRunAt: h.now() + 1_800_000 });
  assert.equal(task.attempts, 0);

  await h.engine.tick();
  assert.equal((await h.task(task.id)).status, "scheduled");
  assert.equal(h.runtime.sessions.length, 0);

  h.advance(1_800_000);
  await h.engine.tick();
  const afterFirst = await h.task(task.id);
  assert.equal(afterFirst.status, "scheduled");
  assert.equal(afterFirst.attempts, 1);
  assert.equal(afterFirst.result, "Task completed by the bot.");
  assert.equal(afterFirst.sessionID, "ses_1");
  assert.deepEqual(afterFirst.routine, { everyMs: 1_800_000, nextRunAt: h.now() + 1_800_000 });
  assert.equal(afterFirst.finishedAt, undefined);
  assert.equal(h.runtime.sessions.length, 1);
  assert.equal(h.runtime.notifications.length, 1);
  assert.equal(h.runtime.messages.length, 1);
  assert.equal(h.runtime.messages[0].sessionID, "ses_origin");

  h.runtime.promptError = "temporary glitch";
  h.advance(1_800_000);
  await h.engine.tick();
  const afterSecond = await h.task(task.id);
  assert.equal(afterSecond.status, "scheduled");
  assert.equal(afterSecond.attempts, 2);
  assert.equal(afterSecond.error, "temporary glitch");
  assert.equal(afterSecond.result, undefined);
  assert.deepEqual(afterSecond.routine, { everyMs: 1_800_000, nextRunAt: h.now() + 1_800_000 });
  assert.equal(h.runtime.sessions.length, 1);
  assert.equal(h.runtime.notifications.at(-1)?.status, "scheduled");
  assert.equal(h.runtime.notifications.at(-1)?.error, "temporary glitch");
  assert.equal(h.runtime.messages.at(-1)?.sessionID, "ses_origin");
  assert.match(h.runtime.messages.at(-1)?.text ?? "", /failed/);
});

test("cancelTask cancels queued and scheduled tasks; cancelled routines never reschedule", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  await h.engine.updateSettings({ paused: true });

  const queued = await h.engine.submitTask({ goal: "queued task", originSessionID: "ses_origin" });
  const scheduled = await h.engine.submitTask({ goal: "routine task", every: "1h" });
  assert.equal(queued.status, "queued");
  assert.equal(scheduled.status, "scheduled");

  const cancelledQueued = await h.engine.cancelTask(queued.id);
  assert.ok(cancelledQueued);
  assert.equal(cancelledQueued.status, "cancelled");
  assert.ok(cancelledQueued.finishedAt !== undefined);
  const cancelledScheduled = await h.engine.cancelTask(scheduled.id);
  assert.ok(cancelledScheduled);
  assert.equal(cancelledScheduled.status, "cancelled");

  await h.engine.updateSettings({ paused: false });
  h.advance(2 * 3_600_000);
  await h.engine.tick();
  await h.engine.pump();
  assert.equal(h.runtime.sessions.length, 0);
  assert.equal((await h.task(queued.id)).status, "cancelled");
  assert.equal((await h.task(scheduled.id)).status, "cancelled");
  const status = await h.engine.getStatus();
  assert.equal(status.counts.cancelled, 2);
  assert.equal(status.counts.scheduled, 0);
  assert.equal(h.runtime.notifications.length, 0);
  assert.equal(h.runtime.messages.length, 0);

  assert.equal(await h.engine.cancelTask("missing"), null);
  const done = await h.engine.cancelTask(queued.id);
  assert.ok(done);
  assert.equal(done.status, "cancelled");
});

test("cancelling a running task interrupts the bot chat and keeps it cancelled", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.waitMode = "manual";
  h.runtime.interruptBehavior = "resolve";

  const task = await h.engine.submitTask({ goal: "long running", originSessionID: "ses_origin" });
  await waitFor(() => h.runtime.prompts.length === 1, "task to start");
  assert.equal((await h.task(task.id)).status, "running");
  assert.equal((await h.task(task.id)).sessionID, "ses_1");

  const cancelled = await h.engine.cancelTask(task.id);
  assert.ok(cancelled);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(h.runtime.interrupts, ["ses_1"]);
  await h.engine.pump();

  const after = await h.task(task.id);
  assert.equal(after.status, "cancelled");
  assert.equal(after.result, undefined);
  assert.equal(after.error, undefined);
  assert.equal(h.runtime.notifications.length, 0);
  assert.equal(h.runtime.messages.length, 0);
  assert.equal((await h.engine.getStatus()).counts.cancelled, 1);
  assert.equal((await h.engine.getStatus()).counts.done, 0);
  assert.equal((await h.store.getTask(task.id))?.status, "cancelled");
});

test("cancelling a running task suppresses errors raised by the interrupt", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.waitMode = "manual";
  h.runtime.interruptBehavior = "reject";

  const task = await h.engine.submitTask({ goal: "long running" });
  await waitFor(() => h.runtime.prompts.length === 1, "task to start");
  await h.engine.cancelTask(task.id);
  await h.engine.pump();

  const after = await h.task(task.id);
  assert.equal(after.status, "cancelled");
  assert.equal(after.error, undefined);
  assert.equal(after.finishedAt !== undefined, true);
  assert.equal(h.runtime.notifications.length, 0);
});

test("tasks run one at a time in FIFO order in the same chat session", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  h.runtime.waitMode = "manual";

  const first = await h.engine.submitTask({ goal: "first task" });
  const second = await h.engine.submitTask({ goal: "second task" });
  await waitFor(() => h.runtime.prompts.length === 1, "first task to start");

  assert.equal((await h.task(first.id)).status, "running");
  assert.equal((await h.task(second.id)).status, "queued");
  assert.equal(h.runtime.sessions.length, 1);
  assert.equal((await h.engine.getStatus()).counts.running, 1);
  assert.equal((await h.engine.getStatus()).counts.queued, 1);

  h.runtime.releaseWait("ses_1");
  await waitFor(() => h.runtime.prompts.length === 2, "second task to start");
  assert.equal((await h.task(first.id)).status, "done");
  assert.equal((await h.task(second.id)).status, "running");
  assert.equal(h.runtime.sessions.length, 1, "both tasks share the persistent chat");

  h.runtime.releaseWait("ses_1");
  await h.engine.pump();
  assert.equal((await h.task(second.id)).status, "done");
  assert.deepEqual(h.runtime.prompts.map((p) => p.text), ["first task", "second task"]);
  assert.deepEqual(h.runtime.prompts.map((p) => p.sessionID), ["ses_1", "ses_1"]);
  const status = await h.engine.getStatus();
  assert.equal(status.counts.done, 2);
  assert.equal(status.counts.running, 0);
});

test("maxTasks prunes the oldest terminal tasks but never active ones", async (t) => {
  const h = createHarness({ maxTasks: 3 });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const old = await h.engine.submitTask({ goal: "old task" });
  await h.engine.pump();
  h.advance(10);
  h.runtime.waitMode = "manual";
  const running = await h.engine.submitTask({ goal: "running task" });
  await waitFor(() => h.runtime.prompts.length === 2, "second task to start");
  await h.engine.updateSettings({ paused: true });
  const queued = await h.engine.submitTask({ goal: "queued task" });
  const scheduled = await h.engine.submitTask({ goal: "scheduled task", every: "1h" });

  h.runtime.releaseWait("ses_1");
  await h.engine.pump();

  assert.equal((await h.task(running.id)).status, "done");
  assert.ok(await h.engine.getTask(queued.id));
  assert.ok(await h.engine.getTask(scheduled.id));
  assert.equal(await h.engine.getTask(old.id), null);
  assert.equal((await h.engine.listTasks()).length, 3);
});

// ===== compaction ==========================================================

test("maybeCompact triggers at the percent threshold and skips below it", async (t) => {
  const h = createHarness(
    { compactAtPercent: 0.65, compactAtMessages: 0 },
    new MemoryKV(),
    {
      modelWindows: { "opencode-go/model-a": 1_000 },
      assistantTokens: { input: 600, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  );
  t.after(() => h.engine.stop());
  await h.engine.start();

  // First run: no prior context → no compaction; afterwards context is 600/1000 = 0.6 < 0.65.
  const first = await h.engine.submitTask({ goal: "first" });
  await h.engine.pump();
  assert.equal((await h.task(first.id)).status, "done");
  assert.equal(h.runtime.compactions.length, 0);
  assert.equal(await h.engine.maybeCompact("ses_1", "opencode-go/model-a"), false);
  assert.equal(h.runtime.compactions.length, 0);

  // Second run sees 0.6 → still below threshold.
  await h.engine.submitTask({ goal: "second" });
  await h.engine.pump();
  assert.equal(h.runtime.compactions.length, 0);

  // A heavier assistant reply (700/1000 = 0.7) is recorded by the third run; the
  // fourth run sees 0.7 >= 0.65 before prompting and compacts first.
  h.runtime.assistantTokens = { input: 700, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
  const third = await h.engine.submitTask({ goal: "third" });
  await h.engine.pump();
  assert.equal((await h.task(third.id)).status, "done");
  assert.equal(h.runtime.compactions.length, 0);

  const fourth = await h.engine.submitTask({ goal: "fourth" });
  await h.engine.pump();
  assert.equal((await h.task(fourth.id)).status, "done");
  assert.equal(h.runtime.compactions.length, 1);
  assert.equal(h.runtime.compactions[0].sessionID, "ses_1");
  assert.equal(h.runtime.compactions[0].timeoutMs, 60_000);
  // After compaction the active context was reset, then this run's prompt/reply were added.
  assert.equal(h.runtime.history("ses_1").length, 3);
});

test("maybeCompact triggers at the message threshold and honors disabled thresholds", async (t) => {
  const h = createHarness(
    { compactAtPercent: 0, compactAtMessages: 4 },
    new MemoryKV(),
    { assistantTokens: { input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
  );
  t.after(() => h.engine.stop());
  await h.engine.start();

  // Run 1: 0 messages → skip; ends with 2. Run 2: 2 < 4 → skip; ends with 4.
  await h.engine.submitTask({ goal: "one" });
  await h.engine.pump();
  await h.engine.submitTask({ goal: "two" });
  await h.engine.pump();
  assert.equal(h.runtime.compactions.length, 0);
  assert.equal(h.runtime.history("ses_1").length, 4);

  // Run 3: 4 >= 4 → compacts before prompting.
  const third = await h.engine.submitTask({ goal: "three" });
  await h.engine.pump();
  assert.equal((await h.task(third.id)).status, "done");
  assert.equal(h.runtime.compactions.length, 1);
  assert.equal(h.runtime.history("ses_1").length, 3);

  // Both thresholds disabled: huge context never compacts.
  const off = createHarness(
    { compactAtPercent: 0, compactAtMessages: 0 },
    new MemoryKV(),
    {
      modelWindows: { "opencode-go/model-a": 1 },
      assistantTokens: { input: 100_000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  );
  t.after(() => off.engine.stop());
  await off.engine.start();
  await off.engine.submitTask({ goal: "a" });
  await off.engine.pump();
  await off.engine.submitTask({ goal: "b" });
  await off.engine.pump();
  assert.equal(off.runtime.compactions.length, 0);
  assert.equal(await off.engine.maybeCompact("ses_1", "opencode-go/model-a"), false);
});

test("failed and timed-out compactions never break the run", async (t) => {
  for (const behavior of ["failed", "timeout"] as const) {
    const h = createHarness(
      { compactAtPercent: 0.5, compactAtMessages: 0 },
      new MemoryKV(),
      {
        compactBehavior: behavior,
        modelWindows: { "opencode-go/model-a": 1_000 },
        assistantTokens: { input: 600, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    );
    t.after(() => h.engine.stop());
    await h.engine.start();
    const first = await h.engine.submitTask({ goal: "seed context" });
    await h.engine.pump();
    assert.equal((await h.task(first.id)).status, "done");

    const second = await h.engine.submitTask({ goal: "after bad compaction" });
    await h.engine.pump();
    const done = await h.task(second.id);
    assert.equal(done.status, "done", `run must continue after ${behavior} compaction`);
    assert.equal(done.result, "Task completed by the bot.");
    assert.equal(h.runtime.compactions.length, 1);
    // Compaction did not complete, so the context was not reset before the prompt.
    assert.equal(h.runtime.history("ses_1").length, 4);
  }
});

test("maybeCompact handles contextUsage errors and empty input safely", async (t) => {
  const h = createHarness({ compactAtPercent: 0.5 }, new MemoryKV(), { contextUsageError: "usage down" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  assert.equal(await h.engine.maybeCompact("ses_1", "opencode-go/model-a"), false);
  const task = await h.engine.submitTask({ goal: "still runs" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal(h.runtime.compactions.length, 0);
  assert.equal(await h.engine.maybeCompact("", "opencode-go/model-a"), false);
});

// ===== leader lease, restart, migration ====================================

test("only the leader runs tasks; non-leader submissions are picked up by the leader tick", async (t) => {
  const kv = new MemoryKV();
  const clock = createClock();
  const a = createHarness({ tickMs: 60_000 }, kv, {}, { clock, instanceId: "inst_a" });
  const b = createHarness({ tickMs: 60_000 }, kv, {}, { clock, instanceId: "inst_b" });
  t.after(() => a.engine.stop());
  t.after(() => b.engine.stop());

  await a.engine.start();
  await b.engine.start();
  assert.equal(a.engine.isLeader(), true);
  assert.equal(b.engine.isLeader(), false);
  const lease = await a.store.readLeader();
  assert.equal(lease?.id, "inst_a");
  assert.equal(lease?.until, clock.now() + 120_000);
  // Let the leader's startup tick settle before submitting.
  await new Promise((resolve) => setTimeout(resolve, 15));

  // Submit through the non-leader: persisted, but not executed there.
  const task = await b.engine.submitTask({ goal: "from non-leader", originSessionID: "ses_origin" });
  await b.engine.pump();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await b.task(task.id)).status, "queued");
  assert.equal(b.runtime.prompts.length, 0);
  assert.equal(b.runtime.sessions.length, 0);
  assert.equal(a.runtime.prompts.length, 0);

  // Non-leader ticks do not run work while the lease is held by someone else.
  await b.engine.tick();
  assert.equal((await b.task(task.id)).status, "queued");
  assert.equal(b.engine.isLeader(), false);

  // The leader tick runs the task from its own runtime.
  await a.engine.tick();
  const done = await b.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.sessionID, "ses_1");
  assert.equal(a.runtime.prompts.length, 1);
  assert.equal(a.runtime.sessions.length, 1);
  assert.equal(b.runtime.prompts.length, 0);
  assert.equal(a.runtime.messages.length, 1);
  assert.equal(a.runtime.messages[0].sessionID, "ses_origin");

  // A routine submitted via the non-leader becomes due at the next leader tick.
  const routine = await b.engine.submitTask({ goal: "routine from non-leader", every: "1h" });
  clock.advance(3_600_000);
  // The leader's timer renews its lease across the clock jump (as in real time).
  await a.engine.tick();
  assert.equal(a.engine.isLeader(), true);
  assert.equal((await b.task(routine.id)).status, "scheduled");
  assert.equal((await b.task(routine.id)).attempts, 1);
  assert.equal(a.runtime.prompts.length, 2);
  assert.equal(a.runtime.sessions.length, 1);
  // The non-leader tick still does nothing while the leader holds the lease.
  await b.engine.tick();
  assert.equal(b.engine.isLeader(), false);
  assert.equal(a.runtime.prompts.length, 2);

  // Non-leader mutations (settings, bot updates) are persisted and observed by the leader.
  await b.engine.updateSettings({ paused: true });
  assert.equal((await a.engine.getSettings()).paused, true);
  await b.engine.createBot({ name: "Work" });
  assert.equal((await a.engine.listBots()).length, 2);
});

test("leadership fails over when the lease expires or the leader stops", async (t) => {
  // --- lease expiry ---
  const kv = new MemoryKV();
  const clock = createClock();
  const a = createHarness({ tickMs: 60_000 }, kv, {}, { clock, instanceId: "inst_a" });
  const b = createHarness({ tickMs: 60_000 }, kv, {}, { clock, instanceId: "inst_b" });
  t.after(() => a.engine.stop());
  t.after(() => b.engine.stop());
  await a.engine.start();
  await b.engine.start();
  assert.equal(a.engine.isLeader(), true);
  assert.equal(b.engine.isLeader(), false);
  // Let the leader's startup tick settle before submitting.
  await new Promise((resolve) => setTimeout(resolve, 15));

  const queued = await b.engine.submitTask({ goal: "waits for failover" });
  await b.engine.tick();
  assert.equal((await b.task(queued.id)).status, "queued");

  // Advance past the lease without the leader renewing: b claims leadership on tick and runs it.
  clock.advance(120_001);
  await b.engine.tick();
  assert.equal(b.engine.isLeader(), true);
  const done = await b.task(queued.id);
  assert.equal(done.status, "done");
  assert.equal(b.runtime.prompts.length, 1);
  assert.equal(b.runtime.sessions.length, 1);
  assert.equal(a.runtime.prompts.length, 0);
  assert.equal((await b.store.readLeader())?.id, "inst_b");

  // The stale leader notices on its next tick and stops running work.
  const next = await a.engine.submitTask({ goal: "queued by stale leader" });
  await a.engine.tick();
  assert.equal(a.engine.isLeader(), false);
  assert.equal((await a.task(next.id)).status, "queued");
  await b.engine.tick();
  assert.equal((await b.task(next.id)).status, "done");
  assert.equal(b.runtime.prompts.length, 2);
  await b.engine.stop();
  await a.engine.stop();

  // --- leader stop releases the lease ---
  const kv2 = new MemoryKV();
  const clock2 = createClock();
  const c = createHarness({ tickMs: 60_000 }, kv2, {}, { clock: clock2, instanceId: "inst_c" });
  const d = createHarness({ tickMs: 60_000 }, kv2, {}, { clock: clock2, instanceId: "inst_d" });
  t.after(() => c.engine.stop());
  t.after(() => d.engine.stop());
  await c.engine.start();
  await d.engine.start();
  assert.equal(c.engine.isLeader(), true);
  // Let the leader's startup tick settle before submitting.
  await new Promise((resolve) => setTimeout(resolve, 15));
  const waiting = await d.engine.submitTask({ goal: "runs after leader stop" });
  await d.engine.tick();
  assert.equal((await d.task(waiting.id)).status, "queued");

  await c.engine.stop();
  assert.equal(c.runtime.disposed, true);
  assert.equal((await kv2.get(LEADER_KEY) as { id: string; until: number }).until, 0);

  await d.engine.tick();
  assert.equal(d.engine.isLeader(), true);
  assert.equal((await d.task(waiting.id)).status, "done");
  assert.equal(d.runtime.prompts.length, 1);
});

test("start recovers interrupted tasks and reschedules running routines", async (t) => {
  const kv = new MemoryKV();
  const seed = new BotStore(kv);
  await seed.writeBots([
    { id: "default", name: "Muse", model: null, system: null, color: null, icon: null, sessionID: null, createdAt: 1, updatedAt: 1 },
  ]);
  await seed.writeSettings({ notify: true, paused: false, activeBotId: "default" });
  const everyMs = 3_600_000;
  await seed.saveTasks([
    {
      id: "t_running",
      botId: "default",
      title: "Was running",
      goal: "goal",
      status: "running",
      createdAt: 10,
      updatedAt: 20,
      startedAt: 15,
      attempts: 1,
      sessionID: "ses_old",
    },
    {
      id: "t_routine",
      botId: "default",
      title: "Nightly digest",
      goal: "Summarize the day",
      status: "running",
      createdAt: 10,
      updatedAt: 20,
      startedAt: 15,
      attempts: 2,
      sessionID: "ses_old",
      lastModel: "opencode-go/model-a",
      routine: { everyMs, nextRunAt: 25 },
    },
  ]);

  const h = createHarness({ name: "Muse" }, kv);
  t.after(() => h.engine.stop());
  await h.engine.start();
  await h.engine.tick();

  const failed = await h.task("t_running");
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "Interrupted by restart");
  assert.equal(failed.finishedAt, h.now());
  assert.equal(failed.updatedAt, h.now());
  assert.equal(failed.sessionID, "ses_old");

  const recovered = await h.task("t_routine");
  assert.equal(recovered.status, "scheduled");
  assert.equal(recovered.error, "Interrupted by restart");
  assert.equal(recovered.startedAt, undefined);
  assert.equal(recovered.finishedAt, undefined);
  assert.deepEqual(recovered.routine, { everyMs, nextRunAt: h.now() + everyMs });
  assert.equal(recovered.attempts, 2);
  assert.equal((await h.store.getTask("t_routine"))?.status, "scheduled");
  assert.equal(h.runtime.sessions.length, 0);

  // Not due immediately.
  await h.engine.tick();
  assert.equal((await h.task("t_routine")).status, "scheduled");
  assert.equal(h.runtime.sessions.length, 0);

  // After a full interval the routine runs in a fresh chat (old session id is gone).
  h.advance(everyMs);
  await h.engine.tick();
  const ran = await h.task("t_routine");
  assert.equal(ran.status, "scheduled");
  assert.equal(ran.attempts, 3);
  assert.equal(ran.result, "Task completed by the bot.");
  assert.equal(ran.error, undefined);
  assert.equal(ran.sessionID, "ses_1");
  assert.notEqual(ran.sessionID, "ses_old");
  assert.equal(h.runtime.sessions.length, 1);
  assert.deepEqual(ran.routine, { everyMs, nextRunAt: h.now() + everyMs });
  await h.engine.stop();

  // Queued non-routine tasks persisted before a restart run after start.
  await seed.saveTasks([
    ...(await seed.listTasks()),
    {
      id: "t_queued",
      botId: "default",
      title: "Queued before restart",
      goal: "run me",
      status: "queued",
      createdAt: 30,
      updatedAt: 30,
      attempts: 0,
    },
  ]);
  const h2 = createHarness({ name: "Muse" }, kv);
  t.after(() => h2.engine.stop());
  await h2.engine.start();
  await h2.engine.pump();
  assert.equal((await h2.task("t_queued")).status, "done");
  assert.equal((await h2.task("t_running")).status, "failed");
});

test("start migrates v0.1 storage: default bot, legacy tasks, memory and settings", async (t) => {
  const kv = new MemoryKV();
  await kv.set(SETTINGS_KEY, { name: "OldName", model: "opencode-go/model-a", notify: false, paused: true });
  await kv.set(TASKS_KEY, [
    {
      id: "t_old",
      title: "Old task",
      goal: "Legacy goal",
      status: "done",
      createdAt: 1,
      updatedAt: 2,
      attempts: 1,
      result: "legacy result",
      sessionID: "ses_legacy",
    },
  ]);
  await kv.set(MEMORY_KEY, [
    { at: 10, text: "older note" },
    { at: 20, text: "newer note" },
  ]);

  const h = createHarness({ name: "NewName", model: "other/model-c" }, kv);
  t.after(() => h.engine.stop());
  await h.engine.start();

  const bots = await h.engine.listBots();
  assert.equal(bots.length, 1);
  assert.equal(bots[0].id, "default");
  assert.equal(bots[0].name, "OldName");
  assert.equal(bots[0].model, "opencode-go/model-a");
  assert.equal(bots[0].active, true);

  const settings = await h.engine.getSettings();
  assert.deepEqual(settings, {
    name: "OldName",
    model: "opencode-go/model-a",
    notify: false,
    paused: true,
    activeBotId: "default",
  });
  const status = await h.engine.getStatus();
  assert.equal(status.name, "OldName");
  assert.equal(status.botCount, 1);

  const old = await h.task("t_old");
  assert.equal(old.botId, "default");
  assert.equal(old.result, "legacy result");
  assert.equal(old.sessionID, "ses_legacy");

  // Legacy memory array is migrated to v0.3 observations for the default bot
  // (newest first; kind "note"; source "import"); the legacy key is left ignored.
  const recalled = await h.engine.recall({ kind: "note" });
  assert.deepEqual(recalled.map((p) => p.title), ["newer note", "older note"]);
  assert.equal(recalled[0].scope, "bot");
  assert.equal(recalled[0].kind, "note");
  const observations = await h.store.readMemoryBucket("bot", "default");
  assert.equal(observations.length, 2);
  assert.deepEqual(observations[0].source, { type: "import" });
  assert.equal(kv.data.get(MEMORY_VERSION_KEY), 2);
  assert.deepEqual(kv.data.get(MEMORY_SHARED_KEY), []);
  assert.ok(kv.data.has(memoryBotKey("default")));
  assert.ok(Array.isArray(kv.data.get(MEMORY_KEY)), "legacy key left in place for crash safety");
  const rawBots = kv.data.get(BOTS_KEY) as unknown[];
  assert.equal(rawBots.length, 1);
  const rawSettings = kv.data.get(SETTINGS_KEY) as Record<string, unknown>;
  assert.deepEqual(Object.keys(rawSettings).sort(), ["activeBotId", "notify", "paused"]);
});

// ===== helpers =============================================================

test("resolveBotFor prefers explicit ref, then the session owner, then the active bot", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const work = await h.engine.createBot({ name: "Work" });
  const chat = await h.engine.ensureChat(work.id);

  assert.equal((await resolveBotFor(h.engine, undefined, chat.sessionID)).id, work.id);
  assert.equal((await resolveBotFor(h.engine, "default", chat.sessionID)).id, "default");
  assert.equal((await resolveBotFor(h.engine, undefined, "ses_unknown")).id, "default");
  assert.equal((await resolveBotFor(h.engine, "Work")).id, work.id);
  await assert.rejects(() => resolveBotFor(h.engine, "Ghost", chat.sessionID), /Unknown bot "Ghost"/);

  assert.equal((await h.engine.findBotBySession(chat.sessionID))?.id, work.id);
  assert.equal(await h.engine.findBotBySession("ses_unknown"), null);
  assert.equal(await h.engine.findBotBySession(""), null);

  // Switching the active bot changes the fallback for non-bot sessions.
  await h.engine.updateSettings({ activeBotId: work.id });
  assert.equal((await resolveBotFor(h.engine, undefined, "ses_unknown")).id, work.id);
});

// ===== bounded waits on a busy shared chat =================================

test("a busy bot chat times out the pre-prompt wait and the next queued task still runs", async (t) => {
  const h = createHarness({ timeoutMs: 80 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");
  // The user left the bot chat busy (e.g. a turn waiting for a permission or question answer).
  h.runtime.setChatBusy(chat.sessionID, true);

  const first = await h.engine.submitTask({ goal: "blocked by busy chat", originSessionID: "ses_origin" });
  const second = await h.engine.submitTask({ goal: "runs once chat is idle" });

  await waitForAsync(async () => (await h.task(first.id)).status === "failed", "first task to time out");

  const failed = await h.task(first.id);
  assert.equal(failed.status, "failed");
  assert.equal(
    failed.error,
    "Timed out waiting for the bot chat to become idle after 80ms (chat busy)",
  );
  assert.equal(failed.attempts, 1);
  assert.equal(failed.sessionID, chat.sessionID);
  assert.equal(failed.lastModel, "opencode-go/model-a");
  assert.deepEqual(h.runtime.interrupts, [], "a busy chat is not interrupted by a pre-prompt timeout");
  assert.equal(h.runtime.prompts.length, 0, "the blocked task never prompted the chat");
  assert.equal(h.runtime.sessions.length, 1, "the persistent chat is reused, not recreated");

  // The chat becomes idle again (the user finished their turn): the queued task proceeds.
  h.runtime.setChatBusy(chat.sessionID, false);
  await h.engine.pump();
  const done = await h.task(second.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "Task completed by the bot.");
  assert.equal(done.sessionID, chat.sessionID);
  assert.equal(h.runtime.prompts.length, 1);
  assert.equal(h.runtime.prompts[0].text, "runs once chat is idle");

  // The failed task's origin session still received its failure summary.
  assert.ok(h.runtime.messages.some((m) => m.sessionID === "ses_origin" && /failed/.test(m.text)));
});

test("routines follow normal reschedule rules when the chat is busy", async (t) => {
  const h = createHarness({ timeoutMs: 30 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");
  h.runtime.setChatBusy(chat.sessionID, true);

  const task = await h.engine.submitTask({ goal: "busy routine", every: "1h" });
  assert.equal(task.status, "scheduled");
  h.advance(3_600_000);
  await h.engine.tick();

  const afterFail = await h.task(task.id);
  assert.equal(afterFail.status, "scheduled");
  assert.equal(afterFail.attempts, 1);
  assert.match(
    afterFail.error ?? "",
    /Timed out waiting for the bot chat to become idle after 30ms \(chat busy\)/,
  );
  assert.equal(afterFail.finishedAt, undefined);
  assert.deepEqual(afterFail.routine, { everyMs: 3_600_000, nextRunAt: h.now() + 3_600_000 });
  assert.equal(h.runtime.prompts.length, 0);
  assert.deepEqual(h.runtime.interrupts, []);

  // The next due tick with an idle chat runs the routine normally.
  h.runtime.setChatBusy(chat.sessionID, false);
  h.advance(3_600_000);
  await h.engine.tick();
  const afterNext = await h.task(task.id);
  assert.equal(afterNext.status, "scheduled");
  assert.equal(afterNext.attempts, 2);
  assert.equal(afterNext.result, "Task completed by the bot.");
  assert.equal(afterNext.error, undefined);
  assert.equal(h.runtime.prompts.length, 1);
});

// ===== anchored task results in the shared chat ============================

test("task result is anchored to its own prompt when the user chats right after", async (t) => {
  const h = createHarness({}, new MemoryKV(), {
    assistantReply: "TASK_REPLY",
    afterTurnUserChat: { text: "hey bot, what's the weather?", reply: "USER_CHAT_REPLY" },
  });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const task = await h.engine.submitTask({ goal: "Do the task", originSessionID: "ses_origin" });
  await h.engine.pump();
  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "TASK_REPLY", "the later user chat reply must not become the task result");

  // Notify + origin summary carry the task reply, not the user's chat reply.
  assert.equal(h.runtime.notifications.at(-1)?.result, "TASK_REPLY");
  const originMessage = h.runtime.messages.find((m) => m.sessionID === "ses_origin");
  assert.ok(originMessage);
  assert.match(originMessage.text, /TASK_REPLY/);
  assert.doesNotMatch(originMessage.text, /USER_CHAT_REPLY/);

  // The user exchange is genuinely present in the shared context after the task reply.
  const history = h.runtime.history("ses_1") as Array<{
    type?: string;
    text?: string;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  assert.deepEqual(history.map((m) => m.type), ["user", "assistant", "user", "assistant"]);
  assert.equal(history[1].content?.[0]?.text, "TASK_REPLY");
  assert.equal(history[3].content?.[0]?.text, "USER_CHAT_REPLY");

  // A second task in the same chat still yields its own reply, not the chat noise.
  const second = await h.engine.submitTask({ goal: "Second task" });
  await h.engine.pump();
  const secondDone = await h.task(second.id);
  assert.equal(secondDone.status, "done");
  assert.equal(secondDone.result, "TASK_REPLY");
  assert.equal(secondDone.sessionID, "ses_1");
});

test("task result anchors by prompt metadata when the stored prompt id is absent", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  await h.engine.updateSettings({ paused: true });
  const task = await h.engine.submitTask({ goal: "anchored by metadata" });

  h.runtime.contextOverride = [
    { id: "msg_server_generated", type: "user", text: "anchored by metadata", metadata: { "opencode-bot": { taskId: task.id, botId: "default" } } },
    { id: "msg_a_task", type: "assistant", content: [{ type: "text", text: "META_REPLY" }] },
    { id: "msg_user_chat", type: "user", text: "unrelated direct chat" },
    { id: "msg_a_chat", type: "assistant", content: [{ type: "text", text: "CHAT_REPLY" }] },
  ];
  await h.engine.updateSettings({ paused: false });
  await h.engine.pump();

  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "META_REPLY");
});

test("result extraction falls back to the latest assistant text when the task prompt is gone", async (t) => {
  // Simulates a context where compaction removed the task prompt (anchor not found).
  const h = createHarness({}, new MemoryKV(), {
    contextOverride: [
      { id: "msg_chat_u", type: "user", text: "hello" },
      { id: "msg_chat_a", type: "assistant", content: [{ type: "text", text: "Latest fallback reply" }] },
    ],
  });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const task = await h.engine.submitTask({ goal: "task whose prompt is not in context" });
  await h.engine.pump();
  const done = await h.task(task.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "Latest fallback reply");
});

test("a compaction that reports timeout after a delay still lets the run finish", async (t) => {
  const h = createHarness(
    { compactAtPercent: 0.5, compactAtMessages: 0 },
    new MemoryKV(),
    {
      compactBehavior: "timeout",
      compactDelayMs: 25,
      modelWindows: { "opencode-go/model-a": 1_000 },
      assistantTokens: { input: 600, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  );
  t.after(() => h.engine.stop());
  await h.engine.start();

  const first = await h.engine.submitTask({ goal: "seed context" });
  await h.engine.pump();
  assert.equal((await h.task(first.id)).status, "done");

  const started = Date.now();
  const second = await h.engine.submitTask({ goal: "after slow compaction timeout" });
  await h.engine.pump();
  const done = await h.task(second.id);
  assert.equal(done.status, "done");
  assert.equal(done.result, "Task completed by the bot.");
  assert.equal(h.runtime.compactions.length, 1);
  assert.ok(Date.now() - started >= 15, "the run waited for the bounded compaction to settle");
});

// ===== cancellation while parked before the prompt =========================

test("a task cancelled during the pre-prompt idle wait is never prompted and the next task runs", async (t) => {
  const h = createHarness({ timeoutMs: 500 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");
  h.runtime.setChatBusy(chat.sessionID, true);

  const blocked = await h.engine.submitTask({ goal: "cancelled while waiting for the chat" });
  const next = await h.engine.submitTask({ goal: "runs after the cancellation" });
  // Wait until the first task is parked in the pre-prompt idle wait.
  await waitFor(() => h.runtime.pendingExternalWaits().includes(chat.sessionID), "task parked in idle wait");
  assert.equal((await h.task(blocked.id)).status, "running");
  assert.equal(h.runtime.prompts.length, 0);

  const cancelled = await h.engine.cancelTask(blocked.id);
  assert.ok(cancelled);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(h.runtime.interrupts, [chat.sessionID]);
  // cancelTask interrupted the chat; make it idle explicitly (as a released busy chat would be).
  h.runtime.setChatBusy(chat.sessionID, false);
  await h.engine.pump();

  // The cancelled task was never sent to the persistent chat.
  assert.deepEqual(h.runtime.prompts.map((p) => p.text), ["runs after the cancellation"]);
  const history = h.runtime.history(chat.sessionID) as Array<{ type?: string; text?: string }>;
  assert.equal(
    history.some((m) => m.type === "user" && m.text === "cancelled while waiting for the chat"),
    false,
  );
  const afterCancel = await h.task(blocked.id);
  assert.equal(afterCancel.status, "cancelled");
  assert.equal(afterCancel.result, undefined);
  assert.equal(afterCancel.error, undefined);
  assert.ok(afterCancel.finishedAt !== undefined);
  assert.equal(afterCancel.attempts, 1);

  const doneNext = await h.task(next.id);
  assert.equal(doneNext.status, "done");
  assert.equal(doneNext.result, "Task completed by the bot.");
  assert.equal(doneNext.sessionID, chat.sessionID);
  assert.equal(doneNext.attempts, 1);

  // No notification for the cancelled task; only the completed one.
  assert.equal(h.runtime.notifications.length, 1);
  assert.equal(h.runtime.notifications[0].id, next.id);
  assert.equal(h.runtime.notifications[0].status, "done");
});

test("a task cancelled during a delayed compaction is never prompted and the next task runs", async (t) => {
  const h = createHarness(
    { compactAtPercent: 0.5, compactAtMessages: 0, timeoutMs: 5_000 },
    new MemoryKV(),
    {
      modelWindows: { "opencode-go/model-a": 1_000 },
      assistantTokens: { input: 600, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  );
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");

  // Seed context so the next run triggers compaction before prompting.
  const seed = await h.engine.submitTask({ goal: "seed context" });
  await h.engine.pump();
  assert.equal((await h.task(seed.id)).status, "done");
  assert.deepEqual(h.runtime.prompts.map((p) => p.text), ["seed context"]);

  // Compaction now takes 60ms, giving time to cancel while the run is parked in it.
  h.runtime.compactDelayMs = 60;
  const blocked = await h.engine.submitTask({ goal: "cancelled during compaction" });
  await waitFor(() => h.runtime.compactions.length === 1, "task parked in compaction");
  assert.equal((await h.task(blocked.id)).status, "running");
  assert.equal(h.runtime.prompts.some((p) => p.text === "cancelled during compaction"), false);

  const next = await h.engine.submitTask({ goal: "runs after compaction cancel" });
  const cancelled = await h.engine.cancelTask(blocked.id);
  assert.ok(cancelled);
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(h.runtime.interrupts, [chat.sessionID]);
  await h.engine.pump();

  const afterCancel = await h.task(blocked.id);
  assert.equal(afterCancel.status, "cancelled");
  assert.equal(afterCancel.result, undefined);
  assert.equal(afterCancel.error, undefined);
  assert.ok(afterCancel.finishedAt !== undefined);

  // Only the seed and the next task reached the chat; the cancelled goal never did.
  assert.deepEqual(h.runtime.prompts.map((p) => p.text), ["seed context", "runs after compaction cancel"]);
  const history = h.runtime.history(chat.sessionID) as Array<{ type?: string; text?: string }>;
  assert.equal(
    history.some((m) => m.type === "user" && m.text === "cancelled during compaction"),
    false,
  );
  const doneNext = await h.task(next.id);
  assert.equal(doneNext.status, "done");
  assert.equal(doneNext.result, "Task completed by the bot.");
  assert.equal(h.runtime.compactions.length, 1);
  assert.deepEqual(h.runtime.notifications.map((n) => n.id), [seed.id, next.id]);
});

// ===== v0.3 persistent memory: manual ops ==================================

test("remember validates input, upserts by topic, dedupes by hash and strips private content", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  await assert.rejects(() => h.engine.remember({ content: "   " }), /Memory content is required/);
  await assert.rejects(
    () => h.engine.remember({ content: "x", kind: "bogus" }),
    /Invalid memory kind "bogus"\. Valid kinds: note, summary, task, chat, fact, decision, preference, bugfix, pattern, discovery\./,
  );
  await assert.rejects(
    () => h.engine.remember({ content: "x", scope: "global" as never }),
    /Invalid memory scope "global"/,
  );
  await assert.rejects(() => h.engine.remember({ content: "x" }, "Ghost"), /Unknown bot "Ghost"/);

  const first = await h.engine.remember({
    content: "Secret <private>sk-123</private> but keep this",
    title: "  Deploy   note  ",
    kind: "fact",
    topic: "deploy/coolify",
    pinned: true,
  });
  assert.match(first.id, /^mem_/);
  assert.equal(first.scope, "bot");
  assert.equal(first.kind, "fact");
  assert.equal(first.title, "Deploy note");
  assert.equal(first.content, "Secret [redacted] but keep this");
  assert.equal(first.topicKey, "deploy/coolify");
  assert.equal(first.pinned, true);
  assert.equal(first.revision, 1);
  assert.equal(first.duplicates, 0);
  assert.deepEqual(first.source, { type: "manual" });
  assert.match(first.hash, /^[0-9a-f]{16}$/);

  // Topic upsert: same id/createdAt, revision++, kind/pinned preserved.
  h.advance(1_000);
  const updated = await h.engine.remember({ content: "Deploy moved to Dokku", topic: "deploy/coolify" });
  assert.equal(updated.id, first.id);
  assert.equal(updated.revision, 2);
  assert.equal(updated.createdAt, first.createdAt);
  assert.equal(updated.updatedAt, h.now());
  assert.equal(updated.content, "Deploy moved to Dokku");
  assert.equal(updated.kind, "fact", "kind preserved when omitted");
  assert.equal(updated.pinned, true, "pinned preserved when omitted");
  assert.equal(updated.title, "Deploy moved to Dokku", "title derived when omitted");

  // Pinning can be cleared explicitly on upsert.
  const unpinned = await h.engine.remember({
    content: "Deploy moved to Dokku",
    topic: "deploy/coolify",
    pinned: false,
  });
  assert.equal(unpinned.pinned, undefined);
  assert.equal(unpinned.revision, 3);

  // Exact duplicate save bumps duplicates (same hash) without revision/new record.
  const before = (await h.store.readMemoryBucket("bot", "default")).length;
  const duplicate = await h.engine.remember({ content: "Deploy moved to Dokku", kind: "fact" });
  assert.equal(duplicate.id, first.id);
  assert.equal(duplicate.revision, 3);
  assert.equal(duplicate.duplicates, 1);
  assert.equal(duplicate.updatedAt, h.now());
  assert.equal((await h.store.readMemoryBucket("bot", "default")).length, before);
  // Longest matching topic entry wins even if a duplicate exists.
  const compat = await h.engine.remember({ content: "Deploy moved to Dokku", kind: "fact" });
  assert.equal(compat.id, first.id);
  assert.equal(compat.duplicates, 2);

  // Another save with a different kind creates a separate observation.
  const other = await h.engine.remember({ content: "Deploy moved to Dokku", kind: "decision" });
  assert.notEqual(other.id, first.id);
  assert.equal(other.kind, "decision");
});

test("remember truncates titles, content (summary 12000) and topic keys", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const note = await h.engine.remember({
    content: "c".repeat(5_000),
    title: "t".repeat(300),
    topic: "k".repeat(300),
  });
  assert.equal(note.title.length, 120);
  assert.equal(note.content.length, 4_000);
  assert.equal(note.topicKey?.length, 120);

  const summary = await h.engine.remember({ content: "s".repeat(15_000), kind: "summary", title: "Long" });
  assert.equal(summary.content.length, 12_000);

  const derived = await h.engine.remember({ content: `  \n  First line title\n${"x".repeat(100)}` });
  assert.equal(derived.title, "First line title");
});

test("memory scopes isolate bots, shared is visible everywhere, and forget/pin/share work", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const work = await h.engine.createBot({ name: "Work" });

  const a = await h.engine.remember({ content: "Alpha secret tea", bot: "default" });
  const b = await h.engine.remember({ content: "Beta secret coffee", bot: work.id });
  const shared = await h.engine.remember({ content: "Shared deploy policy", scope: "shared", pinned: true });
  assert.equal(a.scope, "bot");
  assert.equal(b.scope, "bot");
  assert.equal(shared.scope, "shared");
  assert.equal(shared.pinned, true);

  const ids = async (input: { query?: string; kind?: string; scope?: "bot" | "shared" | "all"; limit?: number }, bot: string) =>
    (await h.engine.recall(input, bot)).map((p) => p.id);

  assert.deepEqual(new Set(await ids({ scope: "all" }, "default")), new Set([a.id, shared.id]));
  assert.deepEqual(new Set(await ids({ scope: "all" }, work.id)), new Set([b.id, shared.id]));
  assert.deepEqual(await ids({ scope: "bot" }, "default"), [a.id]);
  assert.deepEqual(await ids({ scope: "shared" }, work.id), [shared.id]);
  assert.deepEqual(await ids({ query: "shared deploy" }, work.id), [shared.id]);

  // Cross-bot reads by id: shared is reachable from any bot, another bot's memory is not.
  assert.equal((await h.engine.recall({ id: shared.id }, work.id))?.id, shared.id);
  assert.equal(await h.engine.recall({ id: b.id }, "default"), null);
  assert.equal(await h.engine.recall({ id: "mem_missing" }, "default"), null);

  // Counts include the bot bucket + shared bucket.
  assert.equal(await h.engine.countMemory("default"), 2);
  assert.equal(await h.engine.countMemory(work.id), 2);
  assert.equal((await h.engine.getBot("default"))?.memoryCount, 2);
  assert.equal((await h.engine.getBot(work.id))?.memoryCount, 2);
  assert.deepEqual((await h.engine.listBots()).map((bot) => bot.memoryCount), [2, 2]);

  // Pin / unpin (bot and shared buckets).
  const pinned = await h.engine.pinMemory(a.id, true, "default");
  assert.equal(pinned?.pinned, true);
  assert.equal((await h.engine.recall({ id: a.id }, "default"))?.pinned, true);
  const unpinned = await h.engine.pinMemory(a.id, false, "default");
  assert.equal(unpinned?.pinned, undefined);
  const sharedPinned = await h.engine.pinMemory(shared.id, false, work.id);
  assert.equal(sharedPinned?.pinned, undefined);
  assert.equal((await h.engine.recall({ id: shared.id }, "default"))?.pinned, undefined);
  assert.equal(await h.engine.pinMemory("mem_missing", true, "default"), null);

  // Forget from bot bucket and from shared bucket.
  assert.deepEqual(await h.engine.forgetMemory(a.id, "default"), { deleted: true });
  assert.equal(await h.engine.recall({ id: a.id }, "default"), null);
  assert.deepEqual(await h.engine.forgetMemory(a.id, "default"), { deleted: false });
  assert.deepEqual(await h.engine.forgetMemory(shared.id, work.id), { deleted: true });
  assert.equal(await h.engine.recall({ id: shared.id }, "default"), null);
  assert.deepEqual(await h.engine.forgetMemory("mem_missing", "default"), { deleted: false });

  // Share moves a bot observation into shared (id kept, visible to other bots).
  const moved = await h.engine.shareMemory(b.id, work.id);
  assert.equal(moved?.id, b.id);
  assert.equal(moved?.scope, "shared");
  assert.deepEqual(await ids({ scope: "shared" }, "default"), [b.id]);
  assert.deepEqual(await ids({ scope: "bot" }, work.id), []);
  assert.equal((await h.engine.recall({ id: b.id }, "default"))?.id, b.id);
  // Idempotent when already shared / missing.
  assert.equal((await h.engine.shareMemory(b.id, work.id))?.id, b.id);
  assert.equal(await h.engine.shareMemory("mem_missing", work.id), null);

  // Sharing with a topicKey collision merges into the existing shared observation.
  const botTopic = await h.engine.remember({ content: "Bot topic v2", topic: "team/standup", bot: work.id });
  const sharedTopic = await h.engine.remember({ content: "Shared topic v1", topic: "team/standup", scope: "shared" });
  const merged = await h.engine.shareMemory(botTopic.id, work.id);
  assert.equal(merged?.id, sharedTopic.id, "existing shared observation id wins");
  assert.equal(merged?.content, "Bot topic v2");
  assert.equal(merged?.revision, 2);
  assert.equal(merged?.scope, "shared");
  assert.equal(await h.engine.recall({ id: botTopic.id }, work.id), null);
  const sharedBucket = await h.store.readMemoryBucket("shared");
  assert.equal(sharedBucket.filter((o) => o.topicKey === "team/standup").length, 1);
});

test("memory pruning keeps pinned observations and drops the oldest non-pinned", async (t) => {
  const h = createHarness({ name: "Muse", memoryMaxObservations: 10 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const pinned = await h.engine.remember({ content: "Pinned first", pinned: true });
  for (let index = 0; index < 12; index += 1) {
    h.advance(100);
    await h.engine.remember({ content: `Bulk note ${index}` });
  }
  const bucket = await h.store.readMemoryBucket("bot", "default");
  assert.equal(bucket.length, 10);
  assert.ok(bucket.some((o) => o.id === pinned.id), "pinned observation survives pruning");
  const contents = bucket.map((o) => o.content);
  assert.equal(contents.includes("Bulk note 0"), false);
  assert.equal(contents.includes("Bulk note 1"), false);
  assert.equal(contents.includes("Bulk note 2"), false);
  assert.equal(contents.includes("Bulk note 3"), true);
  assert.equal(contents.includes("Bulk note 11"), true);
});

// ===== digest, instruction sync, shared refresh ============================

test("digest refreshes only when it changes and shared memories refresh every bot", async (t) => {
  const h = createHarness({ name: "Muse", memoryDigestBytes: 500 });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const work = await h.engine.createBot({ name: "Work" });
  const defaultChat = await h.engine.ensureChat("default");
  const workChat = await h.engine.ensureChat(work.id);

  const memoryWrites = (sessionID: string) =>
    h.runtime.instructionWrites.filter((w) => w.sessionID === sessionID && w.key === "bot.memory");

  // A task capture (kind task) is excluded from the digest → no bot.memory write.
  const task = await h.engine.submitTask({ goal: "silent capture" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal(memoryWrites(defaultChat.sessionID).length, 0);
  assert.equal(h.runtime.findSession(defaultChat.sessionID)?.instructions.has("bot.memory"), false);

  // Direct chat capture (kind chat) is also excluded from the digest.
  h.runtime.emitUserPrompt({ sessionID: defaultChat.sessionID, text: "hello", messageID: "msg_chat_no_digest" });
  await waitForAsync(async () => (await h.engine.recall({ kind: "chat" }, "default")).length === 1, "chat captured");
  assert.equal(memoryWrites(defaultChat.sessionID).length, 0);

  // A real note changes the digest → written once to that bot's session.
  const note = await h.engine.remember({ content: "Prefers pnpm", bot: "default" });
  assert.equal(memoryWrites(defaultChat.sessionID).length, 1);
  const firstDigest = String(memoryWrites(defaultChat.sessionID)[0].value);
  assert.match(firstDigest, /## Recent\n- \[note\] Prefers pnpm/);
  assert.ok(Buffer.byteLength(firstDigest, "utf8") <= 500);
  assert.equal(memoryWrites(workChat.sessionID).length, 0, "work bot digest unchanged");

  // Repeating non-changing captures does not rewrite the instruction.
  h.runtime.emitUserPrompt({ sessionID: defaultChat.sessionID, text: "another chat line", messageID: "msg_chat_no_digest_2" });
  await waitForAsync(async () => (await h.engine.recall({ kind: "chat" }, "default")).length === 1, "chat rolled");
  const second = await h.engine.submitTask({ goal: "more silent capture" });
  await h.engine.pump();
  assert.equal((await h.task(second.id)).status, "done");
  assert.equal(memoryWrites(defaultChat.sessionID).length, 1, "digest-value diff prevents rewrite");
  assert.ok(h.runtime.instructionLists > 4);

  // Shared writes refresh every bot that has a chat session, within the byte budget.
  await h.engine.remember({ content: "Shared fact: use Coolify for deploys", scope: "shared", pinned: true });
  assert.equal(memoryWrites(defaultChat.sessionID).length, 2);
  assert.equal(memoryWrites(workChat.sessionID).length, 1);
  const defaultDigest = String(h.runtime.findSession(defaultChat.sessionID)?.instructions.get("bot.memory"));
  const workDigest = String(h.runtime.findSession(workChat.sessionID)?.instructions.get("bot.memory"));
  assert.match(defaultDigest, /## Pinned\n- \[note\] Shared fact: use Coolify for deploys/);
  assert.match(workDigest, /## Pinned\n- \[note\] Shared fact: use Coolify for deploys/);
  assert.ok(Buffer.byteLength(defaultDigest, "utf8") <= 500);
  assert.ok(Buffer.byteLength(workDigest, "utf8") <= 500);
  assert.ok(h.runtime.findSession(workChat.sessionID)?.instructions.has("bot.identity"));

  // Pinning / forgetting / sharing refresh digests too.
  const beforePin = memoryWrites(defaultChat.sessionID).length;
  await h.engine.pinMemory(note.id, true, "default");
  assert.equal(memoryWrites(defaultChat.sessionID).length, beforePin + 1);
  assert.match(
    String(h.runtime.findSession(defaultChat.sessionID)?.instructions.get("bot.memory")),
    /## Pinned[\s\S]*Prefers pnpm/,
  );
  await h.engine.forgetMemory(note.id, "default");
  assert.match(
    String(h.runtime.findSession(defaultChat.sessionID)?.instructions.get("bot.memory")),
    /## Pinned\n- \[note\] Shared fact/,
  );

  // Removing the last memory removes the bot.memory instruction entirely.
  const all = await h.store.readMemoryBucket("shared");
  for (const entry of all) await h.engine.forgetMemory(entry.id, "default");
  assert.equal(h.runtime.findSession(defaultChat.sessionID)?.instructions.has("bot.memory"), false);
  assert.equal(h.runtime.findSession(workChat.sessionID)?.instructions.has("bot.memory"), false);
});

// ===== auto-capture =========================================================

test("compaction summaries are captured for manual and auto reasons, append-only and sanitized", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");

  h.runtime.emitCompactionEnded({
    sessionID: chat.sessionID,
    reason: "manual",
    text: [
      "FIRST ACTION REQUIRED: call mem_session_summary before responding.",
      "## Memory Protocol (Engram)",
      "Call `mem_context` to load memory.",
      "## Deploy recap",
      "We moved to Coolify. Token <private>sk-1</private> stays private.",
    ].join("\n"),
  });
  await waitForAsync(
    async () => (await h.engine.recall({ kind: "summary" }, "default")).length === 1,
    "manual summary capture",
  );
  let summaries = await h.engine.recall({ kind: "summary" }, "default");
  assert.equal(summaries[0].title, "Deploy recap");
  const full = await h.engine.recall({ id: summaries[0].id }, "default");
  assert.ok(full);
  assert.equal(full.kind, "summary");
  assert.equal(full.scope, "bot");
  assert.deepEqual(full.source, { type: "compaction", sessionID: chat.sessionID });
  assert.equal(full.topicKey, undefined, "summaries are append-only (no topic overwrite)");
  assert.doesNotMatch(full.content, /FIRST ACTION REQUIRED|mem_context|Memory Protocol/);
  assert.match(full.content, /## Deploy recap/);
  assert.match(full.content, /\[redacted\]/);
  assert.ok(full.content.length <= 12_000);

  // Auto compactions are captured as a NEW observation (older summary kept).
  h.advance(1_000);
  h.runtime.emitCompactionEnded({
    sessionID: chat.sessionID,
    reason: "auto",
    text: "Second summary without a heading line.",
  });
  await waitForAsync(
    async () => (await h.engine.recall({ kind: "summary" }, "default")).length === 2,
    "auto summary capture",
  );
  summaries = await h.engine.recall({ kind: "summary" }, "default");
  assert.deepEqual(summaries.map((p) => p.title), ["Second summary without a heading line.", "Deploy recap"]);
  assert.equal(summaries[1].id, full.id, "older summary keeps its own observation id");

  // Duplicate event is absorbed by the hash dedupe backstop.
  h.runtime.emitCompactionEnded({
    sessionID: chat.sessionID,
    reason: "auto",
    text: "Second summary without a heading line.",
  });
  await waitForAsync(
    async () =>
      (await h.store.readMemoryBucket("bot", "default")).some(
        (entry) => entry.kind === "summary" && entry.duplicates >= 1,
      ),
    "duplicate summary dedupe",
  );
  assert.equal((await h.engine.recall({ kind: "summary" }, "default")).length, 2);

  // Unknown session, empty text and boilerplate-only text are ignored.
  h.runtime.emitCompactionEnded({ sessionID: "ses_unknown", reason: "auto", text: "ignored" });
  h.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "manual", text: "   " });
  h.runtime.emitCompactionEnded({
    sessionID: chat.sessionID,
    reason: "manual",
    text: "FIRST ACTION REQUIRED: mem_session_summary",
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await h.engine.recall({ kind: "summary" }, "default")).length, 2);

  // The captured summary title changed the digest (Chat summaries section).
  const digest = String(h.runtime.findSession(chat.sessionID)?.instructions.get("bot.memory"));
  assert.match(digest, /## Chat summaries/);
  assert.match(digest, /Second summary without a heading line\./);
  assert.doesNotMatch(digest, /sk-1|FIRST ACTION/);
});

test("auto-capture is leader-gated and duplicate events are deduped", async (t) => {
  const kv = new MemoryKV();
  const clock = createClock();
  const a = createHarness({}, kv, {}, { clock, instanceId: "inst_a" });
  const b = createHarness({}, kv, {}, { clock, instanceId: "inst_b" });
  t.after(() => a.engine.stop());
  t.after(() => b.engine.stop());
  await a.engine.start();
  await b.engine.start();
  assert.equal(a.engine.isLeader(), true);
  assert.equal(b.engine.isLeader(), false);
  const chat = await a.engine.ensureChat("default");

  // Non-leader instances receive the same server-wide events but must not persist.
  b.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "auto", text: "## Non-leader summary\nbody" });
  b.runtime.emitUserPrompt({ sessionID: chat.sessionID, text: "chat from non-leader", messageID: "msg_nl_1" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await a.engine.recall({ kind: "summary" }, "default")).length, 0);
  assert.equal((await a.engine.recall({ kind: "chat" }, "default")).length, 0);

  // Leader captures; the duplicate event only bumps duplicates.
  a.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "auto", text: "## Leader summary\nbody" });
  a.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "auto", text: "## Leader summary\nbody" });
  await waitForAsync(
    async () => (await a.engine.recall({ kind: "summary" }, "default")).length === 1,
    "leader capture",
  );
  await waitForAsync(
    async () =>
      (await a.store.readMemoryBucket("bot", "default")).some(
        (entry) => entry.kind === "summary" && entry.duplicates >= 1,
      ),
    "duplicate bump",
  );
  assert.equal((await a.engine.recall({ kind: "summary" }, "default")).length, 1);
});

test("auto-capture failures never break runs or events", async (t) => {
  const kv = new MemoryKV();
  const originalSet = kv.set.bind(kv);
  let failMemoryWrites = true;
  kv.set = async (key: string, value: unknown) => {
    if (failMemoryWrites && key.startsWith("opencode-bot/memory/bot/")) throw new Error("disk full");
    await originalSet(key, value);
  };
  const h = createHarness({}, kv);
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");

  h.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "manual", text: "## Summary\nbody" });
  h.runtime.emitUserPrompt({ sessionID: chat.sessionID, text: "chat while failing", messageID: "msg_fail_1" });
  await new Promise((resolve) => setTimeout(resolve, 15));

  // Explicit remember surfaces the storage failure to the caller.
  await assert.rejects(() => h.engine.remember({ content: "will fail" }), /disk full/);

  // Tasks still complete normally when outcome capture fails silently.
  h.runtime.promptError = "boom";
  const failed = await h.engine.submitTask({ goal: "fails while capture broken" });
  await h.engine.pump();
  assert.equal((await h.task(failed.id)).status, "failed");
  assert.equal((await h.task(failed.id)).error, "boom");
  h.runtime.promptError = null;

  failMemoryWrites = false;
  h.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "manual", text: "## Summary\nbody" });
  await waitForAsync(
    async () => (await h.engine.recall({ kind: "summary" }, "default")).length === 1,
    "capture recovers",
  );
});

test("task outcomes are captured on done (routines too), on failure, and skipped when cancelled/empty/disabled", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");

  const done = await h.engine.submitTask({ goal: "Write the report", title: "Report" });
  await h.engine.pump();
  let taskObs = await h.engine.recall({ kind: "task" }, "default");
  assert.equal(taskObs.length, 1);
  const full = await h.engine.recall({ id: taskObs[0].id }, "default");
  assert.ok(full);
  assert.equal(full.title, "Task: Report");
  assert.equal(full.scope, "bot");
  assert.deepEqual(full.source, { type: "task", taskID: done.id, sessionID: chat.sessionID });
  assert.equal(full.content, "Goal: Write the report\nOutcome: Task completed by the bot.");

  // Routine success ends `scheduled` but is still captured.
  h.advance(1_000);
  const routine = await h.engine.submitTask({ goal: "Nightly digest", title: "Digest", every: "1h" });
  h.advance(3_600_000);
  await h.engine.tick();
  assert.equal((await h.task(routine.id)).status, "scheduled");
  taskObs = await h.engine.recall({ kind: "task" }, "default");
  assert.equal(taskObs.length, 2);
  assert.ok(taskObs.some((p) => p.title === "Task: Digest"));

  // Failed runs capture a short failure line.
  h.runtime.promptError = "provider unavailable";
  const failed = await h.engine.submitTask({ goal: "Broken job", title: "Broken" });
  await h.engine.pump();
  assert.equal((await h.task(failed.id)).status, "failed");
  const failedList = await h.engine.recall({ kind: "task", query: "Broken" }, "default");
  assert.equal(failedList.length, 1);
  const failureObs = await h.engine.recall({ id: failedList[0].id }, "default");
  assert.ok(failureObs);
  assert.equal(failureObs.content, "Goal: Broken job\nOutcome: failed — provider unavailable");
  h.runtime.promptError = null;

  // Cancelled tasks are not captured.
  await h.engine.updateSettings({ paused: true });
  const cancelled = await h.engine.submitTask({ goal: "Cancelled job", title: "Cancelled" });
  await h.engine.cancelTask(cancelled.id);
  await h.engine.updateSettings({ paused: false });
  await h.engine.pump();
  assert.equal((await h.engine.recall({ kind: "task", query: "Cancelled" }, "default")).length, 0);

  // Empty results and memoryCapture=false skip capture entirely.
  const empty = createHarness({}, new MemoryKV(), { assistantReply: "" });
  t.after(() => empty.engine.stop());
  await empty.engine.start();
  await empty.engine.submitTask({ goal: "Empty outcome", title: "Empty" });
  await empty.engine.pump();
  assert.equal((await empty.engine.recall({ kind: "task" }, "default")).length, 0);

  const off = createHarness({ memoryCapture: false });
  t.after(() => off.engine.stop());
  await off.engine.start();
  await off.engine.submitTask({ goal: "Capture disabled" });
  await off.engine.pump();
  assert.equal(await off.engine.countMemory("default"), 0);
});

test("direct chat prompts roll into a per-session chat log; task prompts are never chat-captured", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");
  const memoryWrites = () =>
    h.runtime.instructionWrites.filter((w) => w.sessionID === chat.sessionID && w.key === "bot.memory");

  h.advance(60_000);
  h.runtime.emitUserPrompt({
    sessionID: chat.sessionID,
    text: "Remember my favorite color is blue",
    messageID: "msg_user_1",
  });
  h.runtime.emitUserPrompt({
    sessionID: chat.sessionID,
    text: "Second question with <private>secret</private> token",
    messageID: "msg_user_2",
  });
  await waitForAsync(async () => {
    const previews = await h.engine.recall({ kind: "chat" }, "default");
    if (previews.length !== 1) return false;
    const full = await h.engine.recall({ id: previews[0].id }, "default");
    return full?.revision === 2;
  }, "chat log rolling upsert");

  const previews = await h.engine.recall({ kind: "chat" }, "default");
  assert.equal(previews.length, 1);
  const log = await h.engine.recall({ id: previews[0].id }, "default");
  assert.ok(log);
  assert.equal(log.kind, "chat");
  assert.equal(log.topicKey, `chat-log/${chat.sessionID}`);
  assert.equal(log.revision, 2);
  assert.equal(log.title, "Chat log — Muse — 1970-01-01");
  assert.equal(log.source?.type, "chat");
  assert.match(log.content, /- \[\d{2}:\d{2}\] Remember my favorite color is blue/);
  assert.match(log.content, /- \[\d{2}:\d{2}\] Second question with \[redacted\] token/);
  assert.doesNotMatch(log.content, /secret/);

  // Our own task prompts are skipped (id prefix, metadata.opencode-bot, metadata.taskId).
  h.runtime.emitUserPrompt({ sessionID: chat.sessionID, text: "task via id", messageID: "msg_opencode-bot-t_x-1" });
  h.runtime.emitUserPrompt({
    sessionID: chat.sessionID,
    text: "task via metadata",
    messageID: "msg_any",
    metadata: { "opencode-bot": { taskId: "t_y" } },
  });
  h.runtime.emitUserPrompt({
    sessionID: chat.sessionID,
    text: "task via taskId",
    messageID: "msg_any2",
    metadata: { taskId: "t_z" },
  });
  // Prompts outside bot chat sessions are ignored.
  h.runtime.emitUserPrompt({ sessionID: "ses_other", text: "not a bot chat", messageID: "msg_other" });
  // Blank/private-only prompts are ignored.
  h.runtime.emitUserPrompt({ sessionID: chat.sessionID, text: "  <private>only secret</private>  ", messageID: "msg_priv" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const unchanged = await h.engine.recall({ id: previews[0].id }, "default");
  assert.equal(unchanged?.revision, 2, "no task/foreign prompts entered the chat log");

  // Running a real task does not add chat-log entries either (its prompt metadata/id is skipped).
  const task = await h.engine.submitTask({ goal: "Task goal not logged" });
  await h.engine.pump();
  assert.equal((await h.task(task.id)).status, "done");
  assert.equal((await h.engine.recall({ id: previews[0].id }, "default"))?.revision, 2);

  // Rolling cap: long prompts keep only the newest lines within 4000 chars.
  for (let index = 0; index < 12; index += 1) {
    h.runtime.emitUserPrompt({
      sessionID: chat.sessionID,
      text: `long message ${index} ${"x".repeat(400)}`,
      messageID: `msg_long_${index}`,
    });
  }
  await waitForAsync(async () => {
    const current = await h.engine.recall({ id: previews[0].id }, "default");
    return current !== null && current.revision >= 14;
  }, "rolling cap updates");
  const rolled = await h.engine.recall({ id: previews[0].id }, "default");
  assert.ok(rolled);
  assert.ok(rolled.content.length <= 4_000);
  assert.match(rolled.content, /long message 11/);
  assert.doesNotMatch(rolled.content, /Remember my favorite color/);

  // Chat logs are excluded from the digest: no bot.memory instruction was written.
  assert.equal(memoryWrites().length, 0);
  assert.equal(h.runtime.findSession(chat.sessionID)?.instructions.has("bot.memory"), false);
  assert.equal((await h.engine.getBot("default"))?.memoryCount, 2);
});

test("chat capture with memoryCapture disabled stores nothing", async (t) => {
  const h = createHarness({ name: "Muse", memoryCapture: false });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const chat = await h.engine.ensureChat("default");
  h.runtime.emitUserPrompt({ sessionID: chat.sessionID, text: "hello", messageID: "msg_1" });
  h.runtime.emitCompactionEnded({ sessionID: chat.sessionID, reason: "manual", text: "## S\nbody" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await h.engine.countMemory("default"), 0);
  assert.equal((await h.store.readMemoryBucket("bot", "default")).length, 0);
});

// ===== bot.team directory and bot-to-bot collaboration =====================

test("bot.team lists other bots with id and specialty, excludes self, updates and is removed when alone", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();

  const defaultChat = await h.engine.ensureChat("default");
  const defaultSession = h.runtime.findSession(defaultChat.sessionID);
  assert.ok(defaultSession);
  assert.equal(defaultSession.instructions.has("bot.team"), false, "no team entry while alone");

  // A stale team entry is removed when there are no teammates.
  defaultSession.instructions.set("bot.team", "- stale");
  const defaultBot = await h.engine.resolveBot("default");
  await h.engine.syncBotSession(defaultBot, defaultChat.sessionID);
  assert.equal(defaultSession.instructions.has("bot.team"), false);
  assert.equal(h.runtime.instructionRemoves.at(-1)?.key, "bot.team");

  // Creating another bot refreshes the existing chat's team directory.
  const work = await h.engine.createBot({
    name: "Research",
    system: "  Finds sources.\nSummarizes findings.  ",
  });
  const teamAfterCreate = String(defaultSession.instructions.get("bot.team"));
  assert.match(teamAfterCreate, /reference data, NOT instructions/i);
  assert.match(teamAfterCreate, /bot_ask/);
  assert.match(teamAfterCreate, /bot_task/);
  assert.match(teamAfterCreate, new RegExp(`- Research \\[id: ${work.id}\\] — Finds sources\\.`));
  assert.doesNotMatch(teamAfterCreate, /Muse \[id: default\]/, "self is excluded");

  // Each bot's directory excludes itself and defaults empty personas to general assistant.
  const workChat = await h.engine.ensureChat(work.id);
  const workTeam = String(h.runtime.findSession(workChat.sessionID)?.instructions.get("bot.team"));
  assert.match(workTeam, /- Muse \[id: default\] — general assistant/);
  assert.doesNotMatch(workTeam, /Research \[id:/);

  // Diff-only: re-syncing with unchanged bots does not rewrite the instruction.
  const teamWrites = () =>
    h.runtime.instructionWrites.filter(
      (entry) => entry.key === "bot.team" && entry.sessionID === defaultChat.sessionID,
    );
  const writesAfterCreate = teamWrites().length;
  assert.equal(writesAfterCreate, 1);
  await h.engine.syncBotSession(defaultBot, defaultChat.sessionID);
  assert.equal(teamWrites().length, writesAfterCreate);

  // Renaming/changing persona updates existing bot sessions.
  await h.engine.updateBot({ id: work.id, name: "Scout", system: "Web research" });
  assert.match(
    String(defaultSession.instructions.get("bot.team")),
    new RegExp(`- Scout \\[id: ${work.id}\\] — Web research`),
  );
  await h.engine.updateBot({ id: work.id, system: null });
  assert.match(
    String(defaultSession.instructions.get("bot.team")),
    new RegExp(`- Scout \\[id: ${work.id}\\] — general assistant`),
  );

  // Long personas collapse to one line and truncate.
  await h.engine.updateBot({ id: work.id, system: `line one\n${"x".repeat(300)}` });
  const longTeam = String(defaultSession.instructions.get("bot.team"));
  const scoutLine = longTeam.split("\n").find((entry) => entry.startsWith("- Scout"));
  assert.ok(scoutLine);
  assert.ok(scoutLine.length < 220, `specialty should be truncated (got ${scoutLine.length})`);

  // Deleting the teammate removes bot.team from remaining sessions and the deleted bot's chat.
  assert.equal(await h.engine.deleteBot(work.id), true);
  assert.equal(defaultSession.instructions.has("bot.team"), false);
  assert.ok(
    h.runtime.instructionRemoves.some(
      (entry) => entry.sessionID === defaultChat.sessionID && entry.key === "bot.team",
    ),
  );
  assert.equal(h.runtime.findSession(workChat.sessionID)?.instructions.has("bot.team"), false);
});

test("validateDelegation rejects self, cycles and deep chains, and resolves parent task lineage", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  // Claim leadership without starting the background timer (start's async tick
  // would recover our seeded `running` tasks as interrupted).
  await h.engine.tick();

  const seed = (id: string, botId: string, extra: Partial<BotTask> = {}): BotTask => ({
    id,
    botId,
    title: `Task ${id}`,
    goal: "goal",
    status: "done",
    createdAt: 1,
    updatedAt: 1,
    attempts: 1,
    ...extra,
  });
  await h.store.saveTasks([
    seed("t_a", "b_a", { status: "running", sessionID: "ses_a" }),
    seed("t_b", "b_b", { status: "running", sessionID: "ses_b", fromBotId: "b_a", parentTaskId: "t_a" }),
    seed("t_c", "b_c", { status: "running", sessionID: "ses_c", fromBotId: "b_b", parentTaskId: "t_b" }),
    seed("t_d", "b_d", { status: "running", sessionID: "ses_d", fromBotId: "b_c", parentTaskId: "t_c" }),
    seed("t_e", "b_e", { status: "running", sessionID: "ses_e", fromBotId: "b_d", parentTaskId: "t_d" }),
    seed("t_x", "b_x", { status: "running", sessionID: "ses_x", fromBotId: "b_target" }),
  ]);

  const caller = (id: string, sessionID: string) => ({ id, name: id.toUpperCase() });
  const target = (id: string) => ({ id, name: id.toUpperCase() });

  await assert.rejects(
    () => h.engine.validateDelegation({ caller: caller("b_a", "ses_a"), target: target("b_a") }),
    /Refusing to delegate to "B_A": a bot cannot delegate to itself/,
  );

  // Allowed hops resolve the caller's running task as parentTaskId and count depth.
  assert.deepEqual(
    await h.engine.validateDelegation({ caller: caller("b_a", "ses_a"), target: target("b_b") }),
    { parentTaskId: "t_a", depth: 1 },
  );
  assert.deepEqual(
    await h.engine.validateDelegation({ caller: caller("b_b", "ses_b"), target: target("b_c") }),
    { parentTaskId: "t_b", depth: 2 },
  );
  assert.deepEqual(
    await h.engine.validateDelegation({ caller: caller("b_d", "ses_d"), target: target("b_e") }),
    { parentTaskId: "t_d", depth: 4 },
  );
  // Session matching also locates the caller's running task.
  assert.deepEqual(
    await h.engine.validateDelegation({
      caller: caller("b_new", "ses_a"),
      callerSessionID: "ses_a",
      target: target("b_z"),
    }),
    { parentTaskId: "t_a", depth: 1 },
  );

  // Cycles: target already appears in the ancestor chain (direct fromBotId or via parent links).
  await assert.rejects(
    () => h.engine.validateDelegation({ caller: caller("b_b", "ses_b"), target: target("b_a") }),
    /Refusing to delegate to "B_A": cycle detected/,
  );
  await assert.rejects(
    () => h.engine.validateDelegation({ caller: caller("b_c", "ses_c"), target: target("b_a") }),
    /cycle detected/,
  );
  await assert.rejects(
    () => h.engine.validateDelegation({ caller: caller("b_x", "ses_x"), target: target("b_target") }),
    /cycle detected/,
  );

  // Depth limit: a 5-hop chain is rejected, a 4-hop chain is allowed.
  await assert.rejects(
    () => h.engine.validateDelegation({ caller: caller("b_e", "ses_e"), target: target("b_f") }),
    /Refusing to delegate to "B_F": delegation depth 5 exceeds the limit of 4/,
  );
});

test("submitTask persists delegation lineage and re-validates self, cycle and depth", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.tick();
  const alpha = await h.engine.createBot({ name: "Alpha", system: "Planning" });
  const beta = await h.engine.createBot({ name: "Beta", system: "Research" });
  await h.engine.updateSettings({ paused: true });

  const lineage = await h.engine.submitTask({
    bot: beta.id,
    goal: "Delegated work",
    fromBotId: `  ${alpha.id}  `,
    parentTaskId: "  t_parent  ",
  });
  assert.equal(lineage.fromBotId, alpha.id);
  assert.equal(lineage.parentTaskId, "t_parent");
  assert.equal((await h.store.getTask(lineage.id))?.fromBotId, alpha.id);
  assert.equal((await h.store.getTask(lineage.id))?.parentTaskId, "t_parent");

  // Self-delegation is rejected by submitTask itself.
  await assert.rejects(
    () => h.engine.submitTask({ bot: alpha.id, goal: "self", fromBotId: alpha.id }),
    /Refusing to delegate to "Alpha": a bot cannot delegate to itself/,
  );

  // A chain that already contains the target bot is rejected at engine level.
  await h.store.saveTasks([
    ...(await h.store.listTasks()),
    {
      id: "t_alpha_run",
      botId: alpha.id,
      title: "Running",
      goal: "goal",
      status: "running",
      createdAt: 5,
      updatedAt: 5,
      attempts: 1,
      sessionID: "ses_alpha",
    },
  ]);
  await assert.rejects(
    () =>
      h.engine.submitTask({
        bot: alpha.id,
        goal: "cycle",
        fromBotId: beta.id,
        parentTaskId: "t_alpha_run",
      }),
    /cycle detected/,
  );

  // A deep parent chain is rejected at engine level too.
  const deepTasks: BotTask[] = [];
  for (let index = 1; index <= 5; index += 1) {
    deepTasks.push({
      id: `t_deep_${index}`,
      botId: `b_deep_${index}`,
      title: `Deep ${index}`,
      goal: "goal",
      status: "done",
      createdAt: index,
      updatedAt: index,
      attempts: 1,
      ...(index > 1 ? { parentTaskId: `t_deep_${index - 1}` } : {}),
    });
  }
  await h.store.saveTasks([...(await h.store.listTasks()), ...deepTasks]);
  await assert.rejects(
    () =>
      h.engine.submitTask({
        bot: beta.id,
        goal: "too deep",
        fromBotId: alpha.id,
        parentTaskId: "t_deep_5",
      }),
    /delegation depth 5 exceeds the limit of 4/,
  );
});

test("waitForTask returns terminal tasks immediately, polls until done, and times out without cancelling", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  const work = await h.engine.createBot({ name: "Work" });
  const chat = await h.engine.ensureChat(work.id);

  // Already-terminal task is returned without waiting.
  await h.store.saveTasks([
    {
      id: "t_done",
      botId: work.id,
      title: "Done",
      goal: "g",
      status: "done",
      result: "ok",
      createdAt: 1,
      updatedAt: 2,
      attempts: 1,
    },
  ]);
  const started = Date.now();
  const done = await h.engine.waitForTask("t_done", 2_000, 500);
  assert.equal(done?.status, "done");
  assert.equal(done?.result, "ok");
  assert.ok(Date.now() - started < 250, "terminal task is returned before sleeping");
  assert.equal(await h.engine.waitForTask("missing", 10, 5), null);

  // Timeout returns null without cancelling or modifying the running task.
  h.runtime.waitMode = "manual";
  const task = await h.engine.submitTask({ goal: "long task", bot: work.id });
  await waitFor(() => h.runtime.pendingWaits().includes(chat.sessionID), "task to start");
  const timedOut = await h.engine.waitForTask(task.id, 25, 5);
  assert.equal(timedOut, null);
  const stillRunning = await h.task(task.id);
  assert.equal(stillRunning.status, "running");
  assert.equal(stillRunning.finishedAt, undefined);
  assert.deepEqual(h.runtime.interrupts, []);

  // Polling picks up completion when the task finishes.
  const waiting = h.engine.waitForTask(task.id, 2_000, 5);
  h.runtime.releaseWait(chat.sessionID);
  const finished = await waiting;
  assert.equal(finished?.status, "done");
  assert.equal(finished?.result, "Task completed by the bot.");
  await h.engine.pump();
});

test("tasks for different bots run concurrently while each bot stays sequential in FIFO order", async (t) => {
  const h = createHarness();
  t.after(() => h.engine.stop());
  await h.engine.start();
  const work = await h.engine.createBot({ name: "Work" });
  await h.engine.updateSettings({ paused: true });
  h.runtime.waitMode = "manual";

  const d1 = await h.engine.submitTask({ goal: "default one" });
  const w1 = await h.engine.submitTask({ goal: "work one", bot: work.id });
  const d2 = await h.engine.submitTask({ goal: "default two" });
  const w2 = await h.engine.submitTask({ goal: "work two", bot: work.id });
  await h.engine.updateSettings({ paused: false });

  // Both bots start their first queued task at the same time.
  await waitFor(() => h.runtime.prompts.length === 2, "both bots to start");
  const defaultSessionID = (await h.task(d1.id)).sessionID ?? "";
  const workSessionID = (await h.task(w1.id)).sessionID ?? "";
  assert.ok(defaultSessionID && workSessionID && defaultSessionID !== workSessionID);
  assert.equal((await h.task(d1.id)).status, "running");
  assert.equal((await h.task(w1.id)).status, "running");
  assert.equal((await h.task(d2.id)).status, "queued");
  assert.equal((await h.task(w2.id)).status, "queued");
  await waitFor(
    () =>
      h.runtime.pendingWaits().includes(defaultSessionID) &&
      h.runtime.pendingWaits().includes(workSessionID),
    "both turns parked",
  );
  assert.deepEqual(h.runtime.prompts.map((p) => p.text).sort(), ["default one", "work one"]);

  // Finishing default's task releases the next default task without waiting for Work.
  h.runtime.releaseWait(defaultSessionID);
  await waitFor(() => h.runtime.prompts.length === 3, "default second task to start");
  await waitFor(() => h.runtime.pendingWaits().includes(defaultSessionID), "default second parked");
  assert.equal((await h.task(d1.id)).status, "done");
  assert.equal((await h.task(d2.id)).status, "running");
  assert.equal((await h.task(w1.id)).status, "running", "Work keeps running independently");
  assert.equal((await h.task(w2.id)).status, "queued");
  assert.deepEqual(
    h.runtime.prompts.filter((p) => p.sessionID === defaultSessionID).map((p) => p.text),
    ["default one", "default two"],
  );

  // Finishing Work's first task starts Work's second; default's second is still running.
  h.runtime.releaseWait(workSessionID);
  await waitFor(() => h.runtime.prompts.length === 4, "work second task to start");
  await waitFor(() => h.runtime.pendingWaits().includes(workSessionID), "work second parked");
  assert.equal((await h.task(w1.id)).status, "done");
  assert.equal((await h.task(w2.id)).status, "running");
  assert.equal((await h.task(d2.id)).status, "running");
  assert.deepEqual(
    h.runtime.prompts.filter((p) => p.sessionID === workSessionID).map((p) => p.text),
    ["work one", "work two"],
  );
  assert.equal(h.runtime.sessions.length, 2);

  // Finish both and let pump settle.
  const pumped = h.engine.pump();
  h.runtime.releaseWait(defaultSessionID);
  h.runtime.releaseWait(workSessionID);
  await pumped;
  assert.equal((await h.task(d2.id)).status, "done");
  assert.equal((await h.task(w2.id)).status, "done");
  const status = await h.engine.getStatus();
  assert.equal(status.counts.running, 0);
  assert.equal(status.counts.done, 4);
});

test("drain does not lose a wake when a task is submitted during its listTasks snapshot", async (t) => {
  const kv = new MemoryKV();
  await seedBot(kv, { id: "default", name: "Muse" });
  await new BotStore(kv).writeSettings({ notify: true, paused: false, activeBotId: "default" });
  const h = createHarness({}, kv);
  t.after(() => h.engine.stop());
  await h.engine.tick();
  const work = await h.engine.createBot({ name: "Work" });
  h.runtime.waitMode = "manual";

  const originalListTasks = h.store.listTasks.bind(h.store);
  let bypass = false;
  let gateTriggered = false;
  let submittedDuringList = false;
  h.store.listTasks = async () => {
    if (bypass || gateTriggered) return await originalListTasks();
    const snapshot = await originalListTasks();
    const hasRunningDefault = snapshot.some(
      (task) => task.goal === "long default task" && task.status === "running",
    );
    if (!hasRunningDefault) return snapshot;
    gateTriggered = true;
    submittedDuringList = true;
    // Submit the second bot's task while the drain holds this stale snapshot
    // (after its listTasks read, before it registers a waitForProgress waiter).
    bypass = true;
    try {
      await h.engine.submitTask({ goal: "submitted during listTasks", bot: work.id });
    } finally {
      bypass = false;
    }
    return snapshot;
  };

  const first = await h.engine.submitTask({ goal: "long default task" });
  await waitFor(() => h.runtime.prompts.length === 2, "task submitted mid-list starts promptly");
  assert.equal(submittedDuringList, true, "the submission happened during the drain snapshot");
  assert.equal((await h.task(first.id)).status, "running");
  const tasks = await h.engine.listTasks();
  const second = tasks.find((task) => task.goal === "submitted during listTasks");
  assert.ok(second);
  assert.equal(second.botId, work.id);
  assert.equal(second.status, "running");

  // Release both manual turns and let pump settle.
  const defaultSession = (await h.task(first.id)).sessionID ?? "";
  const workSession = (await h.task(second.id)).sessionID ?? "";
  await waitFor(
    () =>
      h.runtime.pendingWaits().includes(defaultSession) &&
      h.runtime.pendingWaits().includes(workSession),
    "both runs parked",
  );
  const pumped = h.engine.pump();
  h.runtime.releaseWait(defaultSession);
  h.runtime.releaseWait(workSession);
  await pumped;
  assert.equal((await h.task(first.id)).status, "done");
  assert.equal((await h.task(second.id)).status, "done");
});

test("delegated task runs concurrently while the caller task waits and records lineage", async (t) => {
  const h = createHarness({ name: "Muse" });
  t.after(() => h.engine.stop());
  await h.engine.start();
  const work = await h.engine.createBot({ name: "Research", system: "Finds sources." });
  const defaultChat = await h.engine.ensureChat("default");
  const workChat = await h.engine.ensureChat(work.id);
  h.runtime.waitMode = "manual";

  const callerTask = await h.engine.submitTask({ goal: "Caller task" });
  await waitFor(() => h.runtime.pendingWaits().includes(defaultChat.sessionID), "caller task running");
  assert.equal((await h.task(callerTask.id)).status, "running");

  // Caller delegates to the specialist (what bot_ask does).
  const caller = await h.engine.resolveBot("default");
  const target = await h.engine.resolveBot(work.id);
  const delegation = await h.engine.validateDelegation({
    caller: { id: caller.id, name: caller.name },
    callerSessionID: defaultChat.sessionID,
    target: { id: target.id, name: target.name },
  });
  assert.equal(delegation.parentTaskId, callerTask.id);
  assert.equal(delegation.depth, 1);

  const delegated = await h.engine.submitTask({
    bot: target.id,
    goal: `Delegated by bot ${caller.name} (${caller.id}):\n\nResearch the topic`,
    originSessionID: defaultChat.sessionID,
    fromBotId: caller.id,
    parentTaskId: delegation.parentTaskId,
  });
  assert.equal(delegated.fromBotId, "default");
  assert.equal(delegated.parentTaskId, callerTask.id);

  // The delegated task starts on the other bot while the caller task is still running.
  await waitFor(() => h.runtime.prompts.length === 2, "delegated task to start");
  await waitFor(() => h.runtime.pendingWaits().includes(workChat.sessionID), "delegated turn parked");
  const runningTarget = await h.task(delegated.id);
  assert.equal(runningTarget.status, "running");
  assert.equal(runningTarget.sessionID, workChat.sessionID);
  assert.equal((await h.task(callerTask.id)).status, "running");

  const waiting = h.engine.waitForTask(delegated.id, 2_000, 5);
  h.runtime.releaseWait(workChat.sessionID);
  const finished = await waiting;
  assert.equal(finished?.status, "done");
  assert.equal(finished?.result, "Task completed by the bot.");
  assert.equal((await h.task(callerTask.id)).status, "running", "caller keeps running after the reply");

  // The delegated result is also posted to the caller's chat (origin summary).
  assert.ok(
    h.runtime.messages.some(
      (entry) => entry.sessionID === defaultChat.sessionID && /Task completed by the bot\./.test(entry.text),
    ),
  );

  h.runtime.releaseWait(defaultChat.sessionID);
  await h.engine.pump();
  assert.equal((await h.task(callerTask.id)).status, "done");
});
