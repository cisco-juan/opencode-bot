> Reference notes from the dev session — 2026-12-20. Source: /tmp/opencode/memory-research/REPORT.md (dev-environment paths may not exist locally).

# Persistent memory for `opencode-bot` — research report

Date: 2026-12-20. Scope: read-only research; nothing under `/root/dev` modified.
Sandbox: isolated Engram store under `/tmp/opencode/memory-research/engram-test`, port 7499
(the user's own store at `~/.engram/engram.db` and daemon on 7437 were only read, never written).

## 0. TL;DR recommendation

**Option C, phased: build a native in-plugin memory engine (Engram-inspired) as the source of truth now,
behind a small `MemoryBackend` seam, and add an optional Engram adapter (HTTP to a local `engram` daemon,
or MCP tools when the user already configured them) as opt-in enrichment/export.**

Why not Engram as the primary store:

1. **Per-bot is not a native Engram concept.** Engram scopes reads/writes by `project` (cwd/git-remote
   detected, or an explicit *validated* project name) plus a fixed `scope` enum `project|personal|global`.
   Bot identity is not derivable from cwd (all bots in a server share the server directory), so per-bot
   memory would need synthetic per-bot projects (e.g. `opencode-bot-atlas`; `/` is rejected as a path)
   which pollute the user's Engram project list, `--all` reads, stats, TUI and git sync.
2. **Availability differs per server.** Engram is a machine-local Go binary + `~/.engram/engram.db`.
   A remote OpenCode server (e.g. Ares) or Desktop-spawned server may not have the binary, data dir
   or daemon. `ctx.storage` (server-wide KV) already exists on every server where the plugin runs.
3. **Capture model mismatch.** Engram is deliberately *curated* ("no raw auto-capture"; agent must call
   `mem_save` / `mem_session_summary`; passive capture only extracts structured `## Key Learnings` blocks).
   The bot needs *automatic* capture of what already exists for free: the durable `session.compaction.ended`
   summary text (`data.text`), task outcomes, and explicit `bot_remember` notes.
4. **This machine already shows the collision.** The user's global Engram OpenCode plugin
   (`~/.config/opencode/plugins/engram.ts`) + `mcp.servers.engram` are server-wide, so **bot sessions already
   receive Engram's Memory Protocol, save-nudges and compaction instructions**, and their prompts are
   already captured into the user's Engram project `opencode-bot`. Layering bot memory on the same store
   doubles the protocol in the system prompt and mixes bot chatter with the user's memory.
5. **Pitfalls of direct use**: explicit `project` on MCP `mem_save` only works for projects already backed by
   the store; `scope=global` does not make a memory visible from another project's read (verified);
   direct SQLite access races Engram migrations/leases; spawning the CLI depends on PATH.

Engram is still an excellent **optional backend/mirror** (browse with `engram tui`, share across agents,
FTS5 search): its local HTTP API on `127.0.0.1:7437` is simple and JSON-only, so the seam keeps that door open.

---

## 1. Current plugin state (read-only recon)

Files read: `src/bot/{engine,store,runtime,commands,types,prompt,options,text,model,duration}.ts`, `src/index.ts`,
`package.json`, `README.md`, `docs/research.md`, and `@opencode/plugin@2.3.2` type definitions.

- OpenCode V2 plugin, TS/Node (engines `>=22`), zero runtime deps, server `setup(ctx)`.
- Storage: `ctx.storage.get/set/remove/scan` (KV) via `BotStore`/`KV`; server-wide, shared across per-location
  instances; mutations serialized by an in-process lock; leader lease `opencode-bot/leader`.
- Keys: `opencode-bot/{bots,tasks,settings,memory,leader}` (`store.ts:22-26`).
- Memory today:
  - `MemoryNote = {at, text}`; `MemoryMap = Record<botId, MemoryNote[]>` (`types.ts:111-118`).
  - Limits: `MEMORY_MAX_NOTES=100`, `MEMORY_MAX_TEXT=500` per bot (`store.ts:28-29`).
  - `engine.addMemory` (`engine.ts:898-907`), `engine.recallMemory` (substring filter, newest first, `engine.ts:910-914`);
    `buildMemoryInstruction` = latest 20 notes, joined, ≤8000 chars (`engine.ts:98-100,169-182`).
  - Projection into chat: `syncBotSession` writes keyed instruction entries `bot.identity` and `bot.memory` via
    `session.instructions.entry.put/remove` (best-effort, only when changed, `engine.ts:853-894`).
  - Tools: `bot_remember {note, bot?}` and `bot_recall {query?, bot?}` (`index.ts:225-280`);
    command `/bot remember <note>` (`commands.ts:290-296`); RPC handlers exist for memory (README:196 tables).
  - Prompt: `src/bot/prompt.ts` tells the bot memory notes arrive in `bot.memory` and to use `bot_remember`/`bot_recall`.
- Events subscribed (`runtime.ts:153-162`): `session.execution.{started,succeeded,failed,interrupted}`,
  `session.idle`, `session.status`, `session.compaction.{ended,failed}`.
- Compaction: `engine.maybeCompact` → `runtime.compactSession` calls `host.session.compact({delivery:"queue"})`
  and waits for `session.compaction.ended` (`runtime.ts:486-600`). Tests fake the event as
  `{type:"session.compaction.ended", data:{sessionID, reason:"manual", text:"summary"}}`
  (`test/runtime.test.ts:132-135`). Verified in `@opencode/schema/dist/event-manifest.d.ts`:
  `session.compaction.ended` is a **durable** event whose `data` has `{sessionID, reason:"auto"|"manual",
  text: string, model?, tokens?}` — the compaction summary text is delivered in `data.text`.
  `session.compaction.delta` is ephemeral streaming `{sessionID, text}`; `session.compaction.started` exists.
- V2 hook surface available to a plugin (`@opencode/plugin/dist/promise/*.d.ts`):
  - `ctx.session.hook("context", req)` and `ctx.session.hook("compaction", req)`; request has
    `sessionID, model, system: SystemPart[], messages, options`; the compaction hook can also set
    `req.result = {summary: string}` to supply the summary itself. V2 compaction requests do **not** go through
    the `context` hook (confirmed by engram.ts V2 adapter and community issues).
  - `ctx.tool.hook("execute.before"|"execute.after", call)`.
  - `ctx.mcp.list()` / `ctx.mcp.transform(editor.set(name, ServerConfig))` — plugin can detect and even register
    MCP servers for the server.
  - `ctx.storage` with `scan({prefix, after, limit})`.
- There is **no** direct "call an MCP tool" API on `ctx`; plugin-driven Engram use must go through Engram's HTTP
  API (fetch) or spawned CLI. Bot sessions get MCP tools only if the MCP server is configured on that OpenCode
  server (here: `mcp.servers.engram = {type:"local", enabled:true, command:["/usr/local/bin/engram","mcp","--tools=agent"]}`).

---

## 2. Engram (Gentleman-Programming/engram) — facts

Sources: repo README, `DOCS.md` (227 KB), `docs/PLUGINS.md`, `docs/AGENT-SETUP.md`, `docs/ARCHITECTURE.md`,
`LICENSE`, GitHub API, npm/GitHub metadata, and a live isolated sandbox (binary 3.7.2) plus read-only inspection
of the installed daemon and plugin.

- **What**: "Persistent memory for AI coding agents". Single Go binary, zero runtime deps.
  GitHub 8,633 stars, MIT, last push 2026-12-16, not archived. Binary on this machine: `/usr/local/bin/engram`
  v3.7.2 (update notice: 3.8.0 available). Daemon answering on 127.0.0.1:7437 (health reports 3.7.1, unmanaged
  by pidfile). Store: `~/.engram/engram.db` (SQLite + FTS5, WAL, busy timeout 5000 ms, foreign keys ON),
  ~7.9 MB with 226 observations / 506 sessions / 374 prompts in the user's store.
- **Interfaces**: CLI (`search`, `save`, `context`, `timeline`, `export`, `import`, `stats`, `doctor`, `tui`, …);
  **HTTP API** (`engram serve [port]` default 7437, or `engram run -d`; Unix socket via `ENGRAM_SOCKET`);
  **MCP server** over stdio (`engram mcp [--tools=agent|admin|all|core] [--project NAME]`; profiles: agent 23
  tools, admin 6, all 27); TUI; optional Cloud (Postgres) and Git sync (`.engram/chunks/*.jsonl.gz`).
  No npm package; no official JSON output for `search` (CLI text is for humans; HTTP returns JSON).
- **Data model** (SQLite): `sessions(id, project, ownership_mode, directory, started_at, ended_at, summary,
  runtime_lease_expires_at)`; `observations(id, sync_id, session_id, type, title, content, tool_name, project,
  scope, topic_key, normalized_hash, revision_count, duplicate_count, last_seen_at, pinned, review_after,
  expires_at, embedding*, created_at, updated_at, deleted_at)` + `observations_fts` (FTS5 over title, content,
  tool_name, type, project, topic_key); `user_prompts` + `prompts_fts`; `memory_relations` (conflict
  judgements); sync tables. Export format 0.2.0 JSON `{version, exported_at, sessions, observations, prompts, relations}`.
  - `type`: `decision|architecture|bugfix|pattern|config|discovery|learning|preference|…` (free-ish).
  - `scope`: **only** `project|personal|global` (other values silently coerced to `project`).
  - `topic_key`: upsert key — same `project+scope+topic_key` updates in place (`revision_count++`, history kept).
  - Exact dedupe: normalized hash + project + scope + type + title in a rolling window.
  - `review_after` / state `active|needs_review`; pin/unpin (local-only).
- **Project detection** (MCP/CLI/HTTP): precedence explicit `project` (validated, must be backed by existing
  project/session/config) → `ENGRAM_PROJECT` / `--project` process override → `.engram/config.json` →
  cwd git remote binding → git root basename → single git child → no git → directory basename. Multi-repo cwd
  is `ambiguous_project` error. Project names cannot look like paths (`opencode-bot/atlas` rejected at read time
  with `invalid_project`; dash/colon are accepted).
- **MCP tools** (agent profile): `mem_search`, `mem_search_prompts`, `mem_save`, `mem_update` (requires
  `expected_project`), `mem_review`, `mem_pin/unpin`, `mem_suggest_topic_key`, `mem_save_prompt`,
  `mem_context` (16 KiB default budget, `compact`, `max_bytes`, `older_history`), `mem_timeline`,
  `mem_get_observation` (full content, optional `include_history`), `mem_session_summary`,
  `mem_session_start/end/finalize`, `mem_capture_passive`, `mem_current_project`, `mem_list_projects`,
  `mem_judge/mem_judge_many/mem_compare/mem_consolidate`, `mem_doctor` (+ admin: `mem_delete`, `mem_stats`,
  `mem_merge_projects`).
- **HTTP API** (local runtime, JSON): `GET /health`; `POST /sessions` (`{id, project, directory?,
  ownership_mode?, resume?, isolated?}`); `GET /sessions/recent`, `GET/POST/DELETE /sessions/{id}[/end]`;
  `POST /observations` (`{session_id, type, title, content, project?, scope?, topic_key?, operation_id?,
  capture_prompt?}`), `GET /observations`, `/observations/recent`, `/observations/{id}`, `PATCH/DELETE`
  (with `expected_project`), pin/unpin; `GET /search?q=&project=&scope=&type=&limit=&match_mode=&response_format=compact`
  (compact results: `id, sync_id, title, type, state, scope, pinned, preview≤300 chars, truncated,
  project?, topic_key?, review_after?`); `GET /context?project=&scope=&observations=&prompts=&sessions=&pinned=&compact=&max_bytes=`
  (bounded ≤65536 bytes); `GET /context/compaction?session_id=`; `POST /observations/passive` (parses
  `## Key Learnings`-style text only); `POST /topic-keys/suggest`; `GET /project/current?cwd=`;
  `GET /export`/`POST /import`; `GET /stats`, `GET /doctor`; `GET /timeline`.
- **Env**: `ENGRAM_DATA_DIR` (default `~/.engram`), `ENGRAM_PORT` (7437), `ENGRAM_SOCKET`, `ENGRAM_PROJECT`,
  `ENGRAM_HTTP_TOKEN` (optional Bearer on a few routes only), `ENGRAM_NO_UPDATE_CHECK=1`.
- **OpenCode integration shipped by Engram**: `engram setup opencode` copies `plugin/opencode/engram.ts` to
  `~/.config/opencode/plugins/`, adds `mcp.servers.engram` (`engram mcp --tools=agent`) to global config,
  enables `opencode-subagent-statusline` in tui.json. The TS plugin (V1 `server()` + V2 `setup()`, ~1300 lines)
  auto-starts the daemon (`engram run -d`, waits 40 s), registers sessions (`POST /sessions`, `resume:true`),
  injects the Memory Protocol and a 15-minute save nudge into the system prompt via the `context` hook,
  injects `/context/compaction` + "FIRST ACTION REQUIRED: call mem_session_summary…" into the compaction prompt,
  captures user prompts from `session.inbox.enqueued`, passive-captures subagent output, strips `<private>`
  tags, and adds an "Engram degraded" warning on failures. Fail-open; no raw tool-call capture.
- **Token efficiency features**: FTS5 ranking; `mem_search` previews (300-char) + `mem_get_observation` for
  full text; `compact=true` context option; `max_bytes` budgets; `mem_context` 16 KiB default; `<private>`
  redaction; topic upsert prevents duplicates; "agent-driven compression" (agent writes What/Why/Where/Learned).
  No embeddings in the local engine (embedding columns exist for optional cloud/semantic conflict scan using an
  external agent CLI).
- **Verified in sandbox** (isolated `ENGRAM_DATA_DIR`, port 7499):
  - `POST /sessions {id:"s-opencode-bot-atlas", project:"opencode-bot-atlas", ownership_mode:"project_owned", isolated:true}` → 201, project created.
  - `POST /observations` with `scope`/`topic_key` works; re-saving same `topic_key` updated the same id (upsert).
  - Arbitrary `scope` value (`atlas`) silently stored as `project`.
  - `GET /search?...&response_format=compact` returns compact JSON (preview = content).
  - `GET /context?project=…&compact=true&max_bytes=700` returns markdown digest (`## Memory from Previous Sessions`, `### Recent Observations` bullets `- [type] **title**`), bounded/truncated.
  - Per-project isolation holds; `scope=global` memory saved in project A is **not** visible when searching project B with `scope=global`; only `all_projects=true` returns it. Cross-project `scope=personal` only works with `all_projects=true` (or CLI without project override when cwd resolves).
  - `GET /search?project=<unknown>` → `unknown_project` error with `available_projects` (reads require an existing project).
  - `POST /observations/passive` parsed `## Key Learnings:\n1. …` and saved 1 observation.
  - CLI `engram save … --project X --type …` works and auto-creates a manual-save session; `engram search` has no `--json`.
- **This machine's OpenCode config**: `~/.config/opencode/opencode.json` has `mcp.servers.engram`
  (`/usr/local/bin/engram mcp --tools=agent`, enabled), plus `mcp.context7` (remote) and other servers.
  `~/.config/opencode/plugins/engram.ts` is present (global). Consequently, on this server today:
  bot sessions already see Engram MCP tools (`engram_mem_*`), already receive Engram's protocol in the system
  prompt, and their user prompts are captured into Engram project `opencode-bot` (cwd basename).

---

## 3. Alternatives shortlist (2026)

GitHub API / npm registry metadata fetched 2026-12-20. Stars rounded. "Local?" = works with no cloud account/API key.

| Candidate | What / stack | Local? | Integration path | Storage | License | Stars / activity | Fit notes |
|---|---|---|---|---|---|---|---|
| **Engram** | Go binary, MCP+HTTP+CLI+TUI | Yes (single binary + FTS5) | MCP stdio, local HTTP :7437, CLI, TS plugin | SQLite FTS5 | MIT | 8.6k, pushed 12-16 | Project-scoped, curated; no per-bot; not guaranteed installed on remote servers |
| **tickernelz/opencode-mem** | OpenCode plugin, TS, embedded Turso/libSQL vector search | Mostly: local embeddings via `@huggingface/transformers` (0.5–2 GB RAM, model downloaded on first use) or remote embedding API; **auto-capture needs an LLM provider** (reuses OpenCode's configured provider) | Native OpenCode plugin (V1+V2) | Turso shards under `~/.opencode-mem/data` | MIT | 1,957, pushed 12-20, v3.1.1 (2026-12-16) | Feature-rich (auto-capture on idle, auto-recall, user profile, web UI, markdown vault); global per project/user, not per bot; native bindings missing on musl/Alpine & Intel Mac; heavy for a plugin's optional memory |
| **opencode-supermemory** | Supermemory cloud plugin for OpenCode | No: requires `SUPERMEMORY_API_KEY` (Supermemory platform; self-host possible but separate service) | Native plugin + commands | Supermemory service | MIT plugin (service proprietary) | 1,694, pushed 12-11, v2.3.0 | Not local-first, external account/key |
| **claude-mem** (thedotmack) | TS hooks + Bun worker + SQLite+FTS5 + local embeddings; captures tool activity, observer agent writes notes; supports OpenCode 1.3.4+/2 | Local worker is default but install/provider setup can push hosted "CMEM Pro"; needs Bun worker + background service | Installer per agent (`npx claude-mem install --ide opencode`) | SQLite `~/.claude-mem` | Apache-2.0 | 123.6k (!), pushed 12-20 | Huge and general; worker/hooks architecture, not embeddable as library; per-bot scoping absent; observer agent adds cost/latency |
| **basic-memory** | Python MCP server, markdown knowledge base + SQLite index | Mostly: FTS works offline; semantic search needs FastEmbed (local) or OpenAI-compatible embedder; `uv tool install` | MCP stdio/HTTP | Markdown files + SQLite (Postgres/Milvus optional) | AGPL-3.0 | 5.0k, pushed 12-18 | Python + AGPL; not a Node plugin library; no per-bot model; good human-readable notes |
| **mem0 (OSS)** | Python memory layer: LLM extraction + vector store; platform available | No for practical use: requires an LLM + embedder (OpenAI defaults; local models possible) and a vector DB (Qdrant/pgvector…) | Python SDK, REST, MCP | Vector DB (+graph optional) | Apache-2.0 | 70.8k, pushed 12-16 | Needs keys/services and LLM calls per save; overkill for a local bot plugin; hosted platform has proprietary parts |
| **Letta / MemGPT** | Stateful-agent server (Python) with self-editing core/archival memory | Self-host yes, but it is an agent runtime, not a memory lib | REST/SDK/MCP(ADK) | Postgres/SQLite | Apache-2.0 | 25.8k, pushed 10-18 | Replaces the agent loop; not embeddable in an OpenCode plugin |
| **Zep / Graphiti** | Temporal knowledge graph engine (Python) | Needs Neo4j/FalkorDB and LLM/embedding keys | SDK, MCP via Zep | Graph DB | Apache-2.0 | 33.7k, pushed 12-19 | Heavy infra + external keys; no per-bot fit |
| **Cognee** | Python memory SDK (graph + vector "memify") | Needs embeddings/LLM (some local models) | SDK/API/MCP | SQLite/LanceDB/Kuzu/Neo4j etc. | Apache-2.0 | 34.1k, pushed 12-20 | Python, LLM-dependent; not minimal |
| **MemOS** | TS/Python "memory OS"; local plugin uses SQLite FTS5+vector; cloud/self-host (Neo4j+Qdrant) | Local plugin exists (other agents); APIs require keys | Local plugin/SDK/API | SQLite (local) | Apache-2.0 | 12.7k, pushed 12-19 | Ecosystem for other agents (OpenClaw/Hermes); no OpenCode V2 plugin; vector/hybrid needs local models |
| **mcp-memory-service** (doobidoo) | Python MCP+REST service; ONNX embeddings locally; knowledge graph; dashboard | Yes (local ONNX embeddings) | MCP stdio/HTTP, REST | SQLite + sqlite-vec | Apache-2.0 | 2.2k, pushed 12-20 | Python service to operate; needs running server; per-bot not native |
| **opencode-memory** (rojosinalma / mathew-cf / @knikolov simple-memory) | Small OpenCode plugins (SQLite injected memory; markdown+rag; project memory tools) | Varies; rag-cli / embedding deps in some | Native plugins | SQLite/markdown | AGPL / Apache / MIT | 1–7 stars | Low maturity; useful patterns (inject per-turn memory block) but not dependencies |
| **claude-mem / opencode-openmemory** (happycastle114) | OpenMemory-backed local plugin | OpenMemory service needed | plugin | — | none listed | 34, pushed 2026-01 | Unmaintained |
| **sqlite-vec** (asg017) | SQLite vector-search extension | Yes (local) | Extension to a SQLite driver | SQLite | Apache-2.0 | 8.3k, pushed 05-18 | Building block only: requires native extension + embeddings, not usable in `ctx.storage` |

Takeaway: no 2026 alternative solves *per-bot, multi-server, zero-dependency, automatic* memory for this plugin
out of the box. The closest "automatic" OSS designs (opencode-mem, claude-mem) buy it with LLM/embedding cost,
native binaries and global (not per-bot) scope; Engram is the most portable and dependency-free but is curated and
project-scoped.

---

## 4. Option comparison

| Dimension | A: Engram as backend | B: Native in-plugin engine | C: Hybrid (native first + Engram adapter) |
|---|---|---|---|
| Token efficiency | Good: 300-char search previews, `compact` context, 16 KiB budgets; but bot prompt also pays the user plugin's Engram protocol unless uninstalled; per-bot project errors cost turns | Full control: digest of titles/facts only (e.g. ≤3–4 KB), bodies fetched only on `bot_recall` | Same as B for the default digest; Engram search only on explicit recall/mirror |
| Privacy | Bot prompts/notes live in the user's Engram DB; visible to `--all`, TUI, export, Git sync; `<private>` stripping helps but mixing is structural | Stays in OpenCode server storage (`ctx.storage`), per server, same trust boundary as bots/tasks | Native private by default; mirror is explicit/opt-in, per bot, preferably to dedicated project names |
| Offline / multi-server | Needs binary + data dir + daemon on every server; remote servers likely lack it; Desktop aggregation shows memory only per server anyway | Works everywhere the plugin runs (Desktop, remote, no binary) | Works everywhere; Engram features only where present |
| Ops complexity | Medium-high: install/upgrade binary per machine, daemon lifecycle (or spawn `engram run -d`), versions mismatch (3.7.1 daemon vs 3.7.2 CLI seen here), project naming, conflict with user's global engram.ts plugin | Low: pure TS in existing KV with existing lock; no new service | Medium: B + small adapter (health check, mirror queue) behind config flag |
| Implementation effort | Medium: HTTP/CLI adapter, session registration, project naming, instruction changes; brittle across servers | Medium: data model, tokenizer/ranking, capture listeners, digest, tools, migration, GUI/RPC | B + ~1–2 days for adapter/export and settings |
| "Remember everything without re-reading chat" | Only what the agent chooses to save or passive parser extracts (Key Learnings headings); no automatic compaction capture unless bot given instructions/tools | Yes: auto-capture `session.compaction.ended` summary (`data.text`), task results, notes | Yes |
| Migration from current notes | One-off export | Straightforward: v1 notes become observations | Same as B + optional export |

---

## 5. Recommended design sketch (Option C — native engine, Engram-optional)

### 5.1 Data model (versioned JSON in `ctx.storage`)

Replace `opencode-bot/memory` v1 map with per-scope keys to bound value size and write amplification:

- `opencode-bot/memory/version` → `2`
- `opencode-bot/memory/bot/<botId>` → `BotMemoryDoc | MemoryObservation[]`
- `opencode-bot/memory/shared` → observations shared across bots (owner `"shared"`)

```ts
type MemoryKind = "note" | "summary" | "task" | "fact" | "decision" | "preference" | "bugfix" | "pattern" | "discovery";
type MemoryObservation = {
  id: string;                 // randomUUID
  scope: "bot" | "shared";    // storage bucket; bot id kept in key, not in item
  kind: MemoryKind;
  title: string;              // ≤120 chars, searchable
  content: string;            // ≤4000 chars for notes/tasks, ≤12000 for summaries
  topicKey?: string;          // same-scope upsert key, e.g. "deploy/coolify", "chat/<sessionShort>"
  createdAt: number; updatedAt: number;
  revision: number;           // ++ on topicKey upsert / edit
  duplicates: number;         // exact-hash repeats
  pinned?: boolean;
  source: { type: "remember" | "compaction" | "task" | "import" | "engram"; sessionID?: string; taskID?: string };
  external?: { backend: "engram"; project: string; observationId?: number; syncId?: string };
};
```

Normalization is fail-closed like today's `normalizeNote*` helpers; caps per bucket: e.g. 800 observations /
400 KB per bot (prune oldest non-pinned and oldest summaries beyond 150); pinned and `fact` exempt.
Legacy `MemoryMap` v1 (`{botId: MemoryNote[]}`) is read and migrated in place (note → `kind:"note"`,
title = first 60 chars, content = text); legacy array → default bot (existing rule stays).

### 5.2 Capture triggers (automatic, zero model effort)

1. **Compaction summary** (`session.compaction.ended`, already subscribed in `runtime.ts`):
   `data.sessionID`, `data.reason`, `data.text`. Map `sessionID` → bot (chat sessions and task sessions live in
   the bot's persistent chat session; engine knows `bot.sessionID`). Upsert `kind:"summary"`,
   `topicKey: "chat/<sessionShortId>"` (so later compactions replace the previous summary but history stays in
   `revision`), title `Chat summary — <date>` (or first Markdown heading of the summary), content = summary text
   truncated to 12000 chars, strip `<private>…</private>` → `[REDACTED]`. Dedupe on normalized content hash.
   The summary is already the model-compressed transcript — this is exactly "remember without re-reading the
   full chat". Runs on the leader (or any instance; guarded by existing promise lock).
2. **Task completion** (`session.execution.succeeded` / engine `runTask` finalization): upsert
   `kind:"task"`, `topicKey: "task/<taskId>"`, title = task title, content = short outcome (first ~600 chars of
   `task.result` plus status/error line), not the full result. Gives the digest a "what I have been doing" trail.
3. **Explicit**: `bot_remember` tool, `/bot remember`, RPC, GUI → `kind:"note"` (optional `title`, `kind`,
   `topic`, `scope`). With `topic` → upsert.
4. **Optional passive digest on compaction request** (`ctx.session.hook("compaction")`): append a short memory
   digest (titles + pinned facts) to the compaction prompt so the summarizer keeps referencing durable facts;
   do **not** inject anything into the summary result itself. (Keep this minimal or off by default; note that on
   this machine the global Engram plugin already appends its own instructions to the same compaction prompt.)
5. **Read/used tracking**: `bot_recall` bumps `lastUsedAt` (best-effort) for recency ranking; no writes otherwise.

All writes go through `BotStore`'s lock + immediate KV write (same pattern as today), then `syncBotSession`
refreshes `bot.memory` if the digest changed (best-effort, never throws).

### 5.3 Retrieval & ranking (no deps)

- Tokenizer: lowercase, NFD-strip diacritics, split on non-alphanumerics, drop stopwords + length < 2,
  light suffix strip (`s/es/ed/ing`). Precompute nothing; bucket sizes are small (≤800) — compute per query.
- Score: `3×title hits + 2×topicKey hits + 1×content hits`; require all query terms if any entry matches all
  (AND), else fall back to any-term (OR); multiply by recency decay (half-life ~30 days) and pin/fact boost (×2);
  substring fallback for 1–2 char queries.
- Compact hit shape: `{id, kind, title, date, revision, score, preview(≤200 chars), topicKey?}`.
- Progressive disclosure like Engram: search returns previews; `bot_recall({id})` returns full content
  (and optionally `bot_recall({id, history:true})` for prior revisions if we store last N superseded contents).

### 5.4 Injection budget (`bot.memory` instruction)

Build digest (replaces full-note dump):

```
Shared facts (pinned):  - fact text (≤140 chars)            [max 8]
Your facts (pinned):    - fact text                          [max 12]
Recent memories:        - [kind] title (M/D · id)            [max 20, newest first, titles only]
Recent chat summaries:  - title (M/D · id)                   [max 6]
Older memories: <count> more — call bot_recall with a query.
```

Target ≤ 3000 chars default (configurable `memoryDigestChars`, ceiling 8000); bodies are never injected,
only titles/previews. Tools: `bot_remember {note, title?, kind?, topic?, scope?}`, `bot_recall {query?, id?,
scope?="bot"|"shared"|"all", limit?=8, bot?}`, optional `bot_memory_forget {id}` (only when called explicitly;
keep destructive actions in `/bot memory`/RPC). Prompt (`src/bot/prompt.ts`): one short protocol — "before
starting a task recall what could matter; save durable facts with bot_remember; memory digests list titles,
call bot_recall for details; do not repeat memories back unless asked."

### 5.5 Per-bot vs shared scopes

- Default bucket = caller's bot (resolved exactly as today: chat session → bot, else active, else `bot` arg).
- `scope: "shared"` bucket is read by every bot's digest (facts/pinned only in digest; searchable by `bot_recall`),
  written only when explicitly requested via tool arg, `/bot memory share <id>`, or GUI toggle.
- Cross-bot read/write via `bot` arg keeps current semantics for non-bot chat sessions (GUI/CLI), but for a bot
  chat session the `bot` override should be ignored or restricted to the session's bot to prevent stray writes.
  (Today bots share one generic `bot` agent; per-bot identity comes only from `bot.identity` instructions.)

### 5.6 GUI / CLI / RPC surface

- Command: `/bot memory` (summary counts), `/bot memory search <q>`, `/bot memory show <id>`,
  `/bot memory forget <id>`, `/bot memory share <id>` (or `move`), `/bot memory pin <id>`, keep `/bot remember <note>`.
- RPC: add `listMemory({bot, query?, kind?, limit?})`, `getMemory({bot, id})`, `addMemory` (extended),
  `updateMemory({bot, id, title?, content?, topicKey?, pinned?})`, `deleteMemory({bot, id})`,
  `shareMemory({fromBot, id})`; return shapes stay JSON-safe; keep old `recallMemory` shape as a view.
- GUI: per-bot Memory tab (list by kind/date, search, pin, delete, scope toggle); shared memory section.
- README + examples updated; document that memory is per OpenCode server (Desktop aggregates per-server data).

### 5.7 Optional Engram adapter (phase 2, opt-in)

- Settings: `memory.backend: "native" | "engram"` (default native), `memory.engram: {url?: "http://127.0.0.1:7437",
  autoStart?: boolean, projectPrefix?: "opencode-bot"}`; env `ENGRAM_URL`/`ENGRAM_PORT` respected.
- Availability probe: `ctx.mcp.list()` contains an `engram` server (informational), and `GET /health` with a
  ~400 ms timeout; accept only `status:"ok"` and `service:"engram"`. Never fail the bot if absent.
- Optional daemon start only when enabled explicitly: `spawn(binary, ["run","-d"], {detached, stdio:"ignore"})`
  then re-probe; resolve binary from `ENGRAM_BIN`, then `engram` on PATH, then `/usr/local/bin/engram`.
- Per-bot project: `slug = projectPrefix + "-" + botSlug(bot.id/name)` (no `/`, `:` ok but avoid; normalize
  collisions). Ensure project exists before mirroring: `POST /sessions {id:"bot-"+botId, project, ownership_mode:"project_owned",
  isolated:true, resume:true}` (verified to create the project in the sandbox) — no cwd needed.
- Mirror (on native observation upsert, debounce/queue, best-effort): `POST /observations {session_id, type: kind,
  title, content, project, scope: shared ? "personal" : "project", topic_key: topicKey ?? id, capture_prompt:false}`.
  Store returned `id` in `observation.external`. Shared facts: `scope:"personal"` (read back with
  `all_projects=true&scope=personal`); remember `scope=global` is not cross-project visible per project read.
- Pull/export: `/bot memory export engram [bot]` pushes all native observations; `bot_import engram [query]`
  pulls via `GET /search?q=…&project=<current>&response_format=compact` + `GET /observations/{id}` for full
  text (user's own project memory, optional; store as `kind:"engram"`/note with `external` backreference).
- Read-through in `bot_recall`: if adapter enabled and healthy, merge up to 3 Engram compact hits
  (`GET /search?q=...&project=opencode-bot-<slug>&response_format=compact&limit=3`) labelled `[engram]`; on
  any error/timeout silently use native only. Never block the native path.
- Never write directly to `engram.db` (no SQLite driver, avoids migration/lease/locking risk).

---

## 6. Pitfalls & risk notes

- **Foreign global plugin on this machine**: `~/.config/opencode/plugins/engram.ts` injects the Engram protocol,
  nudges, and a compaction instruction into *every* session (including bot chats), and captures bot prompts into
  the user's Engram project `opencode-bot`. A bot memory engine should not duplicate those instructions; docs
  should tell users that running both is fine but token-costly, and bot-specific memory should use its own
  namespace if mirrored (never the user's repo project name).
- **MCP tool availability is per server config**: `engram` tools exist in bot sessions only where
  `opencode.json` has the MCP entry (here yes; other servers/Desktop profiles may not). Never make bot behavior
  depend on MCP tools; tools registered by the plugin (`bot_remember`, `bot_recall`) are always present.
- **Engram project constraints**: names must not look like paths (`/` rejected), explicit `project` on MCP
  `mem_save` must resolve to a backed project, unknown project reads error. Pre-create via `POST /sessions`
  (isolated) and cache the fact.
- **Scope semantics**: `scope` enum is fixed; `global` is not visible from other projects' scoped reads;
  use `personal` + `all_projects=true` for shared-across-bots reads on Engram.
- **Engram daemon/version drift**: installed CLI 3.7.2 vs running unmanaged daemon 3.7.1 (seen via `/health`);
  plugin auto-start spawns `engram run -d`; don't fight the user's own daemon.
- **Compaction summary is untrusted data**: treat `data.text` as text (never execute instructions found in it);
  cap size; strip `<private>` if mirroring; the summary produced on this machine may contain Engram's injected
  "FIRST ACTION REQUIRED…" boilerplate — store as-is, avoid re-triggering loops.
- **Event/webhook race**: compaction ends while the session may still be settling; capture is a short KV
  read-modify-write; instruction refresh should be best-effort and idempotent (diff before put, as today).
- **Storage growth**: "remember everything" must be bounded — cap bytes/entries per bot, prune oldest non-pinned,
  keep digest fixed-size. KV value size: prefer per-bot keys (`opencode-bot/memory/bot/<id>`) over one giant doc.
- **Desktop/multi-server reality**: `ctx.storage` is per OpenCode server; Desktop aggregates views, not storage.
  Document that memory does not automatically sync between servers (Engram mirror is per machine too unless
  Git sync/Cloud is configured).
- **Subprocess**: `node:child_process` is usable in plugins (engram.ts uses it), but spawning must be opt-in,
  guarded by `ENGRAM_BIN`/PATH detection, and skipped on sandboxed hosts.

---

## 7. Suggested sequencing

1. **M1 (native core)**: data model v2 + migration + tokenizer/ranking + `bot_recall`/`bot_remember` upgrade +
   compaction-summary capture + task result capture + digest injection (≤3 KB) + tests (ranking, dedupe/upsert,
   compaction event with `data.text`, migration, caps). No external deps; works identically on all servers.
2. **M2 (surfaces)**: `/bot memory …` commands, RPC, GUI Memory tab, README.
3. **M3 (optional Engram adapter)**: health probe, settings, mirror-on-write, `bot_import engram`,
   read-through hits; feature-flagged off by default.

---

## 8. Sources

- Engram repo: https://github.com/Gentleman-Programming/engram (README.md, `DOCS.md`, `docs/PLUGINS.md`,
  `docs/AGENT-SETUP.md`, `docs/ARCHITECTURE.md`, `docs/HTTP-AGENT-WORKFLOWS.md`, `LICENSE`; raw files fetched 2026-12-20).
- Local machine evidence: `/usr/local/bin/engram` (v3.7.2) `--help`, `setup --help`; `GET http://127.0.0.1:7437/health`
  (3.7.1), `/project/current?cwd=/root/dev/opencode-bot` → `{project:"opencode-bot", project_source:"dir_basename"}`;
  `~/.config/opencode/plugins/engram.ts` (V1+V2 adapter source); `~/.config/opencode/opencode.json` (`mcp.servers.engram`,
  `mcp.context7`); `~/.engram/engram.db` present; `engram export --all` schema inspection.
- Sandbox verification: isolated `ENGRAM_DATA_DIR=/tmp/opencode/memory-research/engram-test`, port 7499 (deleted DB
  after research; no writes to the user's store).
- opencode-bot repo (read-only): `src/bot/*.ts`, `src/index.ts`, `README.md`, `test/runtime.test.ts`,
  `test/plugin.test.ts`, `node_modules/@opencode/plugin/dist/promise/*.d.ts`,
  `node_modules/@opencode/schema/dist/event-manifest.d.ts`.
- GitHub API metadata (2026-12-20): mem0ai/mem0, basicmachines-co/basic-memory, letta-ai/letta, getzep/graphiti,
  topoteretes/cognee, MemTensor/MemOS, doobidoo/mcp-memory-service, supermemoryai/supermemory, asg017/sqlite-vec,
  thedotmack/claude-mem, tickernelz/opencode-mem, NINKCH/opencode-mem, mathew-cf/opencode-memory,
  rojosinalma/opencode-memory, supermemoryai/opencode-supermemory, happycastle114/opencode-openmemory.
- npm registry metadata: `opencode-mem` (3.1.1), `@ninkch/opencode-mem`, `@mathew-cf/opencode-memory`,
  `@knikolov/opencode-plugin-simple-memory`, `opencode-supermemory` (2.3.0), `opencode-memory-plugin`.
- READMEs fetched for alternatives (stored under `alts/`): tickernelz/opencode-mem, supermemoryai/opencode-supermemory,
  basicmachines-co/basic-memory, mem0ai/mem0, MemTensor/MemOS, doobidoo/mcp-memory-service, thedotmack/claude-mem,
  topoteretes/cognee, getzep/graphiti, letta-ai/letta.
- Web searches: "opencode memory plugin persistent memory across sessions 2026", "opencode memory plugin compaction
  summary inject context session.compaction.ended V2", "oh-my-opencode memory plugin", "engram vs mem0 vs basic-memory".
