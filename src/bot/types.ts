/**
 * Shared domain types for the bot. Everything here is plain JSON-safe data so
 * it can be persisted through the OpenCode plugin storage (`Schema.Json`)
 * and shared between plugin instances (storage is server-wide).
 */

/** Avatar glyph names a bot can pick; `null`/unset lets the GUI pick its default (mascot) icon (the bird mark). */
export const BOT_ICON_NAMES = [
  "ovin",
  "spark",
  "bolt",
  "code",
  "leaf",
  "orbit",
  "shield",
  "wrench",
  "bird",
  "bird-spark",
  "bird-bolt",
  "bird-code",
] as const;

export type BotIconName = (typeof BOT_ICON_NAMES)[number];

export type TaskStatus = "queued" | "running" | "scheduled" | "done" | "failed" | "cancelled";

export const TASK_STATUSES: readonly TaskStatus[] = [
  "queued",
  "running",
  "scheduled",
  "done",
  "failed",
  "cancelled",
];

export type BotTaskRoutine = {
  /** Interval between runs, in milliseconds. */
  everyMs: number;
  /** Epoch milliseconds for the next scheduled run. */
  nextRunAt: number;
};

export type BotTask = {
  id: string;
  /** Bot that owns the task. */
  botId: string;
  title: string;
  goal: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** The bot's persistent chat session used for the last run. */
  sessionID?: string;
  originSessionID?: string;
  /** Bot that delegated this task (set for bot-to-bot hand-offs). */
  fromBotId?: string;
  /** Task id of the delegating bot that spawned this task (lineage for cycle/depth checks). */
  parentTaskId?: string;
  /** Explicit per-task model override supplied at submit time. Never set by a run. */
  model?: string;
  /** Model that was actually used for the most recent run (audit/display only). */
  lastModel?: string;
  result?: string;
  error?: string;
  attempts: number;
  routine?: BotTaskRoutine;
};

/** Persistent bot instance record (one persistent chat session per bot). */
export type BotRecord = {
  id: string;
  name: string;
  model: string | null;
  system: string | null;
  color: string | null;
  /** One of `BOT_ICON_NAMES`, or null/automatic for the GUI's default (mascot bird) icon. */
  icon: string | null;
  sessionID: string | null;
  createdAt: number;
  updatedAt: number;
};

export type BotContextUsage = {
  messages: number;
  tokens: number;
  window: number;
  /** Fraction of the model window in use (tokens / window, 0 when window is unknown). */
  percent: number;
};

/** Enriched bot view returned by `listBots` / `getBot` and the RPC contract. */
export type BotInfo = {
  id: string;
  name: string;
  model: string | null;
  system: string | null;
  color: string | null;
  /** One of `BOT_ICON_NAMES`, or null/automatic for the GUI's default (mascot bird) icon. */
  icon: string | null;
  sessionID: string | null;
  createdAt: number;
  updatedAt: number;
  active: boolean;
  busy: boolean;
  counts: Record<TaskStatus, number>;
  context: BotContextUsage | null;
  /** Number of durable memories visible to this bot (its bucket + the shared bucket). */
  memoryCount: number;
};

/** Persisted plugin settings (the bot name/model live on each bot record). */
export type BotSettings = {
  notify: boolean;
  paused: boolean;
  activeBotId: string | null;
};

/** Effective settings view returned by `getSettings` / `updateSettings`. */
export type SettingsView = {
  name: string;
  model: string | null;
  notify: boolean;
  paused: boolean;
  activeBotId: string | null;
};

export type BotStatus = {
  name: string;
  paused: boolean;
  model: string | null;
  agent: "bot";
  activeBotId: string | null;
  botCount: number;
  counts: Record<TaskStatus, number>;
};

export type MemoryNote = {
  /** Epoch milliseconds when the note was stored. */
  at: number;
  text: string;
};

/** Legacy v0.1/v0.2 memory storage maps each bot id to its notes (oldest first on disk). */
export type MemoryMap = Record<string, MemoryNote[]>;

// ----- v0.3 persistent memory observations ---------------------------------

export type MemoryScope = "bot" | "shared";

export type MemoryKind =
  | "note"
  | "summary"
  | "task"
  | "chat"
  | "fact"
  | "decision"
  | "preference"
  | "bugfix"
  | "pattern"
  | "discovery";

export const MEMORY_KINDS: readonly MemoryKind[] = [
  "note",
  "summary",
  "task",
  "chat",
  "fact",
  "decision",
  "preference",
  "bugfix",
  "pattern",
  "discovery",
];

export type MemorySourceType = "manual" | "compaction" | "task" | "chat" | "import" | "engram";

export type MemorySource = {
  type: MemorySourceType;
  sessionID?: string;
  taskID?: string;
};

/**
 * One durable memory observation. Stored per bucket (`opencode-bot/memory/bot/<botId>`
 * and `opencode-bot/memory/shared`). `source` and `external` stay extensible for a
 * future Engram mirror adapter.
 */
export type MemoryObservation = {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  title: string;
  content: string;
  topicKey?: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  duplicates: number;
  pinned?: boolean;
  hash: string;
  source?: MemorySource;
  external?: Record<string, unknown>;
};

/** Compact search/listing hit (bodies are fetched separately by id). */
export type MemoryPreview = {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  title: string;
  preview: string;
  topicKey?: string;
  pinned?: boolean;
  updatedAt: number;
  score: number;
};

/** Server-wide leader lease held by the plugin instance that runs tasks. */
export type LeaderLease = {
  id: string;
  until: number;
};

/** True for the three statuses that never transition again on their own. */
export function isTerminalStatus(status: TaskStatus): boolean {
  return status === "done" || status === "failed" || status === "cancelled";
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

export function emptyStatusCounts(): Record<TaskStatus, number> {
  return {
    queued: 0,
    running: 0,
    scheduled: 0,
    done: 0,
    failed: 0,
    cancelled: 0,
  };
}
