/**
 * Text helpers shared by the engine, the slash command, the tools and RPC
 * consumers. All formatters are deterministic plain-text (English).
 */

import { formatDuration } from "./duration.ts";
import { TASK_STATUSES } from "./types.ts";
import type {
  BotInfo,
  BotStatus,
  BotTask,
  MemoryNote,
  MemoryObservation,
  MemoryPreview,
  TaskStatus,
} from "./types.ts";

/** Truncate `text` to at most `max` characters, appending an ellipsis when cut. */
export function truncate(text: string, max: number): string {
  if (typeof text !== "string") return "";
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectMessageArray(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (!isRecord(input)) return [];
  for (const key of ["messages", "data", "items", "context"]) {
    const value = input[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function isAssistantMessage(message: Record<string, unknown>): boolean {
  return message.type === "assistant" || message.role === "assistant";
}

function isUserMessage(message: Record<string, unknown>): boolean {
  return message.type === "user" || message.role === "user";
}

/** Anchor identifying the task prompt inside a persistent chat context. */
export type TaskResultAnchor = {
  /** Deterministic prompt message id (`msg_opencode-bot-<taskId>-<attempts>`). */
  promptID?: string;
  /** Task id stored in the prompt's `metadata["opencode-bot"].taskId`. */
  taskId?: string;
  /** Bot id stored in the prompt's `metadata["opencode-bot"].botId`. */
  botId?: string;
};

function promptTaskIds(message: Record<string, unknown>): { taskId?: string; botId?: string } | null {
  const metadata = message.metadata;
  if (!isRecord(metadata)) return null;
  const bot = metadata["opencode-bot"];
  if (!isRecord(bot)) return null;
  return {
    taskId: typeof bot.taskId === "string" ? bot.taskId : undefined,
    botId: typeof bot.botId === "string" ? bot.botId : undefined,
  };
}

function findTaskPromptIndex(list: readonly unknown[], anchor: TaskResultAnchor): number {
  // 1) Exact id of this attempt's prompt (preferred; retries use distinct ids).
  if (anchor.promptID) {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const message = list[index];
      if (!isRecord(message)) continue;
      if (message.id === anchor.promptID && !isAssistantMessage(message)) return index;
    }
  }
  // 2) Metadata tag `{"opencode-bot": { taskId, botId }}` on a user message.
  if (anchor.taskId) {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const message = list[index];
      if (!isRecord(message) || !isUserMessage(message)) continue;
      const ids = promptTaskIds(message);
      if (!ids || ids.taskId !== anchor.taskId) continue;
      if (anchor.botId && ids.botId && ids.botId !== anchor.botId) continue;
      return index;
    }
  }
  return -1;
}

/**
 * Extract the assistant reply that belongs to one task prompt in a persistent
 * chat context (`ctx.session.context` result, an array of `SessionMessageInfo`).
 *
 * The anchor is the task's own user prompt: matched first by its deterministic
 * message id (`msg_opencode-bot-<taskId>-<attempts>`), then by the
 * `metadata["opencode-bot"].taskId` (+ `botId`) tag. From that prompt the scan
 * walks forward through the task's turn — across multi-step assistant messages,
 * tool calls, reasoning, compaction and idle entries — and stops at the next
 * user message (the user chatting directly in the same session). The last
 * non-empty assistant text in that range is the task's final reply; if the
 * turn produced no text the result is empty rather than borrowing the user's
 * chat reply.
 *
 * Only when the anchor prompt is not present in the context (for example it
 * was removed by compaction) does this fall back to the legacy behavior of
 * returning the latest assistant text anywhere in the chat.
 */
export function extractAnchoredAssistantText(messages: unknown, anchor: TaskResultAnchor): string {
  const list = collectMessageArray(messages);
  const anchorIndex = findTaskPromptIndex(list, anchor);
  if (anchorIndex === -1) return extractFinalAssistantText(list);

  let best: string | null = null;
  for (let index = anchorIndex + 1; index < list.length; index += 1) {
    const message = list[index];
    if (!isRecord(message)) continue;
    // A new user prompt (direct chat in the same session) ends the task's turn.
    if (isUserMessage(message) && message.id !== anchor.promptID) break;
    if (!isAssistantMessage(message)) continue;
    const text = assistantMessageText(message);
    if (text.trim().length > 0) best = text;
  }
  return best ?? "";
}

function textFromPart(part: unknown): string {
  if (typeof part === "string") return part;
  if (!isRecord(part)) return "";
  if (part.type === "text") {
    if (typeof part.text === "string") return part.text;
    if (typeof part.content === "string") return part.content;
    return "";
  }
  // Assistant text parts may arrive without a `type` tag in older shapes.
  if (part.type === undefined && typeof part.text === "string") return part.text;
  return "";
}

function assistantMessageText(message: Record<string, unknown>): string {
  const pieces: string[] = [];

  const content = message.content ?? message.parts;
  if (typeof content === "string") {
    pieces.push(content);
  } else if (Array.isArray(content)) {
    for (const part of content) {
      const text = textFromPart(part);
      if (text.trim().length > 0) pieces.push(text);
    }
  }

  if (pieces.length === 0 && typeof message.text === "string") {
    pieces.push(message.text);
  }

  return pieces.join("\n\n").trim();
}

/**
 * Extract the final assistant reply from a session context (`ctx.session.context`
 * result, an array of `SessionMessageInfo`). Scans from the end, keeps only the
 * text parts of the last assistant message that has any text, and ignores
 * reasoning, tool, user, synthetic, compaction and idle entries. Tolerates
 * `{ data }` / `{ messages }` envelopes and `role` based message shapes.
 */
export function extractFinalAssistantText(messages: unknown): string {
  const list = collectMessageArray(messages);
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (!isRecord(message) || !isAssistantMessage(message)) continue;
    const text = assistantMessageText(message);
    if (text.length > 0) return text;
  }
  return "";
}

function formatTime(ms: number): string {
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(ms);
  }
}

function countLine(counts: Record<TaskStatus, number>): string {
  return TASK_STATUSES.map((state: TaskStatus) => `${state} ${counts[state] ?? 0}`).join(", ");
}

/** One-line task summary: `<id> [<status>] <title>` plus routine info. */
export function summarizeTask(task: BotTask): string {
  let line = `${task.id} [${task.status}] ${task.title}`;
  if (task.routine) line += ` (every ${formatDuration(task.routine.everyMs)})`;
  return line;
}

/** Plain-text task list. `tasks` is rendered in the given order. */
export function formatTaskList(tasks: readonly BotTask[]): string {
  if (tasks.length === 0) return "No bot tasks.";
  const lines = tasks.map((task) => `  ${summarizeTask(task)}`);
  return [`Bot tasks (${tasks.length}):`, ...lines].join("\n");
}

/** Plain-text status block for `/bot status` and the RPC `status` method. */
export function formatStatus(status: BotStatus): string {
  return [
    `${status.name} — ${status.paused ? "paused" : "active"}`,
    `Agent: ${status.agent}`,
    `Model: ${status.model ?? "default (resolved per task)"}`,
    `Bots: ${status.botCount} (active: ${status.activeBotId ?? "none"})`,
    `Tasks: ${countLine(status.counts)}`,
  ].join("\n");
}

/** Multi-line task detail for `/bot task <id>` and the `bot_tasks` tool. */
export function formatTaskDetail(task: BotTask): string {
  const lines: string[] = [
    `Task ${task.id}`,
    `Bot: ${task.botId}`,
    `Title: ${task.title}`,
    `Status: ${task.status}`,
    `Goal: ${task.goal}`,
    `Created: ${formatTime(task.createdAt)}`,
    `Updated: ${formatTime(task.updatedAt)}`,
  ];
  if (task.startedAt !== undefined) lines.push(`Started: ${formatTime(task.startedAt)}`);
  if (task.finishedAt !== undefined) lines.push(`Finished: ${formatTime(task.finishedAt)}`);
  if (task.sessionID) lines.push(`Session: ${task.sessionID}`);
  if (task.originSessionID) lines.push(`Origin session: ${task.originSessionID}`);
  if (task.fromBotId) lines.push(`From bot: ${task.fromBotId}`);
  if (task.parentTaskId) lines.push(`Parent task: ${task.parentTaskId}`);
  if (task.model) lines.push(`Model: ${task.model}`);
  if (task.lastModel) lines.push(`Last model: ${task.lastModel}`);
  lines.push(`Attempts: ${task.attempts}`);
  if (task.routine) {
    lines.push(
      `Routine: every ${formatDuration(task.routine.everyMs)} (next run ${formatTime(task.routine.nextRunAt)})`,
    );
  }
  if (task.result !== undefined) {
    lines.push("Result:", task.result.length > 0 ? task.result : "(no text result)");
  }
  if (task.error !== undefined) {
    lines.push("Error:", task.error.length > 0 ? task.error : "(unknown error)");
  }
  return lines.join("\n");
}

/** Plain-text legacy note listing (kept for compatibility). */
export function formatMemoryNotes(notes: readonly MemoryNote[]): string {
  if (notes.length === 0) return "No memories stored.";
  const lines = notes.map((note) => `- [${formatTime(note.at)}] ${note.text.replace(/\s+/g, " ").trim()}`);
  return [`Memory (${notes.length}):`, ...lines].join("\n");
}

/** Compact preview list for `bot_recall` / `/bot memory search` / RPC previews. */
export function formatMemoryList(previews: readonly MemoryPreview[]): string {
  if (previews.length === 0) return "No matching memories.";
  const lines: string[] = [`Memories (${previews.length}):`];
  for (const preview of previews) {
    const pinned = preview.pinned === true ? " [pinned]" : "";
    lines.push(`* ${preview.id} [${preview.kind}/${preview.scope}] ${preview.title}${pinned}`);
    if (preview.preview.length > 0) lines.push(`  ${preview.preview}`);
  }
  return lines.join("\n");
}

/** Full memory observation detail for `bot_recall({id})` / `/bot memory show <id>`. */
export function formatMemoryDetail(observation: MemoryObservation): string {
  const lines: string[] = [
    `Memory ${observation.id}`,
    `Scope: ${observation.scope}`,
    `Kind: ${observation.kind}`,
    `Title: ${observation.title}`,
  ];
  if (observation.topicKey !== undefined) lines.push(`Topic: ${observation.topicKey}`);
  lines.push(`Pinned: ${observation.pinned === true ? "yes" : "no"}`);
  lines.push(`Revision: ${observation.revision} · Duplicates: ${observation.duplicates}`);
  lines.push(`Created: ${formatTime(observation.createdAt)}`);
  lines.push(`Updated: ${formatTime(observation.updatedAt)}`);
  if (observation.source !== undefined) {
    const extras: string[] = [];
    if (observation.source.sessionID !== undefined) extras.push(`session ${observation.source.sessionID}`);
    if (observation.source.taskID !== undefined) extras.push(`task ${observation.source.taskID}`);
    lines.push(`Source: ${observation.source.type}${extras.length > 0 ? ` (${extras.join(", ")})` : ""}`);
  }
  lines.push("Content:", observation.content.length > 0 ? observation.content : "(empty)");
  return lines.join("\n");
}

/** Plain-text bot list for `/bot bots` and the `listBots` reply. */
export function formatBotList(bots: readonly BotInfo[]): string {
  if (bots.length === 0) return "No bots.";
  const lines: string[] = [`Bots (${bots.length}):`];
  for (const bot of bots) {
    const tags = `${bot.active ? " [active]" : ""}${bot.busy ? " [busy]" : ""}`;
    lines.push(
      `* ${bot.id}  ${bot.name}${tags}  model: ${bot.model ?? "default"}  chat: ${bot.sessionID ?? "none"}`,
    );
    lines.push(`    tasks: ${countLine(bot.counts)}`);
  }
  return lines.join("\n");
}
