/**
 * Durable, server-wide state for the bot: bots, tasks, settings, memory and the
 * leader lease, stored as plain JSON through a minimal key/value interface.
 * OpenCode's `ctx.storage` satisfies `KV` directly (through the runtime
 * adapter), and tests use a simple in-memory map.
 *
 * Plugin instances exist per location, but storage is shared by the whole
 * server, so every read goes to the KV fresh and every mutation is written
 * through immediately.
 */

import type {
  BotRecord,
  BotSettings,
  BotTask,
  LeaderLease,
  MemoryMap,
  MemoryNote,
  MemoryObservation,
  MemoryScope,
} from "./types.ts";
import { isTaskStatus, isTerminalStatus } from "./types.ts";
import {
  MEMORY_SHARED_KEY,
  MEMORY_VERSION,
  MEMORY_VERSION_KEY,
  makeObservationId,
  memoryBotKey,
  normalizeObservations,
  observationFromLegacyNote,
} from "./memory.ts";

export const SETTINGS_KEY = "opencode-bot/settings";
export const TASKS_KEY = "opencode-bot/tasks";
/** Legacy v0.1/v0.2 memory map key (read once during migration, then ignored). */
export const MEMORY_KEY = "opencode-bot/memory";
export const BOTS_KEY = "opencode-bot/bots";
export const LEADER_KEY = "opencode-bot/leader";

export const MEMORY_MAX_NOTES = 100;
export const MEMORY_MAX_TEXT = 500;
export const DEFAULT_BOT_ID = "default";

export interface KV {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove?(key: string): Promise<void>;
  scan?(opts: {
    prefix: string;
    after?: string;
    limit?: number;
  }): Promise<{ entries: readonly { key: string; value: unknown }[]; next?: string }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Validate and normalize an unknown value into a `BotTask`. Returns null when unusable. */
export function normalizeTask(raw: unknown): BotTask | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || raw.id.length === 0) return null;
  if (typeof raw.title !== "string") return null;
  if (typeof raw.goal !== "string") return null;
  if (!isTaskStatus(raw.status)) return null;

  const createdAt = isFiniteNumber(raw.createdAt) ? raw.createdAt : 0;
  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : createdAt;
  const attempts =
    isFiniteNumber(raw.attempts) && raw.attempts >= 0 ? Math.floor(raw.attempts) : 0;

  const task: BotTask = {
    id: raw.id,
    botId: nonEmptyString(raw.botId) ?? DEFAULT_BOT_ID,
    title: raw.title,
    goal: raw.goal,
    status: raw.status,
    createdAt,
    updatedAt,
    attempts,
  };

  if (isFiniteNumber(raw.startedAt)) task.startedAt = raw.startedAt;
  if (isFiniteNumber(raw.finishedAt)) task.finishedAt = raw.finishedAt;
  if (typeof raw.sessionID === "string" && raw.sessionID.length > 0) task.sessionID = raw.sessionID;
  if (typeof raw.originSessionID === "string" && raw.originSessionID.length > 0) {
    task.originSessionID = raw.originSessionID;
  }
  const fromBotId = nonEmptyString(raw.fromBotId);
  if (fromBotId !== undefined) task.fromBotId = fromBotId;
  const parentTaskId = nonEmptyString(raw.parentTaskId);
  if (parentTaskId !== undefined) task.parentTaskId = parentTaskId;
  if (typeof raw.model === "string" && raw.model.length > 0) task.model = raw.model;
  if (typeof raw.lastModel === "string" && raw.lastModel.length > 0) task.lastModel = raw.lastModel;
  if (typeof raw.result === "string") task.result = raw.result;
  if (typeof raw.error === "string") task.error = raw.error;

  if (isRecord(raw.routine)) {
    const routine = raw.routine;
    if (isFiniteNumber(routine.everyMs) && routine.everyMs > 0 && isFiniteNumber(routine.nextRunAt)) {
      task.routine = { everyMs: routine.everyMs, nextRunAt: routine.nextRunAt };
    }
  }

  return task;
}

export function normalizeTasks(raw: unknown): BotTask[] {
  if (!Array.isArray(raw)) return [];
  const tasks: BotTask[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const task = normalizeTask(entry);
    if (!task || seen.has(task.id)) continue;
    seen.add(task.id);
    tasks.push(task);
  }
  return tasks;
}

/** Validate and normalize an unknown value into a `BotRecord`. */
export function normalizeBot(raw: unknown): BotRecord | null {
  if (!isRecord(raw)) return null;
  const id = nonEmptyString(raw.id);
  if (!id) return null;
  const createdAt = isFiniteNumber(raw.createdAt) ? raw.createdAt : 0;
  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : createdAt;
  return {
    id,
    name: nonEmptyString(raw.name) ?? id,
    model: typeof raw.model === "string" ? nonEmptyString(raw.model) ?? null : null,
    system: typeof raw.system === "string" ? (raw.system.trim().length > 0 ? raw.system.trim() : null) : null,
    color: typeof raw.color === "string" ? nonEmptyString(raw.color) ?? null : null,
    icon: nonEmptyString(raw.icon) ?? null,
    sessionID: nonEmptyString(raw.sessionID) ?? null,
    createdAt,
    updatedAt,
  };
}

export function normalizeBots(raw: unknown): BotRecord[] {
  if (!Array.isArray(raw)) return [];
  const bots: BotRecord[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const bot = normalizeBot(entry);
    if (!bot || seen.has(bot.id)) continue;
    seen.add(bot.id);
    bots.push(bot);
  }
  return bots;
}

/** Validate and normalize an unknown value into a `MemoryNote`. */
export function normalizeNote(raw: unknown): MemoryNote | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.text !== "string") return null;
  const text = raw.text.trim();
  if (text.length === 0) return null;
  const at = isFiniteNumber(raw.at) ? raw.at : 0;
  return { at, text: text.slice(0, MEMORY_MAX_TEXT) };
}

function normalizeNoteList(raw: unknown): MemoryNote[] {
  if (!Array.isArray(raw)) return [];
  const notes: MemoryNote[] = [];
  for (const entry of raw) {
    const note = normalizeNote(entry);
    if (note) notes.push(note);
  }
  return notes.slice(-MEMORY_MAX_NOTES);
}

function normalizeMemoryMap(raw: Record<string, unknown>): MemoryMap {
  const map: MemoryMap = {};
  for (const [botId, value] of Object.entries(raw)) {
    if (!botId || !Array.isArray(value)) continue;
    const notes = normalizeNoteList(value);
    if (notes.length > 0) map[botId] = notes;
  }
  return map;
}

/** Normalize a stored memory value; legacy v0.1 arrays map to the default bot. */
export function normalizeMemory(raw: unknown): MemoryMap {
  if (Array.isArray(raw)) {
    const notes = normalizeNoteList(raw);
    return notes.length > 0 ? { [DEFAULT_BOT_ID]: notes } : {};
  }
  if (isRecord(raw)) return normalizeMemoryMap(raw);
  return {};
}

export function normalizeLeader(raw: unknown): LeaderLease | null {
  if (!isRecord(raw)) return null;
  const id = nonEmptyString(raw.id);
  if (!id || !isFiniteNumber(raw.until)) return null;
  return { id, until: raw.until };
}

/** Strip undefined properties and guarantee a JSON-safe clone. */
export function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === undefined && b === undefined) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export type MigrationSeed = {
  name: string;
  model: string | null;
  notify: boolean;
  now: number;
};

export class BotStore {
  private readonly kv: KV;

  constructor(kv: KV) {
    this.kv = kv;
  }

  // ----- bots -------------------------------------------------------------

  async readBots(): Promise<BotRecord[]> {
    return normalizeBots(await this.kv.get(BOTS_KEY));
  }

  async writeBots(bots: readonly BotRecord[]): Promise<void> {
    const clean: BotRecord[] = [];
    const seen = new Set<string>();
    for (const bot of bots) {
      const normalized = normalizeBot(bot);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      clean.push(normalized);
    }
    await this.kv.set(BOTS_KEY, clean);
  }

  // ----- settings ---------------------------------------------------------

  /** Raw persisted settings fields (undefined when absent/invalid). */
  async readSettings(): Promise<{ notify?: boolean; paused?: boolean; activeBotId?: string | null }> {
    const raw = await this.kv.get(SETTINGS_KEY);
    const input = isRecord(raw) ? raw : {};
    const out: { notify?: boolean; paused?: boolean; activeBotId?: string | null } = {};
    if (typeof input.notify === "boolean") out.notify = input.notify;
    if (typeof input.paused === "boolean") out.paused = input.paused;
    if (typeof input.activeBotId === "string" && input.activeBotId.length > 0) {
      out.activeBotId = input.activeBotId;
    } else if (input.activeBotId === null) {
      out.activeBotId = null;
    }
    return out;
  }

  async writeSettings(settings: BotSettings): Promise<void> {
    await this.kv.set(SETTINGS_KEY, {
      notify: settings.notify,
      paused: settings.paused,
      activeBotId: settings.activeBotId,
    });
  }

  // ----- tasks ------------------------------------------------------------

  async listTasks(): Promise<BotTask[]> {
    return normalizeTasks(await this.kv.get(TASKS_KEY));
  }

  async saveTasks(tasks: readonly BotTask[]): Promise<void> {
    const clean: BotTask[] = [];
    const seen = new Set<string>();
    for (const task of tasks) {
      const normalized = normalizeTask(task);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      clean.push(normalized);
    }
    await this.kv.set(TASKS_KEY, clean);
  }

  async getTask(id: string): Promise<BotTask | null> {
    if (typeof id !== "string" || id.length === 0) return null;
    const tasks = await this.listTasks();
    return tasks.find((task) => task.id === id) ?? null;
  }

  async upsertTask(task: BotTask): Promise<void> {
    const normalized = normalizeTask(task);
    if (!normalized) throw new Error("Invalid bot task");
    const tasks = await this.listTasks();
    const index = tasks.findIndex((entry) => entry.id === normalized.id);
    if (index === -1) tasks.push(normalized);
    else tasks[index] = normalized;
    await this.saveTasks(tasks);
  }

  /**
   * Keep the task list within `maxTasks` by dropping the oldest terminal tasks
   * (`done`, `failed`, `cancelled`). Queued, running and scheduled tasks are
   * never dropped. Returns the tasks that remain, in stored order.
   */
  async pruneTasks(maxTasks: number): Promise<BotTask[]> {
    const tasks = await this.listTasks();
    const limit = Number.isFinite(maxTasks) ? Math.max(0, Math.floor(maxTasks)) : tasks.length;
    const excess = tasks.length - limit;
    if (excess <= 0) return tasks;

    const terminal = tasks
      .map((task, index) => ({ task, index }))
      .filter((entry) => isTerminalStatus(entry.task.status));
    if (terminal.length === 0) return tasks;

    const dropCount = Math.min(excess, terminal.length);
    terminal.sort((a, b) => {
      const ageA = a.task.finishedAt ?? a.task.updatedAt ?? a.task.createdAt;
      const ageB = b.task.finishedAt ?? b.task.updatedAt ?? b.task.createdAt;
      return ageA - ageB || a.index - b.index;
    });
    const dropped = new Set(terminal.slice(0, dropCount).map((entry) => entry.task.id));
    const kept = tasks.filter((task) => !dropped.has(task.id));
    await this.saveTasks(kept);
    return kept;
  }

  // ----- memory (v0.3 observations) ---------------------------------------

  async readMemoryVersion(): Promise<number> {
    const raw = await this.kv.get(MEMORY_VERSION_KEY);
    return isFiniteNumber(raw) ? raw : 0;
  }

  /** Read one memory bucket: a bot's own bucket or the shared bucket. */
  async readMemoryBucket(scope: MemoryScope, botId?: string): Promise<MemoryObservation[]> {
    const key = scope === "shared" ? MEMORY_SHARED_KEY : memoryBotKey(botId ?? DEFAULT_BOT_ID);
    const raw = await this.kv.get(key);
    const normalized = normalizeObservations(raw);
    const bucketScope: MemoryScope = scope === "shared" ? "shared" : "bot";
    return normalized.map((observation) => ({ ...observation, scope: bucketScope }));
  }

  /** Write one memory bucket (normalized; the bucket's scope wins). */
  async writeMemoryBucket(
    scope: MemoryScope,
    botId: string | undefined,
    observations: readonly MemoryObservation[],
  ): Promise<void> {
    const key = scope === "shared" ? MEMORY_SHARED_KEY : memoryBotKey(botId ?? DEFAULT_BOT_ID);
    const bucketScope: MemoryScope = scope === "shared" ? "shared" : "bot";
    const normalized = normalizeObservations(observations).map((observation) => ({
      ...observation,
      scope: bucketScope,
    }));
    await this.kv.set(key, normalized);
  }

  /** Remove one memory bucket entirely (KV remove when available, else empty it). */
  async removeMemoryBucket(scope: MemoryScope, botId?: string): Promise<void> {
    const key = scope === "shared" ? MEMORY_SHARED_KEY : memoryBotKey(botId ?? DEFAULT_BOT_ID);
    if (typeof this.kv.remove === "function") await this.kv.remove(key);
    else await this.kv.set(key, []);
  }

  // ----- leader lease -----------------------------------------------------

  async readLeader(): Promise<LeaderLease | null> {
    return normalizeLeader(await this.kv.get(LEADER_KEY));
  }

  async writeLeader(lease: LeaderLease): Promise<void> {
    await this.kv.set(LEADER_KEY, { id: lease.id, until: lease.until });
  }

  // ----- migration / normalization ---------------------------------------

  /**
   * Normalize storage in place and migrate old state:
   * - missing/empty `bots` → one default bot seeded from old settings or options
   * - tasks without `botId` → assigned to `"default"`
   * - v0.2 memory map / v0.1 memory array → v0.3 observations
   *   (`opencode-bot/memory/bot/<botId>`, shared bucket, version 2)
   * - old settings keep `notify`/`paused`; `activeBotId` falls back to the first
   *   bot (prefer `"default"`).
   * Keys are only rewritten when their normalized value differs from storage.
   */
  async migrate(seed: MigrationSeed): Promise<void> {
    const rawBots = await this.kv.get(BOTS_KEY);
    const rawSettings = await this.kv.get(SETTINGS_KEY);
    const rawTasks = await this.kv.get(TASKS_KEY);

    const oldSettings = isRecord(rawSettings) ? rawSettings : {};
    const makeDefaultBot = (): BotRecord => {
      const oldName = nonEmptyString(oldSettings.name);
      const oldModel =
        typeof oldSettings.model === "string"
          ? nonEmptyString(oldSettings.model) ?? null
          : oldSettings.model === null
            ? null
            : seed.model;
      return {
        id: DEFAULT_BOT_ID,
        name: oldName ?? seed.name,
        model: oldModel,
        system: null,
        color: null,
        icon: null,
        sessionID: null,
        createdAt: seed.now,
        updatedAt: seed.now,
      };
    };

    let bots: BotRecord[];
    if (!Array.isArray(rawBots)) {
      bots = [makeDefaultBot()];
    } else {
      bots = normalizeBots(rawBots);
      if (bots.length === 0) bots = [makeDefaultBot()];
    }

    const tasks = normalizeTasks(rawTasks);

    const rawActive = oldSettings.activeBotId;
    let activeBotId: string | null =
      typeof rawActive === "string" && bots.some((bot) => bot.id === rawActive) ? rawActive : null;
    if (!activeBotId) activeBotId = (bots.find((bot) => bot.id === DEFAULT_BOT_ID) ?? bots[0])?.id ?? null;

    const settings: BotSettings = {
      notify: typeof oldSettings.notify === "boolean" ? oldSettings.notify : seed.notify,
      paused: typeof oldSettings.paused === "boolean" ? oldSettings.paused : false,
      activeBotId,
    };

    if (!jsonEqual(rawBots, bots)) await this.kv.set(BOTS_KEY, bots);
    if (!jsonEqual(rawTasks, tasks)) await this.kv.set(TASKS_KEY, tasks);
    if (!jsonEqual(rawSettings, settings)) await this.kv.set(SETTINGS_KEY, settings);

    // v0.2 → v0.3 memory migration (idempotent). New bucket keys are written
    // first; the version marker is set last, and the legacy key is left in
    // place (ignored from now on) so a crash mid-migration never loses notes.
    const version = await this.readMemoryVersion();
    if (version < MEMORY_VERSION) {
      const rawLegacy = await this.kv.get(MEMORY_KEY);
      const legacy: MemoryMap = Array.isArray(rawLegacy)
        ? { [DEFAULT_BOT_ID]: normalizeNoteList(rawLegacy) }
        : isRecord(rawLegacy)
          ? normalizeMemoryMap(rawLegacy)
          : {};
      const usedIds = new Set<string>();
      for (const [botId, notes] of Object.entries(legacy)) {
        const key = memoryBotKey(botId);
        const existing = normalizeObservations(await this.kv.get(key));
        if (existing.length > 0) continue;
        const observations: MemoryObservation[] = [];
        for (const note of notes) {
          let id = makeObservationId(note.at);
          while (usedIds.has(id)) id = makeObservationId(note.at);
          usedIds.add(id);
          const observation = observationFromLegacyNote(note, id);
          if (observation) observations.push(observation);
        }
        if (observations.length > 0) await this.kv.set(key, observations);
      }
      const rawShared = await this.kv.get(MEMORY_SHARED_KEY);
      if (!Array.isArray(rawShared)) await this.kv.set(MEMORY_SHARED_KEY, []);
      await this.kv.set(MEMORY_VERSION_KEY, MEMORY_VERSION);
    }
  }
}
