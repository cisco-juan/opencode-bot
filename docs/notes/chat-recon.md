> Reference notes from the dev session — 2026-12-20. Source: /tmp/opencode/chat-recon/REPORT.md (dev-environment paths may not exist locally).

# Persistent bot chat session — OpenCode V2 session API recon

Date: 2026-12-20. Work dir: `/tmp/opencode/chat-recon` (nothing under `/root/dev` was modified).
Target: `opencode-bot` on OpenCode CLI v2.3.2 (`@opencode/plugin@2.3.2`, `@opencode/client@2.3.2`),
compatibility notes for npm latest `2.6.6`.

Sources used:
- Installed 2.3.2 types: `/root/dev/opencode-bot/node_modules/@opencode/{plugin,client,schema}`.
- 2.6.6 unpacked packages: `/tmp/opencode/recon/client-2.6.6/package`, `/tmp/opencode/recon/pkg-2.6.6/package`.
- Docs: `https://opencode.ai/docs/compaction.md`, `https://opencode.ai/docs/build/plugins/server.md`,
  `https://opencode.ai/docs/instructions.md`, `https://opencode.ai/docs/config.md`, `https://opencode.ai/llms.txt`.
- Latest OpenAPI (`/tmp/opencode/chat-recon/openapi.json`) for API descriptions; where behavior matters,
  the 2.3.2 implementation was verified from strings embedded in
  `/root/.nvm/versions/node/v26.13.1/lib/node_modules/@opencode/cli/bin/opencode.exe`
  (saved as `/tmp/opencode/chat-recon/exe.strings.txt`, fragments in `frag_*.txt`).
  Note: docs/openapi describe the current/latest server; 2.3.2-specific differences are called out.

---

## 0. TL;DR

- **Compaction** exists on 2.3.2: `ctx.session.compact({ sessionID, id?, delivery? })` ->
  `SessionInboxCompaction`. It only *admits* an inbox item and always wakes the session; it does not wait.
  Default delivery is `"steer"` (runs at the next step boundary, ahead of queued prompts); `"queue"`
  preserves queue order. It works even when `compaction.auto` is `false` and merges with an existing
  pending compaction. Completion is observed via `session.compaction.ended` / `.failed` (+ `ctx.session.wait`
  for idle).
- **Automatic compaction is ON by default** (`compaction.auto: true`, `keep.tokens: 15000`,
  `background: true`, `buffer: "15%"` at least 16k). It runs inside the step loop before a request and
  recovers once from a provider "too long" rejection by compacting and retrying. It can be disabled/configured
  in `opencode.json(c)`.
- **Token measurement on 2.3.2** has no dedicated current-context API. Use:
  - per-step usage `SessionMessageAssistant.tokens?: TokenUsageInfo` in `ctx.session.context()`, and/or
    `session.step.ended` / `session.compaction.ended` events (`tokens`, `cost`);
  - `TokenUsage.total()` sums `input + output + reasoning + cache.read + cache.write`;
  - `SessionInfo.tokens` (from `ctx.session.get`) is **cumulative lifetime tokens**, NOT current context size;
  - model window via `ctx.model.list()` -> `ModelInfo.limit` (`context`, optional `input`, `output`);
    usable window = `min(limit.input ?? limit.context, limit.context)` per docs.
  - `2.6.6` adds client-only `client.experimental.session.contextUsage({ sessionID })` with
    `SessionContextUsageInfo` (`estimatedTotal`, `window.measured/limit`, buckets). It is **absent in 2.3.2**
    (types and server binary both lack it; plugin `ctx.session` in 2.6.6 still does not expose it).
- **Prompting**: `ctx.session.prompt({ sessionID, id?, text, files?, agents?, skills?, metadata?, delivery?, resume? })`
  -> `SessionInboxUser`. No agent/model fields (use `switchAgent`/`switchModel` or create-time options).
  It returns once queued, not when done. On a busy session it is admitted to the durable inbox:
  default `delivery:"steer"` is delivered before the agent's next model call even mid-work; `"queue"`
  waits until the current work finishes, then delivers one queued item at a time. `resume:false` admits
  without waking. `ctx.session.wait({sessionID})` resolves when the runner is idle and includes queued
  work for normal wakes (but can be extended by a new external prompt arriving meanwhile).
- **Instructions entries are available on 2.3.2**:
  `ctx.session.instructions.entry.{put,list,remove}({sessionID,...})`. Keyed durable `<context key="...">`
  blocks appended to session instructions, rendered at next step boundary without queuing a turn; 256 KiB
  JSON value limit. Good for small persistent bot memory.
- **Synthetic**: `ctx.session.synthetic({sessionID, id?, text, description?, metadata?, delivery?, resume?})`
  -> `SessionInboxSynthetic`. The model reads it as user input; persisted in history; starts the agent
  unless `resume:false` or a staged revert; prompt hooks do **not** run for it.
- **Generate**: `ctx.session.generate({sessionID, prompt})` -> `{ text, tokens, cost }` on 2.3.2
  (2.6.6 adds optional `files`/`skills`). It runs transiently over the session's current context/model/agent/
  tools/instructions, does **not** mutate history, counts its tokens/cost toward session totals, and its
  output is not added to history.
- **Recommended MVP**: keep one persistent session ID in `ctx.storage`; serialize bot turns with
  `delivery:"queue"` + `ctx.session.wait`; before each prompt measure usage from last assistant/step tokens
  (or 2.6.6 context usage); if usage >= ~65% of model window or active message count >= N, call
  `ctx.session.compact({sessionID, delivery:"queue", id})`, wait for `session.compaction.ended`/`.failed`
  (timeout + `ctx.session.wait`), then prompt. Fallback to a fresh session seeded with an
  `instructions.entry` memory summary if compaction repeatedly fails; rely on the built-in auto compaction
  and overflow recovery as safety net.

---

## 1. Compaction API

### 1.1 Exact 2.3.2 types

`/root/dev/opencode-bot/node_modules/@opencode/plugin/dist/promise/session.d.ts:210` exposes `compact`
(the 2.3.2 `SessionDomain`, line 210):

```ts
export type SessionDomain = Pick<SessionApi, "list" | "create" | "get" | "remove" | "switchAgent" | "switchModel" | "prompt" | "generate" | "command" | "compact" | "synthetic" | "interrupt" | "update" | "move" | "context"> & Pick<ExperimentalSessionApi, "wait" | "instructions"> & {
    readonly hook: ModelHooks<SessionHooks>;
};
```

Client 2.3.2 generated types (`@opencode/client/dist/promise/generated/types.d.ts:4444` and `:763`):

```ts
export type SessionCompactInput = {
    readonly sessionID: string;
    readonly id?: string | undefined;
    readonly delivery?: ("steer" | "queue") | undefined;
};
export type SessionCompactOutput = {
    data: SessionInboxCompaction;
}["data"];

export type SessionInboxCompaction = {
    id: SessionMessageID;
    sessionID: SessionID;
    time: {
        created: number;
    };
    type: "compaction";
    payload: SessionInboxCompactionPayload; // {}
    delivery: SessionInboxDelivery; // "steer" | "queue"
};
```

Plugin/client call and return (verified by compiling `verify.ts`, see Verification):

```ts
const item = await ctx.session.compact({ sessionID, id: "msg_bot_compact_1", delivery: "queue" })
// item: SessionInboxCompaction
```

2.6.6: `SessionCompactInput`, `SessionCompactOutput`, `SessionInboxCompaction` are **identical**.
2.6.6 adds `credentialID?: CredentialID` to `SessionCompactionEnded.data` and adds `session.form`
to `SessionDomain` + `experimental.step` hook (not relevant to compact).

### 1.2 Semantics (docs + 2.3.2 implementation)

Docs (compaction.md):
- "Request compaction at any time, even for a short history."
- "The `api` command ... response confirms the request was accepted; it does not wait for the summary.
  Follow `session.compaction.*` events to learn when it finishes."
- "Timing | Runs at the next safe point, before prompts that are still waiting."
- "Repeats | Requests made while one is pending merge into it."
- "Automation | Works when `compaction.auto` is `false`."
- "Pass an `id` to make an exact retry idempotent. Reusing that ID for a different request returns a conflict."
- "Compaction is lossy." ... "Earlier messages remain stored even when they are no longer sent to the model."

2.3.2 binary implementation (`frag_compaction_impl.txt`, `frag_loop.txt`, `frag_inbox_impl2.txt`):
- `Session.compact` (`u("Session.compact")`) does:
  - if session has a staged revert, clears it (`if(yH.revert) yield*DI(L,yH)`);
  - `admitCompaction({ id: id ?? new, sessionID, delivery: delivery ?? "steer" })`;
  - **always** `yield* a.wake(sessionID)` — so calling `compact` on an idle session starts an execution.
- `SessionInbox.admitCompaction`: if an inbox compaction already exists for the session it returns that
  existing item (merges repeats); if the same `id` exists as a compaction for the same session it returns it;
  same `id` for a different kind/other session is a conflict (HTTP 409 `ConflictError`).
- `SessionCompaction.compact`:
  - `if (reason !== "manual" && !config.auto) return { status: "skipped" }`;
  - manual (`reason === "manual"`) skips the auto threshold check and runs regardless of `auto:false`;
  - manual compaction is admitted as a `steer` item by default; steer items are ordered by enqueue order
    except a compaction steer item is moved ahead of other steer items (`KL`), so it runs at the next step
    boundary before queued prompts. `delivery:"queue"` puts it in the FIFO queue behind queued items.
  - manual compaction runs inside the session runner as its own execution; the runner publishes
    `session.compaction.started { reason:"manual", inputID }` before summarizing, and `.ended`/`.failed`.
  - empty/short histories can still fail (failed event with `error`); always handle `.failed`.

### 1.3 Event payloads (exact 2.3.2 types)

From `@opencode/client/dist/promise/generated/types.d.ts`:

```ts
// line 2267
export type SessionCompactionStarted = {
    id: EventID;
    created: number;
    metadata?: { [x: string]: any };
    type: "session.compaction.started";
    durable: { aggregateID: string; seq: EventSeq; version: 1 };
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        reason: "auto" | "manual";
        inputID?: SessionMessageID;
    };
};

// line 2566 (non-durable)
export type SessionCompactionDelta = {
    id: EventID;
    created: number;
    metadata?: { [x: string]: any };
    type: "session.compaction.delta";
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        text: string;
    };
};

// line 2286
export type SessionCompactionEnded = {
    id: EventID;
    created: number;
    metadata?: { [x: string]: any };
    type: "session.compaction.ended";
    durable: { aggregateID: string; seq: EventSeq; version: 1 };
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        reason: "auto" | "manual";
        model?: ModelRef;
        // credentialID?: CredentialID;  // 2.6.6 only
        native?: SessionMessageNative1;
        text: string;
        cost?: MoneyUSD;
        tokens?: TokenUsageInfo;
    };
};

// line 2309
export type SessionCompactionFailed = {
    id: EventID;
    created: number;
    metadata?: { [x: string]: any };
    type: "session.compaction.failed";
    durable: { aggregateID: string; seq: EventSeq; version: 1 };
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        reason: "auto" | "manual";
        error: SessionStructuredError;
        inputID?: SessionMessageID;
        cost?: MoneyUSD;
        tokens?: TokenUsageInfo;
    };
};
```

Also relevant:
- Active context contains compaction message variants
  (`types.d.ts:672`, `:1411`, `:850`, union at `:3185`):
  - `SessionMessageCompactionRunning { type:"compaction", status:"running", reason, summary }`
  - `SessionMessageCompactionCompleted { type:"compaction", status:"completed", reason, model?, native?, summary, cost?, tokens? }`
  - `SessionMessageCompactionFailed { type:"compaction", status:"failed", reason, error, cost?, tokens? }`
- `session.usage.recorded` (line 2384) has `source: "title" | "compaction" | "generate"`, `cost`, `tokens`.
- `session.usage.updated` (line 2490) has `sessionID`, `cost`, `tokens` (no `reason`/`source`).
- Session idle/status: `session.status { sessionID, status: SessionStatus }` where
  `SessionStatus = {type:"idle"} | {type:"retry", ...} | {type:"busy"}` (line 447),
  `session.idle { sessionID }` (line 2850), and `session.execution.succeeded/failed/interrupted`
  (lines 1834/1851/1869). `session.execution.*` payloads do **not** include tokens/cost.

### 1.4 How to know compaction finished and session idle

- Subscribe to events **before** calling `compact`; the event stream is live-only (no replay):
  wait for `session.compaction.ended` or `session.compaction.failed` with matching `data.sessionID`
  (optionally match `reason === "manual"` / `inputID` from `.started`). `.delta` carries streamed summary text.
- Then `await ctx.session.wait({ sessionID })` (or wait for `session.idle` / `session.status` idle /
  `session.execution.succeeded`). `wait` returns at once if already idle.
- Robust fallback if events are missed (reconnect/late subscribe): after `wait`, call
  `ctx.session.context({ sessionID })` and inspect the newest `type:"compaction"` message's `status`
  (`completed`/`failed`/`running`), or call `wait` again after `.running`.
- Note `wait` waits for the whole runner, which can include any queued prompts in the same run. If you only
  want compaction, call it while idle and avoid adding prompts until it finishes.

### 1.5 Does OpenCode auto-compact, and can a plugin trigger it while idle?

- **Auto-compaction is enabled by default**:
  - Docs compaction.md: `auto` default `true`; `background` default `true`; `keep.tokens` default `15000`;
    `buffer` default `"15%"` (at least 16k), share of model context window kept free; automatic compaction
    starts at window minus buffer (~85% full); docs config example also shows `compaction.auto: true`.
  - Binary 2.3.2 initial state: `{ auto: true, keep: 15000, background: true }`.
  - Binary 2.3.2 `SessionRunner.runStep` calls `b.compact({ reason:"auto", context, estimate })` before
    the primary model request; if it completes, the step loop restarts (new assistant message). On provider
    "request too long", it calls `b.compact({ reason:"overflow", ... })` and retries once; a second failure
    is returned.
  - `compaction.background` precomputes the summary ahead of the threshold (held in memory; cost incurred
    even if never used; lost on restart). `background` can be disabled in config.
- **Plugin-triggered manual compaction while idle: yes.** `ctx.session.compact` always wakes the session
  and the runner executes the compaction as a manual execution, even when `compaction.auto` is `false`.
  Multiple requests while one is pending merge into the existing pending compaction item.
- **Session identity/history view**: compaction keeps the **same `sessionID`**, title, agent and model.
  It creates a compaction message in the session; earlier messages remain stored but are no longer sent to
  the model. Docs: after compaction the active view is summary + kept recent tail (~`keep.tokens`); the
  request lines with `ctx.session.context({sessionID})` state: "Retrieve the active context messages for a
  session (all messages after the last compaction)." With `keep.tokens` default 15000, the post-compaction
  context is bounded around summary + ~15k recent tokens (plus fixed system/instructions/tools).

---

## 2. Context usage / size measurement

### 2.1 Token and message types (2.3.2)

`@opencode/client/dist/promise/generated/types.d.ts:84`:

```ts
export type TokenUsageInfo = {
    input: number;
    output: number;
    reasoning: number;
    cache: {
        read: number;
        write: number;
    };
};
```

`@opencode/schema/dist/token-usage.js:12` (identical in 2.6.6):

```js
export function total(tokens) {
    return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write;
}
```

`SessionMessageAssistant` (`types.d.ts:3757`):

```ts
export type SessionMessageAssistant = {
    id: SessionMessageID;
    metadata?: { [x: string]: JsonValue };
    time: { created: number; firstToken?: number; streamed?: number; completed?: number };
    type: "assistant";
    agent: AgentID;
    model: ModelRef;
    content: Array<SessionMessageAssistantText | SessionMessageAssistantReasoning | SessionMessageAssistantTool>;
    snapshot?: { start?: SnapshotID; end?: SnapshotID; files?: Array<RelativePath> };
    finish?: "stop" | "length" | "tool-calls" | "content-filter" | "error" | "unknown";
    rawFinish?: string;
    native?: SessionMessageNative;
    cost?: MoneyUSD;
    tokens?: TokenUsageInfo;
    error?: SessionStructuredError;
    retry?: SessionMessageAssistantRetry;
    // credentialID?: CredentialID;  // 2.6.6 only
};
```

`SessionMessageInfo` (`types.d.ts:3850`):

```ts
export type SessionMessageInfo = SessionMessageAgentSelected | SessionMessageModelSelected | SessionMessageLocationSwitched | SessionMessageUser | SessionMessageSynthetic | SessionMessageSystem | SessionMessageSkill | SessionMessageShell | SessionMessageAssistant | SessionMessageCompaction | SessionMessageIdle;
```

Other message variants of interest:
- `SessionMessageSynthetic` (`:648`) `{ id, metadata?, time:{created}, text, description?, type:"synthetic" }`
- `SessionMessageIdle` (`:865`) `{ id, time, type:"idle", outcome:"succeeded"|"failed"|"interrupted", error? }`
- `SessionMessageCompaction*` as above (`:672`, `:1411`, `:850`)

`ctx.session.context({ sessionID })` input/output (`types.d.ts:4468`/`:4471`):

```ts
export type SessionContextInput = { readonly sessionID: string };
export type SessionContextOutput = { data: Array<SessionMessageInfo> }["data"];
```

Call: `const messages: SessionMessageInfo[] = await ctx.session.context({ sessionID })`.
OpenAPI description: "Retrieve the active context messages for a session (all messages after the last
compaction)." In implementation, compaction summary/recent-tail is the active epoch; earlier stored
messages are omitted from this result.

### 2.2 `ctx.session.get` / `SessionInfo`

`types.d.ts:3259` (identical 2.3.2/2.6.6):

```ts
export type SessionInfo = {
    id: SessionID;
    parentID?: SessionID;
    fork?: { sessionID: SessionID; boundary: SessionForkBoundary };
    projectID: ProjectID;
    agent?: AgentID;
    model?: ModelRef;
    cost: MoneyUSD;
    tokens: TokenUsageInfo;
    outcome?: "succeeded" | "failed" | "interrupted";
    time: {
        created: number;
        updated: number;
        busy?: number;
        idle?: number;
        viewed?: number;
        archived?: number;
    };
    title?: string;
    subpath?: RelativePath;
    metadata?: SessionMetadata;
    permissions?: PermissionRuleset;
    revert?: SessionRevert;
    location: LocationPublicRef;
};
```

**Important**: `SessionInfo.tokens` and `SessionInfo.cost` are **cumulative lifetime session totals**.
The 2.3.2 projector adds every `session.step.ended`, `session.step.failed` (with cost/tokens), and
`session.usage.recorded` (title/compaction/generate) into the session row (`SessionProjector`, binary
`frag_inbox_impl2.txt`). They do **not** shrink after compaction, so they are not the current context
occupancy. `time.busy` / `time.idle` are timestamps, not a reliable live status; prefer events /
`session.wait`.

### 2.3 Events that carry token counts

Exact 2.3.2 shapes:

```ts
// types.d.ts:2050
export type SessionStepEnded = {
    id: EventID; created: number; metadata?: { [x: string]: any };
    type: "session.step.ended";
    durable: { aggregateID: string; seq: EventSeq; version: 1 };
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        assistantMessageID: SessionMessageID;
        finish: "stop" | "length" | "tool-calls" | "content-filter" | "error" | "unknown";
        rawFinish?: string;
        native?: SessionMessageNative1;
        cost: MoneyUSD;
        tokens: TokenUsageInfo;
        snapshot?: SnapshotID;
        files?: Array<RelativePath>;
    };
};

// types.d.ts:2490 (non-durable)
export type SessionUsageUpdated = {
    id: EventID; created: number; metadata?: { [x: string]: any };
    type: "session.usage.updated";
    location?: LocationRef;
    data: { sessionID: SessionID; cost: MoneyUSD; tokens: TokenUsageInfo };
};

// types.d.ts:2384 (durable)
export type SessionUsageRecorded = {
    id: EventID; created: number; metadata?: { [x: string]: any };
    type: "session.usage.recorded";
    durable: { aggregateID: string; seq: EventSeq; version: 1 };
    location?: LocationRef;
    data: {
        sessionID: SessionID;
        source: "title" | "compaction" | "generate";
        cost: MoneyUSD;
        tokens: TokenUsageInfo;
    };
};
```

- `session.step.ended`: per-model-call step `cost` + `tokens` (use this to track latest usage; TUI code
  computes step usage by summing all five token fields). `session.step.failed` has optional `cost?`,
  `tokens?`.
- `session.usage.updated`: session cumulative `cost` + `tokens`.
- `session.usage.recorded`: auxiliary call usage (`title`, `compaction`, `generate`).
- `session.compaction.ended` / `.failed`: optional `cost` + `tokens` of the summary call.
- `session.execution.started/succeeded/failed/interrupted`: `sessionID` only (+ `error`/`reason`);
  **no token counts**.
- `session.status`: `{ sessionID, status: {type:"idle"|"busy"|"retry", ...} }` — no tokens.
- `session.idle`: `{ sessionID }` — no tokens.

### 2.4 Model context window

`ctx.model.list()` (`ModelListOutput`, `types.d.ts:4902`):

```ts
export type ModelListInput = {
    readonly location?: { readonly directory?: string | undefined } | undefined;
    readonly types?: ReadonlyArray<"chat" | "decision" | "image" | "video" | (string & {})> | undefined;
};
export type ModelListOutput = {
    location: LocationPublicRef;
    data: Array<ModelInfo>;
};
export type ModelDefaultOutput = {
    location: LocationPublicRef;
    data: ModelInfo | null;
};
```

`ModelInfo` (`types.d.ts:3228`):

```ts
export type ModelInfo = {
    id: string;
    modelID: string;
    providerID: ProviderID;
    canonical?: ProviderID;
    type?: ModelType;
    family?: string;
    name: string;
    // ... other fields ...
    capabilities: ModelCapabilities;
    variants: Array<ModelVariant>;
    time: { released: number };
    cost: Array<ModelCost>;
    status: "alpha" | "beta" | "deprecated" | "active";
    enabled: boolean;
    limit: {
        context: number;
        input?: number;
        output: number;
    };
    // 2.6.6 adds: realtime?, experimental? { speed?, promotion?, defaultVariant? }
};
```

So: `const { data } = await ctx.model.list({ location: { directory: ctx.location.directory } })`;
find the session's model (`session.model` is `{ id, providerID, variant? }`; match `m.providerID === ref.providerID && (m.modelID === ref.id || m.id === ref.id)`). Usable window per
compaction docs: "The window is the model's input limit (`limit.input`), capped at its context limit
(`limit.context`). A model with only one of the two uses that one. A model with neither has no automatic
compaction." => `min(limit.input ?? limit.context, limit.context)` (if both present; else whichever exists).

### 2.5 2.6.6 context usage API (NOT in 2.3.2)

2.6.6 client (`generated/types.d.ts:5617`, `:4508`; exposed as
`client.experimental.session.contextUsage` / `contextRaw`):

```ts
export type ExperimentalSessionContextUsageInput = {
    readonly sessionID: string;
    readonly topItems?: number | undefined;
    readonly includeText?: boolean | undefined;
};
export type ExperimentalSessionContextUsageOutput = {
    data: SessionContextUsageInfo;
}["data"];
export type SessionContextUsageInfo = {
    sessionID: SessionID;
    throughSeq: number;
    compacted: boolean;
    compactionCount: number;
    estimatedTotal: number;
    window: SessionContextUsageWindow;
    cache: SessionContextUsageCache;
    media: SessionContextUsageMedia;
    prompt: SessionContextUsagePrompt;
    buckets: Array<SessionContextUsageBucket>;
    steps: Array<SessionContextUsageStep>;
};
export type SessionContextUsageWindow = {
    measured: number;
    limit: number;
    compactionTrigger?: number;
    reserve?: number;
    lastOutput: number;
    lastReasoning: number;
    model?: ModelRef;
};
```

- Added in 2.6.6 client types and routes (`/api/experimental/session/{sessionID}/context/usage`,
  `/context/raw`); **2.3.2 server binary has no `context/usage` route/strings and 2.3.2 types lack it**
  (verified `grep` on `exe.strings.txt` and 2.3.2 generated types).
- Plugin `ctx.session` in 2.6.6 still does not include `contextUsage` in its `SessionDomain`; use the
  `@opencode/client` API if upgrading (or keep measuring from message tokens for compatibility).

---

## 3. Prompting a persistent session

### 3.1 Exact 2.3.2 input/output

`@opencode/client/dist/promise/generated/types.d.ts:4340`:

```ts
export type SessionPromptInput = {
    readonly sessionID: string;
    readonly id?: string | null | undefined;
    readonly text: string;
    readonly files?: ReadonlyArray<{
        readonly uri: string;
        readonly source?: { readonly type: "inline" } | { readonly type: "uri"; readonly uri: string };
        readonly name?: string;
        readonly description?: string;
        readonly mention?: { readonly start: number; readonly end: number; readonly text: string };
    }> | undefined;
    readonly agents?: ReadonlyArray<{
        readonly name: string;
        readonly mention?: { readonly start: number; readonly end: number; readonly text: string };
    }> | undefined;
    readonly skills?: ReadonlyArray<{
        readonly id: string;
        readonly mention?: { readonly start: number; readonly end: number; readonly text: string };
    }> | undefined;
    readonly metadata?: { readonly [x: string]: JsonValue } | undefined;
    readonly delivery?: ("steer" | "queue") | null | undefined;
    readonly resume?: boolean | null | undefined;
};
export type SessionPromptOutput = { data: SessionInboxUser }["data"];

export type SessionInboxUser = {
    id: SessionMessageID;
    sessionID: SessionID;
    time: { created: number };
    type: "user";
    payload: SessionInboxUserPayload; // { text, files?, agents?, skills?, metadata? }
    delivery: SessionInboxDelivery; // "steer" | "queue"
};
```

- No `agent`, `model`, `system`, or temperature in `prompt`; use `switchAgent`/`switchModel` first or
  create-time overrides. Same in 2.6.6.
- `files` are attachments (uri/source/name/description/mention); `agents`/`skills` are mention attachments.
- `metadata` is stored on the message; model does not see it (OpenAPI). Useful for bot tagging.
- `id`: pass a unique message ID for idempotent retries. OpenAPI: "Sending the same ID again returns the
  original item instead of adding a second one, so retries are safe. Reusing it in another session or for
  another kind of item fails with 409." Omit to let server generate.
- `resume`: OpenAPI: `false` "adds the message to the inbox without starting the agent; it is delivered the
  next time the session runs." 2.3.2 implementation: `if (lH.resume !== false) yield* a.wake(oH)`.
- Return shape: `SessionInboxUser`; returns once admitted/queued, not when agent finishes.

### 3.2 Busy / steer vs queue / wait

OpenAPI schema description for `Session.Inbox.Delivery`:
"steer delivers before the agent's next model call, even mid-work. queue waits until the agent finishes
its current work, then delivers one queued item at a time. Sending defaults to steer."

2.3.2 implementation (`frag_loop.txt`, `frag_inbox_impl2.txt`, coordinator fragment):
- `prompt` always admits to the durable inbox (with `delivery ?? "steer"`), then calls `wake(sessionID)`
  unless `resume === false`.
- If the session is **busy/running**: admission succeeds (no busy error; 409 only for ID conflicts etc.),
  prompt returns immediately. Between model steps, the runner promotes `steer` items at the next step
  boundary; `queue` items wait until the current work finishes, then are delivered **one queued item at a
  time**. `steer` is delivered before the agent's next model call even mid-work.
- If the session is **idle**: admission + wake starts the runner. Default `delivery:"steer"` and
  `delivery:"queue"` both start the agent (only `resume:false` prevents waking).
- `ctx.session.wait({ sessionID })`: OpenAPI "Wait until the session's agent stops running in this server
  process. Returns at once when idle." 2.3.2 coordinator `awaitIdle` waits for the runner entry to finish;
  the runner drains queued items in the same execution when woken normally (`promotable:"input"`), so
  **wait resolves only after queued prompts have been processed and the session is fully idle** (for
  normal wakes). Caveats:
  - items admitted with `resume:false` do not wake; if session is idle, `wait` returns immediately while
    those items remain in inbox;
  - a new external prompt arriving during the wait extends the runner / wait;
  - `interrupt({sessionID, resume:true})` resumes pending steer/compaction/moves but queued prompts keep
    waiting (OpenAPI interrupt description); `resume:false` stops.
- `session.execution.*` events bracket execution (`started` -> `succeeded` / `failed` / `interrupted`);
  `session.status` transitions busy/idle/retry; `session.idle` fires when idle.
- `session.inbox.enqueued` (`types.d.ts:3817`) gives `{ sessionID, inboxID, item: SessionInboxItem }`;
  `.delivered` (`:1757`) `{ sessionID, inboxID }`; `.cancelled` (`:1780`);
  `.delivery.changed` (`:1798`) `{ sessionID, inboxID, delivery }`. `SessionInboxItem` union:
  user/synthetic/compaction/move payload+delivery (`:3669`).

### 3.3 Avoiding interleaving with a user typing in the same session

- There is no exclusive session lock API in the plugin `ctx.session`. The inbox is the coordination
  primitive. Recommended:
  - Bot always submits with `delivery: "queue"` and unique `id`, tags `metadata: { source:"opencode-bot" }`.
  - Serialize bot turns in the plugin (per-bot mutex/queue) and `await ctx.session.wait({sessionID})` before
    measuring/compacting/prompting.
  - Track `session.execution.*`, `session.status`, `session.inbox.*`, `session.idle` per session.
  - Optionally register `ctx.session.hook("prompt", (event) => { ... })` to rewrite `event.delivery = "queue"`
    for user prompts (or tag metadata), so user input does not steer mid-turn. Docs: prompt hooks run on
    prompt admission (including commands submitting through `session.prompt`), can mutate `prompt`, `metadata`,
    `delivery`; can't redirect session or reject via a typed rejection API. Synthetic, shell, compaction,
    move controls do not run prompt hooks.
  - Be aware a user `steer` prompt can still be injected before the bot's next model call; if strict
    exclusivity matters, give the bot its own session rather than a user-opened one.
- `ctx.session` on 2.3.2/2.6.6 does **not** expose `inbox.list/update/cancel`, `session.active`, `message.get`,
  `fork`, or `revert` (those exist on the full client API `client.session.*` only). Use events + context +
  wait in plugin code.

---

## 4. Creating / reusing sessions, titles, agent/model

### 4.1 Create / list / get / update / switch (exact 2.3.2; unchanged in 2.6.6)

`types.d.ts`:

```ts
// :4259
export type SessionCreateInput = {
    readonly id?: string | null | undefined;
    readonly parentID?: string | null | undefined;
    readonly title?: string | null | undefined;
    readonly agent?: string | null | undefined;
    readonly model?: {
        readonly id: string;
        readonly providerID: string;
        readonly variant?: string;
    } | null | undefined;
    readonly location?: { readonly directory: string } | null | undefined;
    readonly metadata?: { readonly [x: string]: JsonValue } | null | undefined;
    readonly permissions?: ReadonlyArray<{
        readonly action: string;
        readonly resource: string;
        readonly effect: "allow" | "deny" | "ask";
    }> | null | undefined;
};
export type SessionCreateOutput = { data: SessionInfo }["data"]; // SessionInfo

// :4247
export type SessionListInput = {
    readonly limit?: number | undefined;
    readonly order?: "asc" | "desc" | undefined;
    readonly search?: string | undefined;
    readonly parentID?: string | null | undefined;
    readonly archived?: boolean | undefined;
    readonly directory?: string | undefined;
    readonly project?: string | undefined;
    readonly subpath?: string | undefined;
    readonly cursor?: string | undefined;
};
// SessionListOutput = SessionsResponse = { data: SessionInfo[]; cursor: { previous?, next? } }

// :4289
export type SessionGetInput = { readonly sessionID: string };
export type SessionGetOutput = SessionInfo;

// :4306 / :4311
export type SessionSwitchAgentInput = { readonly sessionID: string; readonly agent: string };
export type SessionSwitchModelInput = {
    readonly sessionID: string;
    readonly model: { readonly id: string; readonly providerID: string; readonly variant?: string };
};

// :4320
export type SessionUpdateInput = {
    readonly sessionID: string;
    readonly title?: string | undefined;
    readonly metadata?: { readonly [x: string]: JsonValue } | undefined;
    readonly permissions?: ReadonlyArray<{ action: string; resource: string; effect: "allow"|"deny"|"ask" }> | undefined;
    readonly archived?: boolean | undefined;
};
export type SessionUpdateOutput = void;

// :4505
export type SessionInterruptInput = { readonly sessionID: string; readonly resume?: boolean | undefined };
```

`SessionDomain` also exposes `remove`, `move` (`{ sessionID, directory, delivery? }`), `switchAgent`,
`switchModel`, `update`, `context`, `generate`, `synthetic`, `command`, `interrupt`, `compact`, `prompt`.
`ctx.session.list` returns paged `{ data, cursor }`; use `cursor.next` for next page.

- **Reuse pattern**: persist `sessionID` (plain JSON string) in `ctx.storage`; on startup / before use call
  `ctx.session.get({ sessionID })`; if it rejects (SessionNotFoundError), create a new one. Store
  metadata `{ bot: "<id>" }` and/or title for discoverability. Recreate if agent/model config changed
  (`switchModel`/`switchAgent` on existing session; or create with new settings).
- **Titles / rename**: `ctx.session.update({ sessionID, title })` sets/renames and emits `session.renamed`
  (`types.d.ts:1629`: `{ sessionID, title }`). Sessions without a title auto-generate one on the first
  prompt (`SessionTitle.attempt` / `onlyIfMissing` in 2.3.2 runner); setting an explicit title avoids
  extra title-generation token spend. `session.created` (`:3287`) includes `title?`, `agent?`, `model?`,
  `metadata?`, `slug`, etc.
- **Model/agent changes** emit `session.model.selected` (`:1590` `{ sessionID, model: ModelRef, previous? }`)
  and `session.agent.selected` (`:1571` `{ sessionID, agent, previous? }`). `prompt` itself cannot override
  agent/model.
- `remove`: "Removal stops active execution and recursively deletes child sessions." Do not remove a bot's
  persistent chat casually.
- 2.6.6 differences: `SessionDomain` adds `form`; `SessionHooks` adds `experimental.step`; `SessionIdleBackground`
  adds `video`; create/update/list/get/switch input/output types are otherwise identical.

---

## 5. Context injection / memory for persistent chat

### 5.1 Keyed instruction entries — supported on 2.3.2

`SessionDomain` includes `Pick<ExperimentalSessionApi, "wait" | "instructions">` (2.3.2
`plugin/dist/promise/session.d.ts:210`; same in 2.6.6). Exact inputs/outputs
(`types.d.ts:4865-4881`, `:4871` and server docs):

```ts
export type ExperimentalSessionInstructionsEntryListInput = { readonly sessionID: string };
export type ExperimentalSessionInstructionsEntryListOutput = { data: Array<InstructionEntryInfo> }["data"];
export type ExperimentalSessionInstructionsEntryPutInput = {
    readonly sessionID: string;
    readonly key: string;
    readonly value: JsonValue;
};
export type ExperimentalSessionInstructionsEntryPutOutput = void;
export type ExperimentalSessionInstructionsEntryRemoveInput = {
    readonly sessionID: string;
    readonly key: string;
};
export type ExperimentalSessionInstructionsEntryRemoveOutput = void;

// :955
export type InstructionEntryInfo = {
    key: InstructionEntryKey;
    value: JsonValue;
};
```

Server docs:
"Attach, list, or remove keyed session instruction entries with `instructions.entry`. Entries render as
`<context key="...">` blocks in the session's instructions, and updates or removals are announced at the
next step boundary without queuing a message turn."

2.3.2 binary implementation (`frag_instructions_impl.txt` / strings):
- Key schema: `^[a-z0-9][a-z0-9._-]*$` (lowercase alphanumerics plus `. _ -`), stored internally namespaced
  as `api/<key>`.
- `value`: any `JsonValue`; max JSON UTF-8 bytes = **262144** (256 KiB); larger -> 413
  `InstructionEntryValueTooLargeError`.
- Rendering (`bD` pretty-prints non-string JSON with 2 spaces):
  - initial: `<context key="KEY">\n<value or JSON>\n</context>`
  - changed: `The context under "KEY" changed and supersedes the previous value:\n<context key="KEY">...`
  - removed: `The context under "KEY" no longer applies. Disregard it.`
- `put` upserts and un-removes; `remove` marks removed (soft delete); `list` returns only non-removed entries.
- Instructions ordering docs: agent/provider system prompt -> Code Mode guidance -> MCP/reference/skill
  guidance -> global/project AGENTS.md + configured instructions -> built-in date/environment -> **session
  instruction entries** (last).
- Events: `session.instructions.updated` (`types.d.ts:1887`) payload
  `{ sessionID, delta: { [key: string]: InstructionHash | "removed" }, text? }` (version 2 durable event).
  Changes are applied at next step boundary; no user turn queued and no model wake by itself (they are
  picked up on next request).
- Good for small durable bot memory / preferences / rolling summary (bounded size; counted in every
  request, so keep concise). Changes after compaction: instructions (current versions) remain session
  baseline; entries load each request and persist.

### 5.2 Synthetic messages

`types.d.ts:4424`:

```ts
export type SessionSyntheticInput = {
    readonly sessionID: string;
    readonly id?: string | null | undefined;
    readonly text: string;
    readonly description?: string | null | undefined;
    readonly metadata?: { readonly [x: string]: JsonValue } | undefined;
    readonly delivery?: ("steer" | "queue") | null | undefined;
    readonly resume?: boolean | null | undefined;
};
export type SessionSyntheticOutput = { data: SessionInboxSynthetic }["data"];
// SessionInboxSynthetic = { id, sessionID, time:{created}, type:"synthetic",
//   payload:{ text, description?, metadata? }, delivery }
```

OpenAPI:
- "Add a message the model reads as user input but the user didn't type, such as a notification. Starts
  the agent unless resume is false or the session has a staged revert."
- `description`: "Short label shown in the transcript instead of the full text."
- `metadata`: stored, model doesn't see it.
- `resume:false`: adds to inbox without starting agent; delivered next time session runs.

2.3.2 binary: `Session.synthetic` admits a durable inbox item type synthetic with default delivery steer;
`if (resume !== false && !session.revert) wake(sessionID)`. On delivery it is projected into the session
message log as durable `SessionMessageSynthetic` (model sees it as user-role input; it can appear in
`ctx.session.context()` and counts toward history/tokens). Server docs: synthetic messages do **not** run
prompt hooks. It is not "UI-only"; it is persisted and sent to the model (though the transcript may show
`description` instead of full text). Use sparingly (consumes context until compaction) or with
`resume:false` to prepend context without an immediate turn.

### 5.3 `ctx.session.generate`

2.3.2 `types.d.ts:4500` and `:691`:

```ts
export type SessionGenerateInput = {
    readonly sessionID: string;
    readonly prompt: string;
};
export type SessionGenerateOutput = SessionGenerateResponse["data"];
export type SessionGenerateResponse = {
    data: {
        text: string;
        tokens: TokenUsageInfo;
        cost: MoneyUSD;
    };
};
```

Plugin call returns `{ text, tokens, cost }` (verified `verify.ts`). 2.6.6 adds optional `files` and
`skills` to `SessionGenerateInput`; return shape is the same.

OpenAPI: "Generate transient text from the current session context without mutating session history. Its
tokens and cost count toward the session's totals."

2.3.2 binary (`SessionGenerate.generate`, `frag_generate3.txt`):
- loads the session's active context (model, agent, tools, system/instructions, active epoch messages),
  appends the prompt as user input, runs the `generate` request hook (kind `"generate"`), does not write
  any message to session history;
- publishes `session.usage.recorded { source:"generate", cost, tokens }` so totals/cost include it;
- returns `{ text, tokens, cost }`.
- It is a separate request path, not the runner; use for transient analyses/summaries, not as a
  replacement for compaction near the context limit (it still sends the full active context, so a very full
  session can overflow here too).

### 5.4 Useful session hooks (2.3.2)

`plugin/dist/promise/session.d.ts:191-208`: hooks `prompt`, `context`, `compaction`, `generate`, `title`,
`experimental.model.resolve`, `model.request`, `http.request`, `http.response`,
`experimental.ws.*`, `retry`, `experimental.idle`. Notable:
- `compaction`: receives mutable `SessionCompaction` (context+messages; set `result?: { summary, native?, metadata?, tokens? }`
  to record compaction yourself and skip the model call). Could implement custom summaries/hooked compression.
- `prompt`: rewrite incoming prompt text/files/metadata/delivery before admission (not run for synthetic,
  shell, compaction, move). Cannot reject via typed API; retries idempotent only when same ID pending/delivered.
- `experimental.idle`: runs when model work finishes and no pending input, before going idle; can admit
  extra input (e.g., synthetic) to continue in same execution; `background` lists running shell/subagent/etc.
  Does not run after interruption/failure/control-only compaction.
- `context`: mutate outgoing system/messages/tools/options per model call without persisting changes.
2.6.6 adds `experimental.step` hook (messages injected before each step, skip inbox/wake).

---

## 6. Built-in growth controls

- Config `compaction` (`@opencode/schema/dist/config/compaction.js:13-19`, docs compaction.md):
  ```jsonc
  {
    "compaction": {
      "auto": true,           // default true; false disables new automatic compaction (manual still works)
      "background": true,     // default true; precompute summary ahead, cost incurred if unused
      "keep": { "tokens": 15000 }, // default 15000 recent tokens kept beside summary
      "buffer": "15%"         // default "15%" (at least 16k); share of model window kept free; 1%-99% or token int
    }
  }
  ```
  Docs: `buffer` "is the room kept free, not the point where compaction starts: `20%` compacts at 80% full."
  `auto` also "recover once when a provider rejects a request as too long"; a second rejection is returned
  as error. Automatic compaction uses window = input limit capped at context limit; models with neither limit
  have no automatic compaction (only overflow recovery). `agents.compaction.model` can override the
  summarization model (fallback to session model). Provider native compaction via `providers.<id>.settings.compaction`
  or model settings (`type:"native"|"summary"`), OpenAI Responses models only (support varies).
- No per-session threshold API, no context-pruning/trim API exposed on `ctx.session` in 2.3.2; the built-in
  mechanism is summary compaction + `keep.tokens` (and automatic overflow retry). `ctx.session.context`
  only returns active epoch.
- `revert`/`fork` are **not** in `SessionDomain` on 2.3.2/2.6.6 plugin context (full client `client.session.revert.*`
  and `client.session.fork` exist). `compact` on a session with a staged revert clears the staged revert first.
  `ctx.session.remove` available (stops execution, deletes children); `ctx.session.move` changes location.
- Plugin can subscribe to `session.compaction.*` and `session.usage.*` to monitor spend and trigger its own
  retention policy; plugin can't change global compaction config at runtime via `ctx` (only user/project
  config files; client has `experimental.config.update` but not in plugin domain).
- 2.6.6 adds `contextUsage`/`contextRaw` (see §2.5) for accurate occupancy and `window.compactionTrigger`.

---

## 7. Recommended design for one persistent chat per bot, bounded tokens

### 7.1 Recommended MVP (built-in compaction, compatible 2.3.2 & 2.6.x)

State to persist in `ctx.storage` (JSON only):
`{ botId, sessionID, model: {providerID,id,variant?}, agent, createdAt, lastCompactionAt? }`.
Session create once:
```ts
const session = await ctx.session.create({
  title: botName,
  agent: "bot",
  model: modelRef,
  location: { directory: ctx.location.directory },
  metadata: { bot: botId },
})
```
Reuse: `ctx.session.get({ sessionID })`; if missing create new. If configured model/agent differs from
`session.model` / `session.agent`, call `ctx.session.switchModel` / `switchAgent` before prompting.
Optionally set a stable title once with `ctx.session.update` to avoid auto title generation cost.

Per-bot serialization: maintain an in-memory promise chain/mutex per `sessionID` (bot tasks queue already
serializes task runs; still guard against external user typing). Subscribe once at plugin setup:
`ctx.event.subscribe({ types: ["session.compaction.started","session.compaction.ended","session.compaction.failed","session.step.ended","session.usage.updated","session.execution.*","session.status","session.idle","session.inbox.*","session.instructions.updated","session.renamed","session.model.selected","session.agent.selected"], signal })`.
Track `lastTokens` per session from `session.step.ended.data.tokens` (and remember `compaction` events);
events are live-only, fallback to `ctx.session.context()`.

Before each bot prompt (inside the per-bot mutex):

1. **Wait idle**: `await ctx.session.wait({ sessionID })`.
2. **Read active context & usage**:
   - `const info = await ctx.session.get({ sessionID })` (model, cumulative tokens/cost, title).
   - `const messages = await ctx.session.context({ sessionID })` (active epoch after last compaction).
   - Find the most recent `type:"assistant"` message with `tokens` whose `time.created` is after the newest
     `type:"compaction"` message's `time.created` (if any). Use `TokenUsage.total(latest.tokens)` (all five
     fields) as conservative context occupancy; alternatively sum `input+cache.read+cache.write` for prompt
     side. If no post-compaction assistant usage exists, use tracked `session.step.ended` tokens or treat as
     "unknown/low" (e.g., after compaction start with keep.tokens estimate + summary length).
   - Also compute `messageCount = messages.length` and maybe rough char count as a cheap guard.
3. **Read model window**: from `info.model ?? configured model` find `ModelInfo` in
   `(await ctx.model.list({ location: { directory: ctx.location.directory } })).data`; window =
   `min(m.limit.input ?? m.limit.context, m.limit.context)` (if one exists). If no limits, skip threshold
   check and rely on auto compaction/overflow recovery.
4. **Threshold decision** (configurable options, defaults):
   - `usage >= 0.65 * window` (keep headroom below auto-compaction ~85%; 0.6–0.7 reasonable),
   - OR `messageCount >= 60–100` (e.g., 80),
   - OR `usage unknown` and `messages.length > 0` after a long gap? Avoid unnecessary compaction on short
     history; built-in docs allow manual any time but it is lossy and costs tokens.
   - Avoid re-compacting immediately after compaction: mark `lastCompactionAt` / detect newest compaction
     message status completed and its time; skip if context already small.
5. **Compact if needed**:
   - Register a waiter on the live event subscription for `session.compaction.ended` / `.failed` with
     `data.sessionID === sessionID` and (if present) `reason === "manual"`; capture matched `.started`
     `inputID` if available. Start the waiter **before** calling.
   - `const item = await ctx.session.compact({ sessionID, delivery: "queue", id: compactId })`
     (`id` optional; use a fresh unique message ID per request for retry idempotency; omit if unsure).
     `delivery:"queue"` preserves queue order; omit/`"steer"` would jump ahead of queued prompts (still at
     next step boundary). Manual compaction works even with `compaction.auto:false` and on short history;
     pending compaction requests merge.
   - Wait for `.ended` (success; includes `text`, optional `cost`/`tokens`) or `.failed` (includes `error`)
     with a timeout (e.g., 120s, configurable), then `await ctx.session.wait({ sessionID })` (ensures idle
     and catches missed events). Refresh `ctx.session.context()` and check newest compaction message status
     if events were missed. On success update tracked baseline.
   - If compaction fails or times out: do **not** loop tightly; log/record event; proceed with prompt if
     context still has room under hard limit, else use fallback rotation (7.2). Remember auto-compaction and
     overflow recovery are still active as safety nets (unless user disabled `compaction.auto`).
6. **Prompt bot turn**:
   - `const queued = await ctx.session.prompt({ sessionID, id: promptMessageId, text, delivery: "queue", metadata: { source: "opencode-bot", taskID?, ... } })`.
     Using `"queue"` serializes behind any existing queued work and avoids mid-turn steering; while idle it
     still wakes the agent. Use `"steer"` only if bot must interrupt current work intentionally.
   - `await ctx.session.wait({ sessionID })` to wait until idle (queued items are drained in the same run
     for normal wakes). Because external user prompts may arrive and extend the wait, also match events /
     `result` message IDs if you need the exact bot reply; otherwise extract the last assistant text from
     `ctx.session.context()` after the bot's user message ID. Consider a timeout and `interrupt` only on
     explicit cancellation.
7. **Persistent bot memory**: store compact durable notes (100 notes max already in bot store) as keyed
   instructions entries, e.g. `ctx.session.instructions.entry.put({ sessionID, key: "bot.memory", value: summaryString })`
   (keep under 256 KiB; changes announce at next step boundary without queuing a turn; update/remove as
   memory evolves). Avoid unbounded instruction entries (they count every request). `ctx.storage` remains
   the source of truth; instructions entry is the model-visible projection.

Config recommendation (user/project `opencode.jsonc`; plugin can document it):
```jsonc
{
  "compaction": { "auto": true, "background": true, "keep": { "tokens": 15000 }, "buffer": "20%" }
}
```
Auto-compaction is the backstop; plugin manual threshold (~65–70%) compacts proactively earlier and can
bound token use even when `keep.tokens` is large. Note auto compaction + background summaries incur cost
even if unused; if minimizing cost set `background:false` / rely on manual threshold/auto at boundary.

### 7.2 Fallback: fresh session + rolling summary

Use only when manual compaction repeatedly fails, context remains over hard limit, or you need a hard reset:
1. Optionally generate a summary **without** relying on an overflowing session: use
   `ctx.session.generate({ sessionID, prompt: "Summarize the conversation ..." })` only if context is still
   under limit (returns `{text,tokens,cost}`, transient, no history mutation; counts toward totals), or
   summarize from bot's own stored memories/recent messages externally.
2. Create a new session with same agent/model/title (`ctx.session.create`), seed the brief summary via
   `ctx.session.instructions.entry.put({ sessionID: newID, key: "bot.memory", value: summary })` (persists
   across turns, no extra user turn), optionally `ctx.session.synthetic({sessionID:newID, text:..., resume:false})`
   for a one-off note, then update stored `sessionID`. Remove old session only if desired and no user is
   viewing it (`ctx.session.remove` recursively deletes children and stops active execution).
3. Always keep durable facts in `ctx.storage`/bot store; never rely solely on transcript memory.

Tradeoffs vs built-in compaction:
- Built-in compaction preserves the same `sessionID`, uses summary + `keep.tokens` recent tail, reuses prompt
  cache where available, supports provider native checkpoints, and is maintained/recovered by the server
  (including automatic overflow retry). Recommended default.
- Custom rolling summary via `generate` + fresh session gives full control (custom summary format, reset
  session history) but `generate` sends the full current context (can overflow when near limit), costs tokens
  separately, loses continuity unless summary is good, and requires your own memory/turn logic. Use it as
  fallback, not primary.
- `instructions.entry` / `synthetic`: instructions entries are persistent/bounded and announced at step
  boundary without waking; synthetic messages are model-visible user inputs persisted in history (consume
  context until compaction), good for notifications/context notes, not for long-term unbounded memory.
  Prompt hooks do not run on synthetic; metadata is hidden from model.

### 7.3 Compatibility notes (2.6.x)

- All calls in this design compile against both 2.3.2 and 2.6.6 (verified TypeScript checks below).
- On 2.6.6 you can optionally read accurate occupancy via `client.experimental.session.contextUsage`
  (`estimatedTotal`, `window.measured`, `window.limit`, `window.compactionTrigger`, `compactionCount`,
  `compacted`), and use `session.form`/`experimental.step` if needed. 2.6.6 plugin `SessionDomain` adds
  `form` (not `contextUsage`); `ctx.session` still does not expose `contextUsage`, so call the client API
  (or keep the message-token fallback for 2.3.2 compatibility).
- 2.6.6 `session.compaction.ended` adds `credentialID`; `SessionGenerateInput` adds `files`/`skills`.
- Avoid relying on 2.4/2.5-only features (push/automation) for this chat feature; none are needed.

---

## 8. Verification performed

- Read prior `/tmp/opencode/recon/REPORT.md` (avoided re-deriving base facts; cross-checked installed types).
- Extracted and diffed 2.3.2 vs 2.6.6 generated client types and plugin session types; key compact/prompt/
  instructions/synthetic types identical except `credentialID` on compaction/assistant/completed message and
  `files`/`skills` on `SessionGenerateInput`; 2.6.6 adds context usage types/routes and `form`/`experimental.step`.
- Extracted 2.3.2 server implementation strings from the CLI binary (`/tmp/opencode/chat-recon/exe.strings.txt`,
  fragments `frag_*.txt`) confirming: compact wake/admit/merge/manual behavior, auto compaction defaults and
  step-loop/overflow recovery, prompt delivery/wake/queue/steer semantics, wait/coordinator idle and queue
  drain behavior, instruction-entry key/size/render semantics, synthetic visibility/resume behavior,
  generate transient context usage/cost behavior, and absence of `context/usage` in 2.3.2.
- Wrote `/tmp/opencode/chat-recon/verify.ts` exercising `ctx.session.create/get/update/switchModel/switchAgent/
  context/prompt/wait/compact/synthetic/generate/instructions.entry.*`, `ctx.model.list`, and hooks/events.
  Compiled with strict TypeScript against:
  - 2.3.2 (`/root/dev/opencode-bot/node_modules/.bin/tsc ... verify.ts`): exit 0.
  - 2.6.6 (`/tmp/opencode/recon/install-test/node_modules/.bin/tsc ... verify.ts`): exit 0.
- No writes under `/root/dev`; symlink `/tmp/opencode/chat-recon/node_modules` points at the read-only
  installed dependencies for the compile check.
