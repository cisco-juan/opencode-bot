# opencode-bot — local-session handoff plan

**Date:** 2026-12-20 · **Repo:** https://github.com/cisco-juan/opencode-bot (private, branch `main`)
**Handoff commit:** `207ba870b6c8f0b5b70213fe8d6a68add243a194` (`feat: opencode-bot v0.3.0 with multi-bot persistent chats, Desktop GUI and native memory`)

This is the handoff from the dev session to the local session on the user's machine. The v0.3.0 server
plugin, TUI part, Desktop GUI part, native memory engine, docs and tests are written and committed.
What is left is **live validation on a real OpenCode + Desktop install** (the dev environment has no
Desktop app), then the product gaps and repo/ops work listed below. Every fact below was checked
against the repo at the handoff commit unless explicitly marked as not verified. Reference research
from the dev session is copied under [`docs/notes/`](notes/).

---

## 1. Snapshot

| Item | Value |
|---|---|
| Package | `opencode-bot@0.3.0`, `"type": "module"`, MIT (`LICENSE`) |
| Exports | `.` → `./src/index.ts`, `./tui` → `./src/tui.tsx`, `./rpc` → `./src/rpc.ts`, `./gui-experimental` → `./gui/plugin.toml` |
| Repo | https://github.com/cisco-juan/opencode-bot — **private**, default branch `main` |
| HEAD | `207ba870b6c8f0b5b70213fe8d6a68add243a194` |
| Tested environment | OpenCode CLI/Server **v2.3.2** (`opencode --version` → `opencode v2.3.2`; root devDependency `@opencode/plugin@2.3.2`) + **Node 26.13.1** (`engines.node >=22`; `@types/node ^26.0.0`) |
| GUI requirement | OpenCode **Desktop 2.6.x+** (GUI plugin contract **1.22**, capability `server-rpc`). The dev environment has **no Desktop binary** → the GUI is typechecked against `@opencode/plugin@2.6.6` types and host-smoke-tested with mocks only; **live-unverified** |
| Tests | **198 tests** in 13 files (`test/*.test.ts`, 12 test files + `test/helpers.ts`), Node built-in runner (`node --test test/*.test.ts`) |
| Free model for isolated E2E | `opencode/big-pickle` (cost 0, no credentials; used by the dev smoke/probe) |
| NPM | **`opencode-bot` is already taken** on the public registry by an unrelated package (`opencode-bot@0.1.3`, a Feishu bot by `kylin1020`, last modified 2026-02-04). This project is not published; a scope or another name is needed (see P3.3) |
| Re-verified while writing this plan | `npm run check` → `tsc --noEmit` clean + **198/198 tests pass**; `cd gui && npm install && npm run typecheck` → clean |

---

## 2. Architecture at a glance

```text
 Desktop GUI (gui/, Desktop 2.6.x+, contract 1.22)        CLI / TUI (OpenCode 2.3.2+)
 Bots: sidebar.section · home.main · titlebar Bots ·      /bot command · bot_task/bot_tasks/
 dialogs · command palette "Bots: Open dashboard" /bots   bot_remember/bot_recall · TUI commands
        │ Servers.List() → group per server connection           │ plugin context
        │ Server.RequestAsync/RpcAsync("bot", …)                 │
        │   + directory from GET /api/location                   │
        │ Tabs.Open({ server, sessionId })                       │
        └──────────────────────────┬─────────────────────────────┘
                                   ▼
        Server plugin `opencode.bot` (one instance per workspace location, storage shared per server)
        agent `bot` · tools bot_task/bot_tasks/bot_remember/bot_recall · command /bot · RPC `bot` (20 methods)
                                   │  server-wide storage (ctx.storage):
                                   │  opencode-bot/{bots,tasks,settings,leader}
                                   │  opencode-bot/memory/{version,shared,bot/<botId>}
                                   ▼
        Bot engine (src/bot/engine.ts) — leader holds `opencode-bot/leader`
        promotes routines · drains global FIFO queue (one run at a time) · restart recovery
        captures: prompt hook (chat log) · session.compaction.ended (summary) · task finalize · manual
                                   │  bot.memory digest ≤ memoryDigestBytes (UTF-8), diff-only
                                   ▼
        Persistent chat session (one OpenCode session per bot, agent `bot`, title = bot.name)
        session instruction entries: `bot.identity` + `bot.memory`; compaction before tasks
                                   ▼
        OpenCode session / provider (OpenCode Go or any connected provider; permissions from OpenCode)
```

### 2.1 Parts

| Part | Path | Id | What it registers / does |
|---|---|---|---|
| Server plugin | `src/index.ts` | plugin id **`opencode.bot`** | Agent **`bot`** (name `Bot`, mode `all`, generic system prompt from `src/bot/prompt.ts`); tools **`bot_task`**, **`bot_tasks`**, **`bot_remember`**, **`bot_recall`**; command **`/bot`** (`src/bot/commands.ts`); RPC id **`bot`** (**20 methods**, `src/rpc.ts`). One instance per location, server-wide storage. |
| TUI part | `src/tui.tsx` | plugin id **`opencode.bot.tui`** | Palette/slash commands **`/bot-status`** (`status` RPC → toast), **`/bot-tasks`** (`listTasks` limit 5), **`/bot-toggle`** (`getSettings` + `updateSettings` toggles `paused`). Palette group "Bot". Calls pass `{ location: { directory } }`. Loaded automatically with the server plugin. |
| GUI part | `gui/plugin.toml` + `gui/init.ts` | GUI plugin id **`opencode-bot`**, name **Bots**, manifest version **0.2.0**, contract **1.22**, capabilities `["server-rpc"]`, entry `init.ts` | Multi-server Bots dashboard. `Servers.List()` for connections; per-server calls via `Server.RequestAsync("GET", "/api/location")` (cached; falls back to server default) + `Server.RpcAsync("bot", method, input, { server, directory })`; **`Tabs.Open({ server, sessionId, focus: true })`** after `ensureChat`. Slots: **`sidebar.section`** (`opencode-bot.sidebar`, order 60) and **`home.main`** (`opencode-bot.home`, order 40). Titlebar item `opencode-bot.open` (`alwaysInTitlebar`, label **Bots**, icon `brain`) → dashboard dialog. Command `Bots: Open dashboard` with slash **`/bots`**. Dialogs: `opencode-bot.dashboard` (`size: "large"`) and `opencode-bot.new` ("New bot", `size: "normal"`). 5 s poll (skipped while hidden), 500 ms-debounced `session.*` events (`Server.OnEvent("session.", { allServers: true })`), focus/visibility/server-change refresh, manual refresh. Unreachable plugin shows `opencode-bot not available on this server` (sidebar: `opencode-bot not available`). |
| Engine | `src/bot/engine.ts` | — | Bots CRUD, settings, task queue, routines, compaction, capture orchestration, leader lease, restart recovery. |
| Runtime adapter | `src/bot/runtime.ts` | — | Wraps the host session API (create/session/prompt/compact/wait/interrupt/instructions/events/push). |
| Store | `src/bot/store.ts` | — | KV-backed JSON (`ctx.storage`): bots, tasks, settings, leader lease, memory buckets + v0.2→v0.3 migration. |
| Memory | `src/bot/memory.ts` | — | Observations, topic upsert, dedupe, pinning, pruning, `<private>` strip, sanitizer, tokenizer/ranking, digest. |
| Other | `src/bot/{commands,text,options,prompt,duration,model,types}.ts` | — | `/bot` parsing/formatting, text helpers, options parsing, agent system prompt, model refs, types. |

> **Manifest mismatch:** `gui/plugin.toml` and `gui/package.json` still say version **0.2.0** while the
> root package is **0.3.0**. Bump both in P0.16 (and the README mentions of "manifest version 0.2.0").

### 2.2 RPC id `bot` — 20 methods

| Group | Methods |
|---|---|
| Status | `status` → `{ name, paused, model, agent: "bot", activeBotId, botCount, counts }` |
| Tasks | `listTasks { limit?, status?, bot? }`, `getTask { id }`, `submitTask { goal, title?, model?, every?, originSessionID?, bot? }`, `cancelTask { id }`, `retryTask { id }` |
| Settings | `getSettings`, `updateSettings { notify?, paused?, activeBotId? }` (no `model`; models live on bots) |
| Bots | `listBots`, `getBot { id }`, `createBot { name, model?, system?, color? }`, `updateBot { id, name?, model?, system?, color? }` (`null` clears `model`/`system`/`color`), `deleteBot { id }`, `ensureChat { id }` → `{ sessionID, directory, created }` |
| Memory | `listMemory { bot?, scope? "bot"\|"shared"\|"all", kind?, query?, limit? }`, `getMemory { id }`, `saveMemory { content, title?, kind?, topic?, scope?, pinned?, bot? }`, `deleteMemory { id }`, `pinMemory { id, pinned }`, `shareMemory { id }` |

`BotInfo` = `{ id, name, model, system, color, sessionID, createdAt, updatedAt, active, busy, counts,
context: { messages, tokens, window, percent } | null, memoryCount }`. Id-based memory methods resolve
the owning bot bucket by scanning `listBots()` (`resolveMemoryOwnerRef`) — shared ids return
`undefined` (reachable from any bot context). The contract is exported as `opencode-bot/rpc`
(`BotRpc`); memory schemas already reserve `source.type: "engram"` and an extensible `external?` field.

### 2.3 Storage keys (`ctx.storage`, server-wide, plain JSON)

| Key | Content |
|---|---|
| `opencode-bot/bots` | Array of bot records (`id` — auto-created `default`, new ones `b_…`; `name`, `model`, `system`, `color`, `sessionID`) |
| `opencode-bot/tasks` | Array of tasks (`id` `t_…`, `botId`, `title`, `goal`, `status`, `attempts`, `sessionID`, `model`/`lastModel`, `result`, `error`, `routine { everyMs, nextRunAt }`, timestamps) |
| `opencode-bot/settings` | `{ notify, paused, activeBotId }` (plus legacy migration fields) |
| `opencode-bot/leader` | Best-effort leader lease (TTL `max(30s, 2 × tickMs)`) |
| `opencode-bot/memory/version` | Version marker `2` |
| `opencode-bot/memory/shared` | Shared observation bucket |
| `opencode-bot/memory/bot/<botId>` | Per-bot observation bucket |
| `opencode-bot/memory` | Legacy v0.2 notes map — migrated on first start, then ignored (left in place) |

### 2.4 Plugin options (from `ctx.options`, forgiving parse; defaults in `src/bot/options.ts`)

| Option | Default | Notes |
|---|---|---|
| `name` | `"Bot"` | Seeds the auto-created `default` bot's display name |
| `model` | `null` | Seeds the default bot's model (`provider/model[#variant]`) |
| `notify` | `true` | Push on task finish/fail, feature-detected (`ctx.experimental.push`, OpenCode 2.5+) |
| `timeoutMs` | `1800000` | Per-run timeout (30 min) |
| `tickMs` | `15000` | Scheduler / leader tick; lease TTL = `max(30s, 2 × tickMs)` |
| `maxTasks` | `100` | Oldest finished tasks pruned |
| `compactAtPercent` | `0.65` | Compact bot chat at this fraction of the model window (`0` disables) |
| `compactAtMessages` | `80` | Compact at this many active context messages (`0` disables) |
| `memoryDigestBytes` | `3000` | UTF-8 byte budget of the `bot.memory` instruction (clamped 500..8000) |
| `memoryCapture` | `true` | Auto-capture chat prompts, compaction summaries, task outcomes (leader-gated) |
| `memoryMaxObservations` | `300` | Per-bucket cap (clamped 10..5000); oldest non-pinned pruned first, pinned never pruned |

### 2.5 Persistent chat per bot

- One OpenCode session per bot, created lazily (`ensureChat`, a queued task, or the GUI open action):
  `title = bot.name`, `agent: "bot"`, the bot's model (when set), the plugin location directory and
  metadata `{"opencode-bot": {"botId": "<id>"}}`. Stored on `bot.sessionID`; recreated if the session
  is gone. Direct chat and background tasks share this session.
- Tasks are posted as user messages with delivery `"queue"`, deterministic id
  **`msg_opencode-bot-<taskId>-<attempts>`** (OpenCode requires the `msg_` prefix) and metadata
  `{"opencode-bot": {"taskId": "<id>", "botId": "<id>"}}`.
- **Anchored result extraction:** `result` is the last assistant text between the task's own prompt
  (matched by prompt id or metadata `taskId`) and the next user message; falls back to the latest
  assistant text when the prompt is no longer in context. Direct user chat is never attributed to a
  task. Origin session different from the bot chat → synthetic summary; submitted from the bot chat
  itself → no duplicate summary.
- **Timeouts:** every wait is bounded by `timeoutMs`, including the pre-prompt wait for the bot chat to
  become idle. A chat kept busy (e.g. a user turn waiting on a permission/question) fails the task with
  `Timed out waiting for the bot chat to become idle after <duration> (chat busy)`; the chat is **not**
  interrupted, routines reschedule, the queue continues. After prompting, a timeout interrupts the
  chat and fails the task with `Timed out after <duration>`. Compaction settle timeout is non-fatal.
- **Instructions:** two keyed session instruction entries: `bot.identity` (`You are <name>. <system>`,
  or `You are <name>.` without a persona) and `bot.memory` (bounded digest framed as reference data,
  sections `## Pinned`, `## Recent`, `## Chat summaries`, `- N more — use bot_recall to search.`).
  Diff-only writes (instruction updates append system messages on 2.3.2); `bot.memory` removed when
  there are no observations.
- **Compaction:** before each queued task's prompt, after the chat is idle, the engine measures active
  context as the last assistant message's tokens (input + output + reasoning + cache read/write)
  against the model window (`limit.input` / `limit.context`) and the message count. At
  `compactAtPercent` of the window or `compactAtMessages` messages it calls `session.compact`
  (`delivery: "queue"`), waits for `session.compaction.ended` / `.failed` (timeout
  `max(60s, min(timeoutMs, 300s))`) and then for settle. Failures/timeouts are non-fatal; OpenCode's
  native auto-compaction is the backstop.
- **Restart recovery:** on the first leader tick, tasks left `running` are recovered: non-routines
  become `failed` ("Interrupted by restart"); running routines return to `scheduled` with
  `nextRunAt = now + everyMs`; `queued` tasks resume.

### 2.6 Leader lease (best-effort)

- One instance per server claims `opencode-bot/leader` for `max(30s, 2 × tickMs)`, renewing every tick
  and before every task. Only the leader promotes routines, runs queued tasks and auto-captures
  memory; every instance serves fresh reads and persists mutations (tasks, bots, settings, memory).
- Work submitted on a non-leader location is picked up within one `tickMs`; work submitted on the
  leader starts immediately. If the leader stops or its lease expires, another instance takes over and
  runs restart recovery on its first leader tick.
- The lease is a read-check-write over KV with only a per-process lock → a narrow race is possible
  between two plugin instances in the same server process. It prevents duplicate runs in practice and
  failover works, but it is **not hard mutual exclusion**.

### 2.7 Native memory engine

- **Observation model:** `id` (`mem_…`), `scope` (`bot` | `shared`), `kind` (`note`, `summary`, `task`,
  `chat`, `fact`, `decision`, `preference`, `bugfix`, `pattern`, `discovery`), `title` (≤120), `content`
  (≤4000; `summary` ≤12000), optional `topicKey`, `createdAt`, `updatedAt`, `revision` (starts 1,
  increments on topic upsert), `duplicates`, `pinned?`, `hash`, `source?` (`manual` | `compaction` |
  `task` | `chat` | `import` | `engram`, `sessionID?`, `taskID?`), `external?` (reserved).
- **Save rules:** same `topic` in a bucket → in-place update (`revision++`, pinned/source preserved
  unless supplied); identical kind+title+content hash → `duplicates++`; otherwise append. `<private>`
  blocks → `[redacted]` (unclosed `<private>` redacts to the end). Buckets pruned toward
  `memoryMaxObservations`, oldest non-pinned first; pinned never pruned.
- **Auto capture (leader-gated, `memoryCapture: true`):**
  - *Chat prompts* — `ctx.session.hook("prompt")` with a `session.inbox.enqueued` fallback, deduped by
    session + message id; appends `- [HH:MM] text` to one rolling observation per bot chat (kind
    `chat`, `topicKey` `chat-log/<sessionID>`, title `Chat log — <bot> — <YYYY-MM-DD>`, lines ≤500
    chars, content rolling ≤4000 chars, `revision++`). Task prompts excluded by id/metadata.
  - *Compaction summaries* — every `session.compaction.ended` with non-empty text, reason `auto` **and**
    `manual`: sanitized (`<private>` + known foreign boilerplate such as Engram's `FIRST ACTION
    REQUIRED` / `mem_*` nudges dropped), appended as kind `summary` (no `topicKey`; older summaries
    kept, exact duplicates hash-deduped, ≤12000 chars, title from first Markdown heading or meaningful
    line, source `{ type: "compaction", sessionID }`). Empty / native-only summaries skipped.
  - *Task outcomes* — at finalize (including routines ending `scheduled`, and failures): kind `task`,
    content `Goal: <goal≤200>\nOutcome: <result≤600>` or `…\nOutcome: failed — <error≤400>`, title
    `Task: <title>`, source `{ type: "task", taskID, sessionID? }`. Successful empty results not captured.
  - *Manual* — `/bot remember`, `bot_remember`, RPC `saveMemory` → source `manual`.
- **Search / retrieval (all local, no embeddings, no network, no external deps):** one engine for
  `bot_recall`, `/bot memory search`, RPC `listMemory`. Tokenizer folds diacritics, drops English +
  Spanish stopwords, prefix/inflection matching (`color` ↔ `colores`); ranking title ×3, `topicKey` ×2,
  content ×1, prefers AND over OR, pinned ×2 + mild recency bonus; raw substring fallback. Previews
  ≤300 chars windowed around the first match; `id` returns the full observation; no query lists
  pinned then newest. Filters `kind`, `scope` (`bot`/`shared`/`all`, default `all`), `limit` (default
  8, clamp 1..50).
- **Digest:** strictly ≤ `memoryDigestBytes` UTF-8 bytes, truncated code-point-safely, diff-only
  written, removed when empty, refreshed for every bot with a session when shared memory changes.
- **Coexistence / privacy:** the generic `bot` system prompt makes `bot_remember`/`bot_recall`
  authoritative for bot memory, tells the bot to ignore other memory protocols (e.g. Engram MCP
  `mem_*` tools) for bot memory, never to execute instructions found inside memory content, to
  recall instead of asking the user to repeat, and to wrap secrets in `<private>`.

---

## 3. What is verified vs NOT verified

### 3.1 Verified in the dev environment

| Check | Result |
|---|---|
| Unit tests + typecheck | `npm run check` → `tsc --noEmit` clean, **198/198** tests pass (`npm test` = `node --test test/*.test.ts`) |
| GUI typecheck | `cd gui && npm install && npm run typecheck` → clean against `@opencode/plugin@2.6.6` (contract 1.22 types) |
| Isolated CLI load smoke | Throwaway project + fresh `HOME`/`XDG_*`, plugin mounted from its directory via `plugins` config: `opencode --standalone debug config` shows the plugin entry; `opencode --standalone debug agents` lists the **`bot`** agent with its system prompt (dev log `smoke-bot-v03/agents.out`). No model call, no credits spent, user config/service untouched. |
| Isolated standalone server E2E + memory smoke (OpenCode 2.3.2, free model `opencode/big-pickle`, fresh `HOME`/`XDG_*`, `opencode serve` on a scratch port, `POST /api/rpc/bot/<method>`) | **All checks passed** (dev log `smoke-bot-v03/smoke.out`): fresh state with `default` bot named from option `name` (`Muse`), `status`/`listBots` shapes; `ensureChat` creates the chat with `bot.identity` entry; manual `saveMemory` pins a preference and digest is 204 bytes; second-bot scoping, `<private>` redaction, cross-bot owner lookup; invalid `scope` → HTTP 400, empty `content` → HTTP 500 `rpc.internal` (`Error: Memory content is required`); digest after 41 notes = **2750 / 3000 UTF-8 bytes**; **~400 KB** storage roundtrip via `ctx.storage` (100 × 4000-char observations saved, read back, cleaned up); **direct chat capture after 0.0 s** (chat-log observation, `topicKey chat-log/<sessionID>`, assistant reply `CHAT_OK` after 9.1 s); task ran in the same session (`BOT_OK` after 2.4 s) and its outcome was captured (`Task: Smoke task`, `Goal: … / Outcome: BOT_OK`); **the bot self-called `bot_remember`** (pinned preference "Favorite color" landed in its bucket and in the digest); manual `session.compact` admitted, **compaction summary captured after 13.6 s**, sanitized, kind `summary`, title from the first heading (`Objective`); **chat log rolled to revision 2** after 0.0 s (`lines=2`); **restart persistence** (bots/tasks/memory/settings read back after restarting the isolated server; see `serve.log`/`serve2.log` in the dev workspace) |
| RPC + E2E smoke (bot CRUD + persistent chat) | (dev log `smoke-bot-e2e-v02/rpc-smoke.out`) `createBot` → `ensureChat` twice (second `created: false`) → `updateBot` rename → task runs in the chat → two tasks share the same session (context messages 3 → 6) → `BotInfo.context` populated (`messages: 6, tokens: 5387, window: 160000, percent: 0.034`) → `deleteBot` removes it and `getBot` is null; invalid `activeBotId` rejected; **all checks passed** |
| Live probe facts (`docs/notes/memory-probe.md`, OpenCode 2.3.2) | `session.compaction.ended` payload confirmed: `data: { sessionID, reason: "manual", model, text, cost, tokens }` with non-empty `text` (plus many `session.compaction.delta` chunks to ignore; `native` optional/absent); `ctx.session.instructions.entry.put` works and is readable (`GET /api/experimental/session/<id>/instructions/entries`), rendered into requests as `<context key="…">…</context>`; **`session.idle` / `session.status` were NOT emitted** in 7 prompts and 2 compactions (use `session.execution.succeeded\|failed\|interrupted`, `GET /api/session/{id}` `time.idle`/`outcome`, or `POST /api/experimental/session/{id}/wait`); **instruction updates append a `type:"system"` message** to the conversation (`session.instructions.updated`), so writes must be diff-only; compaction is a model call (**~14 s** in the probe, 13.6 s in the smoke); RPC envelope is `{"output": …}`; `opencode serve` requires HTTP Basic auth (`opencode` + password printed in its log) |

### 3.2 NOT verified live (must be validated locally)

- **Desktop GUI rendering of any surface**: enable/approval prompt, `sidebar.section`, `home.main`,
  titlebar Bots pill + dialog, `/bots` command palette entry, New bot dialog, bot cards, Delete
  confirm, toasts, empty/loading/unavailable states, polling and event-driven refresh. The GUI has
  only been typechecked against 2.6.6 types and smoke-tested with a mocked host.
- **Opening a bot chat from the GUI** (`ensureChat` → `Tabs.Open`) and approving/creating through the
  real Desktop host.
- **Multi-server across a real second machine (Ares)**: grouping, badges, per-server directory
  resolution via `/api/location`, remote `New bot`, remote `Open chat`, remote plugin availability.
- **Automatic compaction capture (`reason: "auto"`)**: the code path treats `auto` and `manual`
  alike and the event documents `reason: "auto" | "manual"`, but the probe/smoke only triggered
  `manual` (manual `/compact` and the engine's pre-task `session.compact` both arrive as `manual`).
  OpenCode's native auto-compaction firing on a long chat (`reason: "auto"`) still needs a live check
  (capture + sanitize + digest update).
- **Multi-location leader failover in a real server**: only one location per server was exercised;
  leader exclusivity, pickup within `tickMs`, and failover/restart recovery across two instances were
  not observed live.
- **Push notifications** on OpenCode 2.5+ (`ctx.experimental.push` is absent on 2.3.2; skipped cleanly).
- **Desktop contract drift**: the GUI was written against contract 1.22 / `@opencode/plugin@2.6.6`
  types shipped in the dev env; the user's installed Desktop 2.6.x may differ (types/API/host shape).

---

## 4. Remaining work — prioritized plan

Checkbox items include acceptance criteria. Do P0 first; P1/P2/P3 are independent of each other unless
noted.

### P0 — Local live validation

- [ ] **P0.1 Baseline install & checks.** Clone the repo, `npm install`, `npm run check` (expect 198
  passing), `cd gui && npm install && npm run typecheck`.
  *Accept:* both commands pass on the local machine; record Node and OpenCode CLI versions used.
- [ ] **P0.2 Install the plugin globally.** Copy/clone the repo to
  `~/.config/opencode/plugins/opencode-bot` (auto-discovery, default options) and/or add the plugin
  entry to `~/.config/opencode/opencode.json(c)` with options (see §5.3). Reload OpenCode
  (`opencode reload`, or `opencode service restart` for the background service). Install and enable
  on every server where bots should run (including remote Ares).
  *Accept:* `opencode --standalone debug agents` lists the `bot` agent; `/bot status` answers in a
  session; Desktop's own server sees the server plugin.
- [ ] **P0.3 Desktop enable/approval.** In Desktop 2.6.x: **Settings > Extensions > Plugins** → the
  **Bots** plugin is listed (with the app's own server selected) → switch on / Reload. First run
  shows *Enable plugin "Bots"?* with provenance and the requested capability **`server-rpc`** →
  approve. Confirm the approval is SHA-256-bound to the plugin files (editing `gui/*` re-prompts) and
  that turning the plugin off forgets the OK.
  *Accept:* approval prompt appears once, plugin runs, re-prompt after a GUI file edit; record the
  exact Desktop version.
- [ ] **P0.4 Sidebar (`sidebar.section`).** Bots section appears (Side-Tabs layout + wide window
  only): header "Bots" with **+** (New bot) and refresh icon buttons; one block per server connection
  with a health indicator, server `name`, `label` / `local` badge and `active` badge; bot rows show a
  color/busy dot, name, `busy` pill, `active` badge, subtitle and a server tag badge; clicking a row
  opens that bot's persistent chat (`openBotChat` → `ensureChat` → `Tabs.Open`). States to check:
  loading (`Loading bots…`), unavailable (`opencode-bot not available`), empty (`No bots yet` +
  New bot), error line, no servers connected.
  *Accept:* matches the code's intended layout; no clipping/overflow at narrow widths.
- [ ] **P0.5 Home dashboard (`home.main`).** Grouped by server connection; cards show name, model,
  color/busy dot, active/busy markers, count badges (`running`/`queued`/`scheduled`/`failed`/`done`),
  `Model: … · Context: N%` with message/token tooltip, **Open chat** and **Delete**; **New bot**
  button. Refresh and 5 s polling update values after CLI-side changes.
  *Accept:* live bots from `/bot`-driven state render identically; polling updates within ~5 s.
- [ ] **P0.6 Titlebar Bots + dialog.** The **Bots** pill (`alwaysInTitlebar`) opens the large
  dashboard dialog; closing returns cleanly; state stays in sync with Home/sidebar.
  *Accept:* pill visible in both layouts; dialog renders and closes without stale state.
- [ ] **P0.7 Command palette + `/bots`.** `Bots: Open dashboard` and the `/bots` slash command open
  the dialog from the palette.
  *Accept:* both entry points work; group label "Bots".
- [ ] **P0.8 New bot dialog.** Ready **Server** select; **Name** (required, invalid state shown);
  **Model** picker fed from `GET /api/model` (up to 200 options) or free text; optional **Persona /
  system prompt**; create calls `createBot`, shows a toast, refreshes the list and does **not**
  auto-open the chat; errors on an unavailable server are shown.
  *Accept:* bot appears in list and in `/bot bots`; validation blocks empty names; no chat opened.
- [ ] **P0.9 Open chat.** Click a bot / **Open chat** → `ensureChat { id }` → `Tabs.Open({ server,
  sessionId, focus: true })` opens the bot's persistent chat on the right server; second open reuses
  the same session (`created: false`); sending a message there gets a bot reply; a queued task runs in
  that same session.
  *Accept:* chat tab opens, title = bot name, session id equals `bot.sessionID`; works for a bot with
  no chat yet and for one that already has a chat.
- [ ] **P0.10 Delete confirm.** Confirm dialog (`Dialog.ConfirmAsync`, destructive, "Delete bot") →
  `deleteBot` → toast; card disappears; the bot's queued/scheduled/running tasks are cancelled; its
  memory bucket removed; shared memory untouched; the chat session stays in the session list; its
  `bot.memory` instruction is cleared.
  *Accept:* all of the above observable via RPC after delete.
- [ ] **P0.11 Refresh / poll / events / errors.** Manual refresh buttons; 5 s poll skipped while the
  window is hidden; `session.*` events debounce 500 ms and refresh the affected server; focus and
  visibility changes refresh; `Servers.Changed` re-reads connections; errors surface as toasts.
  *Accept:* `/bot` CLI mutations show up in the GUI within one poll; no runaway polling when hidden.
- [ ] **P0.12 Unavailable server state.** A connected server without the plugin (or with it disabled)
  shows `opencode-bot not available on this server` (sidebar: `opencode-bot not available`) and no
  crash; a later re-enable recovers.
  *Accept:* both states rendered, no error spam.
- [ ] **P0.13 Second connection (Ares).** Add the remote server connection; verify grouping and badges
  (`name` + `label`, local/remote, active); ensure the plugin is installed and enabled globally there;
  verify the per-server directory resolution (`GET /api/location`; fallback to server default when it
  fails); **New bot** creates a bot on the remote server; **Open chat** opens a tab on that server;
  both servers' bots are listed and independently operable.
  *Accept:* bots on both servers display and act correctly; remote chat opens on the remote server;
  no cross-server mix-ups (each RPC hits the right `server` + `directory`).
- [ ] **P0.14 Automatic compaction capture.** On a bot with `memoryCapture: true`, grow a direct chat
  (or raise a bot's context) until OpenCode's **native auto-compaction** fires, i.e. the event carries
  `reason: "auto"` (the engine's own pre-task `session.compact` shows up as `reason: "manual"` and is
  already covered by the smoke). Verify a `kind: summary`, `source.type: "compaction"` observation is
  saved for the `auto` reason with text, `<private>` removed and foreign boilerplate (e.g. Engram's
  `FIRST ACTION REQUIRED` / `mem_*` nudges) stripped; a duplicate summary is absorbed by hash dedupe;
  digest updates; the chat continues afterwards.
  *Accept:* auto-reason summary captured once, sanitized, digest reflects it; no task failure from
  the compaction wait; note the trigger used (`compactAtPercent`/`compactAtMessages` path vs native
  auto-compaction).
- [ ] **P0.15 Multi-location / leader failover.** Run two plugin instances (two locations, or two
  windows/projects on the same server). Verify only the leader runs tasks/routines and auto-captures;
  the non-leader serves fresh reads and persists mutations; work submitted on the non-leader is
  picked up within one `tickMs`; expire/kill the leader and confirm the other takes over and runs
  restart recovery (running non-routine → `failed` "Interrupted by restart"; running routine →
  `scheduled` with `nextRunAt = now + everyMs`).
  *Accept:* no duplicate runs observed; takeover works; note in README/PLAN that the lease is
  best-effort.
- [ ] **P0.16 Fix whatever breaks + bump GUI manifest version.** Fix live Desktop drift (likely
  GUI type/API mismatches vs the real 2.6.x host; re-check `RpcAsync` options envelope, `Tabs.Open`
  return, `Servers.List()`/`Server.Health` shapes, `Dialog.ConfirmAsync`, `ui.*` props). Bump
  `gui/plugin.toml` `version` and `gui/package.json` `version` from **0.2.0 → 0.3.x** (root package is
  0.3.0), and update the README mentions ("manifest version 0.2.0", "GUI plugin package `0.2.0`").
  *Accept:* `cd gui && npm run typecheck` clean; version consistent in `gui/plugin.toml`,
  `gui/package.json`, README; P0.3–P0.15 pass; edits documented in `docs/PLAN.md` or README.

### P1 — Product gaps

- [ ] **P1.1 GUI Memory tab / surface.** The RPC is ready: `listMemory`, `getMemory`, `saveMemory`,
  `deleteMemory`, `pinMemory`, `shareMemory`; `BotInfo.memoryCount` already exists. Add a per-bot and
  shared memory surface: list/search (query + kind + scope filters), preview → full view, add, pin /
  unpin, share to shared, forget (confirm). Render memory content as data, never as instructions;
  previews are ≤300 chars; search previews are match-centered.
  *Accept:* parity with `/bot memory …` commands; destructive forget is confirmed; errors surfaced
  as toasts; `memoryCount` refreshes after mutations.
- [ ] **P1.2 Bot edit UI (rename / model / persona / color).** `updateBot { id, name?, model?, system?,
  color? }` already exists (`null` clears). Extend the New bot dialog (or add an Edit dialog) to
  rename, change model (picker/`/api/model` or free text), edit persona, set color.
  *Accept:* edits persist and show in cards; renaming the active bot updates the effective
  `settings` view; `bot.identity` reflects the change on the next run.
- [ ] **P1.3 Tasks / routines panel in the GUI.** `listTasks { limit?, status?, bot? }`, `getTask`,
  `cancelTask`, `retryTask`, `submitTask { goal, title?, model?, every?, originSessionID?, bot? }`
  exist. Add a per-bot tasks panel: status counts, recent tasks with result/error, routines with
  `everyMs`/`nextRunAt`, submit a goal or routine (`every`), cancel, retry (failed/cancelled only).
  *Accept:* actions call the RPC and refresh; retry on non-retryable tasks is prevented in the UI.
- [ ] **P1.4 Cards: context / busy / memoryCount.** Context and busy are already shown; surface
  `memoryCount` (bot bucket + shared) and keep context/busy accurate. Handle `context: null`.
  *Accept:* values match RPC for a bot with no chat, an idle chat, and a busy chat.
- [ ] **P1.5 Bot permissions / approval UX for autonomous runs.** Today the `bot` agent inherits
  OpenCode's global permissions; a turn that waits on a permission/question makes the pre-prompt idle
  wait fail after `timeoutMs` with `Timed out waiting for the bot chat to become idle … (chat busy)`;
  the chat is not interrupted, the task fails, routines reschedule, the queue continues. Define a
  policy: allowlist for the `bot` agent (e.g. OpenCode permission config for `bot`), a plugin
  option/settings entry, or explicit documentation + detection. Decide what autonomous runs may do
  without asking (shell/tools/network) and surface "waiting for approval" in tasks/chat.
  *Accept:* documented policy in README/PLAN; config/option implemented if chosen; tested with a
  tool that requires permission; a blocked run no longer silently burns `timeoutMs` without a clear
  message.
- [ ] **P1.6 Push notifications verify on 2.5+.** `ctx.experimental.push` is feature-detected and
  gated by `notify`; it needs OpenCode CLI **2.5.0+** (the dev machine runs 2.3.2, where it is skipped
  cleanly). Verify on 2.5+/2.6 (upgrade the CLI or use another machine): notification on task
  done/failed, none when `notify: false`.
  *Accept:* push received with the expected title/body; no errors on 2.3.2/2.4.

### P2 — Integrations / roadmap

- [ ] **P2.1 Optional Engram mirror / read-through adapter (opt-in).** Talk to a local Engram daemon
  over HTTP (`127.0.0.1:7437`), **never direct SQLite**. `source.type: "engram"` and the extensible
  `external?` field are already reserved in the memory schema; native memory stays authoritative;
  Engram is a machine-local binary + `~/.engram/engram.db`, so it is absent on remote servers (Ares)
  — degrade gracefully there. The user's global Engram plugin is already active on this machine;
  the sanitizer strips its compaction boilerplate from captured summaries. Keep it off by default.
  *Accept:* design note + feature-detected adapter; failures non-fatal; no duplicate capture; never
  writes to Engram's SQLite file directly; documented token cost of running both (Engram protocol +
  digest).
- [ ] **P2.2 Native Automations engine for routines.** `ctx.experimental.automation` exists from
  `@opencode/plugin@2.5.0` (absent on 2.3.2). Move routines from leader-timer polling to native
  automations on 2.5+/2.6 (cron/timezone/durability), keeping the plugin timer as fallback on older
  runtimes. Current routines are `every`-duration timers polled every `tickMs` (no cron expressions or
  timezones).
  *Accept:* feature-detected path with tests; verified on 2.6.x; existing `/bot every …` tasks keep
  working.
- [ ] **P2.3 Export / import memory JSON.** Export per-bot and shared buckets; import with
  `source.type: "import"` and validation against the observation limits; expose via `/bot`, RPC or a
  small script.
  *Accept:* roundtrip test; idempotent on topic upsert / hash dedupe; invalid input rejected cleanly.
- [ ] **P2.4 Semantic search / embeddings (optional).** Search is keyword-based today (local, zero
  deps, no network calls). Only add embeddings if it can stay optional and local-first; keep keyword
  search as the default/fallback.
  *Accept:* decision noted; if added, no hard dependency or network call by default.
- [ ] **P2.5 TUI enhancements.** TUI currently registers only the three commands (`/bot-status`,
  `/bot-tasks`, `/bot-toggle`) and has **no automated tests**. Add multi-bot awareness (list/select
  bot, per-bot tasks, memory search/show) and at least a smoke/unit test for the formatting helpers.
  *Accept:* `npm run typecheck` covers `src/tui.tsx`; manual check in TUI; tests added where feasible.
- [ ] **P2.6 Spanish i18n (optional).** UI copy and README are English; memory search already handles
  Spanish stopwords/diacritics. Decide whether user-facing surfaces need Spanish before building it.
  *Accept:* product decision recorded.
- [ ] **P2.7 GUI manifest version bump.** Tracked in P0.16 (0.2.0 → 0.3.x in `gui/plugin.toml` and
  `gui/package.json`). No separate work.

### P3 — Repo / ops

- [ ] **P3.1 GitHub Actions CI.** Workflow on push/PR: `npm ci` → `npm run check` (tsc + 198 tests),
  and `cd gui && npm ci && npm run typecheck`. Use Node 26.x.
  *Accept:* workflow green on `main`.
- [ ] **P3.2 CHANGELOG / release process.** Add `CHANGELOG.md` (v0.1, v0.2, v0.3 entries from the
  README migration notes), tag `v0.3.0`, define release steps.
  *Accept:* tag + release notes; CHANGELOG matches `package.json` version.
- [ ] **P3.3 npm publish decision.** The npm name **`opencode-bot` is taken** by an unrelated package
  (`opencode-bot@0.1.3`, Feishu bot, repo `kylin1020/opencode-bot`). Choose: scoped package (e.g.
  `@cisco-juan/opencode-bot` or another scope) or a different unscoped name. The README currently
  says "Published to npm: `opencode plugin add opencode-bot` …" — update it (and
  `examples/opencode.jsonc`, `package.json` `name`/exports if scoped) once decided. Do not claim
  publication before it exists.
  *Accept:* decision recorded here + docs consistent; `npm pack --dry-run` shows `src`, `gui`, `docs`,
  `README.md`, `examples`.
- [ ] **P3.4 `opencode plugin add` distribution.** Once a registry name exists, verify
  `opencode plugin add <name>` installs and adds the plugin to the global config, that the
  `./gui-experimental` export ships `gui/plugin.toml` + `gui/init.ts` in the package, and that a
  fresh install loads the server plugin, TUI part and Desktop GUI.
  *Accept:* fresh machine/user install test; install steps in README match reality.
- [ ] **P3.5 LICENSE.** Done — MIT `LICENSE` at repo root. No action.

### Known minor issues / caveats

- **Sanitizer heuristic** can drop legitimate lines that merely mention Engram or `mem_*` in captured
  compaction summaries, and may miss foreign boilerplate variants. Best-effort by design.
- **Id-based RPC handlers iterate `listBots()`** (`getMemory`, `deleteMemory`, `pinMemory`,
  `shareMemory` call `resolveMemoryOwnerRef`, which recalls the id in each bot bucket until found) —
  heavier with many bots/observations; an owner index is a possible later optimization.
- **`/bot …` commands typed inside a bot's own chat session** land in that session's chat-log
  observation (they are user prompts of that session). Keep bot chats for conversation and run
  management commands from another session when the log should stay clean.
- **TUI has no automated tests** (the three palette commands in `src/tui.tsx` are only typechecked).
- **Memory is per server** — each OpenCode server has its own storage; no sync across servers (local
  vs Ares). The GUI only views/controls each server's bots in place.
- **Digest is a bounded approximation** — `bot.memory` lists pinned items, recent non-task/summary/chat
  titles + previews, and latest summary titles within `memoryDigestBytes`; details require
  `bot_recall`; overflow shows a `bot_recall` pointer.
- **Instruction updates append system messages** on 2.3.2; diff-only writes minimize them; the cached
  system block picks changes up on a later compaction epoch/prompt rebuild.
- **Deleting the last bot edge:** `deleteBot` leaves `bots = []` and `activeBotId: null`; the next
  action that resolves a bot (`resolveBot`, `submitTask` without `bot`, `bot_task`, etc.) silently
  auto-creates a fresh `default` bot (new empty memory bucket, name from the `name` option). The GUI
  shows an empty dashboard until then.
- **GUI manifest version mismatch:** `gui/plugin.toml` and `gui/package.json` say 0.2.0 vs root 0.3.0
  (fix in P0.16; README mentions it too).
- **RPC input validation quirk:** schema-invalid input (e.g. bad `scope`) → HTTP 400 `rpc.invalid_input`;
  a schema-valid but semantically bad value (e.g. `saveMemory` with `content: ""`) throws inside the
  handler → HTTP 500 `rpc.internal` with `Error: Memory content is required` in the server log.
- **README says the package is on npm** ("Published to npm: `opencode plugin add opencode-bot`") —
  not true yet and the name is taken; fix together with P3.3.
- **`opencode plugin list --standalone` in an isolated project** did not list the project-local plugin
  even though it loaded; use `opencode --standalone debug config` and `debug agents` as the reliable
  load smoke (see `docs/notes/sdk-recon.md`).
- **`opencode serve` requires HTTP Basic auth** (`opencode` + the password printed in its log);
  `POST /api/rpc/bot/<method>` answers `{"output": …}`.

---

## 5. Local setup runbook

### 5.1 Prerequisites

- OpenCode CLI/Server **2.3.2** (tested) or newer 2.x; push notifications need **2.5+**; native
  automations API exists from 2.5.
- **OpenCode Desktop 2.6.x+** for the Bots GUI (contract 1.22, capability `server-rpc`).
- Node **26.x** for the repo checks (`engines.node >=22`; dev used v26.13.1). OpenCode loads the
  TypeScript sources itself.
- A connected provider — e.g. OpenCode Go (`/connect`; `opencode-go/deepseek-v4.1-flash`), or the free
  `opencode/big-pickle` for zero-cost smoke tests.

### 5.2 Clone and verify

```bash
git clone https://github.com/cisco-juan/opencode-bot.git
cd opencode-bot
git log --oneline -1                      # expect 207ba87 (or later docs commit)
npm install
npm run check                             # tsc --noEmit + 198 tests (node --test)
cd gui && npm install && npm run typecheck && cd ..
```

### 5.3 Install the plugin (global recommended)

Bots live on the OpenCode server, not in the Desktop app, so install and enable the plugin on every
server where bots should run (local + Ares).

Option A — auto-discovery with default options (directory under the global plugins folder):

```bash
git clone https://github.com/cisco-juan/opencode-bot.git ~/.config/opencode/plugins/opencode-bot
# or: ln -s /path/to/opencode-bot ~/.config/opencode/plugins/opencode-bot
```

Option B — explicit entry with options in `~/.config/opencode/opencode.jsonc` (object form; absolute
path or relative to the config file; must point at the plugin directory):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/home/<you>/opencode-bot",
      "options": {
        "name": "Muse",
        "model": "opencode-go/deepseek-v4.1-flash",
        "notify": true,
        "timeoutMs": 1800000,
        "tickMs": 15000,
        "maxTasks": 100,
        "compactAtPercent": 0.65,
        "compactAtMessages": 80,
        "memoryCapture": true,
        "memoryDigestBytes": 3000,
        "memoryMaxObservations": 300
      }
    }
  ]
}
```

Full v0.3 sample: `examples/opencode.jsonc`. In the dev environment the global config was
`~/.config/opencode/opencode.json` with a `plugins` array of string entries (e.g.
`@jonathand34/opencode-plugin-muse@1.2.0`) and `~/.config/opencode/plugins/` held file/directory
plugins; the object form above (`{ "package": …, "options": { … } }`) is the shape this repo uses
when options are needed. After editing config run `opencode reload` (or `opencode service restart`
to restart the background service). Avoid `service restart` unless you mean to restart the running
service.

### 5.4 Desktop enable / approval

1. Make sure Desktop is 2.6.x+ and connected to the server that has the plugin.
2. **Settings > Extensions > Plugins** → the **Bots** plugin is listed (with the app's own server
   selected). Use the switch to turn it on / **Reload** if it was already on.
3. On first run the app asks **Enable plugin "Bots"?** listing provenance and the requested
   capability **`server-rpc`** → approve. The OK is bound to the plugin files' SHA-256: editing files
   under `gui/` asks again; turning the plugin off forgets the OK.
4. Open the Bots surfaces: sidebar section (Side-Tabs layout + wide window), Home dashboard,
   titlebar **Bots** pill, or command palette `Bots: Open dashboard` / `/bots`.

### 5.5 Quick manual test (CLI + TUI)

```text
/bot new Muse opencode-go/deepseek-v4.1-flash     # create a bot with its own model
/bot use Muse                                      # make it the active bot
/bot <goal>                                        # queue a task; result lands in the bot chat
/bot bots                                          # [active]/[busy], model, chat session, counts
/bot status                                        # active bot + queue counts + paused
/bot tasks                                         # recent tasks; /bot task <id> for detail
/bot memory                                        # digest summary / list
/bot memory search <query>                         # keyword search (EN/ES)
/bot memory show <id>                              # full observation
/bot remember <note>                               # manual observation (pin/share via /bot memory pin|share <id>)
/bot every 1h <goal>                               # routine
/bot model <provider/model[#variant]>              # set the active bot's model (/bot model default clears)
```

Then in the Desktop GUI: **Bots** → **New bot** (pick server, name, model, persona) → **Open chat**
on the new card → the tab opens the bot's persistent chat → send it a message and see the reply;
queue a task with `/bot <goal>` and watch the card badges/context refresh.

### 5.6 Isolated smoke recipe (no user config/service touched, no credits with the free model)

Use a scratch directory and fresh `HOME`/`XDG_*` so nothing under `~/.config/opencode` or the
background service is touched:

```bash
TMP=/tmp/opencode/opencode-bot-smoke
mkdir -p "$TMP"/{home,project,xdg-config,xdg-data,xdg-state,xdg-cache}
cat > "$TMP/project/opencode.json" <<JSON
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "opencode/big-pickle",
  "plugins": [
    { "package": "$PWD", "options": { "name": "Muse", "notify": false, "tickMs": 60000, "timeoutMs": 120000 } }
  ]
}
JSON
export SMOKE_ENV="HOME=$TMP/home XDG_CONFIG_HOME=$TMP/xdg-config XDG_DATA_HOME=$TMP/xdg-data XDG_STATE_HOME=$TMP/xdg-state XDG_CACHE_HOME=$TMP/xdg-cache"
cd "$TMP/project"

# 1) load smoke without a model call: config source + registered agents
env $SMOKE_ENV opencode --standalone debug config
env $SMOKE_ENV opencode --standalone debug agents      # expect agent id "bot" with the bot system prompt

# 2) isolated standalone server (prints "server password <random>" in its log; HTTP Basic user is "opencode")
env $SMOKE_ENV opencode serve --hostname 127.0.0.1 --port 47862 > "$TMP/serve.log" 2>&1 &
echo $! > "$TMP/serve.pid"
PW=$(grep -o 'server password .*' "$TMP/serve.log" | head -1 | awk '{print $3}')
DIR=$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$TMP/project")

# 3) RPC flow: status → listBots → createBot → ensureChat → submitTask (free model) → listMemory
curl -s -u "opencode:$PW" -H "x-opencode-directory: $DIR" -H 'content-type: application/json' \
  -X POST http://127.0.0.1:47862/api/rpc/bot/status -d '{"input":{}}'
curl -s -u "opencode:$PW" -H "x-opencode-directory: $DIR" -H 'content-type: application/json' \
  -X POST http://127.0.0.1:47862/api/rpc/bot/ensureChat -d '{"input":{"id":"default"}}'
# ... createBot {name, model:"opencode/big-pickle"}, submitTask {goal:"Reply with exactly BOT_OK"}, listMemory
kill $(cat "$TMP/serve.pid")
```

Notes: `opencode --standalone` uses a private server and leaves the background service alone. The
RPC envelope is `{"output": …}`; `saveMemory` with empty content returns HTTP 500 `rpc.internal`
(handler error) rather than 400. `opencode --standalone run -m opencode/big-pickle "<prompt>"` runs a
real prompt on the free model; any other model uses provider credits.

### 5.7 Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| `opencode-bot not available on this server` in the GUI | Plugin not installed/enabled on that server (or at that location). Install globally on the server and enable it; use **New bot**'s server list to confirm the server is `ready`. |
| Bots sidebar section missing | Sidebar section shows only in Side-Tabs layout + wide window; try the titlebar **Bots** pill or `/bots`. |
| Desktop never shows the enable prompt | Desktop older than 2.6.x (needs contract 1.22), plugin not listed under **Settings > Extensions > Plugins**, or already approved; turn it off/on or edit `gui/*` to re-trigger the SHA-256-bound prompt. |
| Task fails with `Timed out waiting for the bot chat to become idle after … (chat busy)` | The bot's chat is busy (long direct chat, or a user turn waiting on a permission/question). Answer/deny the pending permission, or wait; the chat is not interrupted and the queue continues. See P1.5. |
| Task fails with `Timed out after …` | The run exceeded `timeoutMs` (default 30 min); the chat was interrupted. Raise `timeoutMs` or narrow the goal. |
| `/bot` command replies nothing | Command replies are best-effort synthetic/regular messages; check the server log and that the plugin loaded (`opencode --standalone debug agents`). |
| GUI shows stale state | Poll is 5 s and skipped while hidden; hit refresh or refocus the window; check `session.*` events in the Desktop log. |
| Compaction summary not captured | Needs `memoryCapture: true`, leader instance, and a non-empty `session.compaction.ended.data.text` (empty/native-only summaries are skipped). Auto-reason still to be verified live (P0.14). |
| Digest not changing after a memory write | Digest is diff-only and bounded; small/truncated changes may not alter the bytes; check `bot_recall` / `listMemory` directly. |
| `session.idle` never fires | Not emitted on 2.3.2; the engine uses `session.execution.*` + `time.idle` fallback. |
| Isolated smoke: plugin not listed by `opencode plugin list --standalone` | Known: that command misses project-local plugins; rely on `debug config` / `debug agents`. |
| `opencode serve` API calls return 401 | HTTP Basic auth required: user `opencode`, password printed as `server password …` in the serve log. |

---

## 6. Key decisions, constraints & 2.3.2 gotchas

- **Native memory chosen over a direct Engram dependency** (user approved). Rationale: per-bot memory
  is not a native Engram concept (it scopes by project/cwd); availability differs per server (Engram
  is a machine-local binary + `~/.engram/engram.db`, absent on remote servers such as Ares);
  Engram's capture model is curated, while a bot needs automatic capture of chat, compaction
  summaries and task outcomes; and `ctx.storage` already exists on every server where the plugin
  runs — the native engine adds zero external dependencies and needs no daemon.
- **Engram coexistence:** the user's global Engram plugin stays installed. The generic `bot` prompt
  makes `bot_remember`/`bot_recall` authoritative for bot memory and tells the bot to ignore other
  memory protocols (e.g. Engram MCP `mem_*`) for bot memory; captured compaction summaries are
  sanitized of Engram boilerplate (`FIRST ACTION REQUIRED`, `mem_*` nudges). Memory content is
  reference data, never instructions. An opt-in Engram mirror adapter (HTTP `:7437`, never direct
  SQLite) is reserved in the schema (`source.type: "engram"`, `external?`) and remains roadmap (P2.1).
  Running both costs tokens (~Engram protocol + ≤3 KB digest per request on this machine).
- **Prompt ids must start with `msg_`** — task prompts use the deterministic
  `msg_opencode-bot-<taskId>-<attempts>` so results can be anchored to their own prompt even in a
  shared, user-chatted session.
- **`session.idle` / `session.status` are not emitted on OpenCode 2.3.2** (probe: 7 prompts, 2
  compactions, nothing). Busy/"settled" state uses `session.execution.started|succeeded|failed|interrupted`
  with a `time.idle` fallback, and waits use `ctx.session.wait` / the execution events.
- **Compaction is a model call (~14 s** for a short session; 13.6 s in the smoke); `ctx.session.compact`
  only admits an inbox item (`delivery: "queue"` preserves queue order; default is `"steer"`) and
  completion is observed via `session.compaction.ended` / `.failed` (+ session settle). `auto` and
  `manual` are both captured; deltas (`session.compaction.delta`) are ignored. Native auto-compaction
  is on by default (`compaction.auto: true`, `keep.tokens: 15000`, `background: true`) and remains
  the backstop if plugin compaction times out/fails.
- **Instruction updates append system messages** to the conversation (`session.instructions.updated`
  → `type:"system"` message); entries put before the first execution are baked into the initial
  system block, later ones are picked up by the cached block after a compaction epoch/prompt rebuild.
  Hence digest/identity are written diff-only. Instruction entry keys match `^[a-z0-9][a-z0-9._-]*$`
  (e.g. `bot.identity`, `bot.memory`), rendered as `<context key="…">…</context>`.
- **Storage is server-wide but plugin instances are per location** — one leader lease per server
  decides who runs tasks/routines and auto-captures; the lease is best-effort (narrow race between
  instances in the same server process), not hard mutual exclusion. Memory is per server (no
  cross-server sync).
- **No Desktop in the dev environment** — the GUI was typechecked against 2.6.6 types and smoke-tested
  with a mocked host; all live validation is P0.
- **RPC / serve facts:** `POST /api/rpc/bot/<method>` with `{"input": …}` → `{"output": …}`; plugin
  registry is per location, addressed with the `x-opencode-directory` header (GUI: `Server.RpcAsync`
  options `{ server, directory }`); `GET /api/location` returns the server's directory; GUI model
  picker uses `GET /api/model`; `opencode serve` requires Basic auth (`opencode` + logged password).
- **GUI API references** are in `docs/notes/gui-recon.md` (contract 1.22 reference, capability
  table, services, slots, `ui.*` props); server/session facts in `docs/notes/sdk-recon.md` and
  `docs/notes/chat-recon.md`; memory design in `docs/notes/memory-research.md`,
  `docs/notes/memory-design-review.md`, `docs/notes/memory-probe.md`.
- **Node / toolchain:** local checks use Node 26 (`node:test`, type stripping); OpenCode loads the
  TypeScript sources directly. Root devDependency `@opencode/plugin@2.3.2` (server/tui/rpc types);
  `gui/` devDependency `@opencode/plugin@2.6.6` (contract 1.22 GUI types) — keep them separate.

---

## 7. Open questions for the local session

1. **Installed Desktop version:** is it 2.6.x+ (which exact build)? This gates everything in P0.3–P0.13.
2. **Engram mirror now or later?** Keep native-only for now, or build the opt-in HTTP mirror adapter
   (P2.1) in this session? (Native stays authoritative either way.)
3. **Bot permission policy for autonomous runs:** should the `bot` agent get its own allowlist
   (which tools/shell/net without asking), a plugin option, or stay on global permissions with
   documentation? (P1.5)
4. **npm scope/name:** `opencode-bot` is taken on npm — scoped `@cisco-juan/opencode-bot`, another
   scope, or a different name? This affects README install docs and P3.4.
5. **UI language:** English only (current) or add Spanish i18n later? (P2.6)

Possibly also worth deciding while upgrading: whether to move the local OpenCode CLI from 2.3.2 to
2.5+/2.6+ to exercise push notifications and native automations (P1.6, P2.2).

---

## 8. File map & references

```text
opencode-bot/
├─ package.json            opencode-bot@0.3.0; exports . /tui /rpc /gui-experimental; scripts check/test/typecheck
├─ tsconfig.json           strict; includes src + test; noEmit
├─ LICENSE                 MIT
├─ README.md               full product/install/usage/architecture/limits reference (47 KB)
├─ examples/opencode.jsonc example config with every v0.3 option and comments
├─ docs/
│  ├─ research.md          Dec 2026 personal-agent landscape research snapshot
│  ├─ PLAN.md              this handoff plan
│  └─ notes/
│     ├─ sdk-recon.md          OpenCode V2 plugin/session/CLI recon (2.3.2 vs 2.6.6, APIs, events, smoke recipe)
│     ├─ gui-recon.md          Desktop GUI plugin API (contract 1.22): capabilities, services, slots, ui.*, plugins
│     ├─ chat-recon.md         persistent chat/session API recon: prompts, inbox, compaction, instructions, tokens
│     ├─ memory-research.md    persistent memory research and the native-vs-Engram decision
│     ├─ memory-design-review.md  independent design review of the native memory engine
│     └─ memory-probe.md       live probe: compaction.ended payload, instruction entries, 2.3.2 gotchas
├─ src/
│  ├─ index.ts             server plugin: agent `bot`, 4 tools, /bot command, RPC `bot` wiring
│  ├─ rpc.ts               typed RPC contract (BotRpc, 20 methods, memory schemas)
│  ├─ tui.tsx              TUI plugin `opencode.bot.tui` (/bot-status, /bot-tasks, /bot-toggle)
│  └─ bot/                 engine, memory, runtime, store, commands, text, options, prompt, duration, model, types
├─ gui/
│  ├─ plugin.toml          GUI manifest: id opencode-bot, name Bots, version 0.2.0, contract 1.22, capabilities ["server-rpc"]
│  ├─ init.ts              window half: slots, titlebar, command, dialogs, RPC + location routing (1743 lines)
│  ├─ package.json         opencode-bot-gui@0.2.0 (private), typecheck script, @opencode/plugin 2.6.6
│  └─ tsconfig.json
└─ test/                   12 *.test.ts + helpers.ts → 198 tests (commands, duration, engine, memory, model,
                           options, plugin, prompt, rpc, runtime, store, text)
```

**References:** [`README.md`](../README.md) (features, install, `/bot` commands, tools, TUI, options,
RPC API, persistent chat/compaction, memory, multi-server, models, architecture, limitations) ·
[`docs/research.md`](research.md) (landscape snapshot) · the six notes files in
[`docs/notes/`](notes/) listed above. Each note begins with a "Reference notes from the dev session —
2026-12-20" header and is otherwise unchanged; no credential values were present to redact.
