> Reference notes from the dev session — 2026-12-20. Source: /tmp/opencode/memory-verify/PROBE_REPORT.md (dev-environment paths may not exist locally).

# Probe report: OpenCode 2.3.2 compaction events and session instruction entries

Date: 2026-12-20. Work dir: `/tmp/opencode/memory-verify`. No files under `/root/dev` or
`~/.config/opencode` were modified; no user service was touched. All processes were killed at the end.

## Result summary

| Check | Result |
|---|---|
| (a) A server plugin on 2.3.2 receives `session.compaction.ended` with summary text | **PASS** |
| (b) `data.sessionID`, `data.reason`, `data.text` fields confirmed | **PASS** |
| (c) `ctx.session.instructions.entry.put` works + readable via API | **PASS** |
| (d) Gotchas | see below (not a pass/fail gate) |

Installed CLI: `opencode v2.3.2` (`/root/.nvm/versions/node/v26.13.1/bin/opencode`), Node v26.13.1.
Model used: `opencode/big-pickle` (cost 0, no credentials needed; all sessions cost 0).
The probe used an isolated project `/tmp/opencode/memory-verify/probe-project` with fresh
`HOME` / `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CACHE_HOME` under
`/tmp/opencode/memory-verify/{home,config,data,state,cache}`, and `opencode serve` on random port
**46035** (not the systemd background service on 49374).

## Setup files and server

`probe-project/opencode.json`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "model": "opencode/big-pickle",
  "plugins": ["./bot"]
}
```

`probe-project/bot/index.ts` (server plugin, `id: "probe"`):
- Defines RPC `probe` with methods `ping` and `setInstruction` (`Rpc.define({ id: "probe", ... })`,
  `ctx.rpc.register(...)`).
- Subscribes with:

  ```ts
  const abort = new AbortController()
  for await (const event of ctx.event.subscribe({ types: TYPES, signal: abort.signal })) {
    appendFileSync("/tmp/opencode/memory-verify/events.log", JSON.stringify(event) + "\n")
    if (event.type === "session.created" && event.data?.sessionID) {
      await ctx.session.instructions.entry.put({
        sessionID: event.data.sessionID,
        key: "bot.memory.auto",
        value: "AUTO-PROBE-MEMORY-MARKER",
      })
    }
  }
  ```

  where `TYPES` included `session.compaction.{started,delta,ended,failed}`,
  `session.execution.{started,succeeded,failed,interrupted}`, `session.idle`, `session.status`,
  `session.created`, `session.instructions.updated`, `session.inbox.*`, `session.step.*`.
- RPC `setInstruction` calls `await ctx.session.instructions.entry.put({ sessionID, key, value })`
  and then `ctx.session.instructions.entry.list({ sessionID })` to read back.
- Also registers `ctx.session.hook("context", ...)` and `ctx.session.hook("compaction", ...)` to
  log the outgoing `request.system` parts (including `metadata.experimental.instructions`).
- The full plugin is saved at `/tmp/opencode/memory-verify/probe-project/bot/index.ts`.

Server start (detached with `setsid` so it survived across probe commands):

```bash
cd /tmp/opencode/memory-verify/probe-project
PORT=46035
setsid env HOME=/tmp/opencode/memory-verify/home \
  XDG_CONFIG_HOME=/tmp/opencode/memory-verify/config \
  XDG_DATA_HOME=/tmp/opencode/memory-verify/data \
  XDG_STATE_HOME=/tmp/opencode/memory-verify/state \
  XDG_CACHE_HOME=/tmp/opencode/memory-verify/cache \
  opencode serve --hostname 127.0.0.1 --port "$PORT" --print-logs --log-level info \
  < /dev/null > /tmp/opencode/memory-verify/server.log 2>&1 &
```

Server log printed `server password <random>`; every request used HTTP Basic
`-u "opencode:<password>"` (the server rejects unauthenticated requests with 401).
The real OpenAPI document is `GET /openapi.json` (458 KiB); `/docs/openapi.json` returns the web-app
HTML (200 but not JSON). The project plugin loaded from `plugins: ["./bot"]` (root `index.ts`, no
`package.json` needed); edits hot-reload via the file watcher, and `POST /api/location/reload` returns 204
and restarts the location/plugin.

## Exact routes, bodies, responses

```text
POST /api/session
body: {"title":"probe","model":{"providerID":"opencode","id":"big-pickle"}}
-> 200 {"data":{"id":"ses_d6a78fa7affedZBwCRE9G6oa7p","projectID":"ce654890ca6af690c1abdcf8621533271d2f78ea","model":{"id":"big-pickle","providerID":"opencode","variant":"default"},"cost":0,...}}
```

```text
POST /api/session/ses_d6a78fa7affedZBwCRE9G6oa7p/prompt
body: {"text":"Remember that my favorite color is blue. Reply with OK.","delivery":"queue"}
-> 200 {"data":{"id":"msg_295870c6d001DNo9FaO9JZLFNN","sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","time":{"created":1797804985456},"type":"user","payload":{"text":"Remember that my favorite color is blue. Reply with OK."},"delivery":"queue"}}
```

```text
POST /api/session/ses_d6a78fa7affedZBwCRE9G6oa7p/compact
body: {"delivery":"queue"}
-> 200 {"data":{"id":"msg_295872d9b001uZ0WRJmZOuN9Z6","sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","time":{"created":1797804993949},"type":"compaction","payload":{},"delivery":"queue"}}
```

Route found from OpenAPI `/openapi.json` and client 2.3.2:
`POST /api/session/{sessionID}/compact` with body schema `{ id?: Session.Message.ID, delivery?: "steer"|"queue" }`.
A manual compaction with `{"delivery":"queue"}` took ~14.2 s (started created 1797804993959, ended created
1797805008123) because it made a model summary call on `opencode/big-pickle`.

```text
POST /api/rpc/probe/setInstruction
body: {"input":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","key":"bot.memory","value":"PROBE-MEMORY-MARKER"}}
-> 200 {"output":{"ok":true,"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","key":"bot.memory"}}

GET /api/experimental/session/ses_d6a78fa7affedZBwCRE9G6oa7p/instructions/entries
-> 200 {"data":[{"key":"bot.memory","value":"PROBE-MEMORY-MARKER"},{"key":"bot.memory.auto","value":"AUTO-PROBE-MEMORY-MARKER"}]}
   (after adding a third test key, the same GET returned all 3 entries)
```

Note the RPC response wrapper is `{"output": ...}` (not `{"data": ...}`); the client 2.3.2 RPC path is
`POST /api/rpc/{rpcID}/{method}` with optional query `location[directory]=...`. With the server's default
location (cwd = probe-project) the query was omitted and it worked.
The HTTP instructions routes are under `/api/experimental/session/{sessionID}/instructions/entries` and
`.../entries/{key}` (PUT body `{"value": ...}`, 204), not under `/api/session/...`.

## Verbatim compaction event JSON (from plugin log `events.log`)

First manual compaction — `session.compaction.started`:

```json
{"id":"evt_295872da7002fDiI0IuIqvPigR","created":1797804993959,"type":"session.compaction.started","durable":{"aggregateID":"ses_d6a78fa7affedZBwCRE9G6oa7p","seq":17,"version":1},"location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","reason":"manual","inputID":"msg_295872d9b001uZ0WRJmZOuN9Z6"}}
```

One `session.compaction.delta` chunk (there were many; ephemeral, no `durable` field):

```json
{"id":"evt_29587626b001PzLcTYaUIYwUvq","created":1797805007467,"type":"session.compaction.delta","location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","text":"## Objective\n"}}
```

`session.compaction.ended`:

```json
{"id":"evt_2958764fb001lKtAOWUeU0SNla","created":1797805008123,"type":"session.compaction.ended","durable":{"aggregateID":"ses_d6a78fa7affedZBwCRE9G6oa7p","seq":19,"version":1},"location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","reason":"manual","model":{"id":"big-pickle","providerID":"opencode","variant":"default"},"text":"## Objective\n- User asked the assistant to remember that their favorite color is blue and reply with \"OK\".\n\n## Requirements\n- Remember that the user's favorite color is blue.\n- Reply with \"OK\".\n\n## Decisions\n- (none)\n\n## Work State\n### Completed\n- Assistant replied with \"OK\".\n\n### Active\n- (none)\n\n### Blocked\n- (none)\n\n## Next Move\n1. (none)\n\n## Relevant Files\n- (none)\n\n## Important Context\n- User stated their favorite color is blue.","cost":0,"tokens":{"input":770,"output":118,"reasoning":708,"cache":{"read":4608,"write":0}}}}
```

Fields observed:
- Envelope keys on started/ended: `id`, `created`, `type`, `durable` (`aggregateID`, `seq`, `version`),
  `location` (`directory`), `data`.
- `session.compaction.started.data`: `{ sessionID, reason, inputID }` (`reason:"manual"`, `inputID` =
  the compaction inbox message ID).
- `session.compaction.delta.data`: `{ sessionID, text }` (streaming fragments of the summary).
- `session.compaction.ended.data`: `{ sessionID, reason, model, text, cost, tokens }`:
  - `sessionID`: `"ses_d6a78fa7affedZBwCRE9G6oa7p"`
  - `reason`: `"manual"`
  - `model`: `{"id":"big-pickle","providerID":"opencode","variant":"default"}`
  - `text`: non-empty Markdown summary, **437 characters** (first compaction;
    second compaction text was 629 characters)
  - `cost`: `0`; `tokens`: `{"input":770,"output":118,"reasoning":708,"cache":{"read":4608,"write":0}}`
  - `native` was absent in both observed ended events.
- Other compaction events seen: `session.compaction.started`, many
  `session.compaction.delta`, `session.compaction.ended`. No `session.compaction.failed` occurred.
- `session.compaction.ended` arrived **before** `session.execution.succeeded`; sequence for a manual
  compaction was: `session.inbox.enqueued` (item type compaction) → `session.execution.started` →
  `session.inbox.delivered` → `session.compaction.started` → deltas → `session.compaction.ended` →
  `session.execution.succeeded`.

First summary text (exact `data.text`):

```markdown
## Objective
- User asked the assistant to remember that their favorite color is blue and reply with "OK".

## Requirements
- Remember that the user's favorite color is blue.
- Reply with "OK".

## Decisions
- (none)

## Work State
### Completed
- Assistant replied with "OK".

### Active
- (none)

### Blocked
- (none)

## Next Move
1. (none)

## Relevant Files
- (none)

## Important Context
- User stated their favorite color is blue.
```

Second manual compaction summary text length was 629; its `data` keys were the
same (`sessionID, reason, model, text, cost, tokens`), and `reason` was `"manual"`.
Only manual compaction was exercised; the schema lists `reason` as `"auto" | "manual"`, and we did not
trigger automatic context-overflow compaction.

## Instruction entry evidence

Plugin auto-put on `session.created`:
- Event received: `{"type":"session.created",... "data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p",...}}`.
- Plugin called `ctx.session.instructions.entry.put({ sessionID, key: "bot.memory.auto", value: "AUTO-PROBE-MEMORY-MARKER" })`;
  runtime log recorded `auto instruction put ok sessionID=ses_d6a78fa7affedZBwCRE9G6oa7p`.
- Initial `session.instructions.updated` event (first execution) included the hash key
  `api/bot.memory.auto`:

```json
{"id":"evt_295870c90001Ul6R4Cy93gs7CD","created":1797804985489,"metadata":{"instructions":{"initial":true}},"type":"session.instructions.updated","durable":{"aggregateID":"ses_d6a78fa7affedZBwCRE9G6oa7p","seq":3,"version":2},"location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","delta":{"core/codemode":"6da984375e969a2e713ef39140c6cb17b5c01d43a175e4d6f28960bf2df6b77c","core/skill-guidance":"8394362d28c82fa4d13c7a9f5568c05680f6687e07db8f426a0e3c92f3027dc9","core/date":"404138aafac9cbe0a3eff62f1c265d58f8ceda5fff39ccc4fa29b9f00e65e89e","core/environment":"13f6e929fdbe8f6eec45646f05cd3066af74ec049f83b166e89e223d23cfb004","api/bot.memory.auto":"e3bce58a941684d7133c3dc1704ec6d91ff20e9689512ceaae1b2b42e9f3b764"}}}
```

RPC-triggered put (`bot.memory`):
- `POST /api/rpc/probe/setInstruction` returned `{"output":{"ok":true,...}}`.
- `GET /api/experimental/session/{sessionID}/instructions/entries` returned:
  `{"data":[{"key":"bot.memory","value":"PROBE-MEMORY-MARKER"},{"key":"bot.memory.auto","value":"AUTO-PROBE-MEMORY-MARKER"}]}`.
- The next execution emitted `session.instructions.updated` with the rendered block in `data.text`
  (`key` in event is prefixed `api/`):

```json
{"id":"evt_29587aa0a001o2RLhAgvAwnnjc","created":1797805025802,"type":"session.instructions.updated","durable":{"aggregateID":"ses_d6a78fa7affedZBwCRE9G6oa7p","seq":23,"version":2},"location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","delta":{"api/bot.memory":"8ac7735c03e276ac12605d8e593fcf5e2a351a11cfe5be4f7efcdf52076534fb"},"text":"<context key=\"bot.memory\">\nPROBE-MEMORY-MARKER\n</context>"}}
```

- A later test entry (`bot.memory.lagtest` = `LAGTEST-MARKER`) also produced:

```json
{"id":"evt_295884af1001jU227j3pOizjSN","created":1797805066993,"type":"session.instructions.updated","durable":{"aggregateID":"ses_d6a78fa7affedZBwCRE9G6oa7p","seq":55,"version":2},"location":{"directory":"/tmp/opencode/memory-verify/probe-project"},"data":{"sessionID":"ses_d6a78fa7affedZBwCRE9G6oa7p","delta":{"api/bot.memory.lagtest":"da4213892fb17681de42c2c9b0f5f8fedf7a90f90472dac15d3122202d9bf2f9"},"text":"<context key=\"bot.memory.lagtest\">\nLAGTEST-MARKER\n</context>"}}
```

Rendering into session context (confirmed via a `ctx.session.hook("context", ...)` probe and
`GET /api/session/{sessionID}/context` + `GET /api/session/{sessionID}/message`):
- The system request part carries `metadata.experimental.instructions` with an array of `{key, text}`
  where API entries are named `api/<key>`. On the prompt after the manual compaction, the system part
  metadata keys were: `core/codemode, core/skill-guidance, core/date, core/environment, api/bot.memory, api/bot.memory.auto`; its
  text length was 7541 and its tail was:

  ```text
  fer /tmp/opencode over generic system temporary directories such as /tmp; it is pre-created and approved for external access.
</env>

<context key="bot.memory">
PROBE-MEMORY-MARKER
</context>

<context key="bot.memory.auto">
AUTO-PROBE-MEMORY-MARKER
</context>
  ```

- API instruction blocks in that request's metadata:
  `[{"key":"api/bot.memory","text":"<context key=\"bot.memory\">\nPROBE-MEMORY-MARKER\n</context>"},{"key":"api/bot.memory.auto","text":"<context key=\"bot.memory.auto\">\nAUTO-PROBE-MEMORY-MARKER\n</context>"}]`

- `session.instructions.updated` with non-empty `data.text` is projected by 2.3.2 into a conversation
  `type:"system"` message (visible in `GET /api/session/{sessionID}/context`):
  `description: "Instructions updated: api/bot.memory.lagtest"`, `instructionSources:["api/bot.memory.lagtest"]`,
  `text: "<context key=\"bot.memory.lagtest\">\nLAGTEST-MARKER\n</context>"`.
  This is how post-initial instruction entry changes reach the model conversation; the cached initial
  system instruction block uses the initial snapshot (after the next compaction epoch it also included
  `api/bot.memory` — observed in the `hook.context.system` on the prompt following compaction #2).
- Key/value schema: `InstructionEntry.Key` pattern `^[a-z0-9][a-z0-9._-]*$`; `value` is arbitrary JSON
  rendered as raw string if string, otherwise `JSON.stringify(value, null, 2)`, wrapped as
  `<context key="<key>">...</context>`. `put` returns 204; `list` returns `{key,value}[]` without the
  `api/` prefix.

## Gotchas / unexpected behaviors (d)

1. **`session.idle` was never received on 2.3.2 in this run.** Neither the plugin subscription (with
   `session.idle` and `session.status` in `types`) nor a raw `GET /api/event` SSE listener saw any
   `session.idle` or `session.status` event across 7 prompts and 2 compactions, even though the schema
   defines them, `GET /api/session/{id}` showed `time.idle` / `outcome:"succeeded"`, and
   `GET /api/session/{id}/context` contained `type:"idle"` messages and `session.execution.succeeded`
   events were delivered. Do not rely on `session.idle` for bot memory completion on 2.3.2; use
   `session.execution.succeeded|failed|interrupted`, `GET /api/session/{id}` (`time.idle`/`outcome`),
   or `POST /api/experimental/session/{id}/wait` (204).
2. **Auth:** `opencode serve` requires HTTP Basic auth (`username: opencode`, password printed on
   startup in the log: `server password ...`); unauthenticated `/api/*` returns 401 JSON. Parse/use the
   password. `/docs/openapi.json` returns the HTML app; the real schema is `/openapi.json`.
3. **RPC envelope:** `POST /api/rpc/{rpcID}/{method}` returns `{"output": ...}`, not `{"data": ...}`.
4. **Instructions routes location:** entries live under `/api/experimental/session/{sessionID}/instructions/entries`
   (GET/PUT/DELETE), not `/api/session/...`; plugin `ctx.session.instructions.entry.put` works and
   returns before the conversation's `session.instructions.updated` event is emitted at the next
   execution/prepare.
5. **Compaction delta noise:** subscribing to `session.compaction.*` delivers many ephemeral
   `session.compaction.delta` chunks (31+ in the first run) with `data.text` fragments; the full summary
   is on `session.compaction.ended.data.text`. If the bot memory hook only needs the summary, it can
   ignore deltas (but must still keep up with the stream; the plugin log wrote all of them).
6. **Compaction is a model call (~14 s for a short session)** and emits `reason:"manual"` for
   `POST .../compact`. `data.inputID` is on `started`, not `ended`; `ended` includes `model`, `cost`,
   `tokens`, optional `native` (absent here).
7. **Instruction rendering timing:** entries created before the initial execution (e.g. from
   `session.created`) are baked into the initial system-part instruction block. Entries put later are
   stored immediately (readable by GET) and announced via `session.instructions.updated` (with rendered
   `data.text`), and 2.3.2 appends that update as a `type:"system"` message in the conversation; the
   cached system instruction block had `api/bot.memory` only after a later compaction epoch/prompt
   rebuild. The model did answer `"blue"` after compaction (summary preserved the fact) and the
   system-message mechanism delivered later entries.
8. **Plugin event delivery:** plugin `ctx.event.subscribe({ types })` works and did not deliver
   `server.connected` (raw client SSE did include `server.connected`). `session.execution.*` events have
   no `location` field; `session.created`, compaction events, instructions events include `location`.
9. **Project-local loading:** `opencode.json` key is `"plugins": ["./bot"]`; root `index.ts` with
   `import { Plugin } from "@opencode/plugin"` and `import { Rpc } from "@opencode/plugin/rpc"` loads
   cleanly without local `node_modules`. Editing the file hot-reloaded the plugin (cleanup + setup logged);
   `POST /api/location/reload` also reloaded it (204).

## Cleanup verification

- Killed the detached `opencode serve --hostname 127.0.0.1 --port 46035` process and the raw SSE
  `curl` listener; `ps` shows no related process, and a TCP connect to port 46035 returns
  `ECONNREFUSED`.
- The pre-existing systemd `opencode.service` (PID 1344585) stayed `active`; it was never signaled.
- `~/.config/opencode` snapshot (filenames/sizes/mtimes) before vs after: **identical**
  (`diff -u before_config_snapshot.txt after_config_snapshot.txt` produced no differences).
  `sha256sum` unchanged: `opencode.json` `2e799197...`, `service.json` `c947092c...`.
- No files created/modified under `/root/dev` by the probe. All probe state lives under
  `/tmp/opencode/memory-verify/` (isolated `home`, `config`, `data`, `state`, `cache`,
  `probe-project`, logs).
- Probe artifacts kept for inspection: `events.log` (full plugin event log incl. all compaction deltas),
  `server.log`, `probe-runtime.log`, `openapi2.json`, `create_session.out`, `compact_response.out`,
  `rpc_set.out`, `instructions_get.out`, `context.out`, `messages_final.json`, `sse.log`.
