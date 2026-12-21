/**
 * Shared test doubles: an in-memory KV, a fake BotRuntime with persistent chat
 * sessions/instructions/compaction and a small engine factory. Kept out of
 * `*.test.ts` so the test runner does not execute it.
 */

import assert from "node:assert/strict";

import { BotEngine } from "../src/bot/engine.ts";
import { parseModelRef } from "../src/bot/model.ts";
import { DEFAULT_BOT_OPTIONS } from "../src/bot/options.ts";
import type { BotOptions } from "../src/bot/options.ts";
import type {
  BotRuntime,
  CompactResult,
  InstructionEntry,
  SessionSnapshot,
} from "../src/bot/runtime.ts";
import { BotStore } from "../src/bot/store.ts";
import type { KV } from "../src/bot/store.ts";
import type { BotContextUsage, BotTask } from "../src/bot/types.ts";

export function clone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export class MemoryKV implements KV {
  readonly data = new Map<string, unknown>();

  async get(key: string): Promise<unknown> {
    if (!this.data.has(key)) return undefined;
    return clone(this.data.get(key));
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, clone(value));
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key);
  }

  async scan(opts: {
    prefix: string;
    after?: string;
    limit?: number;
  }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }> {
    const keys = [...this.data.keys()].filter((key) => key.startsWith(opts.prefix)).sort();
    const start = opts.after ? keys.findIndex((key) => key > opts.after!) : 0;
    const slice = keys.slice(Math.max(0, start));
    const limited = opts.limit !== undefined ? slice.slice(0, opts.limit) : slice;
    return {
      entries: limited.map((key) => ({ key, value: clone(this.data.get(key)) })),
    };
  }
}

export type FakeSessionState = {
  id: string;
  title: string;
  agent: string;
  model: string | null;
  directory: string;
  messages: unknown[];
  instructions: Map<string, unknown>;
  metadata?: Record<string, unknown>;
};

export type FakeTokens = {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
};

export type WaitMode = "immediate" | "manual" | "never";
export type CompactBehavior = "completed" | "failed" | "timeout";

export type FakeRuntimeInit = {
  directory?: string;
  models?: string[];
  defaultModel?: string | null;
  modelWindows?: Record<string, number>;
  assistantReply?: string;
  assistantTokens?: FakeTokens | null;
  contextOverride?: unknown;
  /** When set, each completed task turn is followed by a direct user chat exchange. */
  afterTurnUserChat?: { text: string; reply: string } | null;
  /** Delay before compactSession resolves (simulates a slow/hanging compaction). */
  compactDelayMs?: number;
  /** Summary text delivered with the manual compaction.ended event (default "summary"). */
  compactSummaryText?: string;
  /** Reason used for the compaction.ended event fired by compactSession (default "manual"). */
  compactSummaryReason?: "manual" | "auto";
  waitMode?: WaitMode;
  interruptBehavior?: "reject" | "resolve";
  compactBehavior?: CompactBehavior;
  promptError?: string | null;
  createError?: string | null;
  waitError?: string | null;
  contextError?: string | null;
  sessionGetError?: string | null;
  switchModelError?: string | null;
  instructionError?: string | null;
  notifyError?: string | null;
  messageError?: string | null;
  contextUsageError?: string | null;
};

type WaitOutcome = "released" | "interrupted";

export class FakeRuntime implements BotRuntime {
  storage: KV;
  directory: string;
  sessions: FakeSessionState[] = [];
  prompts: Array<{
    sessionID: string;
    text: string;
    delivery?: "steer" | "queue";
    id?: string;
    metadata?: Record<string, unknown>;
  }> = [];
  interrupts: string[] = [];
  notifications: BotTask[] = [];
  messages: Array<{ sessionID: string; text: string }> = [];
  modelSwitches: Array<{ sessionID: string; model: string }> = [];
  agentSwitches: Array<{ sessionID: string; agent: string }> = [];
  compactions: Array<{ sessionID: string; timeoutMs: number }> = [];
  instructionWrites: Array<{ sessionID: string; key: string; value: unknown }> = [];
  instructionRemoves: Array<{ sessionID: string; key: string }> = [];
  instructionLists = 0;
  contextUsageCalls = 0;
  disposed = false;
  disposeCount = 0;

  models: string[];
  defaultModel: string | null;
  modelWindows: Record<string, number>;
  assistantReply: string;
  assistantTokens: FakeTokens | null;
  contextOverride: unknown;
  afterTurnUserChat: { text: string; reply: string } | null;
  compactDelayMs: number;
  compactSummaryText: string;
  compactSummaryReason: "manual" | "auto";
  compactionListener: ((event: { sessionID: string; reason: string; text: string }) => void) | null = null;
  promptListener:
    | ((event: { sessionID: string; text: string; messageID?: string; metadata?: unknown }) => void)
    | null = null;
  waitMode: WaitMode;
  interruptBehavior: "reject" | "resolve";
  compactBehavior: CompactBehavior;

  promptError: string | null;
  createError: string | null;
  waitError: string | null;
  contextError: string | null;
  sessionGetError: string | null;
  switchModelError: string | null;
  instructionError: string | null;
  notifyError: string | null;
  messageError: string | null;
  contextUsageError: string | null;

  private sessionSeq = 0;
  private waiters = new Map<string, Array<(outcome: WaitOutcome) => void>>();
  /** Sessions with an in-flight fake prompt turn (set by prompt, cleared by wait/interrupt). */
  private promptBusy = new Set<string>();
  /** Sessions kept busy by direct user chat outside the fake prompt flow. */
  private externalBusy = new Set<string>();
  private externalWaiters = new Map<string, Array<() => void>>();

  constructor(storage: KV, init: FakeRuntimeInit = {}) {
    this.storage = storage;
    this.directory = init.directory ?? "/tmp/fake-project";
    this.models = init.models ? [...init.models] : ["opencode-go/model-a", "opencode-go/model-b#fast", "other/model-c"];
    this.defaultModel = init.defaultModel === undefined ? "opencode-go/model-a" : init.defaultModel;
    this.modelWindows = init.modelWindows ? { ...init.modelWindows } : {};
    this.assistantReply = init.assistantReply ?? "Task completed by the bot.";
    this.assistantTokens =
      init.assistantTokens === undefined
        ? { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } }
        : init.assistantTokens;
    this.contextOverride = init.contextOverride;
    this.afterTurnUserChat = init.afterTurnUserChat ?? null;
    this.compactDelayMs = init.compactDelayMs ?? 0;
    this.compactSummaryText = init.compactSummaryText ?? "summary";
    this.compactSummaryReason = init.compactSummaryReason ?? "manual";
    this.waitMode = init.waitMode ?? "immediate";
    this.interruptBehavior = init.interruptBehavior ?? "reject";
    this.compactBehavior = init.compactBehavior ?? "completed";
    this.promptError = init.promptError ?? null;
    this.createError = init.createError ?? null;
    this.waitError = init.waitError ?? null;
    this.contextError = init.contextError ?? null;
    this.sessionGetError = init.sessionGetError ?? null;
    this.switchModelError = init.switchModelError ?? null;
    this.instructionError = init.instructionError ?? null;
    this.notifyError = init.notifyError ?? null;
    this.messageError = init.messageError ?? null;
    this.contextUsageError = init.contextUsageError ?? null;
  }

  // ----- test helpers -----------------------------------------------------

  findSession(sessionID: string): FakeSessionState | undefined {
    return this.sessions.find((session) => session.id === sessionID);
  }

  addSession(init: {
    id?: string;
    title?: string;
    agent?: string;
    model?: string | null;
    messages?: unknown[];
  }): FakeSessionState {
    this.sessionSeq += 1;
    const session: FakeSessionState = {
      id: init.id ?? `ses_${this.sessionSeq}`,
      title: init.title ?? "Session",
      agent: init.agent ?? "bot",
      model: init.model === undefined ? this.defaultModel : init.model,
      directory: this.directory,
      messages: init.messages ? [...init.messages] : [],
      instructions: new Map<string, unknown>(),
    };
    this.sessions.push(session);
    return session;
  }

  history(sessionID: string): unknown[] {
    return clone(this.findSession(sessionID)?.messages ?? []);
  }

  private pushAssistant(session: FakeSessionState): void {
    if (this.assistantTokens === null) return;
    session.messages.push({
      id: `msg_a_${session.messages.length + 1}`,
      type: "assistant",
      content: [{ type: "text", text: this.assistantReply }],
      tokens: clone(this.assistantTokens),
      time: { created: Date.now() },
    });
  }

  /** Finish the current fake prompt turn: assistant reply + optional direct user chat. */
  private completeTurn(session: FakeSessionState): void {
    this.pushAssistant(session);
    if (!this.afterTurnUserChat) return;
    session.messages.push({
      id: `msg_userchat_${session.messages.length + 1}`,
      type: "user",
      text: this.afterTurnUserChat.text,
      time: { created: Date.now() },
    });
    session.messages.push({
      id: `msg_chatreply_${session.messages.length + 1}`,
      type: "assistant",
      content: [{ type: "text", text: this.afterTurnUserChat.reply }],
      time: { created: Date.now() },
    });
  }

  /** Release pending manual waits (all for `sessionID`, or the first pending one). */
  releaseWait(sessionID?: string): void {
    const key = sessionID ?? [...this.waiters.keys()][0];
    if (!key) throw new Error("No pending wait to release");
    this.settleWaiters(key, "released");
  }

  private settleWaiters(sessionID: string, outcome: WaitOutcome): void {
    const list = this.waiters.get(sessionID);
    if (!list) return;
    this.waiters.delete(sessionID);
    for (const settle of list) settle(outcome);
  }

  pendingWaits(): string[] {
    return [...this.waiters.keys()];
  }

  /** Sessions whose `wait` is currently blocked on external (direct user chat) busy state. */
  pendingExternalWaits(): string[] {
    return [...this.externalWaiters.entries()]
      .filter(([, list]) => list.length > 0)
      .map(([sessionID]) => sessionID);
  }

  /** Mark a chat session busy/unbusy with something outside the fake prompt flow (e.g. a direct user turn). */
  setChatBusy(sessionID: string, busy: boolean): void {
    if (busy) {
      this.externalBusy.add(sessionID);
      return;
    }
    this.externalBusy.delete(sessionID);
    const waiters = this.externalWaiters.get(sessionID);
    if (!waiters) return;
    this.externalWaiters.delete(sessionID);
    for (const resolve of waiters) resolve();
  }

  /** Convenience alias for `setChatBusy`. */
  setBusy(sessionID: string, busy: boolean): void {
    this.setChatBusy(sessionID, busy);
  }

  // ----- BotRuntime -------------------------------------------------------

  async sessionGet(input: { sessionID: string }): Promise<SessionSnapshot | null> {
    if (this.sessionGetError) throw new Error(this.sessionGetError);
    const session = this.findSession(input.sessionID);
    if (!session) return null;
    return {
      id: session.id,
      title: session.title,
      model: session.model,
      agent: session.agent,
      directory: session.directory,
    };
  }

  async createChatSession(input: {
    title: string;
    agent: string;
    model: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<{ id: string }> {
    if (this.createError) throw new Error(this.createError);
    this.sessionSeq += 1;
    const id = `ses_${this.sessionSeq}`;
    const session: FakeSessionState = {
      id,
      title: input.title,
      agent: input.agent,
      model: input.model ?? this.defaultModel,
      directory: this.directory,
      messages: [],
      instructions: new Map<string, unknown>(),
      metadata: input.metadata ? clone(input.metadata) : undefined,
    };
    this.sessions.push(session);
    return { id };
  }

  async switchSessionModel(input: { sessionID: string; model: string }): Promise<void> {
    if (this.switchModelError) throw new Error(this.switchModelError);
    const session = this.findSession(input.sessionID);
    if (!session) throw new Error(`Session not found: ${input.sessionID}`);
    session.model = input.model;
    this.modelSwitches.push({ sessionID: input.sessionID, model: input.model });
  }

  async switchSessionAgent(input: { sessionID: string; agent: string }): Promise<void> {
    const session = this.findSession(input.sessionID);
    if (!session) throw new Error(`Session not found: ${input.sessionID}`);
    session.agent = input.agent;
    this.agentSwitches.push({ sessionID: input.sessionID, agent: input.agent });
  }

  async prompt(input: {
    sessionID: string;
    text: string;
    delivery?: "steer" | "queue";
    id?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (this.promptError) throw new Error(this.promptError);
    const session = this.findSession(input.sessionID);
    if (!session) throw new Error(`Session not found: ${input.sessionID}`);
    const recorded: FakeRuntime["prompts"][number] = { sessionID: input.sessionID, text: input.text };
    if (input.delivery !== undefined) recorded.delivery = input.delivery;
    if (input.id !== undefined) recorded.id = input.id;
    if (input.metadata !== undefined) recorded.metadata = clone(input.metadata);
    this.prompts.push(recorded);
    session.messages.push({
      id: input.id ?? `msg_u_${session.messages.length + 1}`,
      type: "user",
      text: input.text,
      ...(input.metadata !== undefined ? { metadata: clone(input.metadata) } : {}),
      time: { created: Date.now() },
    });
    this.promptBusy.add(input.sessionID);
  }

  async wait(input: { sessionID: string }): Promise<void> {
    // A chat kept busy by direct user activity blocks until it becomes idle.
    while (this.externalBusy.has(input.sessionID)) {
      await new Promise<void>((resolve) => {
        const list = this.externalWaiters.get(input.sessionID) ?? [];
        list.push(resolve);
        this.externalWaiters.set(input.sessionID, list);
      });
    }
    // Idle sessions resolve immediately (the engine waits for idle before prompting).
    if (!this.promptBusy.has(input.sessionID)) return;
    if (this.waitMode === "never") {
      return await new Promise<void>(() => {});
    }
    if (this.waitMode === "manual") {
      const outcome = await new Promise<WaitOutcome>((resolve) => {
        const list = this.waiters.get(input.sessionID) ?? [];
        list.push(resolve);
        this.waiters.set(input.sessionID, list);
      });
      this.promptBusy.delete(input.sessionID);
      if (outcome === "interrupted" && this.interruptBehavior === "reject") {
        if (this.waitError) throw new Error(this.waitError);
        throw new Error("interrupted");
      }
      if (this.waitError) throw new Error(this.waitError);
      const session = this.findSession(input.sessionID);
      if (session) this.completeTurn(session);
      return;
    }
    this.promptBusy.delete(input.sessionID);
    if (this.waitError) throw new Error(this.waitError);
    const session = this.findSession(input.sessionID);
    if (session) this.completeTurn(session);
  }

  async interrupt(input: { sessionID: string }): Promise<void> {
    this.interrupts.push(input.sessionID);
    this.promptBusy.delete(input.sessionID);
    this.setChatBusy(input.sessionID, false);
    this.settleWaiters(input.sessionID, "interrupted");
  }

  async getContext(input: { sessionID: string }): Promise<unknown> {
    if (this.contextError) throw new Error(this.contextError);
    if (this.contextOverride !== undefined) return clone(this.contextOverride);
    const session = this.findSession(input.sessionID);
    return clone(session?.messages ?? []);
  }

  async compactSession(input: { sessionID: string; timeoutMs: number }): Promise<CompactResult> {
    this.compactions.push({ sessionID: input.sessionID, timeoutMs: input.timeoutMs });
    if (this.compactDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.compactDelayMs));
    }
    if (this.compactBehavior === "failed") {
      return { status: "failed", error: "compaction failed" };
    }
    if (this.compactBehavior === "timeout") {
      return { status: "timeout", error: "Compaction timed out" };
    }
    const session = this.findSession(input.sessionID);
    if (session) {
      session.messages = [
        { id: "msg_compaction", type: "compaction", status: "completed", summary: this.compactSummaryText },
      ];
    }
    this.emitCompactionEnded({
      sessionID: input.sessionID,
      reason: this.compactSummaryReason,
      text: this.compactSummaryText,
    });
    return { status: "completed" };
  }

  setCompactionListener(
    listener: ((event: { sessionID: string; reason: string; text: string }) => void) | null,
  ): void {
    this.compactionListener = listener;
  }

  setPromptListener(
    listener:
      | ((event: { sessionID: string; text: string; messageID?: string; metadata?: unknown }) => void)
      | null,
  ): void {
    this.promptListener = listener;
  }

  /** Emit a `session.compaction.ended` event (auto or manual). */
  emitCompactionEnded(event: { sessionID: string; reason: string; text: string }): void {
    this.compactionListener?.(event);
  }

  /** Simulate a direct user prompt admitted to a session (prompt hook / inbox event). */
  emitUserPrompt(event: { sessionID: string; text: string; messageID?: string; metadata?: unknown }): void {
    this.promptListener?.(event);
  }

  async contextUsage(input: { sessionID: string; model: string }): Promise<BotContextUsage | null> {
    this.contextUsageCalls += 1;
    if (this.contextUsageError) throw new Error(this.contextUsageError);
    const session = this.findSession(input.sessionID);
    if (!session) return null;
    const messages = Array.isArray(this.contextOverride)
      ? (this.contextOverride as unknown[])
      : session.messages;
    let tokens = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index] as { type?: string; tokens?: FakeTokens } | null;
      if (message && message.type === "assistant") {
        const t = message.tokens;
        if (t) {
          tokens =
            (t.input ?? 0) +
            (t.output ?? 0) +
            (t.reasoning ?? 0) +
            (t.cache?.read ?? 0) +
            (t.cache?.write ?? 0);
        }
        break;
      }
    }
    const parsed = parseModelRef(input.model);
    const base = parsed ? `${parsed.providerID}/${parsed.modelID}` : "";
    const window = this.modelWindows[input.model] ?? (base ? this.modelWindows[base] : undefined) ?? 0;
    return {
      messages: messages.length,
      tokens,
      window,
      percent: window > 0 ? tokens / window : 0,
    };
  }

  async sessionBusy(input: { sessionID: string }): Promise<boolean> {
    return this.promptBusy.has(input.sessionID) || this.externalBusy.has(input.sessionID);
  }

  async setInstruction(input: { sessionID: string; key: string; value: unknown }): Promise<void> {
    if (this.instructionError) throw new Error(this.instructionError);
    const session = this.findSession(input.sessionID);
    if (!session) throw new Error(`Session not found: ${input.sessionID}`);
    session.instructions.set(input.key, clone(input.value));
    this.instructionWrites.push({
      sessionID: input.sessionID,
      key: input.key,
      value: clone(input.value),
    });
  }

  async removeInstruction(input: { sessionID: string; key: string }): Promise<void> {
    if (this.instructionError) throw new Error(this.instructionError);
    const session = this.findSession(input.sessionID);
    session?.instructions.delete(input.key);
    this.instructionRemoves.push({ sessionID: input.sessionID, key: input.key });
  }

  async listInstructions(input: { sessionID: string }): Promise<InstructionEntry[]> {
    this.instructionLists += 1;
    if (this.instructionError) throw new Error(this.instructionError);
    const session = this.findSession(input.sessionID);
    if (!session) return [];
    return [...session.instructions.entries()].map(([key, value]) => ({ key, value: clone(value) }));
  }

  async resolveDefaultModel(): Promise<string | null> {
    return this.defaultModel;
  }

  async validateModel(ref: string): Promise<{ ok: boolean; available: string[] }> {
    const available = [...this.models];
    return { ok: available.includes(ref.trim()), available };
  }

  async listModels(): Promise<string[]> {
    return [...this.models];
  }

  async notify(task: BotTask): Promise<void> {
    if (this.notifyError) throw new Error(this.notifyError);
    this.notifications.push(clone(task));
  }

  async messageSession(sessionID: string, text: string): Promise<void> {
    if (this.messageError) throw new Error(this.messageError);
    this.messages.push({ sessionID, text });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.disposeCount += 1;
    this.compactionListener = null;
    this.promptListener = null;
    for (const sessionID of [...this.waiters.keys()]) {
      this.settleWaiters(sessionID, "interrupted");
    }
    for (const sessionID of [...this.externalBusy]) {
      this.setChatBusy(sessionID, false);
    }
  }
}

export type TestClock = {
  now: () => number;
  advance: (ms: number) => void;
  set: (value: number) => void;
};

export function createClock(start = 1_000_000): TestClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (value: number) => {
      current = value;
    },
  };
}

export type EngineHarness = {
  engine: BotEngine;
  runtime: FakeRuntime;
  kv: MemoryKV;
  store: BotStore;
  clock: TestClock;
  advance: (ms: number) => void;
  now: () => number;
  settingsEvents: never[];
  /** Fetch a task, asserting that it exists. */
  task: (id: string) => Promise<BotTask>;
};

export function createHarness(
  optionOverrides: Partial<BotOptions> = {},
  kv: MemoryKV = new MemoryKV(),
  runtimeInit: FakeRuntimeInit = {},
  shared: { clock?: TestClock; instanceId?: string } = {},
): EngineHarness {
  const runtime = new FakeRuntime(kv, runtimeInit);
  const store = new BotStore(kv);
  const options: BotOptions = {
    ...DEFAULT_BOT_OPTIONS,
    tickMs: 60_000,
    timeoutMs: 500,
    ...optionOverrides,
  };
  const clock = shared.clock ?? createClock();
  const engine = new BotEngine({
    runtime,
    store,
    options,
    now: clock.now,
    instanceId: shared.instanceId ?? "inst_test",
  });
  return {
    engine,
    runtime,
    kv,
    store,
    clock,
    advance: clock.advance,
    now: clock.now,
    settingsEvents: [],
    task: async (id: string) => {
      const task = await engine.getTask(id);
      assert.ok(task, `expected task ${id} to exist`);
      return task;
    },
  };
}

/** Poll until `condition` is true (short real-timer waits; only for gated runs). */
export async function waitFor(condition: () => boolean, label = "condition"): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** Wait for an async condition. */
export async function waitForAsync(condition: () => Promise<boolean>, label = "condition"): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** Seed a bot record directly into storage (bypassing the engine). */
export async function seedBot(
  kv: MemoryKV,
  bot: Partial<import("../src/bot/types.ts").BotRecord> & { id: string; name?: string },
): Promise<void> {
  const store = new BotStore(kv);
  const existing = await store.readBots();
  const record = {
    id: bot.id,
    name: bot.name ?? bot.id,
    model: bot.model ?? null,
    system: bot.system ?? null,
    color: bot.color ?? null,
    icon: bot.icon ?? null,
    sessionID: bot.sessionID ?? null,
    createdAt: bot.createdAt ?? 1,
    updatedAt: bot.updatedAt ?? 1,
  };
  const index = existing.findIndex((entry) => entry.id === record.id);
  if (index === -1) existing.push(record);
  else existing[index] = record;
  await store.writeBots(existing);
}
