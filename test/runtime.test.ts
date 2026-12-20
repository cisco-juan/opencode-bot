import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_BOT_OPTIONS } from "../src/bot/options.ts";
import { createRuntime } from "../src/bot/runtime.ts";
import type { RuntimeHost } from "../src/bot/runtime.ts";
import type { BotTask } from "../src/bot/types.ts";
import { MemoryKV } from "./helpers.ts";

type PushCall = { id: string; sessionID: string; title?: string; body: string; attention?: boolean };

class EventBus {
  private queue: unknown[] = [];
  private waiters: Array<(value: IteratorResult<unknown>) => void> = [];
  private closed = false;

  push(event: unknown): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.queue.push(event);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  iterable(): AsyncIterable<unknown> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          if (this.queue.length > 0) {
            return Promise.resolve({ value: this.queue.shift(), done: false });
          }
          if (this.closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise<IteratorResult<unknown>>((resolve) => this.waiters.push(resolve));
        },
        return: () => {
          this.close();
          return Promise.resolve({ value: undefined, done: true });
        },
      }),
    };
  }
}

type HostOverrides = {
  roomDir?: string;
  sessionExists?: boolean;
  pushThrows?: boolean;
  models?: unknown[];
  compactEmit?: "ended" | "failed" | "none";
  compactThrows?: string | null;
  instructions?: Array<{ key: string; value: unknown }>;
  withoutHook?: boolean;
  hookThrows?: boolean;
};

function makeHost(overrides: HostOverrides = {}) {
  const kv = new MemoryKV();
  const bus = new EventBus();
  const calls: Record<string, unknown[]> = {
    create: [],
    get: [],
    prompt: [],
    wait: [],
    interrupt: [],
    context: [],
    synthetic: [],
    compact: [],
    switchModel: [],
    switchAgent: [],
    putInstruction: [],
    removeInstruction: [],
    listInstructions: [],
    hook: [],
  };
  const pushCalls: PushCall[] = [];
  const instructions = new Map<string, unknown>();
  for (const entry of overrides.instructions ?? []) instructions.set(entry.key, entry.value);
  let subscribedTypes: readonly string[] | undefined;
  let aborted = false;
  const hookCallbacks: Array<(input: unknown) => void> = [];
  let hookDisposed = 0;

  const host: RuntimeHost = {
    location: { directory: overrides.roomDir ?? "/tmp/project" },
    session: {
      create: async (input) => {
        calls.create.push(input);
        return { id: "ses_created" };
      },
      get: async (input) => {
        calls.get.push(input);
        if (overrides.sessionExists === false) throw new Error("Session not found");
        return {
          id: input.sessionID,
          title: "Muse",
          agent: "bot",
          model: { id: "model-b", providerID: "opencode-go", variant: "fast" },
          location: { directory: "/tmp/session-dir" },
        };
      },
      prompt: async (input) => {
        calls.prompt.push(input);
        return {};
      },
      interrupt: async (input) => {
        calls.interrupt.push(input);
        return {};
      },
      wait: async (input) => {
        calls.wait.push(input);
      },
      context: async (input) => {
        calls.context.push(input);
        return [
          { type: "user", text: "hello" },
          {
            type: "assistant",
            content: [{ type: "text", text: "hi" }],
            tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 15 } },
          },
        ];
      },
      compact: async (input) => {
        calls.compact.push(input);
        if (overrides.compactThrows) throw new Error(overrides.compactThrows);
        if (overrides.compactEmit === "failed") {
          bus.push({
            type: "session.compaction.failed",
            data: { sessionID: input.sessionID, reason: "manual", error: { message: "summary model failed" } },
          });
        } else if (overrides.compactEmit !== "none") {
          bus.push({
            type: "session.compaction.ended",
            data: { sessionID: input.sessionID, reason: "manual", text: "summary" },
          });
        }
        return {};
      },
      switchModel: async (input) => {
        calls.switchModel.push(input);
        return {};
      },
      switchAgent: async (input) => {
        calls.switchAgent.push(input);
        return {};
      },
      synthetic: async (input) => {
        calls.synthetic.push(input);
        return {};
      },
      ...(overrides.withoutHook
        ? {}
        : {
            hook: async (name: "prompt", callback: (input: unknown) => void) => {
              calls.hook.push(name);
              if (overrides.hookThrows) throw new Error("hook unavailable");
              hookCallbacks.push(callback);
              return {
                dispose: async () => {
                  hookDisposed += 1;
                },
              };
            },
          }),
      instructions: {
        entry: {
          list: async (input) => {
            calls.listInstructions.push(input);
            return [...instructions.entries()].map(([key, value]) => ({ key, value }));
          },
          put: async (input) => {
            calls.putInstruction.push(input);
            instructions.set(input.key, input.value);
            return {};
          },
          remove: async (input) => {
            calls.removeInstruction.push(input);
            instructions.delete(input.key);
            return {};
          },
        },
      },
    },
    model: {
      list: async () => ({
        location: {},
        data: overrides.models ?? [
          {
            id: "model-a",
            modelID: "model-a",
            providerID: "opencode-go",
            name: "A",
            type: "chat",
            enabled: true,
            variants: [],
            limit: { context: 200_000, input: 150_000, output: 10_000 },
          },
          {
            id: "model-b",
            modelID: "model-b",
            providerID: "opencode-go",
            name: "B",
            type: "chat",
            enabled: true,
            variants: [{ id: "fast" }],
            limit: { context: 32_000, output: 4_000 },
          },
          {
            id: "off",
            modelID: "off",
            providerID: "opencode-go",
            name: "Off",
            type: "chat",
            enabled: false,
            variants: [],
            limit: { context: 10_000, output: 1_000 },
          },
          {
            id: "img",
            modelID: "img",
            providerID: "opencode-go",
            name: "Img",
            type: "image",
            enabled: true,
            variants: [],
          },
        ],
      }),
      default: async () => ({
        location: {},
        data: { id: "model-a", modelID: "model-a", providerID: "opencode-go", enabled: true },
      }),
    },
    storage: {
      get: (key) => kv.get(key),
      set: (key, value) => kv.set(key, value),
      remove: (key) => kv.remove(key),
      scan: (opts) => kv.scan(opts),
    },
    event: {
      subscribe: (options) => {
        subscribedTypes = options?.types;
        const signal = options?.signal;
        if (signal) {
          if (signal.aborted) bus.close();
          else {
            signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                bus.close();
              },
              { once: true },
            );
          }
        }
        return bus.iterable();
      },
    },
    experimental: {
      push: {
        send: async (notification: PushCall) => {
          if (overrides.pushThrows) throw new Error("push failed");
          pushCalls.push(notification);
        },
      },
    },
  };

  return {
    host,
    kv,
    calls,
    bus,
    pushCalls,
    instructions,
    wasAborted: () => aborted,
    subscribedTypes: () => subscribedTypes,
    hookCallbacks,
    hookDisposed: () => hookDisposed,
  };
}

function makeTask(overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: "t_1",
    botId: "default",
    title: "Task",
    goal: "Goal",
    status: "done",
    createdAt: 1,
    updatedAt: 2,
    attempts: 1,
    sessionID: "ses_1",
    ...overrides,
  };
}

// ----- models --------------------------------------------------------------

test("listModels maps the { location, data } envelope and expands variants", async () => {
  const { host } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.equal(runtime.directory, "/tmp/project");
  assert.deepEqual(await runtime.listModels(), [
    "opencode-go/model-a",
    "opencode-go/model-b",
    "opencode-go/model-b#fast",
  ]);

  const validated = await runtime.validateModel("opencode-go/model-b#fast");
  assert.equal(validated.ok, true);
  assert.equal((await runtime.validateModel("opencode-go/model-b")).ok, true);
  assert.equal((await runtime.validateModel("opencode-go/model-b#missing")).ok, false);
  assert.equal((await runtime.validateModel("OpenCode-Go/model-a")).ok, false);
  assert.equal((await runtime.validateModel("opencode-go/off")).ok, false);
  assert.equal((await runtime.validateModel("opencode-go/img")).ok, false);
  assert.equal((await runtime.validateModel("not a ref")).ok, false);
  assert.equal((await runtime.validateModel("")).ok, false);
  await runtime.dispose();
});

test("model helpers fail safely when the catalog errors", async () => {
  const { host } = makeHost();
  host.model.list = async () => {
    throw new Error("catalog down");
  };
  host.model.default = async () => {
    throw new Error("catalog down");
  };
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.deepEqual(await runtime.validateModel("opencode-go/model-a"), { ok: false, available: [] });
  assert.deepEqual(await runtime.listModels(), []);
  assert.equal(await runtime.resolveDefaultModel(), null);
  await runtime.dispose();
});

test("resolveDefaultModel maps the default model envelope", async () => {
  const { host } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.equal(await runtime.resolveDefaultModel(), "opencode-go/model-a");
  await runtime.dispose();

  const nullHost = makeHost();
  nullHost.host.model.default = async () => ({ location: {}, data: null });
  const second = createRuntime(nullHost.host, DEFAULT_BOT_OPTIONS);
  assert.equal(await second.resolveDefaultModel(), null);
  await second.dispose();
});

// ----- sessions ------------------------------------------------------------

test("sessionGet maps SessionInfo into a snapshot and returns null when missing", async () => {
  const { host } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.deepEqual(await runtime.sessionGet({ sessionID: "ses_9" }), {
    id: "ses_9",
    title: "Muse",
    model: "opencode-go/model-b#fast",
    agent: "bot",
    directory: "/tmp/session-dir",
  });

  const missing = makeHost({ sessionExists: false });
  const missingRuntime = createRuntime(missing.host, DEFAULT_BOT_OPTIONS);
  assert.equal(await missingRuntime.sessionGet({ sessionID: "ses_x" }), null);
  assert.equal(await missingRuntime.sessionGet({ sessionID: "" }), null);
  await runtime.dispose();
  await missingRuntime.dispose();
});

test("createChatSession maps title, agent, model ref, location and metadata", async () => {
  const { host, calls } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  const created = await runtime.createChatSession({
    title: "Muse",
    agent: "bot",
    model: "opencode-go/model-b#fast",
    metadata: { "opencode-bot": { botId: "default" } },
  });
  assert.deepEqual(created, { id: "ses_created" });
  assert.deepEqual(calls.create[0], {
    title: "Muse",
    agent: "bot",
    location: { directory: "/tmp/project" },
    model: { providerID: "opencode-go", id: "model-b", variant: "fast" },
    metadata: { "opencode-bot": { botId: "default" } },
  });

  await runtime.createChatSession({ title: "No model", agent: "bot", model: null });
  assert.equal("model" in (calls.create[1] as object), false);
  assert.equal("metadata" in (calls.create[1] as object), false);
  await runtime.dispose();
});

test("switchSessionModel and switchSessionAgent delegate with parsed refs", async () => {
  const { host, calls } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  await runtime.switchSessionModel({ sessionID: "ses_1", model: "opencode-go/model-b#fast" });
  assert.deepEqual(calls.switchModel[0], {
    sessionID: "ses_1",
    model: { providerID: "opencode-go", id: "model-b", variant: "fast" },
  });
  await runtime.switchSessionModel({ sessionID: "ses_1", model: "opencode-go/model-a" });
  assert.deepEqual(calls.switchModel[1], {
    sessionID: "ses_1",
    model: { providerID: "opencode-go", id: "model-a" },
  });
  await assert.rejects(() => runtime.switchSessionModel({ sessionID: "ses_1", model: "bad" }), /Invalid model/);
  assert.equal(calls.switchModel.length, 2);

  await runtime.switchSessionAgent({ sessionID: "ses_1", agent: "bot" });
  assert.deepEqual(calls.switchAgent[0], { sessionID: "ses_1", agent: "bot" });
  await runtime.dispose();
});

test("prompt passes delivery, id and metadata through", async () => {
  const { host, calls } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  await runtime.prompt({ sessionID: "ses_1", text: "hello" });
  await runtime.prompt({
    sessionID: "ses_1",
    text: "task",
    delivery: "queue",
    id: "opencode-bot-t_1-1",
    metadata: { "opencode-bot": { taskId: "t_1", botId: "default" } },
  });
  assert.deepEqual(calls.prompt[0], { sessionID: "ses_1", text: "hello" });
  assert.deepEqual(calls.prompt[1], {
    sessionID: "ses_1",
    text: "task",
    id: "opencode-bot-t_1-1",
    delivery: "queue",
    metadata: { "opencode-bot": { taskId: "t_1", botId: "default" } },
  });
  await runtime.dispose();
});

test("wait, interrupt and getContext delegate to the host", async () => {
  const { host, calls } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  await runtime.wait({ sessionID: "ses_1" });
  await runtime.interrupt({ sessionID: "ses_1" });
  const context = await runtime.getContext({ sessionID: "ses_1" });
  assert.deepEqual(calls.wait, [{ sessionID: "ses_1" }]);
  assert.deepEqual(calls.interrupt, [{ sessionID: "ses_1" }]);
  assert.deepEqual(calls.context, [{ sessionID: "ses_1" }]);
  assert.match(JSON.stringify(context), /hello/);
  await runtime.dispose();
});

// ----- instructions --------------------------------------------------------

test("instruction helpers list, set and remove entries", async () => {
  const { host, calls, instructions } = makeHost({ instructions: [{ key: "existing", value: "v" }] });
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.deepEqual(await runtime.listInstructions({ sessionID: "ses_1" }), [{ key: "existing", value: "v" }]);
  await runtime.setInstruction({ sessionID: "ses_1", key: "bot.identity", value: "You are Muse." });
  assert.equal(instructions.get("bot.identity"), "You are Muse.");
  assert.deepEqual(calls.putInstruction[0], {
    sessionID: "ses_1",
    key: "bot.identity",
    value: "You are Muse.",
  });
  await runtime.removeInstruction({ sessionID: "ses_1", key: "existing" });
  assert.equal(instructions.has("existing"), false);
  assert.deepEqual(calls.removeInstruction[0], { sessionID: "ses_1", key: "existing" });
  await runtime.dispose();
});

// ----- context usage -------------------------------------------------------

test("contextUsage sums the last assistant token usage and uses the usable model window", async () => {
  const { host } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  // model-a: limit.input 150k capped by context 200k => window 150k; tokens = 100+20+5+10+15 = 150.
  const usage = await runtime.contextUsage({ sessionID: "ses_1", model: "opencode-go/model-a" });
  assert.ok(usage);
  assert.equal(usage.messages, 2);
  assert.equal(usage.tokens, 150);
  assert.equal(usage.window, 150_000);
  assert.equal(usage.percent, 150 / 150_000);

  // model-b has only limit.context (32k); variants resolve to the same base model.
  const variant = await runtime.contextUsage({ sessionID: "ses_1", model: "opencode-go/model-b#fast" });
  assert.equal(variant?.window, 32_000);
  assert.equal(variant?.percent, 150 / 32_000);

  // Unknown model: window 0, percent 0, tokens still reported.
  const unknown = await runtime.contextUsage({ sessionID: "ses_1", model: "nope/nope" });
  assert.deepEqual(unknown, { messages: 2, tokens: 150, window: 0, percent: 0 });

  // Empty path skips the catalog.
  const empty = await runtime.contextUsage({ sessionID: "ses_1", model: "" });
  assert.equal(empty?.window, 0);
  await runtime.dispose();
});

test("contextUsage returns null when the session context is unavailable", async () => {
  const { host } = makeHost();
  host.session.context = async () => {
    throw new Error("session missing");
  };
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.equal(await runtime.contextUsage({ sessionID: "ses_missing", model: "opencode-go/model-a" }), null);
  assert.equal(await runtime.contextUsage({ sessionID: "", model: "opencode-go/model-a" }), null);
  await runtime.dispose();
});

// ----- event pump: busy + compaction ---------------------------------------

test("event pump tracks busy sessions across execution and idle events", async () => {
  const { host, bus, subscribedTypes } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.ok(subscribedTypes()?.includes("session.execution.started"));
  assert.ok(subscribedTypes()?.includes("session.compaction.ended"));
  assert.ok(subscribedTypes()?.includes("session.compaction.failed"));

  assert.equal(await runtime.sessionBusy({ sessionID: "ses_1" }), false);
  bus.push({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  await tick();
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_1" }), true);
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_2" }), false);

  bus.push({ type: "session.execution.succeeded", data: { sessionID: "ses_1" } });
  await tick();
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_1" }), false);

  bus.push({ type: "session.execution.started", data: { sessionID: "ses_2" } });
  bus.push({ type: "session.execution.failed", data: { sessionID: "ses_2" } });
  bus.push({ type: "session.status", data: { sessionID: "ses_3", status: { type: "busy" } } });
  await tick();
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_2" }), false);
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_3" }), true);

  bus.push({ type: "session.status", data: { sessionID: "ses_3", status: { type: "idle" } } });
  await tick();
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_3" }), false);

  bus.push({ type: "session.execution.started", data: { sessionID: "ses_4" } });
  bus.push({ type: "session.execution.interrupted", data: { sessionID: "ses_4" } });
  bus.push({ type: "session.execution.started", data: { sessionID: "ses_5" } });
  bus.push({ type: "session.idle", data: { sessionID: "ses_5" } });
  await tick();
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_4" }), false);
  assert.equal(await runtime.sessionBusy({ sessionID: "ses_5" }), false);
  await runtime.dispose();
});

test("compactSession queues compaction, waits for session.compaction.ended, then waits idle", async () => {
  const { host, calls, bus } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  const result = await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 5_000 });
  assert.deepEqual(result, { status: "completed" });
  const compactInput = calls.compact[0] as { sessionID: string; delivery: string; id: string };
  assert.equal(compactInput.sessionID, "ses_1");
  assert.equal(compactInput.delivery, "queue");
  assert.match(compactInput.id, /^msg_botcompact/);
  assert.deepEqual(calls.wait, [{ sessionID: "ses_1" }]);

  // Auto-reason events and other sessions do not resolve a manual compaction.
  host.session.compact = async (input) => {
    calls.compact.push(input);
    bus.push({ type: "session.compaction.ended", data: { sessionID: "other", reason: "manual" } });
    bus.push({ type: "session.compaction.ended", data: { sessionID: input.sessionID, reason: "auto" } });
    setTimeout(() => {
      bus.push({ type: "session.compaction.ended", data: { sessionID: input.sessionID, reason: "manual" } });
    }, 5);
    return {};
  };
  const second = await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 5_000 });
  assert.deepEqual(second, { status: "completed" });
  await runtime.dispose();
});

test("compactSession reports failed compaction and thrown calls", async () => {
  const failed = makeHost({ compactEmit: "failed" });
  const failingRuntime = createRuntime(failed.host, DEFAULT_BOT_OPTIONS);
  const result = await failingRuntime.compactSession({ sessionID: "ses_1", timeoutMs: 5_000 });
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /summary model failed/);
  await failingRuntime.dispose();

  const throwing = makeHost({ compactThrows: "conflict" });
  const throwingRuntime = createRuntime(throwing.host, DEFAULT_BOT_OPTIONS);
  const thrown = await throwingRuntime.compactSession({ sessionID: "ses_1", timeoutMs: 5_000 });
  assert.equal(thrown.status, "failed");
  assert.match(thrown.error ?? "", /conflict/);
  await throwingRuntime.dispose();
});

test("compactSession times out when no completion event arrives", async () => {
  const { host } = makeHost({ compactEmit: "none" });
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  const started = Date.now();
  const result = await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 30 });
  const elapsed = Date.now() - started;
  assert.equal(result.status, "timeout");
  assert.match(result.error ?? "", /timed out/i);
  assert.ok(elapsed >= 25 && elapsed < 1_000, `unexpected elapsed ${elapsed}ms`);
  await runtime.dispose();
});

test("compactSession bounds the post-compaction idle wait and reports timeout", async () => {
  const { host, calls } = makeHost();
  host.session.wait = async (input) => {
    calls.wait.push(input);
    return await new Promise<void>(() => {}); // runner never settles after compaction
  };
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);

  const started = Date.now();
  const result = await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 35 });
  const elapsed = Date.now() - started;
  assert.equal(result.status, "timeout");
  assert.match(result.error ?? "", /settle after compaction/i);
  assert.equal(calls.wait.length, 1);
  assert.ok(elapsed >= 25 && elapsed < 1_000, `unexpected elapsed ${elapsed}ms`);

  // Cleanup: waiter/timer state is gone, so a later compaction on the same
  // session completes normally and a rejecting wait still counts as completed.
  host.session.wait = async (input) => {
    calls.wait.push(input);
  };
  assert.deepEqual(await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 500 }), { status: "completed" });
  assert.equal(calls.wait.length, 2);

  host.session.wait = async (input) => {
    calls.wait.push(input);
    throw new Error("wait failed");
  };
  assert.deepEqual(await runtime.compactSession({ sessionID: "ses_1", timeoutMs: 500 }), { status: "completed" });
  assert.equal(calls.wait.length, 3);
  await runtime.dispose();
});

test("dispose aborts the event stream and settles pending compaction waiters", async () => {
  const { host, calls, wasAborted } = makeHost({ compactEmit: "none" });
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  const pending = runtime.compactSession({ sessionID: "ses_1", timeoutMs: 60_000 });
  await tick();
  const started = Date.now();
  await runtime.dispose();
  const result = await pending;
  assert.equal(result.status, "failed");
  assert.match(result.error ?? "", /disposed/i);
  assert.equal(wasAborted(), true);
  assert.equal((calls.compact[0] as { sessionID: string }).sessionID, "ses_1");
  assert.ok(Date.now() - started < 1_000);

  // Idempotent.
  await runtime.dispose();
});

// ----- notify / messageSession ---------------------------------------------

test("notify sends push notifications for finished and failed tasks only", async () => {
  const { host, pushCalls } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);

  await runtime.notify(makeTask({ status: "done", result: "All good" }));
  await runtime.notify(makeTask({ status: "failed", error: "Boom", finishedAt: 5 }));
  await runtime.notify(makeTask({ status: "cancelled" }));
  await runtime.notify(makeTask({ status: "running" }));
  await runtime.notify(makeTask({ status: "scheduled", routine: { everyMs: 1000, nextRunAt: 2000 }, result: "ok" }));

  assert.equal(pushCalls.length, 3);
  assert.match(pushCalls[0].title ?? "", /Bot finished: Task/);
  assert.equal(pushCalls[0].body, "All good");
  assert.equal(pushCalls[0].attention, false);
  assert.match(pushCalls[1].title ?? "", /Bot failed: Task/);
  assert.equal(pushCalls[1].attention, true);
  assert.equal(pushCalls[2].attention, false);
  await runtime.dispose();
});

test("notify respects the notify option and stays a no-op without a push API", async () => {
  const noNotify = makeHost();
  const quiet = createRuntime(noNotify.host, { ...DEFAULT_BOT_OPTIONS, notify: false });
  await quiet.notify(makeTask());
  assert.equal(noNotify.pushCalls.length, 0);
  await quiet.dispose();

  const legacy = makeHost();
  (legacy.host as { experimental?: unknown }).experimental = { terminal: {}, generate: {}, artifact: {} };
  const runtime = createRuntime(legacy.host, DEFAULT_BOT_OPTIONS);
  await runtime.notify(makeTask());
  await runtime.dispose();
});

test("messageSession prefers synthetic and falls back to prompt", async () => {
  const normal = makeHost();
  const runtime = createRuntime(normal.host, DEFAULT_BOT_OPTIONS);
  await runtime.messageSession("ses_chat", "Hello");
  assert.equal(normal.calls.synthetic.length, 1);
  assert.equal((normal.calls.synthetic[0] as { text: string }).text, "Hello");
  assert.equal(normal.calls.prompt.length, 0);
  await runtime.dispose();

  const fallback = makeHost();
  fallback.host.session.synthetic = async () => {
    throw new Error("no synthetic");
  };
  const second = createRuntime(fallback.host, DEFAULT_BOT_OPTIONS);
  await second.messageSession("ses_chat", "Fallback");
  assert.equal(fallback.calls.prompt.length, 1);
  assert.deepEqual(fallback.calls.prompt[0], { sessionID: "ses_chat", text: "Fallback" });
  await second.dispose();

  const promptOnly = makeHost();
  promptOnly.host.session.synthetic = undefined;
  const third = createRuntime(promptOnly.host, DEFAULT_BOT_OPTIONS);
  await third.messageSession("ses_chat", "Prompt only");
  assert.equal(promptOnly.calls.prompt.length, 1);
  await third.dispose();
});

test("storage adapter exposes the KV interface", async () => {
  const { host } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  assert.equal(await runtime.storage.get("missing"), undefined);
  await runtime.storage.set("k", { a: 1 });
  assert.deepEqual(await runtime.storage.get("k"), { a: 1 });
  await runtime.storage.remove?.("k");
  assert.equal(await runtime.storage.get("k"), undefined);
  const scanned = await runtime.storage.scan?.({ prefix: "k" });
  assert.deepEqual(scanned?.entries, []);
  await runtime.dispose();
});

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

// ----- compaction / direct-prompt listeners ---------------------------------

test("compaction listener receives manual and auto ended events from the event stream", async () => {
  const { host, bus } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  const events: Array<{ sessionID: string; reason: string; text: string }> = [];
  runtime.setCompactionListener((event) => events.push(event));
  await tick();

  bus.push({
    type: "session.compaction.ended",
    data: { sessionID: "ses_1", reason: "manual", text: "Manual summary" },
  });
  bus.push({
    type: "session.compaction.ended",
    data: { sessionID: "ses_1", reason: "auto", text: "Auto summary", cost: 0, tokens: 1 },
  });
  bus.push({ type: "session.compaction.ended", data: { sessionID: "ses_2", reason: "auto" } });
  // Events for other types / without sessionID are ignored by the listener.
  bus.push({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  bus.push({ type: "session.compaction.ended", data: { reason: "auto", text: "no session" } });
  bus.push({ type: "session.compaction.started", data: { sessionID: "ses_1", reason: "manual" } });
  await tick();

  assert.deepEqual(events, [
    { sessionID: "ses_1", reason: "manual", text: "Manual summary" },
    { sessionID: "ses_1", reason: "auto", text: "Auto summary" },
    { sessionID: "ses_2", reason: "auto", text: "" },
  ]);

  // A throwing listener never breaks the event pump (later events still arrive).
  runtime.setCompactionListener(() => {
    throw new Error("listener boom");
  });
  const prompts: Array<{ sessionID: string; text: string }> = [];
  runtime.setPromptListener((event) => prompts.push({ sessionID: event.sessionID, text: event.text }));
  bus.push({
    type: "session.compaction.ended",
    data: { sessionID: "ses_1", reason: "auto", text: "throwing listener" },
  });
  bus.push({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_1",
      inboxID: "msg_after_throw",
      item: { type: "user", payload: { text: "still alive", delivery: "queue" } },
    },
  });
  await tick();
  assert.deepEqual(prompts, [{ sessionID: "ses_1", text: "still alive" }]);

  // Clearing the listener stops delivery.
  runtime.setCompactionListener(null);
  runtime.setPromptListener(null);
  bus.push({
    type: "session.compaction.ended",
    data: { sessionID: "ses_1", reason: "auto", text: "after clear" },
  });
  await tick();
  assert.equal(events.length, 3);
  assert.equal(prompts.length, 1);
  await runtime.dispose();
});

test("prompt hook and inbox event both feed the prompt listener, deduped by message id", async () => {
  const { host, bus, hookCallbacks, calls, wasAborted } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  await tick();
  const events: Array<{ sessionID: string; text: string; messageID?: string; metadata?: unknown }> = [];
  runtime.setPromptListener((event) => events.push(event));

  assert.equal(hookCallbacks.length, 1, "the prompt hook is registered on the session API");
  assert.deepEqual(calls.hook, ["prompt"]);
  const fireHook = hookCallbacks[0];
  fireHook({
    sessionID: "ses_chat",
    messageID: "msg_1",
    prompt: { text: "Hello from the hook", files: [], delivery: "queue" },
    metadata: { "opencode-bot": { taskId: "t_1" } },
  });
  // Same message delivered through the inbox event: deduped.
  bus.push({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_chat",
      inboxID: "msg_1",
      item: { type: "user", payload: { text: "Hello from the hook", delivery: "queue" } },
    },
  });
  // A second prompt only via the inbox event (hook unavailable for it).
  bus.push({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_chat",
      inboxID: "msg_2",
      item: {
        type: "user",
        payload: { text: "Hello from the inbox", delivery: "queue", metadata: { taskId: "t_2" } },
      },
    },
  });
  // Non-user items and malformed hook payloads are ignored.
  bus.push({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_chat", inboxID: "msg_c", item: { type: "compaction", payload: {} } },
  });
  fireHook({ sessionID: "", messageID: "msg_x", prompt: { text: "no session" } });
  fireHook(null);
  await tick();

  assert.deepEqual(events, [
    {
      sessionID: "ses_chat",
      text: "Hello from the hook",
      messageID: "msg_1",
      metadata: { "opencode-bot": { taskId: "t_1" } },
    },
    {
      sessionID: "ses_chat",
      text: "Hello from the inbox",
      messageID: "msg_2",
      metadata: { taskId: "t_2" },
    },
  ]);

  // Without a messageID, the fallback keys by session + text.
  fireHook({ sessionID: "ses_chat", prompt: { text: "same text" } });
  fireHook({ sessionID: "ses_chat", prompt: { text: "same text" } });
  await tick();
  assert.equal(events.length, 3);
  assert.equal(events[2].messageID, undefined);

  await runtime.dispose();
  assert.equal(wasAborted(), true, "event subscription is aborted on dispose");
});

test("prompt capture falls back to inbox events when the hook is missing or fails", async () => {
  const missing = makeHost({ withoutHook: true });
  const first = createRuntime(missing.host, DEFAULT_BOT_OPTIONS);
  const firstEvents: Array<{ sessionID: string; text: string; messageID?: string }> = [];
  first.setPromptListener((event) => firstEvents.push(event));
  assert.equal(missing.subscribedTypes()?.includes("session.inbox.enqueued"), true);
  missing.bus.push({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_chat",
      inboxID: "msg_missing_hook",
      item: { type: "user", payload: { text: "fallback text", delivery: "queue" } },
    },
  });
  await tick();
  assert.deepEqual(firstEvents, [{ sessionID: "ses_chat", text: "fallback text", messageID: "msg_missing_hook" }]);
  await first.dispose();

  const failing = makeHost({ hookThrows: true });
  const second = createRuntime(failing.host, DEFAULT_BOT_OPTIONS);
  const secondEvents: Array<{ sessionID: string; text: string }> = [];
  second.setPromptListener((event) => secondEvents.push({ sessionID: event.sessionID, text: event.text }));
  await tick();
  failing.bus.push({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_chat",
      inboxID: "msg_failing_hook",
      item: { type: "user", payload: { text: "still captured", delivery: "queue" } },
    },
  });
  await tick();
  assert.deepEqual(secondEvents, [{ sessionID: "ses_chat", text: "still captured" }]);
  await second.dispose();
});

test("dispose clears listeners and disposes the prompt hook registration", async () => {
  const { host, hookCallbacks, hookDisposed } = makeHost();
  const runtime = createRuntime(host, DEFAULT_BOT_OPTIONS);
  await tick();
  const events: unknown[] = [];
  runtime.setCompactionListener((event) => events.push(event));
  runtime.setPromptListener((event) => events.push(event));
  await runtime.dispose();
  assert.equal(hookDisposed(), 1, "hook registration disposed");
  assert.equal(hookCallbacks.length, 1);
  // Listener callbacks are cleared on dispose.
  hookCallbacks[0]({ sessionID: "ses_chat", messageID: "msg_after", prompt: { text: "late" } });
  assert.deepEqual(events, []);
});
