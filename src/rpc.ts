/**
 * Typed RPC contract for the `opencode.bot` plugin. Shared by the server part
 * (`src/index.ts`), the TUI part (`src/tui.tsx`), the Desktop GUI and any
 * external client that imports `opencode-bot/rpc`.
 *
 * Plain JSON Schema keeps the contract dependency-free; OpenCode validates
 * inputs and outputs at runtime. Every method declares both `input` and
 * `output`. Object schemas reject unknown properties. Events use the same
 * JSON Schema approach (`vaultRequest` is emitted as `rpc.bot.vaultRequest`).
 */
import { Rpc } from "@opencode/plugin/rpc";

const EMPTY_INPUT = {
  type: "object",
  properties: {},
  required: [],
  additionalProperties: false,
};

const NULLABLE_STRING = {
  anyOf: [{ type: "string" }, { type: "null" }],
};

const TASK_STATUSES = ["queued", "running", "scheduled", "done", "failed", "cancelled"];

const MEMORY_KINDS = [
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

const MEMORY_SCOPES = ["bot", "shared"];

const MEMORY_SOURCE_SCHEMA = {
  // Extensible (no additionalProperties: false) for future mirror adapters.
  type: "object",
  properties: {
    type: { type: "string" },
    sessionID: { type: "string" },
    taskID: { type: "string" },
  },
  required: ["type"],
};

const MEMORY_OBSERVATION_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    scope: { type: "string", enum: MEMORY_SCOPES },
    kind: { type: "string", enum: MEMORY_KINDS },
    title: { type: "string" },
    content: { type: "string" },
    topicKey: { type: "string" },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
    revision: { type: "integer", minimum: 1 },
    duplicates: { type: "integer", minimum: 0 },
    pinned: { type: "boolean" },
    hash: { type: "string" },
    source: MEMORY_SOURCE_SCHEMA,
    external: { type: "object" },
  },
  required: [
    "id",
    "scope",
    "kind",
    "title",
    "content",
    "createdAt",
    "updatedAt",
    "revision",
    "duplicates",
    "hash",
  ],
  additionalProperties: false,
};

const MEMORY_OBSERVATION_OR_NULL = {
  anyOf: [MEMORY_OBSERVATION_SCHEMA, { type: "null" }],
};

const MEMORY_PREVIEW_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    scope: { type: "string", enum: MEMORY_SCOPES },
    kind: { type: "string", enum: MEMORY_KINDS },
    title: { type: "string" },
    preview: { type: "string" },
    topicKey: { type: "string" },
    pinned: { type: "boolean" },
    updatedAt: { type: "number" },
    score: { type: "number" },
  },
  required: ["id", "scope", "kind", "title", "preview", "updatedAt"],
  additionalProperties: false,
};

const ROUTINE_SCHEMA = {
  type: "object",
  properties: {
    everyMs: { type: "number", minimum: 0 },
    nextRunAt: { type: "number" },
  },
  required: ["everyMs", "nextRunAt"],
  additionalProperties: false,
};

const TASK_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    botId: { type: "string" },
    title: { type: "string" },
    goal: { type: "string" },
    status: { type: "string", enum: TASK_STATUSES },
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
    startedAt: { type: "number" },
    finishedAt: { type: "number" },
    sessionID: { type: "string" },
    originSessionID: { type: "string" },
    fromBotId: { type: "string" },
    parentTaskId: { type: "string" },
    model: { type: "string" },
    lastModel: { type: "string" },
    result: { type: "string" },
    error: { type: "string" },
    attempts: { type: "integer", minimum: 0 },
    routine: ROUTINE_SCHEMA,
  },
  required: ["id", "botId", "title", "goal", "status", "createdAt", "updatedAt", "attempts"],
  additionalProperties: false,
};

const TASK_OR_NULL = {
  anyOf: [TASK_SCHEMA, { type: "null" }],
};

const SETTINGS_VIEW_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    model: NULLABLE_STRING,
    notify: { type: "boolean" },
    paused: { type: "boolean" },
    activeBotId: NULLABLE_STRING,
  },
  required: ["name", "model", "notify", "paused", "activeBotId"],
  additionalProperties: false,
};

const COUNTS_SCHEMA = {
  type: "object",
  properties: {
    queued: { type: "integer", minimum: 0 },
    running: { type: "integer", minimum: 0 },
    scheduled: { type: "integer", minimum: 0 },
    done: { type: "integer", minimum: 0 },
    failed: { type: "integer", minimum: 0 },
    cancelled: { type: "integer", minimum: 0 },
  },
  required: ["queued", "running", "scheduled", "done", "failed", "cancelled"],
  additionalProperties: false,
};

const CONTEXT_USAGE_SCHEMA = {
  type: "object",
  properties: {
    messages: { type: "integer", minimum: 0 },
    tokens: { type: "number", minimum: 0 },
    window: { type: "number", minimum: 0 },
    percent: { type: "number", minimum: 0 },
  },
  required: ["messages", "tokens", "window", "percent"],
  additionalProperties: false,
};

const BOT_INFO_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    model: NULLABLE_STRING,
    system: NULLABLE_STRING,
    color: NULLABLE_STRING,
    icon: NULLABLE_STRING,
    sessionID: NULLABLE_STRING,
    createdAt: { type: "number" },
    updatedAt: { type: "number" },
    active: { type: "boolean" },
    busy: { type: "boolean" },
    counts: COUNTS_SCHEMA,
    context: { anyOf: [CONTEXT_USAGE_SCHEMA, { type: "null" }] },
    memoryCount: { type: "integer", minimum: 0 },
  },
  required: [
    "id",
    "name",
    "model",
    "system",
    "color",
    "icon",
    "sessionID",
    "createdAt",
    "updatedAt",
    "active",
    "busy",
    "counts",
    "context",
    "memoryCount",
  ],
  additionalProperties: false,
};

const BOT_OR_NULL = {
  anyOf: [BOT_INFO_SCHEMA, { type: "null" }],
};

export const BotRpc = Rpc.define({
  id: "bot",
  methods: {
    /** Active bot name/model, paused flag, active bot id, bot count and global task counts per status. */
    status: {
      input: EMPTY_INPUT,
      output: {
        type: "object",
        properties: {
          name: { type: "string" },
          paused: { type: "boolean" },
          model: NULLABLE_STRING,
          agent: { type: "string", enum: ["bot"] },
          activeBotId: NULLABLE_STRING,
          botCount: { type: "integer", minimum: 0 },
          counts: COUNTS_SCHEMA,
        },
        required: ["name", "paused", "model", "agent", "activeBotId", "botCount", "counts"],
        additionalProperties: false,
      },
    },

    /** List tasks newest first, optionally filtered by status and bot (id or name) and capped by limit. */
    listTasks: {
      input: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1 },
          status: { type: "string" },
          bot: { type: "string" },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          tasks: { type: "array", items: TASK_SCHEMA },
        },
        required: ["tasks"],
        additionalProperties: false,
      },
    },

    /** Fetch one task by id; `task` is null when the id is unknown. */
    getTask: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          task: TASK_OR_NULL,
        },
        required: ["task"],
        additionalProperties: false,
      },
    },

    /** Queue a task (or a recurring routine when `every` is given, e.g. "1h30m") for a bot (default: active). */
    submitTask: {
      input: {
        type: "object",
        properties: {
          goal: { type: "string" },
          title: { type: "string" },
          model: { type: "string" },
          every: { type: "string" },
          originSessionID: { type: "string" },
          bot: { type: "string" },
        },
        required: ["goal"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          task: TASK_SCHEMA,
        },
        required: ["task"],
        additionalProperties: false,
      },
    },

    /** Cancel a queued, scheduled or running task. Returns null for unknown ids. */
    cancelTask: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          task: TASK_OR_NULL,
        },
        required: ["task"],
        additionalProperties: false,
      },
    },

    /** Re-queue a failed or cancelled task. Returns the task unchanged when not retryable. */
    retryTask: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          task: TASK_OR_NULL,
        },
        required: ["task"],
        additionalProperties: false,
      },
    },

    /** Effective plugin settings (active bot's name/model + notify/paused/activeBotId). */
    getSettings: {
      input: EMPTY_INPUT,
      output: {
        type: "object",
        properties: {
          settings: SETTINGS_VIEW_SCHEMA,
        },
        required: ["settings"],
        additionalProperties: false,
      },
    },

    /** Update settings; unspecified fields stay unchanged. `activeBotId` must exist. */
    updateSettings: {
      input: {
        type: "object",
        properties: {
          notify: { type: "boolean" },
          paused: { type: "boolean" },
          activeBotId: { type: "string" },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          settings: SETTINGS_VIEW_SCHEMA,
        },
        required: ["settings"],
        additionalProperties: false,
      },
    },

    /** List every bot with live status: active flag, busy, task counts, chat context usage and avatar icon. */
    listBots: {
      input: EMPTY_INPUT,
      output: {
        type: "object",
        properties: {
          bots: { type: "array", items: BOT_INFO_SCHEMA },
        },
        required: ["bots"],
        additionalProperties: false,
      },
    },

    /** Fetch one bot by id; `bot` is null when the id is unknown. */
    getBot: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          bot: BOT_OR_NULL,
        },
        required: ["bot"],
        additionalProperties: false,
      },
    },

    /** Create a bot (own persistent chat session, identity and memory); `icon` is one of ovin, spark, bolt, code, leaf, orbit, shield, wrench, bird, bird-spark, bird-bolt, bird-code. */
    createBot: {
      input: {
        type: "object",
        properties: {
          name: { type: "string" },
          model: { type: "string" },
          system: { type: "string" },
          color: { type: "string" },
          icon: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          bot: BOT_INFO_SCHEMA,
        },
        required: ["bot"],
        additionalProperties: false,
      },
    },

    /** Update a bot; null clears `model`/`system`/`color`/`icon`. Returns null for unknown ids. */
    updateBot: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          model: NULLABLE_STRING,
          system: NULLABLE_STRING,
          color: NULLABLE_STRING,
          icon: NULLABLE_STRING,
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          bot: BOT_OR_NULL,
        },
        required: ["bot"],
        additionalProperties: false,
      },
    },

    /** Delete a bot, cancelling its active tasks, removing its memory and clearing `bot.memory`/`bot.team` from its kept chat session. */
    deleteBot: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          deleted: { type: "boolean" },
        },
        required: ["deleted"],
        additionalProperties: false,
      },
    },

    /** Ensure the bot has a persistent chat session, creating one when missing. */
    ensureChat: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          directory: { type: "string" },
          created: { type: "boolean" },
        },
        required: ["sessionID", "directory", "created"],
        additionalProperties: false,
      },
    },

    /** List/search durable memories as compact previews (query searches; omitted lists pinned first then newest). */
    listMemory: {
      input: {
        type: "object",
        properties: {
          bot: { type: "string" },
          scope: { type: "string", enum: ["bot", "shared", "all"] },
          kind: { type: "string", enum: MEMORY_KINDS },
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          observations: { type: "array", items: MEMORY_PREVIEW_SCHEMA },
        },
        required: ["observations"],
        additionalProperties: false,
      },
    },

    /** Fetch one memory observation in full by id (bot bucket first, then shared). */
    getMemory: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          observation: MEMORY_OBSERVATION_OR_NULL,
        },
        required: ["observation"],
        additionalProperties: false,
      },
    },

    /** Save a durable memory (topic upserts in place; identical content bumps duplicates). */
    saveMemory: {
      input: {
        type: "object",
        properties: {
          content: { type: "string" },
          title: { type: "string" },
          kind: { type: "string", enum: MEMORY_KINDS },
          topic: { type: "string" },
          scope: { type: "string", enum: MEMORY_SCOPES },
          pinned: { type: "boolean" },
          bot: { type: "string" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          observation: MEMORY_OBSERVATION_SCHEMA,
        },
        required: ["observation"],
        additionalProperties: false,
      },
    },

    /** Delete a memory by id (bot bucket first, then shared). */
    deleteMemory: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          deleted: { type: "boolean" },
        },
        required: ["deleted"],
        additionalProperties: false,
      },
    },

    /** Pin or unpin a memory (pinned memories lead the digest). */
    pinMemory: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          pinned: { type: "boolean" },
        },
        required: ["id", "pinned"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          observation: MEMORY_OBSERVATION_OR_NULL,
        },
        required: ["observation"],
        additionalProperties: false,
      },
    },

    /** Move a bot memory into the shared bucket (all bots see it; topicKey collisions update the shared copy). */
    shareMemory: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          observation: MEMORY_OBSERVATION_OR_NULL,
        },
        required: ["observation"],
        additionalProperties: false,
      },
    },

    /**
     * Complete a pending `vaultRequest` event with the user's decision and the
     * sanitized HTTP result from the Desktop executor. `accepted` is false for
     * unknown, expired or already completed requests.
     */
    completeVaultRequest: {
      input: {
        type: "object",
        properties: {
          requestId: { type: "string", maxLength: 128 },
          approved: { type: "boolean" },
          status: { type: "integer", minimum: 0 },
          bodyText: { type: "string", maxLength: 20000 },
          error: { type: "string", maxLength: 2000 },
        },
        required: ["requestId", "approved"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          accepted: { type: "boolean" },
        },
        required: ["accepted"],
        additionalProperties: false,
      },
    },
  },
  events: {
    /**
     * Emitted when a bot asks to use a vault credential for an HTTP/HTTPS
     * request. Desktop listens for `rpc.bot.vaultRequest`, shows an approval
     * prompt (the user enters or selects the credential securely there) and
     * calls `completeVaultRequest` with the sanitized result. The event never
     * carries credential values.
     */
    vaultRequest: {
      schema: {
        type: "object",
        properties: {
          requestId: { type: "string" },
          directory: { type: "string" },
          sessionID: { type: "string" },
          botId: { type: "string" },
          method: { type: "string" },
          url: { type: "string" },
          headers: { type: "object", additionalProperties: { type: "string" } },
          body: { type: "string" },
          purpose: { type: "string" },
          credential: { type: "string" },
          expiresAt: { type: "number" },
        },
        required: ["requestId", "sessionID", "method", "url", "purpose", "expiresAt"],
        additionalProperties: false,
      },
    },
  },
});
