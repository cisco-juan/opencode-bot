/**
 * Plugin options, read from `ctx.options` (the `options` object of a plugin
 * entry in `opencode.json`). Parsing is deliberately forgiving: invalid or
 * missing values fall back to defaults instead of failing plugin setup.
 */

export type BotOptions = {
  /** Seeds the auto-created default bot (renaming the bot happens per bot record). */
  name: string;
  /** Seeds the auto-created default bot model; null follows OpenCode's default. */
  model: string | null;
  notify: boolean;
  timeoutMs: number;
  tickMs: number;
  maxTasks: number;
  /** Compact the bot chat when context usage reaches this fraction of the window (0..1; 0 disables). */
  compactAtPercent: number;
  /** Compact the bot chat when the active context has at least this many messages (0 disables). */
  compactAtMessages: number;
  /** Character budget for the `bot.memory` digest instruction (clamped 500..8000). */
  memoryDigestBytes: number;
  /** Auto-capture compaction summaries and task outcomes as durable memories. */
  memoryCapture: boolean;
  /** Maximum observations per memory bucket before the oldest non-pinned ones are pruned (clamped 10..5000). */
  memoryMaxObservations: number;
};

export const DEFAULT_BOT_OPTIONS: BotOptions = {
  name: "Ovin",
  model: null,
  notify: true,
  timeoutMs: 1_800_000,
  tickMs: 15_000,
  maxTasks: 100,
  compactAtPercent: 0.65,
  compactAtMessages: 80,
  memoryDigestBytes: 3_000,
  memoryCapture: true,
  memoryMaxObservations: 300,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const floored = Math.floor(value);
  return floored > 0 ? floored : undefined;
}

/** Percent threshold: finite number in [0, 1]; 0 disables compaction by usage. */
function percentNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0 || value > 1) return undefined;
  return value;
}

/** Non-negative integer; 0 is meaningful (disables compaction by message count). */
function nonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const floored = Math.floor(value);
  return floored >= 0 ? floored : undefined;
}

/** Finite number clamped to [min, max]; wrong types / non-finite values fall back. */
function clampedInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const floored = Math.floor(value);
  return Math.min(max, Math.max(min, floored));
}

export function parseOptions(raw: unknown): BotOptions {
  const input = isRecord(raw) ? raw : {};

  let name = DEFAULT_BOT_OPTIONS.name;
  if (typeof input.name === "string") {
    const trimmed = input.name.trim();
    if (trimmed.length > 0) name = trimmed;
  }

  let model: string | null = DEFAULT_BOT_OPTIONS.model;
  if (typeof input.model === "string") {
    const trimmed = input.model.trim();
    model = trimmed.length > 0 ? trimmed : null;
  }

  let notify = DEFAULT_BOT_OPTIONS.notify;
  if (typeof input.notify === "boolean") notify = input.notify;

  const timeoutMs = positiveNumber(input.timeoutMs) ?? DEFAULT_BOT_OPTIONS.timeoutMs;
  const tickMs = positiveNumber(input.tickMs) ?? DEFAULT_BOT_OPTIONS.tickMs;
  const maxTasks = positiveNumber(input.maxTasks) ?? DEFAULT_BOT_OPTIONS.maxTasks;
  const compactAtPercent = percentNumber(input.compactAtPercent) ?? DEFAULT_BOT_OPTIONS.compactAtPercent;
  const compactAtMessages = nonNegativeInteger(input.compactAtMessages) ?? DEFAULT_BOT_OPTIONS.compactAtMessages;
  const memoryDigestBytes = clampedInteger(
    input.memoryDigestBytes,
    DEFAULT_BOT_OPTIONS.memoryDigestBytes,
    500,
    8_000,
  );
  let memoryCapture = DEFAULT_BOT_OPTIONS.memoryCapture;
  if (typeof input.memoryCapture === "boolean") memoryCapture = input.memoryCapture;
  const memoryMaxObservations = clampedInteger(
    input.memoryMaxObservations,
    DEFAULT_BOT_OPTIONS.memoryMaxObservations,
    10,
    5_000,
  );

  return {
    name,
    model,
    notify,
    timeoutMs,
    tickMs,
    maxTasks,
    compactAtPercent,
    compactAtMessages,
    memoryDigestBytes,
    memoryCapture,
    memoryMaxObservations,
  };
}
