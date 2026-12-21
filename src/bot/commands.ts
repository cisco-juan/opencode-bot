/**
 * Slash-command grammar for `/bot` (also used by the `bot` command) and the
 * handler that turns a parsed action into a plain-text reply.
 *
 * `parseBotCommand` is pure. Bare words (`help`, `status`, `pause`, `resume`,
 * `model`, `tasks`, `bots`) only match as the whole input; any other text is
 * treated as a task goal. Commands operate on the ACTIVE bot unless noted.
 */

import { formatDuration } from "./duration.ts";
import type { BotEngine } from "./engine.ts";
import { memorySaveState } from "./memory.ts";
import {
  formatBotList,
  formatMemoryDetail,
  formatMemoryList,
  formatStatus,
  formatTaskDetail,
  formatTaskList,
} from "./text.ts";
import type { LocalVault } from "./vault-local.ts";
import {
  LOCAL_VAULT_USAGE_TEXT,
  formatLocalVaultCredentialDetail,
  formatLocalVaultCredentialList,
  formatLocalVaultSource,
} from "./vault-local.ts";

export type BotAction =
  | { type: "help" }
  | { type: "status" }
  | { type: "tasks"; limit?: number }
  | { type: "task"; id: string }
  | { type: "cancel"; id: string }
  | { type: "retry"; id: string }
  | { type: "bots" }
  | { type: "use"; bot: string }
  | { type: "new"; name: string; model?: string }
  | { type: "model-show" }
  | { type: "model-set"; model: string }
  | { type: "model-reset" }
  | { type: "model-list"; query?: string }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "every"; every: string; goal: string }
  | { type: "remember"; note: string }
  | { type: "memory" }
  | { type: "memory-search"; query: string }
  | { type: "memory-show"; id: string }
  | { type: "memory-forget"; id: string }
  | { type: "memory-pin"; id: string }
  | { type: "memory-unpin"; id: string }
  | { type: "memory-share"; id: string }
  | { type: "vault-list" }
  | { type: "vault-add"; label: string; auth: string; origins: string; source: string }
  | { type: "vault-show"; ref: string }
  | { type: "vault-remove"; ref: string }
  | { type: "vault-help" }
  | { type: "submit"; goal: string };

export const BOT_HELP_TEXT = [
  "Bot commands:",
  "  help — show this help",
  "  status — show bot status and task counts",
  "  bots — list bots (id, name, model, chat, task counts)",
  "  use <bot> — make another bot the active one",
  "  new <name> [model] — create a bot with its own persistent chat and memory",
  "  tasks [n] — list the active bot's recent tasks",
  "  task <id> — show task details (alias: show <id>)",
  "  cancel <id> — cancel a queued, scheduled, or running task",
  "  retry <id> — retry a failed or cancelled task",
  "  model — show the active bot's model",
  "  model <provider/model[#variant]> — set the active bot's model",
  "  model default|reset — clear the active bot's model (use the chat/default model)",
  "  model list [query] — list available models",
  "  pause — pause the queue (finish the current task, start no new ones)",
  "  resume — resume the queue",
  "  every <duration> <goal> — run a goal on a schedule with the active bot (e.g. every 1h check the inbox)",
  "  remember <note> — save a durable memory for the active bot",
  "  memory — memory summary (counts, pinned, recent)",
  "  memory search <query> — search memories (compact previews)",
  "  memory show <id> — show one memory in full",
  "  memory forget <id> — delete a memory",
  "  memory pin <id> / memory unpin <id> — pin or unpin a memory",
  "  memory share <id> — move a bot memory to shared memory (all bots)",
  "  vault / vault list — list local vault credentials (metadata only)",
  "  vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name> — add or update a local credential",
  "  vault show <id|label> — show local credential metadata and secret source",
  "  vault remove <id|label> — remove local credential metadata (secret stays in its source)",
  "  vault help — local vault usage and examples",
  "  <anything else> — submit a task to the active bot",
].join("\n");

function splitHead(trimmed: string): { head: string; rest: string } {
  const space = trimmed.search(/\s/);
  if (space === -1) return { head: trimmed, rest: "" };
  return { head: trimmed.slice(0, space), rest: trimmed.slice(space + 1).trim() };
}

function firstToken(value: string): string {
  const space = value.search(/\s/);
  return space === -1 ? value : value.slice(0, space);
}

type ParsedVaultAuth =
  | { ok: true; kind: "bearer" }
  | { ok: true; kind: "basic"; username: string }
  | { ok: true; kind: "header"; headerName: string }
  | { ok: false; error: string };

function parseVaultAuthSpec(raw: string): ParsedVaultAuth {
  const auth = raw.trim();
  const lower = auth.toLowerCase();
  if (lower === "bearer") return { ok: true, kind: "bearer" };
  if (lower.startsWith("basic:")) {
    return { ok: true, kind: "basic", username: auth.slice("basic:".length).trim() };
  }
  if (lower.startsWith("header:")) {
    return { ok: true, kind: "header", headerName: auth.slice("header:".length).trim() };
  }
  return { ok: false, error: "Invalid auth. Use bearer, basic:<username> or header:<Header-Name>." };
}

type ParsedVaultSource =
  | { ok: true; source: { type: "env"; name: string } | { type: "file"; path: string } | { type: "keyring"; name: string } }
  | { ok: false; error: string };

function parseVaultSourceSpec(raw: string): ParsedVaultSource {
  const text = raw.trim();
  const lower = text.toLowerCase();
  if (lower.startsWith("env:")) {
    return { ok: true, source: { type: "env", name: text.slice("env:".length).trim() } };
  }
  if (lower.startsWith("file:")) {
    return { ok: true, source: { type: "file", path: text.slice("file:".length).trim() } };
  }
  if (lower.startsWith("keyring:")) {
    return { ok: true, source: { type: "keyring", name: text.slice("keyring:".length).trim() } };
  }
  return { ok: false, error: "Invalid secret source. Use env:<VAR>, file:<path> or keyring:<name>." };
}

/** Parse `/bot` command text into an action. Never throws. */
export function parseBotCommand(text: string): BotAction {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length === 0) return { type: "help" };

  const { head, rest } = splitHead(trimmed);
  const command = head.toLowerCase();

  switch (command) {
    case "help":
      return rest.length === 0 ? { type: "help" } : { type: "submit", goal: trimmed };
    case "status":
      return rest.length === 0 ? { type: "status" } : { type: "submit", goal: trimmed };
    case "pause":
      return rest.length === 0 ? { type: "pause" } : { type: "submit", goal: trimmed };
    case "resume":
      return rest.length === 0 ? { type: "resume" } : { type: "submit", goal: trimmed };
    case "bots":
      return rest.length === 0 ? { type: "bots" } : { type: "submit", goal: trimmed };
    case "use":
      return { type: "use", bot: rest };
    case "new": {
      if (rest.length === 0) return { type: "new", name: "" };
      // `new <name> [model]`: a trailing token containing "/" is the model.
      const tokens = rest.split(/\s+/);
      const last = tokens[tokens.length - 1];
      if (tokens.length > 1 && last.includes("/")) {
        return { type: "new", name: tokens.slice(0, -1).join(" "), model: last };
      }
      return { type: "new", name: rest };
    }
    case "tasks": {
      if (rest.length === 0) return { type: "tasks" };
      if (/^\d+$/.test(rest)) {
        const limit = Number(rest);
        if (Number.isSafeInteger(limit) && limit > 0) return { type: "tasks", limit };
      }
      return { type: "submit", goal: trimmed };
    }
    case "task":
    case "show":
      return { type: "task", id: firstToken(rest) };
    case "cancel":
      return { type: "cancel", id: firstToken(rest) };
    case "retry":
      return { type: "retry", id: firstToken(rest) };
    case "model": {
      if (rest.length === 0) return { type: "model-show" };
      const restLower = rest.toLowerCase();
      if (restLower === "list") return { type: "model-list" };
      if (restLower.startsWith("list ")) {
        const query = rest.slice("list".length).trim();
        return query.length > 0 ? { type: "model-list", query } : { type: "model-list" };
      }
      if (restLower === "default" || restLower === "reset") return { type: "model-reset" };
      return { type: "model-set", model: rest };
    }
    case "every": {
      if (rest.length === 0) return { type: "every", every: "", goal: "" };
      const every = firstToken(rest);
      const goal = rest.slice(every.length).trim();
      return { type: "every", every, goal };
    }
    case "remember":
      return { type: "remember", note: rest };
    case "memory": {
      if (rest.length === 0) return { type: "memory" };
      const { head: sub, rest: args } = splitHead(rest);
      switch (sub.toLowerCase()) {
        case "search":
          return { type: "memory-search", query: args };
        case "show":
          return { type: "memory-show", id: firstToken(args) };
        case "forget":
          return { type: "memory-forget", id: firstToken(args) };
        case "pin":
          return { type: "memory-pin", id: firstToken(args) };
        case "unpin":
          return { type: "memory-unpin", id: firstToken(args) };
        case "share":
          return { type: "memory-share", id: firstToken(args) };
        default:
          // Free text after `memory` is treated as a search query.
          return { type: "memory-search", query: rest };
      }
    }
    case "vault": {
      if (rest.length === 0) return { type: "vault-list" };
      const { head: sub, rest: args } = splitHead(rest);
      switch (sub.toLowerCase()) {
        case "list":
          return args.length === 0 ? { type: "vault-list" } : { type: "vault-help" };
        case "add": {
          const label = firstToken(args);
          const afterLabel = args.slice(label.length).trim();
          const auth = firstToken(afterLabel);
          const afterAuth = afterLabel.slice(auth.length).trim();
          const origins = firstToken(afterAuth);
          const source = afterAuth.slice(origins.length).trim();
          return { type: "vault-add", label, auth, origins, source };
        }
        case "show":
          return { type: "vault-show", ref: args };
        case "remove":
        case "rm":
        case "delete":
          return { type: "vault-remove", ref: args };
        case "help":
          return { type: "vault-help" };
        default:
          return { type: "vault-help" };
      }
    }
    default:
      return { type: "submit", goal: trimmed };
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unexpected error";
}

function iso(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "unknown";
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(ms);
  }
}

const MODEL_LIST_LIMIT = 40;

/**
 * Execute `/bot ...` text against the engine and return the reply text. Errors
 * thrown by the engine (unknown model, bad duration, unknown bot, ...) are
 * converted into readable `Error: ...` replies instead of rejecting.
 */
export async function handleBotCommand(
  engine: BotEngine,
  text: string,
  sessionID?: string,
  vault?: LocalVault,
): Promise<string> {
  const action = parseBotCommand(text);

  try {
    switch (action.type) {
      case "help":
        return BOT_HELP_TEXT;

      case "status":
        return formatStatus(await engine.getStatus());

      case "bots":
        return formatBotList(await engine.listBots());

      case "use": {
        if (action.bot.length === 0) return "Usage: use <bot>";
        const bot = await engine.resolveBot(action.bot);
        await engine.updateSettings({ activeBotId: bot.id });
        return `Active bot: ${bot.name} (${bot.id})`;
      }

      case "new": {
        if (action.name.length === 0) return "Usage: new <name> [model]";
        const bot = await engine.createBot({
          name: action.name,
          ...(action.model !== undefined ? { model: action.model } : {}),
        });
        const model = bot.model ? ` (model ${bot.model})` : "";
        return `Created bot ${bot.id}: ${bot.name}${model}. Switch with "use ${bot.name}".`;
      }

      case "tasks": {
        const active = await engine.resolveBot();
        const tasks = await engine.listTasks({ limit: action.limit, bot: active.id });
        return formatTaskList(tasks);
      }

      case "task": {
        if (action.id.length === 0) return "Usage: task <id>";
        const task = await engine.getTask(action.id);
        if (!task) return `Task not found: ${action.id}`;
        return formatTaskDetail(task);
      }

      case "cancel": {
        if (action.id.length === 0) return "Usage: cancel <id>";
        const before = await engine.getTask(action.id);
        if (!before) return `Task not found: ${action.id}`;
        if (before.status === "done" || before.status === "failed" || before.status === "cancelled") {
          return `Task ${before.id} is already ${before.status}.`;
        }
        const task = await engine.cancelTask(action.id);
        if (!task) return `Task not found: ${action.id}`;
        return `Cancelled ${task.id}: ${task.title}`;
      }

      case "retry": {
        if (action.id.length === 0) return "Usage: retry <id>";
        const before = await engine.getTask(action.id);
        if (!before) return `Task not found: ${action.id}`;
        if (before.status !== "failed" && before.status !== "cancelled") {
          return `Task ${before.id} is ${before.status}; only failed or cancelled tasks can be retried.`;
        }
        const task = await engine.retryTask(action.id);
        if (!task) return `Task not found: ${action.id}`;
        return `Retrying ${task.id}: ${task.title}`;
      }

      case "model-show": {
        const bot = await engine.resolveBot();
        return bot.model
          ? `Model (${bot.name}): ${bot.model}`
          : `Model (${bot.name}): not set (uses the chat session or OpenCode default)`;
      }

      case "model-set": {
        const bot = await engine.resolveBot();
        const updated = await engine.updateBot({ id: bot.id, model: action.model });
        return `Model for ${bot.name} set to ${updated?.model ?? action.model}.`;
      }

      case "model-reset": {
        const bot = await engine.resolveBot();
        await engine.updateBot({ id: bot.id, model: null });
        return `Model for ${bot.name} cleared; the chat session default will be used.`;
      }

      case "model-list": {
        const all = await engine.listModels();
        const query = action.query?.trim().toLowerCase() ?? "";
        const matches = query.length > 0 ? all.filter((ref) => ref.toLowerCase().includes(query)) : all;
        if (matches.length === 0) {
          return query.length > 0 ? `No models match "${action.query}".` : "No models available.";
        }
        const shown = matches.slice(0, MODEL_LIST_LIMIT);
        const more = matches.length > shown.length ? `\n... and ${matches.length - shown.length} more` : "";
        return [`Available models (${matches.length}):`, ...shown.map((ref) => `  ${ref}`)].join("\n") + more;
      }

      case "pause": {
        await engine.updateSettings({ paused: true });
        return "Bot paused. Any running task finishes; no new tasks start until you resume.";
      }

      case "resume": {
        await engine.updateSettings({ paused: false });
        return "Bot resumed.";
      }

      case "every": {
        if (action.every.length === 0 || action.goal.length === 0) {
          return "Usage: every <duration> <goal> (for example: every 1h check the inbox)";
        }
        const bot = await engine.resolveBot();
        const task = await engine.submitTask({
          bot: bot.id,
          goal: action.goal,
          every: action.every,
          ...(sessionID !== undefined ? { originSessionID: sessionID } : {}),
        });
        const everyMs = task.routine?.everyMs;
        const next = iso(task.routine?.nextRunAt);
        return `Scheduled bot task ${task.id} for ${bot.name} (every ${
          everyMs !== undefined ? formatDuration(everyMs) : action.every
        }): ${task.title}\nNext run: ${next}`;
      }

      case "remember": {
        if (action.note.length === 0) return "Usage: remember <note>";
        const bot = await engine.resolveBot();
        const observation = await engine.remember({
          content: action.note,
          kind: "note",
          scope: "bot",
          bot: bot.id,
        });
        return `Saved memory ${observation.id} for ${bot.name} (${observation.kind}, ${observation.scope}) — ${memorySaveState(observation)}.`;
      }

      case "memory": {
        const stats = await engine.memoryStats();
        if (stats.total === 0) {
          return `Memory for ${stats.bot.name}: empty. Use "remember <note>" to save something.`;
        }
        const kindLine = Object.entries(stats.kinds)
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([kind, count]) => `${kind} ${count}`)
          .join(", ");
        const lines = [
          `Memory for ${stats.bot.name}: ${stats.total} observations (bot ${stats.botCount}, shared ${stats.sharedCount})`,
          `By kind: ${kindLine}`,
        ];
        if (stats.pinned.length > 0) {
          lines.push(`Pinned (${stats.pinned.length}):`);
          for (const preview of stats.pinned) {
            lines.push(`- ${preview.id} [${preview.kind}/${preview.scope}] ${preview.title}`);
          }
        }
        if (stats.recent.length > 0) {
          lines.push("Recent:");
          for (const preview of stats.recent) {
            lines.push(`- ${preview.id} [${preview.kind}/${preview.scope}] ${preview.title}`);
          }
        }
        return lines.join("\n");
      }

      case "memory-search": {
        if (action.query.trim().length === 0) return "Usage: memory search <query>";
        const bot = await engine.resolveBot();
        const previews = await engine.recall({ query: action.query, scope: "all", limit: 8 }, bot.id);
        if (previews.length === 0) return `No matching memories for ${bot.name}.`;
        return formatMemoryList(previews);
      }

      case "memory-show": {
        if (action.id.length === 0) return "Usage: memory show <id>";
        const bot = await engine.resolveBot();
        const observation = await engine.recall({ id: action.id }, bot.id);
        if (!observation) return `Memory not found: ${action.id}`;
        return formatMemoryDetail(observation);
      }

      case "memory-forget": {
        if (action.id.length === 0) return "Usage: memory forget <id>";
        const bot = await engine.resolveBot();
        const result = await engine.forgetMemory(action.id, bot.id);
        return result.deleted ? `Forgot memory ${action.id}.` : `Memory not found: ${action.id}`;
      }

      case "memory-pin":
      case "memory-unpin": {
        const wantPinned = action.type === "memory-pin";
        const label = wantPinned ? "pin" : "unpin";
        if (action.id.length === 0) return `Usage: memory ${label} <id>`;
        const bot = await engine.resolveBot();
        const observation = await engine.pinMemory(action.id, wantPinned, bot.id);
        if (!observation) return `Memory not found: ${action.id}`;
        return `${wantPinned ? "Pinned" : "Unpinned"} memory ${observation.id}: ${observation.title}`;
      }

      case "memory-share": {
        if (action.id.length === 0) return "Usage: memory share <id>";
        const bot = await engine.resolveBot();
        const observation = await engine.shareMemory(action.id, bot.id);
        if (!observation) return `Memory not found: ${action.id}`;
        return `Shared memory ${observation.id} (${observation.scope}): ${observation.title}`;
      }

      case "vault-help":
        return LOCAL_VAULT_USAGE_TEXT;

      case "vault-list": {
        if (!vault) return "Local vault is unavailable.";
        const credentials = await vault.listCredentials();
        return formatLocalVaultCredentialList(credentials);
      }

      case "vault-show": {
        if (!vault) return "Local vault is unavailable.";
        if (action.ref.length === 0) return "Usage: vault show <id|label>";
        const credential = await vault.showCredential(action.ref);
        if (!credential) return `Local vault credential not found: ${action.ref}`;
        return formatLocalVaultCredentialDetail(credential);
      }

      case "vault-remove": {
        if (!vault) return "Local vault is unavailable.";
        if (action.ref.length === 0) return "Usage: vault remove <id|label>";
        const result = await vault.removeCredential(action.ref);
        if (!result.removed || !result.credential) {
          return `Local vault credential not found: ${action.ref}`;
        }
        return `Removed local vault credential ${result.credential.id} "${result.credential.label}". The secret in its source was not deleted.`;
      }

      case "vault-add": {
        if (!vault) return "Local vault is unavailable.";
        if (
          action.label.length === 0 ||
          action.auth.length === 0 ||
          action.origins.length === 0 ||
          action.source.length === 0
        ) {
          return "Usage: vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name>";
        }
        const auth = parseVaultAuthSpec(action.auth);
        if (!auth.ok) return `Error: ${auth.error}`;
        const source = parseVaultSourceSpec(action.source);
        if (!source.ok) return `Error: ${source.error}`;
        const origins = action.origins
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
        const input: Record<string, unknown> = {
          label: action.label,
          kind: auth.kind,
          origins,
          source: source.source,
        };
        if (auth.kind === "basic") input.username = auth.username;
        if (auth.kind === "header") input.headerName = auth.headerName;
        const result = await vault.addCredential(input);
        if (!result.ok) return `Error: ${result.error}`;
        const credential = result.credential;
        const authLabel =
          credential.kind === "basic"
            ? `basic:${credential.username ?? ""}`
            : credential.kind === "header"
              ? `header:${credential.headerName ?? ""}`
              : "bearer";
        const verb = result.created ? "Created" : "Updated";
        const lines = [
          `${verb} local vault credential ${credential.id} "${credential.label}" (${authLabel}, origins: ${credential.origins.join(", ")}, source: ${formatLocalVaultSource(credential.source)}).`,
        ];
        if (result.warning) lines.push(result.warning);
        return lines.join("\n");
      }

      case "submit": {
        const bot = await engine.resolveBot();
        const task = await engine.submitTask({
          bot: bot.id,
          goal: action.goal,
          ...(sessionID !== undefined ? { originSessionID: sessionID } : {}),
        });
        if ((await engine.getSettings()).paused) {
          return `Bot is paused. Queued bot task ${task.id} for ${bot.name}: ${task.title} (resume to start it)`;
        }
        return `Queued bot task ${task.id} for ${bot.name}: ${task.title}`;
      }
    }
  } catch (error) {
    return `Error: ${errorMessage(error)}`;
  }
}
