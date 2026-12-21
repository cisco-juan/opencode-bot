import { test } from "node:test";
import assert from "node:assert/strict";

import { handleBotCommand, parseBotCommand } from "../src/bot/commands.ts";
import { LocalVault } from "../src/bot/vault-local.ts";
import type {
  BotEngine,
  CreateBotInput,
  ListTasksFilter,
  MemoryStats,
  RecallInput,
  RememberInput,
  SettingsPatch,
  SubmitTaskInput,
  UpdateBotInput,
} from "../src/bot/engine.ts";
import type {
  BotInfo,
  BotRecord,
  BotSettings,
  BotStatus,
  BotTask,
  MemoryObservation,
  MemoryPreview,
  MemoryScope,
  SettingsView,
} from "../src/bot/types.ts";
import { MemoryKV } from "./helpers.ts";

// ----- parseBotCommand -----------------------------------------------------

test("parseBotCommand: empty and help", () => {
  assert.deepEqual(parseBotCommand(""), { type: "help" });
  assert.deepEqual(parseBotCommand("   \n "), { type: "help" });
  assert.deepEqual(parseBotCommand("help"), { type: "help" });
  assert.deepEqual(parseBotCommand("  HELP  "), { type: "help" });
  assert.deepEqual(parseBotCommand("help me write a poem"), { type: "submit", goal: "help me write a poem" });
});

test("parseBotCommand: single-token commands only match alone", () => {
  assert.deepEqual(parseBotCommand("status"), { type: "status" });
  assert.deepEqual(parseBotCommand("  status "), { type: "status" });
  assert.deepEqual(parseBotCommand("status of the deploy"), { type: "submit", goal: "status of the deploy" });
  assert.deepEqual(parseBotCommand("pause"), { type: "pause" });
  assert.deepEqual(parseBotCommand("pause the newsletter"), { type: "submit", goal: "pause the newsletter" });
  assert.deepEqual(parseBotCommand("resume"), { type: "resume" });
  assert.deepEqual(parseBotCommand("resume work on the report"), { type: "submit", goal: "resume work on the report" });
  assert.deepEqual(parseBotCommand("bots"), { type: "bots" });
  assert.deepEqual(parseBotCommand("bots for hire"), { type: "submit", goal: "bots for hire" });
});

test("parseBotCommand: tasks", () => {
  assert.deepEqual(parseBotCommand("tasks"), { type: "tasks" });
  assert.deepEqual(parseBotCommand("tasks 5"), { type: "tasks", limit: 5 });
  assert.deepEqual(parseBotCommand("TASKS 12"), { type: "tasks", limit: 12 });
  assert.deepEqual(parseBotCommand("tasks 0"), { type: "submit", goal: "tasks 0" });
  assert.deepEqual(parseBotCommand("tasks -2"), { type: "submit", goal: "tasks -2" });
  assert.deepEqual(parseBotCommand("tasks abc"), { type: "submit", goal: "tasks abc" });
  assert.deepEqual(parseBotCommand("tasks for tomorrow"), { type: "submit", goal: "tasks for tomorrow" });
});

test("parseBotCommand: task / show / cancel / retry", () => {
  assert.deepEqual(parseBotCommand("task t_1"), { type: "task", id: "t_1" });
  assert.deepEqual(parseBotCommand("show t_2"), { type: "task", id: "t_2" });
  assert.deepEqual(parseBotCommand("task t_1 extra words"), { type: "task", id: "t_1" });
  assert.deepEqual(parseBotCommand("task"), { type: "task", id: "" });
  assert.deepEqual(parseBotCommand("cancel t_3"), { type: "cancel", id: "t_3" });
  assert.deepEqual(parseBotCommand("cancel"), { type: "cancel", id: "" });
  assert.deepEqual(parseBotCommand("retry t_4"), { type: "retry", id: "t_4" });
  assert.deepEqual(parseBotCommand("retry"), { type: "retry", id: "" });
});

test("parseBotCommand: use and new", () => {
  assert.deepEqual(parseBotCommand("use Work"), { type: "use", bot: "Work" });
  assert.deepEqual(parseBotCommand("use work bot"), { type: "use", bot: "work bot" });
  assert.deepEqual(parseBotCommand("use"), { type: "use", bot: "" });
  assert.deepEqual(parseBotCommand("new Research"), { type: "new", name: "Research" });
  assert.deepEqual(parseBotCommand("new Research opencode-go/model-a"), {
    type: "new",
    name: "Research",
    model: "opencode-go/model-a",
  });
  assert.deepEqual(parseBotCommand("new Work Bot other/model-c#fast"), {
    type: "new",
    name: "Work Bot",
    model: "other/model-c#fast",
  });
  assert.deepEqual(parseBotCommand("new Work Bot"), { type: "new", name: "Work Bot" });
  assert.deepEqual(parseBotCommand("new"), { type: "new", name: "" });
});

test("parseBotCommand: model", () => {
  assert.deepEqual(parseBotCommand("model"), { type: "model-show" });
  assert.deepEqual(parseBotCommand("model opencode-go/deepseek-v4.1-flash"), {
    type: "model-set",
    model: "opencode-go/deepseek-v4.1-flash",
  });
  assert.deepEqual(parseBotCommand("model opencode-go/gpt-6-luna#fast"), {
    type: "model-set",
    model: "opencode-go/gpt-6-luna#fast",
  });
  assert.deepEqual(parseBotCommand("model default"), { type: "model-reset" });
  assert.deepEqual(parseBotCommand("model reset"), { type: "model-reset" });
  assert.deepEqual(parseBotCommand("model DEFAULT"), { type: "model-reset" });
  assert.deepEqual(parseBotCommand("model list"), { type: "model-list" });
  assert.deepEqual(parseBotCommand("model LIST"), { type: "model-list" });
  assert.deepEqual(parseBotCommand("model list claude"), { type: "model-list", query: "claude" });
  assert.deepEqual(parseBotCommand("model list opencode-go fast"), {
    type: "model-list",
    query: "opencode-go fast",
  });
});

test("parseBotCommand: every and remember", () => {
  assert.deepEqual(parseBotCommand("every 1h30m check the inbox"), {
    type: "every",
    every: "1h30m",
    goal: "check the inbox",
  });
  assert.deepEqual(parseBotCommand("every 30m summarise\nweekly notes"), {
    type: "every",
    every: "30m",
    goal: "summarise\nweekly notes",
  });
  assert.deepEqual(parseBotCommand("every 1h"), { type: "every", every: "1h", goal: "" });
  assert.deepEqual(parseBotCommand("every"), { type: "every", every: "", goal: "" });
  assert.deepEqual(parseBotCommand("remember the user prefers tea"), {
    type: "remember",
    note: "the user prefers tea",
  });
  assert.deepEqual(parseBotCommand("remember"), { type: "remember", note: "" });
});

test("parseBotCommand: anything else becomes a trimmed goal", () => {
  assert.deepEqual(parseBotCommand("  Write a summary of the repo  "), {
    type: "submit",
    goal: "Write a summary of the repo",
  });
  assert.deepEqual(parseBotCommand("summarize\nmultiple\nlines"), {
    type: "submit",
    goal: "summarize\nmultiple\nlines",
  });
  assert.deepEqual(parseBotCommand("helpx"), { type: "submit", goal: "helpx" });
});

// ----- handleBotCommand ----------------------------------------------------

function makeBotRecord(id: string, name: string, model: string | null = null): BotRecord {
  return {
    id,
    name,
    model,
    system: null,
    color: null,
    icon: null,
    sessionID: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

class FakeEngine {
  bots: BotRecord[] = [makeBotRecord("default", "Muse", "opencode-go/model-a"), makeBotRecord("b_work", "Work")];
  tasks: BotTask[] = [
    {
      id: "t_done",
      botId: "default",
      title: "Done task",
      goal: "Did it",
      status: "done",
      createdAt: 1,
      updatedAt: 2,
      attempts: 1,
      result: "Finished",
    },
    {
      id: "t_failed",
      botId: "default",
      title: "Failed task",
      goal: "Try it",
      status: "failed",
      createdAt: 2,
      updatedAt: 3,
      attempts: 1,
      error: "boom",
    },
    {
      id: "t_queued",
      botId: "default",
      title: "Queued task",
      goal: "Later",
      status: "queued",
      createdAt: 3,
      updatedAt: 3,
      attempts: 0,
    },
    {
      id: "t_work",
      botId: "b_work",
      title: "Work task",
      goal: "Do work",
      status: "queued",
      createdAt: 4,
      updatedAt: 4,
      attempts: 0,
    },
  ];
  settings: BotSettings = { notify: true, paused: false, activeBotId: "default" };
  models: string[] = ["opencode-go/model-a", "opencode-go/model-b#fast", "other/model-c"];
  observations: Array<{ botId: string; scope: MemoryScope; obs: MemoryObservation }> = [
    {
      botId: "default",
      scope: "bot",
      obs: {
        id: "mem_tea",
        scope: "bot",
        kind: "note",
        title: "Likes tea",
        content: "Likes tea",
        createdAt: 50,
        updatedAt: 50,
        revision: 1,
        duplicates: 0,
        hash: "h_tea",
      },
    },
  ];
  calls: Array<{ method: string; args: unknown[] }> = [];
  errors: Record<string, string> = {};
  private nextTask = 1;
  private nextMem = 1;

  private record(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
    const message = this.errors[method];
    if (message) throw new Error(message);
  }

  private activeBot(): BotRecord {
    return (
      this.bots.find((bot) => bot.id === this.settings.activeBotId) ??
      this.bots.find((bot) => bot.id === "default") ??
      this.bots[0]
    );
  }

  private view(): SettingsView {
    const active = this.activeBot();
    return {
      name: active?.name ?? "Bot",
      model: active?.model ?? null,
      notify: this.settings.notify,
      paused: this.settings.paused,
      activeBotId: active?.id ?? null,
    };
  }

  private info(bot: BotRecord): BotInfo {
    return {
      ...bot,
      active: this.activeBot()?.id === bot.id,
      busy: false,
      counts: { queued: 0, running: 0, scheduled: 0, done: 0, failed: 0, cancelled: 0 },
      context: null,
      memoryCount: 0,
    };
  }

  async resolveBot(ref?: string): Promise<BotRecord> {
    this.record("resolveBot", ref);
    const trimmed = typeof ref === "string" ? ref.trim() : "";
    if (trimmed.length > 0) {
      const found =
        this.bots.find((bot) => bot.id === trimmed) ??
        this.bots.find((bot) => bot.name.toLowerCase() === trimmed.toLowerCase());
      if (!found) throw new Error(`Unknown bot "${trimmed}". Use /bot bots to list bots.`);
      return { ...found };
    }
    const active = this.activeBot();
    if (!active) throw new Error("No bots");
    return { ...active };
  }

  async getStatus(): Promise<BotStatus> {
    this.record("getStatus");
    const active = this.activeBot();
    return {
      name: active?.name ?? "Bot",
      paused: this.settings.paused,
      model: active?.model ?? null,
      agent: "bot",
      activeBotId: active?.id ?? null,
      botCount: this.bots.length,
      counts: { queued: 2, running: 0, scheduled: 1, done: 2, failed: 1, cancelled: 0 },
    };
  }

  async listBots(): Promise<BotInfo[]> {
    this.record("listBots");
    return this.bots.map((bot) => this.info(bot));
  }

  async listTasks(filter?: ListTasksFilter): Promise<BotTask[]> {
    this.record("listTasks", filter);
    let result = this.tasks.filter(
      (task) => (!filter?.status || task.status === filter.status) && (!filter?.bot || task.botId === filter.bot),
    );
    if (filter?.limit) result = result.slice(0, filter.limit);
    return result;
  }

  async getTask(id: string): Promise<BotTask | null> {
    return this.tasks.find((task) => task.id === id) ?? null;
  }

  async cancelTask(id: string): Promise<BotTask | null> {
    this.record("cancelTask", id);
    const task = this.tasks.find((entry) => entry.id === id);
    if (!task) return null;
    task.status = "cancelled";
    return { ...task };
  }

  async retryTask(id: string): Promise<BotTask | null> {
    this.record("retryTask", id);
    const task = this.tasks.find((entry) => entry.id === id);
    if (!task) return null;
    task.status = "queued";
    return { ...task };
  }

  async getSettings(): Promise<SettingsView> {
    return this.view();
  }

  async updateSettings(patch: SettingsPatch): Promise<SettingsView> {
    this.record("updateSettings", patch);
    if (typeof patch.notify === "boolean") this.settings.notify = patch.notify;
    if (typeof patch.paused === "boolean") this.settings.paused = patch.paused;
    if (typeof patch.activeBotId === "string") {
      const target = this.bots.find((bot) => bot.id === patch.activeBotId);
      if (!target) throw new Error(`Unknown bot "${patch.activeBotId}". Use /bot bots to list bots.`);
      this.settings.activeBotId = target.id;
    }
    return this.view();
  }

  async createBot(input: CreateBotInput): Promise<BotInfo> {
    this.record("createBot", input);
    const name = input.name.trim();
    if (!name) throw new Error("Bot name cannot be empty");
    const bot: BotRecord = {
      id: `b_new_${this.bots.length}`,
      name,
      model: input.model ?? null,
      system: null,
      color: null,
      icon: input.icon ?? null,
      sessionID: null,
      createdAt: 100,
      updatedAt: 100,
    };
    this.bots.push(bot);
    return this.info(bot);
  }

  async updateBot(input: UpdateBotInput): Promise<BotInfo | null> {
    this.record("updateBot", input);
    const bot = this.bots.find((entry) => entry.id === input.id);
    if (!bot) return null;
    if (input.name !== undefined) bot.name = input.name.trim();
    if (input.model !== undefined) bot.model = input.model;
    return this.info(bot);
  }

  async submitTask(input: SubmitTaskInput): Promise<BotTask> {
    this.record("submitTask", input);
    const id = `t_new_${this.nextTask}`;
    this.nextTask += 1;
    const task: BotTask = {
      id,
      botId: input.bot ?? (this.activeBot()?.id ?? "default"),
      title: input.title ?? input.goal.split("\n")[0],
      goal: input.goal,
      status: input.every ? "scheduled" : "queued",
      createdAt: 100,
      updatedAt: 100,
      attempts: 0,
    };
    if (input.model) task.model = input.model;
    if (input.originSessionID) task.originSessionID = input.originSessionID;
    if (input.every) {
      const everyMs = 3_600_000;
      task.routine = { everyMs, nextRunAt: 100 + everyMs };
    }
    this.tasks.push(task);
    return { ...task };
  }

  async remember(input: RememberInput, botRef?: string): Promise<MemoryObservation> {
    this.record("remember", input, botRef);
    const botId = input.bot ?? botRef ?? this.activeBot()?.id ?? "default";
    const scope: MemoryScope = input.scope === "shared" ? "shared" : "bot";
    const kind = (input.kind ?? "note") as MemoryObservation["kind"];
    const content = input.content;
    const title = input.title ?? content.split("\n")[0].slice(0, 60);
    const topic = input.topic;
    const bucket = this.observations.filter(
      (entry) => entry.scope === scope && (scope === "shared" || entry.botId === botId),
    );
    if (topic !== undefined) {
      const existing = bucket.find((entry) => entry.obs.topicKey === topic);
      if (existing) {
        existing.obs.title = title;
        existing.obs.content = content;
        existing.obs.updatedAt = 60;
        existing.obs.revision += 1;
        return { ...existing.obs };
      }
    }
    const obs: MemoryObservation = {
      id: `mem_dyn_${this.nextMem}`,
      scope,
      kind,
      title,
      content,
      ...(topic !== undefined ? { topicKey: topic } : {}),
      createdAt: 60,
      updatedAt: 60,
      revision: 1,
      duplicates: 0,
      ...(input.pinned === true ? { pinned: true } : {}),
      hash: `h_${this.nextMem}`,
    };
    this.nextMem += 1;
    this.observations.push({ botId: scope === "shared" ? "shared" : botId, scope, obs });
    return { ...obs };
  }

  private visibleMemory(botId: string, scope: "bot" | "shared" | "all" = "all"): MemoryObservation[] {
    return this.observations
      .filter((entry) => {
        if (scope === "shared") return entry.scope === "shared";
        if (scope === "bot") return entry.scope === "bot" && entry.botId === botId;
        return entry.scope === "shared" || entry.botId === botId;
      })
      .map((entry) => entry.obs);
  }

  async recall(input: { id: string } & RecallInput, botRef?: string): Promise<MemoryObservation | null>;
  async recall(input?: RecallInput, botRef?: string): Promise<MemoryPreview[]>;
  async recall(input: RecallInput = {}, botRef?: string): Promise<MemoryPreview[] | MemoryObservation | null> {
    const bot = await this.resolveBot(botRef);
    if (input.id !== undefined) {
      return (
        this.observations.find((entry) => entry.obs.id === input.id && (entry.scope === "shared" || entry.botId === bot.id))
          ?.obs ?? null
      );
    }
    this.record("recall", input, botRef);
    let list = this.visibleMemory(bot.id, input.scope ?? "all");
    if (input.kind !== undefined) list = list.filter((obs) => obs.kind === input.kind);
    const needle = input.query?.trim().toLowerCase() ?? "";
    if (needle.length > 0) {
      list = list.filter(
        (obs) =>
          obs.title.toLowerCase().includes(needle) ||
          obs.content.toLowerCase().includes(needle) ||
          (obs.topicKey ?? "").toLowerCase().includes(needle),
      );
    }
    const limit = input.limit ?? 8;
    return list.slice(0, limit).map((obs) => ({
      id: obs.id,
      scope: obs.scope,
      kind: obs.kind,
      title: obs.title,
      preview: obs.content.replace(/\s+/g, " ").slice(0, 300),
      ...(obs.topicKey !== undefined ? { topicKey: obs.topicKey } : {}),
      pinned: obs.pinned === true,
      updatedAt: obs.updatedAt,
      score: needle.length > 0 ? 3 : 0,
    }));
  }

  async forgetMemory(id: string, botRef?: string): Promise<{ deleted: boolean }> {
    this.record("forgetMemory", id, botRef);
    const bot = await this.resolveBot(botRef);
    const index = this.observations.findIndex(
      (entry) => entry.obs.id === id && (entry.scope === "shared" || entry.botId === bot.id),
    );
    if (index === -1) return { deleted: false };
    this.observations.splice(index, 1);
    return { deleted: true };
  }

  async pinMemory(id: string, pinned: boolean, botRef?: string): Promise<MemoryObservation | null> {
    this.record("pinMemory", id, pinned, botRef);
    const bot = await this.resolveBot(botRef);
    const entry = this.observations.find(
      (item) => item.obs.id === id && (item.scope === "shared" || item.botId === bot.id),
    );
    if (!entry) return null;
    if (pinned) entry.obs.pinned = true;
    else delete entry.obs.pinned;
    return { ...entry.obs };
  }

  async shareMemory(id: string, botRef?: string): Promise<MemoryObservation | null> {
    this.record("shareMemory", id, botRef);
    const bot = await this.resolveBot(botRef);
    const entry = this.observations.find((item) => item.obs.id === id && item.scope === "bot" && item.botId === bot.id);
    if (!entry) {
      const already = this.observations.find((item) => item.obs.id === id && item.scope === "shared");
      return already ? { ...already.obs } : null;
    }
    entry.scope = "shared";
    entry.botId = "shared";
    entry.obs.scope = "shared";
    return { ...entry.obs };
  }

  async memoryStats(botRef?: string): Promise<MemoryStats> {
    this.record("memoryStats", botRef);
    const bot = await this.resolveBot(botRef);
    const botObs = this.visibleMemory(bot.id, "bot");
    const sharedObs = this.visibleMemory(bot.id, "shared");
    const all = [...sharedObs, ...botObs];
    const kinds: Record<string, number> = {};
    for (const obs of all) kinds[obs.kind] = (kinds[obs.kind] ?? 0) + 1;
    const toPreview = (obs: MemoryObservation): MemoryPreview => ({
      id: obs.id,
      scope: obs.scope,
      kind: obs.kind,
      title: obs.title,
      preview: obs.content.slice(0, 300),
      ...(obs.topicKey !== undefined ? { topicKey: obs.topicKey } : {}),
      pinned: obs.pinned === true,
      updatedAt: obs.updatedAt,
      score: 0,
    });
    return {
      bot: { ...bot },
      total: all.length,
      botCount: botObs.length,
      sharedCount: sharedObs.length,
      kinds,
      pinned: all.filter((obs) => obs.pinned === true).map(toPreview),
      recent: all.filter((obs) => obs.pinned !== true).slice(0, 5).map(toPreview),
    };
  }

  async listModels(): Promise<string[]> {
    this.record("listModels");
    return this.models;
  }
}

function asEngine(fake: FakeEngine): BotEngine {
  return fake as unknown as BotEngine;
}

test("handleBotCommand: help, status and bots", async () => {
  const fake = new FakeEngine();
  const help = await handleBotCommand(asEngine(fake), "help");
  for (const fragment of [
    "Bot commands:",
    "status",
    "bots — list bots",
    "use <bot>",
    "new <name> [model]",
    "tasks [n]",
    "task <id>",
    "cancel <id>",
    "retry <id>",
    "model <provider/model[#variant]>",
    "model default|reset",
    "model list [query]",
    "every <duration> <goal>",
    "remember <note>",
  ]) {
    assert.ok(help.includes(fragment), `help should mention ${fragment}`);
  }

  const status = await handleBotCommand(asEngine(fake), "status");
  assert.match(status, /Muse — active/);
  assert.match(status, /Bots: 2 \(active: default\)/);
  assert.match(status, /queued 2, running 0, scheduled 1, done 2, failed 1, cancelled 0/);

  const bots = await handleBotCommand(asEngine(fake), "bots");
  assert.match(bots, /Bots \(2\):/);
  assert.match(bots, /default {2}Muse \[active\] {2}model: opencode-go\/model-a {2}chat: none/);
  assert.match(bots, /b_work {2}Work {2}model: default {2}chat: none/);
});

test("handleBotCommand: use and new", async () => {
  const fake = new FakeEngine();
  assert.equal(await handleBotCommand(asEngine(fake), "use"), "Usage: use <bot>");
  const used = await handleBotCommand(asEngine(fake), "use Work");
  assert.equal(used, "Active bot: Work (b_work)");
  assert.equal(fake.settings.activeBotId, "b_work");

  const missing = await handleBotCommand(asEngine(fake), "use Ghost");
  assert.match(missing, /^Error: Unknown bot "Ghost"/);

  assert.equal(await handleBotCommand(asEngine(fake), "new"), "Usage: new <name> [model]");
  const created = await handleBotCommand(asEngine(fake), "new Research opencode-go/model-a");
  assert.deepEqual(fake.calls.at(-1), {
    method: "createBot",
    args: [{ name: "Research", model: "opencode-go/model-a" }],
  });
  assert.equal(created, 'Created bot b_new_2: Research (model opencode-go/model-a). Switch with "use Research".');

  const plain = await handleBotCommand(asEngine(fake), "new Ops Bot");
  assert.deepEqual(fake.calls.at(-1), { method: "createBot", args: [{ name: "Ops Bot" }] });
  assert.match(plain, /Created bot b_new_\d+: Ops Bot\. /);

  fake.errors.createBot = 'Unknown model "x/y". Available: opencode-go/model-a';
  assert.match(await handleBotCommand(asEngine(fake), "new Bad x/y"), /^Error: Unknown model/);
});

test("handleBotCommand: tasks list (active bot) and task detail", async () => {
  const fake = new FakeEngine();
  const listed = await handleBotCommand(asEngine(fake), "tasks 2");
  assert.deepEqual(fake.calls.at(-1), { method: "listTasks", args: [{ limit: 2, bot: "default" }] });
  assert.match(listed, /Bot tasks \(2\):/);
  assert.match(listed, /t_done \[done\] Done task/);
  assert.doesNotMatch(listed, /t_work/);

  const detail = await handleBotCommand(asEngine(fake), "task t_failed");
  assert.match(detail, /Task t_failed/);
  assert.match(detail, /Bot: default/);
  assert.match(detail, /Status: failed/);
  assert.match(detail, /Error:\nboom/);

  assert.equal(await handleBotCommand(asEngine(fake), "show nope"), "Task not found: nope");
  assert.equal(await handleBotCommand(asEngine(fake), "task"), "Usage: task <id>");

  // After switching the active bot, tasks follow the active bot.
  await handleBotCommand(asEngine(fake), "use b_work");
  const work = await handleBotCommand(asEngine(fake), "tasks");
  assert.deepEqual(fake.calls.at(-1), { method: "listTasks", args: [{ limit: undefined, bot: "b_work" }] });
  assert.match(work, /t_work \[queued\] Work task/);

  fake.tasks = [];
  assert.equal(await handleBotCommand(asEngine(fake), "tasks"), "No bot tasks.");
});

test("handleBotCommand: cancel", async () => {
  const fake = new FakeEngine();
  assert.equal(await handleBotCommand(asEngine(fake), "cancel"), "Usage: cancel <id>");
  assert.equal(await handleBotCommand(asEngine(fake), "cancel nope"), "Task not found: nope");
  assert.equal(await handleBotCommand(asEngine(fake), "cancel t_done"), "Task t_done is already done.");
  assert.equal(fake.calls.filter((call) => call.method === "cancelTask").length, 0);

  const reply = await handleBotCommand(asEngine(fake), "cancel t_queued");
  assert.equal(reply, "Cancelled t_queued: Queued task");
  assert.equal(fake.tasks.find((task) => task.id === "t_queued")?.status, "cancelled");

  fake.tasks.push({
    id: "t_boom",
    botId: "default",
    title: "Boom",
    goal: "Boom",
    status: "queued",
    createdAt: 9,
    updatedAt: 9,
    attempts: 0,
  });
  fake.errors.cancelTask = "storage exploded";
  assert.equal(await handleBotCommand(asEngine(fake), "cancel t_boom"), "Error: storage exploded");
});

test("handleBotCommand: retry", async () => {
  const fake = new FakeEngine();
  assert.equal(await handleBotCommand(asEngine(fake), "retry"), "Usage: retry <id>");
  assert.equal(await handleBotCommand(asEngine(fake), "retry nope"), "Task not found: nope");
  assert.equal(
    await handleBotCommand(asEngine(fake), "retry t_queued"),
    "Task t_queued is queued; only failed or cancelled tasks can be retried.",
  );
  const reply = await handleBotCommand(asEngine(fake), "retry t_failed");
  assert.equal(reply, "Retrying t_failed: Failed task");
  assert.equal(fake.tasks.find((task) => task.id === "t_failed")?.status, "queued");
});

test("handleBotCommand: model show, set, reset, list", async () => {
  const fake = new FakeEngine();
  assert.equal(await handleBotCommand(asEngine(fake), "model"), "Model (Muse): opencode-go/model-a");

  fake.bots[0].model = null;
  assert.match(await handleBotCommand(asEngine(fake), "model"), /Model \(Muse\): not set/);

  const set = await handleBotCommand(asEngine(fake), "model opencode-go/model-b#fast");
  assert.equal(set, "Model for Muse set to opencode-go/model-b#fast.");
  assert.deepEqual(fake.calls.at(-1), {
    method: "updateBot",
    args: [{ id: "default", model: "opencode-go/model-b#fast" }],
  });

  const reset = await handleBotCommand(asEngine(fake), "model default");
  assert.equal(reset, "Model for Muse cleared; the chat session default will be used.");
  assert.deepEqual(fake.calls.at(-1), { method: "updateBot", args: [{ id: "default", model: null }] });
  assert.equal(fake.bots[0].model, null);

  fake.errors.updateBot = 'Unknown model "bad". Available: opencode-go/model-a';
  assert.equal(await handleBotCommand(asEngine(fake), "model bad"), 'Error: Unknown model "bad". Available: opencode-go/model-a');

  delete fake.errors.updateBot;
  const all = await handleBotCommand(asEngine(fake), "model list");
  assert.match(all, /Available models \(3\):/);
  assert.match(all, /opencode-go\/model-a/);
  assert.match(all, /opencode-go\/model-b#fast/);

  const filtered = await handleBotCommand(asEngine(fake), "model list fast");
  assert.match(filtered, /Available models \(1\):/);
  assert.match(filtered, /opencode-go\/model-b#fast/);
  assert.doesNotMatch(filtered, /other\/model-c/);

  assert.equal(await handleBotCommand(asEngine(fake), "model list zzz"), 'No models match "zzz".');
  fake.models = [];
  assert.equal(await handleBotCommand(asEngine(fake), "model list"), "No models available.");
});

test("handleBotCommand: pause and resume", async () => {
  const fake = new FakeEngine();
  const paused = await handleBotCommand(asEngine(fake), "pause");
  assert.match(paused, /Bot paused/);
  assert.equal(fake.settings.paused, true);
  const resumed = await handleBotCommand(asEngine(fake), "resume");
  assert.equal(resumed, "Bot resumed.");
  assert.equal(fake.settings.paused, false);

  fake.errors.updateSettings = "cannot save";
  assert.equal(await handleBotCommand(asEngine(fake), "pause"), "Error: cannot save");
});

test("handleBotCommand: every", async () => {
  const fake = new FakeEngine();
  assert.match(await handleBotCommand(asEngine(fake), "every"), /^Usage: every <duration> <goal>/);
  assert.match(await handleBotCommand(asEngine(fake), "every 1h"), /^Usage: every <duration> <goal>/);
  assert.equal(fake.calls.filter((call) => call.method === "submitTask").length, 0);

  const reply = await handleBotCommand(asEngine(fake), "every 1h check the inbox", "ses_origin");
  assert.deepEqual(fake.calls.at(-1), {
    method: "submitTask",
    args: [{ bot: "default", goal: "check the inbox", every: "1h", originSessionID: "ses_origin" }],
  });
  assert.match(reply, /^Scheduled bot task t_new_1 for Muse \(every 1h\): check the inbox/);
  assert.match(reply, /Next run: \d{4}-\d{2}-\d{2}T/);

  fake.errors.submitTask = 'Invalid duration "soon". Use values like 30s, 15m, 1h, 2d, 1w, or composites like 1h30m.';
  assert.match(await handleBotCommand(asEngine(fake), "every soon do it"), /^Error: Invalid duration "soon"/);
});

test("handleBotCommand: remember", async () => {
  const fake = new FakeEngine();
  assert.equal(await handleBotCommand(asEngine(fake), "remember"), "Usage: remember <note>");
  const reply = await handleBotCommand(asEngine(fake), "remember prefers dark mode");
  assert.match(reply, /^Saved memory mem_dyn_\d+ for Muse \(note, bot\) — created\.$/);
  assert.deepEqual(
    fake.calls.find((call) => call.method === "remember")?.args[0],
    { content: "prefers dark mode", kind: "note", scope: "bot", bot: "default" },
  );

  fake.errors.remember = "Memory content is required";
  assert.equal(await handleBotCommand(asEngine(fake), "remember x"), "Error: Memory content is required");
});

test("handleBotCommand: default submits a goal for the active bot with origin session", async () => {
  const fake = new FakeEngine();
  const reply = await handleBotCommand(asEngine(fake), "  Summarize the repo  ", "ses_42");
  assert.deepEqual(fake.calls.at(-1), {
    method: "submitTask",
    args: [{ bot: "default", goal: "Summarize the repo", originSessionID: "ses_42" }],
  });
  assert.equal(reply, "Queued bot task t_new_1 for Muse: Summarize the repo");

  fake.settings.paused = true;
  const pausedReply = await handleBotCommand(asEngine(fake), "Another task", "ses_42");
  assert.match(pausedReply, /^Bot is paused\. Queued bot task t_new_2 for Muse: Another task/);

  fake.errors.submitTask = "Task goal cannot be empty";
  assert.equal(await handleBotCommand(asEngine(fake), "x"), "Error: Task goal cannot be empty");
});

test("handleBotCommand: submits target the active bot after use", async () => {
  const fake = new FakeEngine();
  await handleBotCommand(asEngine(fake), "use b_work");
  await handleBotCommand(asEngine(fake), "remember uses Jira");
  assert.deepEqual(
    fake.calls.filter((call) => call.method === "remember").at(-1)?.args[0],
    { content: "uses Jira", kind: "note", scope: "bot", bot: "b_work" },
  );
  const reply = await handleBotCommand(asEngine(fake), "do work");
  assert.match(reply, /^Queued bot task t_new_1 for Work: do work/);
  assert.deepEqual(fake.calls.at(-1), {
    method: "submitTask",
    args: [{ bot: "b_work", goal: "do work" }],
  });
});

// ----- memory commands -----------------------------------------------------

test("parseBotCommand: memory subcommands", () => {
  assert.deepEqual(parseBotCommand("memory"), { type: "memory" });
  assert.deepEqual(parseBotCommand("memory search deploy notes"), { type: "memory-search", query: "deploy notes" });
  assert.deepEqual(parseBotCommand("memory search"), { type: "memory-search", query: "" });
  assert.deepEqual(parseBotCommand("memory show mem_1"), { type: "memory-show", id: "mem_1" });
  assert.deepEqual(parseBotCommand("memory show"), { type: "memory-show", id: "" });
  assert.deepEqual(parseBotCommand("memory forget mem_1"), { type: "memory-forget", id: "mem_1" });
  assert.deepEqual(parseBotCommand("memory pin mem_1"), { type: "memory-pin", id: "mem_1" });
  assert.deepEqual(parseBotCommand("memory unpin mem_1"), { type: "memory-unpin", id: "mem_1" });
  assert.deepEqual(parseBotCommand("memory share mem_1"), { type: "memory-share", id: "mem_1" });
  // Unknown subcommand text is treated as a search query.
  assert.deepEqual(parseBotCommand("memory deploy policy"), { type: "memory-search", query: "deploy policy" });
  // `memory ...` never falls through to a task goal.
  assert.notEqual(parseBotCommand("memory search x").type, "submit");
});

test("handleBotCommand: memory summary, search, show, forget, pin, share", async () => {
  const fake = new FakeEngine();
  const engine = asEngine(fake);

  const summary = await handleBotCommand(engine, "memory");
  assert.match(summary, /^Memory for Muse: 1 observations \(bot 1, shared 0\)/);
  assert.match(summary, /By kind: note 1/);
  assert.match(summary, /Recent:\n- mem_tea \[note\/bot\] Likes tea/);

  const search = await handleBotCommand(engine, "memory search tea");
  assert.match(search, /^Memories \(1\):/);
  assert.match(search, /\* mem_tea \[note\/bot\] Likes tea/);
  assert.match(search, /Likes tea/);
  assert.match(await handleBotCommand(engine, "memory search zzz"), /^No matching memories for Muse\./);
  assert.equal(await handleBotCommand(engine, "memory search"), "Usage: memory search <query>");

  const shown = await handleBotCommand(engine, "memory show mem_tea");
  assert.match(shown, /^Memory mem_tea/);
  assert.match(shown, /Kind: note/);
  assert.match(shown, /Content:\nLikes tea/);
  assert.equal(await handleBotCommand(engine, "memory show nope"), "Memory not found: nope");
  assert.equal(await handleBotCommand(engine, "memory show"), "Usage: memory show <id>");

  const pinned = await handleBotCommand(engine, "memory pin mem_tea");
  assert.equal(pinned, "Pinned memory mem_tea: Likes tea");
  assert.equal(fake.observations[0].obs.pinned, true);
  const unpinned = await handleBotCommand(engine, "memory unpin mem_tea");
  assert.equal(unpinned, "Unpinned memory mem_tea: Likes tea");
  assert.equal(fake.observations[0].obs.pinned, undefined);
  assert.equal(await handleBotCommand(engine, "memory pin nope"), "Memory not found: nope");
  assert.equal(await handleBotCommand(engine, "memory pin"), "Usage: memory pin <id>");

  const shared = await handleBotCommand(engine, "memory share mem_tea");
  assert.equal(shared, "Shared memory mem_tea (shared): Likes tea");
  assert.equal(fake.observations[0].scope, "shared");
  assert.equal(await handleBotCommand(engine, "memory share nope"), "Memory not found: nope");
  assert.equal(await handleBotCommand(engine, "memory share"), "Usage: memory share <id>");

  const forgot = await handleBotCommand(engine, "memory forget mem_tea");
  assert.equal(forgot, "Forgot memory mem_tea.");
  assert.equal(await handleBotCommand(engine, "memory forget mem_tea"), "Memory not found: mem_tea");
  assert.equal(await handleBotCommand(engine, "memory forget"), "Usage: memory forget <id>");
  assert.match(await handleBotCommand(engine, "memory"), /empty/);

  fake.errors.memoryStats = "stats failed";
  assert.equal(await handleBotCommand(engine, "memory"), "Error: stats failed");
});

// ----- local vault commands -------------------------------------------------

test("parseBotCommand: vault commands", () => {
  assert.deepEqual(parseBotCommand("vault"), { type: "vault-list" });
  assert.deepEqual(parseBotCommand("  VAULT   list "), { type: "vault-list" });
  assert.deepEqual(parseBotCommand("vault list"), { type: "vault-list" });
  assert.deepEqual(parseBotCommand("vault list extra"), { type: "vault-help" });
  assert.deepEqual(parseBotCommand("vault help"), { type: "vault-help" });
  assert.deepEqual(parseBotCommand("vault HELP"), { type: "vault-help" });
  assert.deepEqual(parseBotCommand("vault unknown"), { type: "vault-help" });

  assert.deepEqual(
    parseBotCommand("vault add ExampleAPI bearer https://api.example.com env:EXAMPLE_TOKEN"),
    {
      type: "vault-add",
      label: "ExampleAPI",
      auth: "bearer",
      origins: "https://api.example.com",
      source: "env:EXAMPLE_TOKEN",
    },
  );
  assert.deepEqual(
    parseBotCommand(
      "vault add MyAPI basic:alice https://api.example.com,http://localhost:3000 file:/tmp/My Secrets/token.txt",
    ),
    {
      type: "vault-add",
      label: "MyAPI",
      auth: "basic:alice",
      origins: "https://api.example.com,http://localhost:3000",
      source: "file:/tmp/My Secrets/token.txt",
    },
  );
  assert.deepEqual(
    parseBotCommand("vault add HeaderAPI header:X-API-Key https://api.example.com keyring:my_token"),
    {
      type: "vault-add",
      label: "HeaderAPI",
      auth: "header:X-API-Key",
      origins: "https://api.example.com",
      source: "keyring:my_token",
    },
  );
  assert.deepEqual(parseBotCommand("vault add"), {
    type: "vault-add",
    label: "",
    auth: "",
    origins: "",
    source: "",
  });
  assert.deepEqual(parseBotCommand("vault add OnlyLabel"), {
    type: "vault-add",
    label: "OnlyLabel",
    auth: "",
    origins: "",
    source: "",
  });
  assert.deepEqual(parseBotCommand("vault add Label bearer"), {
    type: "vault-add",
    label: "Label",
    auth: "bearer",
    origins: "",
    source: "",
  });
  assert.deepEqual(parseBotCommand("vault add Label bearer https://api.example.com"), {
    type: "vault-add",
    label: "Label",
    auth: "bearer",
    origins: "https://api.example.com",
    source: "",
  });

  assert.deepEqual(parseBotCommand("vault show lv_abc"), { type: "vault-show", ref: "lv_abc" });
  assert.deepEqual(parseBotCommand("vault show My Label"), { type: "vault-show", ref: "My Label" });
  assert.deepEqual(parseBotCommand("vault show"), { type: "vault-show", ref: "" });
  for (const sub of ["remove", "rm", "delete", "DELETE"]) {
    assert.deepEqual(parseBotCommand(`vault ${sub} lv_abc`), { type: "vault-remove", ref: "lv_abc" });
    assert.deepEqual(parseBotCommand(`vault ${sub}`), { type: "vault-remove", ref: "" });
  }
});

test("handleBotCommand: local vault list/add/show/remove, usage and unavailable replies", async () => {
  const engine = asEngine(new FakeEngine());

  // Without a LocalVault argument, vault actions report unavailable (help still works).
  assert.equal(await handleBotCommand(engine, "vault"), "Local vault is unavailable.");
  assert.equal(await handleBotCommand(engine, "vault list"), "Local vault is unavailable.");
  assert.equal(await handleBotCommand(engine, "vault show lv_1"), "Local vault is unavailable.");
  assert.equal(await handleBotCommand(engine, "vault remove lv_1"), "Local vault is unavailable.");
  assert.equal(
    await handleBotCommand(engine, "vault add ExampleAPI bearer https://api.example.com env:TOKEN"),
    "Local vault is unavailable.",
  );
  assert.match(await handleBotCommand(engine, "vault help"), /Local vault commands:/);
  assert.match(await handleBotCommand(engine, "vault bogus"), /Local vault commands:/);
  assert.match(await handleBotCommand(engine, "vault help"), /Secrets are never passed on the command line/);

  const kv = new MemoryKV();
  const secret = "command-secret-value";
  let idSeq = 0;
  let now = 1_000;
  const vault = new LocalVault({
    storage: kv,
    env: { MY_TOKEN: secret },
    now: () => now,
    idGenerator: () => `lv_cmd_${++idSeq}`,
  });

  assert.match(
    await handleBotCommand(engine, "vault list", "ses_cmd", vault),
    /^Local vault is empty\./,
  );
  assert.equal(
    await handleBotCommand(engine, "vault add", "ses_cmd", vault),
    "Usage: vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name>",
  );
  assert.equal(
    await handleBotCommand(engine, "vault add Label bearer https://api.example.com", "ses_cmd", vault),
    "Usage: vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name>",
  );
  assert.equal(
    await handleBotCommand(engine, "vault show", "ses_cmd", vault),
    "Usage: vault show <id|label>",
  );
  assert.equal(
    await handleBotCommand(engine, "vault remove", "ses_cmd", vault),
    "Usage: vault remove <id|label>",
  );

  // Invalid auth/source/metadata never stores anything and never echoes secrets.
  assert.match(
    await handleBotCommand(engine, "vault add Label token https://api.example.com env:MY_TOKEN", "ses_cmd", vault),
    /^Error: Invalid auth\. Use bearer, basic:<username> or header:<Header-Name>\.$/,
  );
  assert.match(
    await handleBotCommand(engine, "vault add Label bearer https://api.example.com secret:MY_TOKEN", "ses_cmd", vault),
    /^Error: Invalid secret source\. Use env:<VAR>, file:<path> or keyring:<name>\.$/,
  );
  assert.match(
    await handleBotCommand(
      engine,
      "vault add Label bearer https://api.example.com/path env:MY_TOKEN",
      "ses_cmd",
      vault,
    ),
    /^Error: origins must be exact origins only/,
  );
  assert.match(
    await handleBotCommand(engine, "vault add Label bearer https://api.example.com env:1BAD", "ses_cmd", vault),
    /^Error: source env name must be a valid environment variable name/,
  );
  // `basic:` with an empty username reaches validation through the 4-token form.
  assert.match(
    await handleBotCommand(engine, "vault add Label basic: https://api.example.com env:MY_TOKEN", "ses_cmd", vault),
    /^Error: username is required for basic credentials\.$/,
  );
  assert.match(
    await handleBotCommand(engine, "vault add Label basic:alice https://api.example.com/path env:MY_TOKEN", "ses_cmd", vault),
    /^Error: origins must be exact origins only/,
  );
  assert.equal((await vault.listCredentials()).length, 0);

  // Add, list, show and update (case-insensitive label upsert) keep only non-secret metadata.
  const added = await handleBotCommand(
    engine,
    "vault add ExampleAPI bearer https://API.example.com:443 env:MY_TOKEN",
    "ses_cmd",
    vault,
  );
  assert.equal(
    added,
    'Created local vault credential lv_cmd_1 "ExampleAPI" (bearer, origins: https://api.example.com, source: env:MY_TOKEN).',
  );
  const listed = await handleBotCommand(engine, "vault list", "ses_cmd", vault);
  assert.match(listed, /^Local vault credentials \(1\):/);
  assert.match(
    listed,
    /- lv_cmd_1 ExampleAPI \[bearer\] origins: https:\/\/api\.example\.com source: env:MY_TOKEN last used: never/,
  );
  const shown = await handleBotCommand(engine, "vault show exampleapi", "ses_cmd", vault);
  assert.match(shown, /^Local vault credential lv_cmd_1/);
  assert.match(shown, /Label: ExampleAPI/);
  assert.match(shown, /Auth: bearer/);
  assert.match(shown, /Origins: https:\/\/api\.example\.com/);
  assert.match(shown, /Source: env:MY_TOKEN/);
  assert.match(shown, /Last used: never/);
  assert.equal(shown, await handleBotCommand(engine, "vault show lv_cmd_1", "ses_cmd", vault));

  now = 2_000;
  const updated = await handleBotCommand(
    engine,
    "vault add EXAMPLEAPI basic:alice https://api.example.com env:MY_TOKEN",
    "ses_cmd",
    vault,
  );
  assert.equal(
    updated,
    'Updated local vault credential lv_cmd_1 "EXAMPLEAPI" (basic:alice, origins: https://api.example.com, source: env:MY_TOKEN).',
  );
  assert.match(await handleBotCommand(engine, "vault show lv_cmd_1", "ses_cmd", vault), /Auth: basic:alice/);
  assert.equal((await vault.listCredentials()).length, 1);

  // Missing secret sources still add metadata and include a clear non-secret warning.
  const warned = await handleBotCommand(
    engine,
    "vault add MissingAPI header:X-API-Key https://api.example.com env:MISSING_TOKEN",
    "ses_cmd",
    vault,
  );
  assert.match(
    warned,
    /^Created local vault credential lv_cmd_2 "MissingAPI" \(header:X-API-Key, origins: https:\/\/api\.example\.com, source: env:MISSING_TOKEN\)\.\nWarning: secret source is not ready yet .*set environment variable MISSING_TOKEN/,
  );
  assert.match(
    await handleBotCommand(
      engine,
      "vault add FileAPI bearer https://api.example.com file:/tmp/My Secrets/token.txt",
      "ses_cmd",
      vault,
    ),
    /^Created local vault credential lv_cmd_3 "FileAPI".*\nWarning: secret source is not ready yet .*write the secret to \/tmp\/My Secrets\/token\.txt with owner-only permissions \(0600\)/,
  );
  assert.match(
    await handleBotCommand(engine, "vault list", "ses_cmd", vault),
    /FileAPI \[bearer\].*source: file:\/tmp\/My Secrets\/token\.txt/,
  );

  // Remove by label/id; missing and empty refs are clear.
  assert.equal(
    await handleBotCommand(engine, "vault rm exampleapi", "ses_cmd", vault),
    'Removed local vault credential lv_cmd_1 "EXAMPLEAPI". The secret in its source was not deleted.',
  );
  assert.equal(
    await handleBotCommand(engine, "vault show ExampleAPI", "ses_cmd", vault),
    "Local vault credential not found: ExampleAPI",
  );
  assert.equal(
    await handleBotCommand(engine, "vault delete lv_cmd_1", "ses_cmd", vault),
    "Local vault credential not found: lv_cmd_1",
  );
  assert.equal(
    await handleBotCommand(engine, "vault remove FileAPI", "ses_cmd", vault),
    'Removed local vault credential lv_cmd_3 "FileAPI". The secret in its source was not deleted.',
  );

  // Replies and storage never contain the secret value.
  const replies = [
    added,
    updated,
    warned,
    listed,
    shown,
    await handleBotCommand(engine, "vault list", "ses_cmd", vault),
  ];
  for (const reply of replies) {
    assert.ok(!reply.includes(secret), `reply leaked secret: ${reply}`);
  }
  assert.ok(!JSON.stringify([...kv.data.entries()]).includes(secret));
});
