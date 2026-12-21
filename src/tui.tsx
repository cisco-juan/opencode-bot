/**
 * TUI part of the opencode-bot plugin.
 *
 * Registers three palette / slash commands that talk to the server plugin
 * through the `bot` RPC contract and report the outcome with a toast:
 * - "Bot: status"          (`/bot-status`) : bot name, queue counts, paused state
 * - "Bot: recent tasks"    (`/bot-tasks`)  : most recent tasks in compact form
 * - "Bot: pause or resume" (`/bot-toggle`) : flips the bot's paused setting
 *
 * The file intentionally contains no JSX and stays within erasable TypeScript
 * so it can be loaded directly (Node 26 type stripping / host loader). Local
 * imports keep their `.ts` extension, matching the local plugin convention.
 */
import { Plugin } from "@opencode/plugin/tui";
import { BotRpc } from "./rpc.ts";

type UnknownRecord = Record<string, unknown>;

interface TaskSummary {
  readonly id: string;
  readonly status: string;
  readonly title: string;
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * RPC clients resolve with the decoded method output directly. Accept a
 * possible `{ data }` or `{ output }` envelope as well so the TUI keeps
 * working if the response shape is ever wrapped.
 */
function unwrap(value: unknown): UnknownRecord {
  if (!isRecord(value)) return {};
  for (const key of ["data", "output"]) {
    const inner = value[key];
    if (isRecord(inner)) return inner;
  }
  return value;
}

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return fallback;
}

function asCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function truncate(text: string, maxLength: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) return singleLine;
  return `${singleLine.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function errorMessage(error: unknown): string {
  if (typeof error === "string" && error.length > 0) return error;
  if (isRecord(error)) {
    const message = error.message;
    if (typeof message === "string" && message.length > 0) return message;
    const type = error.type;
    if (typeof type === "string" && type.length > 0) return type;
  }
  if (error instanceof Error && error.message) return error.message;
  return "Unknown error";
}

function toTaskSummary(value: unknown): TaskSummary | undefined {
  if (!isRecord(value)) return undefined;
  const id = asString(value.id).trim() || "?";
  const status = asString(value.status).trim() || "unknown";
  const title = asString(value.title).trim() || asString(value.goal).trim() || "(untitled)";
  return { id, status, title };
}

export default Plugin.define({
  id: "opencode.bot.tui",
  setup(context) {
    const rpc = context.client.rpc(BotRpc);
    // Route calls to the location whose server plugin instance owns the bot state.
    const locationOptions = () => ({
      location: context.location ? { directory: context.location.directory } : undefined,
    });

    const notify = (message: string, variant: "success" | "info" | "error") => {
      context.ui.toast.show({ message, variant });
    };

    // Keymap layers are owned by the plugin and removed automatically when it
    // deactivates, so `layer()` needs no cleanup registration.
    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "opencode.bot.status",
          title: "Bot: status",
          group: "Bot",
          palette: true,
          slash: { name: "bot-status" },
          run: async () => {
            try {
              const raw = unwrap(await rpc.status({}, locationOptions()));
              const counts = isRecord(raw.counts) ? raw.counts : raw;
              const name = asString(raw.name).trim() || "Ovin";
              const queued = asCount(counts.queued);
              const running = asCount(counts.running);
              const scheduled = asCount(counts.scheduled);
              const done = asCount(counts.done);
              const failed = asCount(counts.failed);
              const paused = raw.paused === true;
              let message =
                `${name}: ${queued} queued · ${running} running · ${scheduled} routines · ` +
                `${done} done · ${failed} failed`;
              if (paused) message += " · paused";
              notify(message, "success");
            } catch (error) {
              notify(errorMessage(error), "error");
            }
          },
        },
        {
          id: "opencode.bot.tasks",
          title: "Bot: recent tasks",
          group: "Bot",
          palette: true,
          slash: { name: "bot-tasks" },
          run: async () => {
            try {
              const raw = unwrap(await rpc.listTasks({ limit: 5 }, locationOptions()));
              const entries = Array.isArray(raw.tasks) ? raw.tasks : [];
              const lines = entries
                .map((entry) => toTaskSummary(entry))
                .filter((task): task is TaskSummary => task !== undefined)
                .slice(0, 5)
                .map((task) => `${task.id} [${task.status}] ${truncate(task.title, 60)}`);
              if (lines.length === 0) {
                notify("No tasks yet", "info");
                return;
              }
              notify(lines.join("\n"), "info");
            } catch (error) {
              notify(errorMessage(error), "error");
            }
          },
        },
        {
          id: "opencode.bot.toggle",
          title: "Bot: pause or resume",
          group: "Bot",
          palette: true,
          slash: { name: "bot-toggle" },
          run: async () => {
            try {
              const currentRaw = unwrap(await rpc.getSettings({}, locationOptions()));
              const current = isRecord(currentRaw.settings) ? currentRaw.settings : currentRaw;
              const paused = current.paused === true;
              const next = !paused;
              const updatedRaw = unwrap(await rpc.updateSettings({ paused: next }, locationOptions()));
              const updated = isRecord(updatedRaw.settings) ? updatedRaw.settings : updatedRaw;
              const nowPaused = typeof updated.paused === "boolean" ? updated.paused : next;
              notify(nowPaused ? "Bot paused" : "Bot resumed", "success");
            } catch (error) {
              notify(errorMessage(error), "error");
            }
          },
        },
      ],
      bindings: [],
    }));
  },
});
