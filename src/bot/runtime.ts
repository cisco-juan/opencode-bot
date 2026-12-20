/**
 * Runtime boundary between the bot engine and OpenCode. The engine only talks
 * to this interface, which keeps it testable without a running server and
 * isolates every OpenCode 2.3.2 API shape in one place.
 *
 * Includes the persistent event pump (busy tracking + compaction completion)
 * over `ctx.event.subscribe`, started when the runtime is created and stopped
 * by `dispose()`.
 */

import { formatModelRef, parseModelRef } from "./model.ts";
import type { BotOptions } from "./options.ts";
import type { KV } from "./store.ts";
import type { BotContextUsage, BotTask } from "./types.ts";
import { truncate } from "./text.ts";

export type SessionSnapshot = {
  id: string;
  title: string | null;
  /** Current session model as `provider/model[#variant]`, when known. */
  model: string | null;
  agent: string | null;
  directory: string | null;
};

export type CompactResult = {
  status: "completed" | "failed" | "timeout";
  error?: string;
};

export type InstructionEntry = {
  key: string;
  value: unknown;
};

/** Fired for every `session.compaction.ended` event (auto or manual, any session). */
export type CompactionEndedEvent = {
  sessionID: string;
  reason: string;
  text: string;
};

/** Direct user prompt admitted to a session (from the prompt hook or inbox event). */
export type UserPromptEvent = {
  sessionID: string;
  text: string;
  messageID?: string;
  metadata?: unknown;
};

export interface BotRuntime {
  /** Location directory of this plugin instance (used for new sessions). */
  readonly directory: string;
  storage: KV;

  sessionGet(input: { sessionID: string }): Promise<SessionSnapshot | null>;
  createChatSession(input: {
    title: string;
    agent: string;
    model: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<{ id: string }>;
  switchSessionModel(input: { sessionID: string; model: string }): Promise<void>;
  switchSessionAgent(input: { sessionID: string; agent: string }): Promise<void>;
  prompt(input: {
    sessionID: string;
    text: string;
    delivery?: "steer" | "queue";
    id?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  wait(input: { sessionID: string }): Promise<void>;
  interrupt(input: { sessionID: string }): Promise<void>;
  getContext(input: { sessionID: string }): Promise<unknown>;
  compactSession(input: { sessionID: string; timeoutMs: number }): Promise<CompactResult>;
  contextUsage(input: { sessionID: string; model: string }): Promise<BotContextUsage | null>;
  sessionBusy(input: { sessionID: string }): Promise<boolean>;
  setInstruction(input: { sessionID: string; key: string; value: unknown }): Promise<void>;
  removeInstruction(input: { sessionID: string; key: string }): Promise<void>;
  listInstructions(input: { sessionID: string }): Promise<InstructionEntry[]>;

  resolveDefaultModel(): Promise<string | null>;
  validateModel(ref: string): Promise<{ ok: boolean; available: string[] }>;
  listModels(): Promise<string[]>;
  notify(task: BotTask): Promise<void>;
  messageSession(sessionID: string, text: string): Promise<void>;
  /** Register (or clear) the listener for every `session.compaction.ended` event. */
  setCompactionListener(listener: ((event: CompactionEndedEvent) => void) | null): void;
  /** Register (or clear) the listener for direct user prompts (prompt hook / inbox event). */
  setPromptListener(listener: ((event: UserPromptEvent) => void) | null): void;
  dispose(): Promise<void>;
}

/** Plain JSON value (mirrors `Schema.Json` without importing `effect`). */
export type RuntimeJson = string | number | boolean | null | RuntimeJson[] | { [key: string]: RuntimeJson };

/**
 * Structural subset of the OpenCode 2.3.2 plugin `Context` used by the
 * runtime. `Plugin.Context` is assignable to this type, and tests can pass a
 * lightweight fake.
 */
export interface RuntimeHost {
  readonly location: { readonly directory: string };
  readonly session: {
    create(input: {
      title?: string | null;
      agent?: string | null;
      model?: { id: string; providerID: string; variant?: string } | null;
      location?: { directory: string } | null;
      metadata?: { readonly [x: string]: RuntimeJson } | null;
    }): Promise<{ id: string }>;
    get(input: { sessionID: string }): Promise<unknown>;
    prompt(input: {
      sessionID: string;
      text: string;
      id?: string | null;
      delivery?: "steer" | "queue" | null;
      metadata?: { readonly [x: string]: RuntimeJson } | null;
    }): Promise<unknown>;
    interrupt(input: { sessionID: string }): Promise<unknown>;
    wait(input: { sessionID: string }): Promise<void>;
    context(input: { sessionID: string }): Promise<unknown>;
    compact(input: { sessionID: string; id?: string | null; delivery?: "steer" | "queue" | null }): Promise<unknown>;
    switchModel(input: {
      sessionID: string;
      model: { id: string; providerID: string; variant?: string };
    }): Promise<unknown>;
    switchAgent(input: { sessionID: string; agent: string }): Promise<unknown>;
    synthetic?(input: { sessionID: string; text: string; description?: string | null }): Promise<unknown>;
    /** Session prompt hook (`ctx.session.hook("prompt", cb)`), when available. */
    hook?(name: "prompt", callback: (input: unknown) => void): Promise<unknown>;
    instructions: {
      entry: {
        list(input: { sessionID: string }): Promise<unknown>;
        put(input: { sessionID: string; key: string; value: unknown }): Promise<unknown>;
        remove(input: { sessionID: string; key: string }): Promise<unknown>;
      };
    };
  };
  readonly model: {
    list(input?: unknown): Promise<unknown>;
    default(input?: unknown): Promise<unknown>;
  };
  readonly storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    scan(opts: {
      prefix: string;
      after?: string;
      limit?: number;
    }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>;
  };
  readonly event?: {
    subscribe(options?: { types?: readonly string[]; signal?: AbortSignal }): AsyncIterable<unknown>;
  };
  readonly experimental?: unknown;
}

type PushNotification = {
  id: string;
  sessionID: string;
  title?: string;
  body: string;
  attention?: boolean;
};

type PushSender = {
  send?: (notification: PushNotification) => Promise<void>;
};

const EVENT_TYPES = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
  "session.status",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.inbox.enqueued",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown error";
}

/** Unwrap `{ location, data }` API envelopes and return the payload. */
function unwrapData(result: unknown): unknown {
  if (isRecord(result) && "data" in result) return result.data;
  return result;
}

function modelInfoToRef(info: unknown): string | null {
  if (!isRecord(info)) return null;
  const providerID = typeof info.providerID === "string" ? info.providerID : undefined;
  const modelID =
    typeof info.modelID === "string"
      ? info.modelID
      : typeof info.id === "string"
        ? info.id
        : undefined;
  if (!providerID || !modelID) return null;
  return `${providerID}/${modelID}`;
}

function modelRefsFromInfo(info: unknown): string[] {
  const base = modelInfoToRef(info);
  if (!base || !isRecord(info)) return [];
  const refs = [base];
  const variants = Array.isArray(info.variants) ? info.variants : [];
  for (const variant of variants) {
    const id = isRecord(variant) && typeof variant.id === "string" ? variant.id : undefined;
    if (id) refs.push(`${base}#${id}`);
  }
  return refs;
}

function snapshotFromInfo(info: unknown): SessionSnapshot | null {
  if (!isRecord(info)) return null;
  const id = typeof info.id === "string" && info.id.length > 0 ? info.id : undefined;
  if (!id) return null;

  let model: string | null = null;
  if (isRecord(info.model)) {
    const ref = info.model;
    const providerID = typeof ref.providerID === "string" ? ref.providerID : undefined;
    const modelID =
      typeof ref.id === "string"
        ? ref.id
        : typeof ref.modelID === "string"
          ? ref.modelID
          : undefined;
    if (providerID && modelID) {
      model = formatModelRef(
        typeof ref.variant === "string"
          ? { providerID, modelID, variant: ref.variant }
          : { providerID, modelID },
      );
    }
  }

  const location = isRecord(info.location) ? info.location : undefined;
  return {
    id,
    title: typeof info.title === "string" ? info.title : null,
    model,
    agent: typeof info.agent === "string" ? info.agent : null,
    directory: location && typeof location.directory === "string" ? location.directory : null,
  };
}

function tokenTotal(tokens: unknown): number {
  if (!isRecord(tokens)) return 0;
  const count = (value: unknown) => (isFiniteNumber(value) ? value : 0);
  const cache = isRecord(tokens.cache) ? tokens.cache : {};
  return count(tokens.input) + count(tokens.output) + count(tokens.reasoning) + count(cache.read) + count(cache.write);
}

/** Extraction of text parts is shared with the engine; kept local to avoid a cycle. */
function messageTextParts(messages: unknown): unknown[] {
  if (Array.isArray(messages)) return messages;
  if (isRecord(messages)) {
    for (const key of ["data", "messages", "items", "context"]) {
      if (Array.isArray(messages[key])) return messages[key] as unknown[];
    }
  }
  return [];
}

/**
 * Build the runtime over a real OpenCode 2.3.2 plugin context (or a test
 * double with the same structural shape).
 */
export function createRuntime(host: RuntimeHost, options: BotOptions): BotRuntime {
  const storage: KV = {
    get: async (key) => (await host.storage.get(key)) ?? undefined,
    set: async (key, value) => {
      await host.storage.set(key, value as Parameters<typeof host.storage.set>[1]);
    },
    remove: async (key) => {
      await host.storage.remove(key);
    },
    scan: async (opts) => await host.storage.scan(opts),
  };

  // ----- model catalog helpers --------------------------------------------

  const listModels = async (): Promise<string[]> => {
    try {
      const result = await host.model.list();
      const data = unwrapData(result);
      const models = Array.isArray(data) ? data : [];
      const refs: string[] = [];
      const seen = new Set<string>();
      for (const info of models) {
        if (!isRecord(info)) continue;
        if (info.enabled === false) continue;
        if (typeof info.type === "string" && info.type !== "chat") continue;
        for (const ref of modelRefsFromInfo(info)) {
          if (seen.has(ref)) continue;
          seen.add(ref);
          refs.push(ref);
        }
      }
      return refs;
    } catch {
      return [];
    }
  };

  const resolveDefaultModel = async (): Promise<string | null> => {
    try {
      const result = await host.model.default();
      const info = unwrapData(result);
      return modelInfoToRef(info);
    } catch {
      return null;
    }
  };

  const modelWindow = async (modelRef: string): Promise<number> => {
    const parsed = parseModelRef(modelRef);
    if (!parsed) return 0;
    try {
      const result = await host.model.list();
      const data = unwrapData(result);
      const models = Array.isArray(data) ? data : [];
      const info = models.find((entry) => {
        if (!isRecord(entry)) return false;
        if (entry.providerID !== parsed.providerID) return false;
        return entry.modelID === parsed.modelID || entry.id === parsed.modelID;
      });
      if (!isRecord(info) || !isRecord(info.limit)) return 0;
      const limit = info.limit;
      const input = isFiniteNumber(limit.input) ? limit.input : undefined;
      const context = isFiniteNumber(limit.context) ? limit.context : undefined;
      if (input !== undefined && context !== undefined) return Math.min(input, context);
      if (input !== undefined) return input;
      if (context !== undefined) return context;
      return 0;
    } catch {
      return 0;
    }
  };

  // ----- event pump state -------------------------------------------------

  /** sessionID → local timestamp when `session.execution.started` was observed. */
  const busySessions = new Map<string, number>();
  const compactionWaiters = new Map<string, Array<(result: CompactResult) => void>>();
  const abort = new AbortController();
  let pumpDone: Promise<void> | null = null;
  let disposed = false;
  let compactSequence = 0;
  let compactionListener: ((event: CompactionEndedEvent) => void) | null = null;
  let promptListener: ((event: UserPromptEvent) => void) | null = null;
  let promptHookRegistration: { dispose?: () => Promise<void> | void } | null = null;
  const seenPromptKeys: string[] = [];
  const maxSeenPromptKeys = 200;

  const dispatchPrompt = (event: UserPromptEvent | null): void => {
    if (!event) return;
    const listener = promptListener;
    if (!listener) return;
    // Dedupe hook + inbox-event delivery for the same admitted message.
    const key = event.messageID
      ? `${event.sessionID}|${event.messageID}`
      : `${event.sessionID}|${event.text}`;
    if (seenPromptKeys.includes(key)) return;
    seenPromptKeys.push(key);
    if (seenPromptKeys.length > maxSeenPromptKeys) seenPromptKeys.shift();
    try {
      listener(event);
    } catch {
      // Prompt listeners are best effort.
    }
  };

  const promptFromHookInput = (input: unknown): UserPromptEvent | null => {
    if (!isRecord(input)) return null;
    const sessionID = typeof input.sessionID === "string" ? input.sessionID : "";
    if (!sessionID) return null;
    const prompt = isRecord(input.prompt) ? input.prompt : undefined;
    const text = prompt && typeof prompt.text === "string" ? prompt.text : "";
    const messageID = typeof input.messageID === "string" ? input.messageID : undefined;
    return {
      sessionID,
      text,
      ...(messageID !== undefined ? { messageID } : {}),
      ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    };
  };

  const registerPromptHook = (): void => {
    const hookFn = host.session.hook;
    if (typeof hookFn !== "function") return;
    try {
      const pending = hookFn.call(host.session, "prompt", (input: unknown) => {
        dispatchPrompt(promptFromHookInput(input));
      });
      Promise.resolve(pending)
        .then((registration) => {
          if (isRecord(registration) && typeof registration.dispose === "function") {
            promptHookRegistration = registration as { dispose?: () => Promise<void> | void };
          }
        })
        .catch(() => {
          // Hook unavailable: the inbox-enqueued event fallback still captures prompts.
        });
    } catch {
      // Hook unavailable: fall through to the inbox-enqueued event fallback.
    }
  };
  registerPromptHook();

  const resolveCompactWaiters = (sessionID: string, result: CompactResult): void => {
    const list = compactionWaiters.get(sessionID);
    if (!list) return;
    compactionWaiters.delete(sessionID);
    for (const resolve of list) resolve(result);
  };

  const handleEvent = (event: unknown): void => {
    if (!isRecord(event)) return;
    const type = typeof event.type === "string" ? event.type : "";
    const data = isRecord(event.data) ? event.data : {};
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined;
    if (!sessionID) return;
    switch (type) {
      case "session.execution.started":
        busySessions.set(sessionID, Date.now());
        break;
      // On 2.3.2 `session.execution.succeeded|failed|interrupted` are the
      // reliable completion signals (`session.idle` / `session.status` were
      // never delivered in live probes); keep idle/status as harmless extras.
      case "session.execution.succeeded":
      case "session.execution.failed":
      case "session.execution.interrupted":
      case "session.idle":
        busySessions.delete(sessionID);
        break;
      case "session.status": {
        const status = isRecord(data.status) ? data.status : undefined;
        const statusType = status && typeof status.type === "string" ? status.type : undefined;
        if (statusType === "busy" || statusType === "retry") {
          if (!busySessions.has(sessionID)) busySessions.set(sessionID, Date.now());
        } else if (statusType === "idle") {
          busySessions.delete(sessionID);
        }
        break;
      }
      case "session.compaction.ended": {
        if (data.reason === "manual") resolveCompactWaiters(sessionID, { status: "completed" });
        // Summary capture listeners see every ended event (auto or manual).
        const listener = compactionListener;
        if (listener) {
          try {
            listener({
              sessionID,
              reason: typeof data.reason === "string" ? data.reason : "unknown",
              text: typeof data.text === "string" ? data.text : "",
            });
          } catch {
            // Listeners are best effort and must never break the event pump.
          }
        }
        break;
      }
      case "session.compaction.failed": {
        if (data.reason === "manual") {
          const error = data.error;
          let message = "Compaction failed";
          if (isRecord(error) && typeof error.message === "string" && error.message.length > 0) {
            message = error.message;
          } else if (typeof error === "string" && error.length > 0) {
            message = error;
          }
          resolveCompactWaiters(sessionID, { status: "failed", error: message });
        }
        break;
      }
      case "session.inbox.enqueued": {
        // Fallback for direct-chat capture when the prompt hook is unavailable:
        // the inbox event carries user prompt text + metadata. The hook and this
        // event are deduped by message id, so both can be active safely.
        const item = isRecord(data.item) ? data.item : undefined;
        if (!item || item.type !== "user") break;
        const payload = isRecord(item.payload) ? item.payload : undefined;
        const text = payload && typeof payload.text === "string" ? payload.text : "";
        const inboxID = typeof data.inboxID === "string" ? data.inboxID : undefined;
        dispatchPrompt({
          sessionID,
          text,
          ...(inboxID !== undefined ? { messageID: inboxID } : {}),
          ...(payload && payload.metadata !== undefined ? { metadata: payload.metadata } : {}),
        });
        break;
      }
    }
  };

  const startEventPump = (): void => {
    const domain = host.event;
    if (!domain || typeof domain.subscribe !== "function") return;
    pumpDone = (async () => {
      try {
        const iterable = domain.subscribe({ types: [...EVENT_TYPES], signal: abort.signal });
        for await (const event of iterable) {
          if (disposed) break;
          handleEvent(event);
        }
      } catch {
        // Event stream closed, aborted or unavailable: trackers degrade gracefully.
      }
    })();
  };
  startEventPump();

  // ----- runtime implementation -------------------------------------------

  const runtime: BotRuntime = {
    directory: host.location.directory,
    storage,

    async sessionGet({ sessionID }) {
      if (!sessionID) return null;
      try {
        const info = await host.session.get({ sessionID });
        return snapshotFromInfo(info);
      } catch {
        return null;
      }
    },

    async createChatSession({ title, agent, model, metadata }) {
      const parsed = model ? parseModelRef(model) : null;
      const input: Parameters<RuntimeHost["session"]["create"]>[0] = {
        title,
        agent,
        location: { directory: host.location.directory },
      };
      if (parsed) {
        input.model = {
          providerID: parsed.providerID,
          id: parsed.modelID,
          ...(parsed.variant !== undefined ? { variant: parsed.variant } : {}),
        };
      }
      if (metadata !== undefined) {
        input.metadata = metadata as Parameters<RuntimeHost["session"]["create"]>[0]["metadata"];
      }
      const created = await host.session.create(input);
      return { id: created.id };
    },

    async switchSessionModel({ sessionID, model }) {
      const parsed = parseModelRef(model);
      if (!parsed) throw new Error(`Invalid model reference "${model}"`);
      await host.session.switchModel({
        sessionID,
        model: {
          providerID: parsed.providerID,
          id: parsed.modelID,
          ...(parsed.variant !== undefined ? { variant: parsed.variant } : {}),
        },
      });
    },

    async switchSessionAgent({ sessionID, agent }) {
      await host.session.switchAgent({ sessionID, agent });
    },

    async prompt({ sessionID, text, delivery, id, metadata }) {
      const input: Parameters<RuntimeHost["session"]["prompt"]>[0] = { sessionID, text };
      if (id !== undefined) input.id = id;
      if (delivery !== undefined) input.delivery = delivery;
      if (metadata !== undefined) {
        input.metadata = metadata as Parameters<RuntimeHost["session"]["prompt"]>[0]["metadata"];
      }
      await host.session.prompt(input);
    },

    async wait({ sessionID }) {
      await host.session.wait({ sessionID });
    },

    async interrupt({ sessionID }) {
      await host.session.interrupt({ sessionID });
    },

    async getContext({ sessionID }) {
      return await host.session.context({ sessionID });
    },

    async compactSession({ sessionID, timeoutMs }) {
      if (!sessionID) return { status: "failed", error: "Missing session id" };
      const limitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60_000;
      const limitLabel = limitMs >= 1_000 ? `${Math.round(limitMs / 1_000)}s` : `${Math.round(limitMs)}ms`;
      // One overall deadline bounds both waiting for the compaction events and
      // waiting for the session to settle afterwards.
      const deadline = Date.now() + limitMs;

      let settled = false;
      let resolveCompletion: ((result: CompactResult) => void) | undefined;
      const completion = new Promise<CompactResult>((resolve) => {
        resolveCompletion = resolve;
      });

      const waiter = (result: CompactResult): void => {
        if (settled) return;
        settled = true;
        resolveCompletion?.(result);
      };

      const list = compactionWaiters.get(sessionID) ?? [];
      list.push(waiter);
      compactionWaiters.set(sessionID, list);

      let timer: ReturnType<typeof setTimeout> | undefined;
      timer = setTimeout(() => {
        waiter({ status: "timeout", error: `Compaction timed out after ${limitLabel}` });
      }, limitMs);
      try {
        (timer as { unref?: () => void }).unref?.();
      } catch {
        // unref is optional depending on the runtime.
      }

      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        const current = compactionWaiters.get(sessionID);
        if (!current) return;
        const remaining = current.filter((entry) => entry !== waiter);
        if (remaining.length > 0) compactionWaiters.set(sessionID, remaining);
        else compactionWaiters.delete(sessionID);
      };

      try {
        compactSequence += 1;
        // Waiter is registered before calling compact so a fast event is never missed.
        await host.session.compact({
          sessionID,
          delivery: "queue",
          id: `msg_botcompact${Date.now().toString(36)}${compactSequence.toString(36)}`,
        });
        const result = await completion;
        if (result.status !== "completed") {
          cleanup();
          return result;
        }

        // Compaction finished. Wait for the session to actually settle, bounded
        // by what is left of the same timeout: a stuck runner must not turn a
        // completed compaction into an unbounded wait.
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          cleanup();
          return {
            status: "timeout",
            error: `Timed out waiting for the session to settle after compaction (${limitLabel})`,
          };
        }

        let idleTimedOut = false;
        let idleTimer: ReturnType<typeof setTimeout> | undefined;
        const idleTimeout = new Promise<"timeout">((resolve) => {
          idleTimer = setTimeout(() => {
            idleTimedOut = true;
            resolve("timeout");
          }, remainingMs);
        });
        try {
          (idleTimer as { unref?: () => void }).unref?.();
        } catch {
          // unref is optional depending on the runtime.
        }
        try {
          await Promise.race<"idle" | "timeout">([
            host.session.wait({ sessionID }).then(() => "idle" as const),
            idleTimeout,
          ]);
        } catch {
          // A rejected wait means the runner is no longer active; treat as settled.
        } finally {
          if (idleTimer !== undefined) clearTimeout(idleTimer);
          cleanup();
        }
        if (idleTimedOut) {
          return {
            status: "timeout",
            error: `Timed out waiting for the session to settle after compaction (${limitLabel})`,
          };
        }
        return result;
      } catch (error) {
        cleanup();
        return { status: "failed", error: errorText(error) };
      }
    },

    async contextUsage({ sessionID, model }) {
      if (!sessionID) return null;
      try {
        const raw = await host.session.context({ sessionID });
        const messages = messageTextParts(raw);
        let lastAssistant: Record<string, unknown> | undefined;
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (!isRecord(message)) continue;
          if (message.type === "assistant" || message.role === "assistant") {
            lastAssistant = message;
            break;
          }
        }
        const tokens = lastAssistant ? tokenTotal(lastAssistant.tokens) : 0;
        const window = typeof model === "string" && model.length > 0 ? await modelWindow(model) : 0;
        return {
          messages: messages.length,
          tokens,
          window,
          percent: window > 0 ? tokens / window : 0,
        };
      } catch {
        return null;
      }
    },

    async sessionBusy({ sessionID }) {
      const since = busySessions.get(sessionID);
      if (since === undefined) return false;
      // Defensive fallback: if the tracked execution started before the
      // session's last idle timestamp, the runner is already idle (covers a
      // missed completion event; 2.3.2 never emits session.idle).
      try {
        const info = await host.session.get({ sessionID });
        if (isRecord(info) && isRecord(info.time)) {
          const idle = info.time.idle;
          if (isFiniteNumber(idle) && idle >= since) {
            busySessions.delete(sessionID);
            return false;
          }
        }
      } catch {
        // Session info unavailable: keep the event-tracked busy state.
      }
      return true;
    },

    async setInstruction({ sessionID, key, value }) {
      await host.session.instructions.entry.put({ sessionID, key, value });
    },

    async removeInstruction({ sessionID, key }) {
      await host.session.instructions.entry.remove({ sessionID, key });
    },

    async listInstructions({ sessionID }) {
      const raw = await host.session.instructions.entry.list({ sessionID });
      const data = Array.isArray(raw) ? raw : Array.isArray(unwrapData(raw)) ? (unwrapData(raw) as unknown[]) : [];
      const entries: InstructionEntry[] = [];
      for (const entry of data) {
        if (!isRecord(entry) || typeof entry.key !== "string") continue;
        entries.push({ key: entry.key, value: entry.value });
      }
      return entries;
    },

    resolveDefaultModel,

    async validateModel(ref) {
      const available = await listModels();
      const parsed = parseModelRef(ref);
      if (!parsed) return { ok: false, available };
      const normalized = formatModelRef(parsed);
      return { ok: available.includes(normalized), available };
    },

    listModels,

    async notify(task) {
      if (!options.notify) return;
      try {
        let kind: "done" | "failed" | null = null;
        if (task.status === "done") kind = "done";
        else if (task.status === "failed") kind = "failed";
        else if (task.status === "scheduled" && task.routine) kind = task.error ? "failed" : "done";
        if (!kind) return;

        const experimental = isRecord(host.experimental) ? host.experimental : undefined;
        const push = experimental && isRecord(experimental.push) ? (experimental.push as PushSender) : undefined;
        if (!push || typeof push.send !== "function") return;

        const sessionID = task.sessionID ?? task.originSessionID;
        if (!sessionID) return;

        const title = kind === "done" ? `Bot finished: ${task.title}` : `Bot failed: ${task.title}`;
        const body =
          kind === "done"
            ? truncate(task.result && task.result.length > 0 ? task.result : "Task completed.", 400)
            : truncate(task.error && task.error.length > 0 ? task.error : "Task failed.", 400);
        await push.send({
          id: `opencode-bot:${task.id}:${task.finishedAt ?? task.updatedAt}`,
          sessionID,
          title,
          body,
          attention: kind === "failed",
        });
      } catch {
        // Notifications are best effort and must never break the task loop.
      }
    },

    async messageSession(sessionID, text) {
      if (!sessionID || !text) return;
      try {
        if (typeof host.session.synthetic === "function") {
          await host.session.synthetic({ sessionID, text, description: "Bot task update" });
          return;
        }
      } catch {
        // Fall through to a regular prompt when synthetic messages are unavailable.
      }
      try {
        await host.session.prompt({ sessionID, text });
      } catch {
        // Message delivery is best effort.
      }
    },

    setCompactionListener(listener) {
      compactionListener = listener;
    },

    setPromptListener(listener) {
      promptListener = listener;
    },

    async dispose() {
      if (disposed) return;
      disposed = true;
      compactionListener = null;
      promptListener = null;
      try {
        await promptHookRegistration?.dispose?.();
      } catch {
        // Hook disposal is best effort.
      }
      promptHookRegistration = null;
      try {
        abort.abort();
      } catch {
        // abort is best effort.
      }
      for (const [sessionID, list] of [...compactionWaiters.entries()]) {
        compactionWaiters.delete(sessionID);
        for (const waiter of list) waiter({ status: "failed", error: "Runtime disposed" });
      }
      try {
        if (pumpDone) await pumpDone;
      } catch {
        // pump loop errors are already handled internally.
      }
    },
  };

  return runtime;
}
