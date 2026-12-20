> Reference notes from the dev session — 2026-12-20. Source: /tmp/opencode/recon/REPORT.md (dev-environment paths may not exist locally).

# OpenCode V2 Plugin Recon Report

Date: 2026-12-20. Work dir: `/tmp/opencode/recon`. Read-only with respect to `/root/dev` and user config
(only read commands were run there; no files modified).

## 0. TL;DR (most important findings)

- Installed CLI: `opencode v2.3.2` (`@opencode/cli@2.3.2`). `opencode2` is a symlink to the same binary.
- npm registry latest for `@opencode/plugin`, `@opencode/client`, `@opencode/schema`, `@opencode/util`,
  `@opencode/protocol`, `@opencode/cli` is **2.6.6**. Package versions track CLI versions (2.3.2 exists for all).
- Tooling: Node **v26.13.1**, npm **11.20.0**, pnpm **12.4.1**; **bun is NOT installed**, `tsx` is NOT installed.
- Runtime works: background service is up at `http://127.0.0.1:49374`; `opencode models` exit 0 (70 models,
  32 under `opencode-go/` including `opencode-go/deepseek-v4.1-flash`); `opencode auth list` shows stored
  `Meta` and `OpenCode Console` (no secrets read). `opencode plugin list` lists 6 local plugins + 1 npm plugin.
- **Blocker for push/automations**: `ctx.experimental.push` and `ctx.experimental.automation` were added in
  `@opencode/plugin@2.5.0`. They are **absent from the installed 2.3.2 runtime** (also `@opencode/plugin@2.4.0`
  lacks them; 2.5.0/2.6.0/2.6.6 have them). To use `ctx.experimental.push` / `ctx.experimental.automation`,
  OpenCode CLI must be upgraded from 2.3.2 to >= 2.5.0 (latest 2.6.6 is on npm).
- **Type drift**: `~/.config/opencode/package.json` pins `@opencode/plugin: "2.0.4"` and its `node_modules`
  has `@opencode/plugin@2.0.4`, `@opencode/client@2.0.4`, `@opencode/schema@2.0.4`, `effect@4.0.0-rc.112`.
  Latest packages use `effect@4.1.0`. Existing local plugins were written against 2.0.4 types. A new plugin
  should declare its own devDependency matching the target runtime and typecheck against that; runtime
  always resolves `effect` and `@opencode/plugin` imports to the host's copies.
- `@opencode/plugin` Promise root does **not** export `Tool` (the Effect entrypoint does); use
  `@opencode/plugin/promise/tool` or `@opencode/schema/tool` for `Tool.Info` types if needed.
- `ctx.agent.transform((editor) => editor.update(id, cb))` is an upsert: missing IDs are created from
  `Agent.Info.default(id)` before the callback runs (docs and types confirm; no `editor.add`).
- `ctx.session.create` accepts `agent` + `model` overrides directly. `ctx.session.prompt` does **not** accept
  agent/model. Use `ctx.session.switchAgent` / `switchModel` or create-time overrides.
- Model ref shape: `{ providerID: string; id: string; variant?: string }`. For branded `Agent.Info.model`
  use `Model.Ref.parse("providerID/modelID#variant")` (string syntax is `provider/id` plus optional `#variant`).

---

## 1. Tooling (exact commands/outputs)

```text
$ which opencode
/root/.nvm/versions/node/v26.13.1/bin/opencode

$ opencode --version
opencode v2.3.2

$ which opencode2
/root/.nvm/versions/node/v26.13.1/bin/opencode2   # -> ../lib/node_modules/@opencode/cli/bin/opencode.exe
$ opencode2 --version
opencode v2.3.2

$ which bun; bun --version
(not found: /usr/bin/bash: line 1: bun: command not found)

$ which node; node --version
/root/.nvm/versions/node/v26.13.1/bin/node
v26.13.1

$ which npm; npm --version
/root/.nvm/versions/node/v26.13.1/bin/npm
11.20.0

$ which pnpm; pnpm --version
/root/.nvm/versions/node/v26.13.1/bin/pnpm
12.4.1

$ which tsx
(no output / not installed)

$ which npx
/root/.nvm/versions/node/v26.13.1/bin/npx

$ which tsc
(no output; TypeScript not installed globally; install-test project used typescript@7.1.2)
```

`opencode --help` (full output saved in `/tmp/opencode/recon/opencode-help.txt`):

```text
DESCRIPTION
  OpenCode command line interface
USAGE
  opencode <subcommand> [flags] [<directory>]
ARGUMENTS
  directory string    Directory to start OpenCode in (optional)
FLAGS
  --standalone            Run with a private server instead of the background service
  --server string         Connect to a server URL instead of the background service
  --auto                  Auto-approve permissions that are not explicitly denied
  --continue, -c          Continue the last session
  --session, -s string    Session ID to continue, or to create if it does not exist
  --prompt string         Prompt to use
SUBCOMMANDS
  upgrade, update    Upgrade OpenCode to the latest or a specific version
  uninstall          Uninstall OpenCode, keeping session data, configuration, and state
  acp                Start an Agent Client Protocol server
  api                Make a request to the running server
  debug              Debugging and troubleshooting tools
  auth               manage integrations and credentials
  mcp                Manage MCP (Model Context Protocol) servers
  plugin             Manage plugins
  models             List all available models
  stats              Show shareable usage statistics
  mini               Start the minimal interactive interface
  run                Run OpenCode with a message
  session            Manage sessions
  service            Manage the background server
  reload             Reload configuration
  pair               Print one-time links to connect a browser or app
  serve              Start the v2 API and web server
```

`opencode plugin --help` subcommands: `list`, `add`, `check`, `update`, `remove`.
`opencode plugin list --help`: flags `--builtin` (Include built-in server plugins), plus global `--standalone`/`--server` flags; no `--json` flag.

`opencode serve --help` (exact body):

```text
DESCRIPTION
  Start the v2 API and web server
USAGE
  opencode serve [flags]
FLAGS
  --hostname string
  --port integer
  --cors string        Additional allowed CORS origin (repeat for multiple origins)
  --service
  --stdio
```

`opencode session --help` subcommands: `list`, `delete`, `export`, `import`.
`opencode auth --help` subcommands: `list`, `login`, `logout`, `export`, `import`, `switch`.
`opencode models --help`: lists models; flags `--standalone`, `--server`.

---

## 2. Can OpenCode run here? Config / state / provider state

Config dir listings (names only; no file contents with potential secrets were dumped):

```text
~/.config/opencode/
  .gentle-ai-default-agent.json, .gentle-ai-telemetry-runtime.json, AGENTS.md,
  agents/, cli.json, commands/, node_modules/, opencode.json, opencode.json.bak-*,
  package-lock.json, package.json, plugins/, service.json, skills/, themes/, tui.json

~/.config/opencode/plugins/
  engram.ts, model-variants.ts, opencode-review-transport.ts, skill-registry.ts,
  telemetry-runtime.ts, sidebar-status/{index.ts,odd.ts,rpc.ts,tui.tsx,tsconfig.json,test/,types/}
  (sidebar-status has NO package.json)

~/.config/opencode/agents/: full-orchestrator.md, reviewer.md, swarm-worker.md
~/.config/opencode/commands/: skill-creator.md, skill-registry.md

~/.local/share/opencode/
  log/, opencode.db (763,822,080 bytes at check), opencode.db-shm, opencode.db-wal,
  repos/, shell/, snapshot/, tool-output/, worktree/

~/.local/state/opencode/
  latest/, locks/, model.json, prompt-history.jsonl, pty/, service.json
```

`opencode.json*` under `/root/dev` (glob `**/opencode.json*`):
- `/root/dev/nepturnos-systems/opencode.json` (only one; contents: `$schema` and `mcp.nx-mcp` local npx server).

User config top-level keys (names only): `$schema, agent, default_agent, mcp, model, permission, providers, share, plugins`.
`plugins` = `["@jonathand34/opencode-plugin-muse@1.2.0"]`. Existing local `.ts` plugins are auto-discovered.
`cli.json` has `$schema`, `session.sidebar`; `tui.json` has `plugin: ["opencode-subagent-statusline"]`.

Command outcomes:

```text
$ opencode plugin list
ID                                   VERSION  SOURCE
engram                               local    /root/.config/opencode/plugins/engram.ts
gentle-ai.model-variants             local    /root/.config/opencode/plugins/model-variants.ts
gentle-ai.opencode-review-transport  local    /root/.config/opencode/plugins/opencode-review-transport.ts
gentle-ai.skill-registry             local    /root/.config/opencode/plugins/skill-registry.ts
gentle-ai.telemetry-runtime          local    /root/.config/opencode/plugins/telemetry-runtime.ts
opencode-muse                        1.2.0    @jonathand34/opencode-plugin-muse@1.2.0
sidebar-status                       local    /root/.config/opencode/plugins/sidebar-status
```
(`opencode plugin list --builtin` additionally lists built-in server plugins such as `opencode.agent`,
`opencode.browser`, `opencode.command`, `opencode.config.*`, `opencode.goal`, `opencode.models.dev`,
`opencode.prompt.*`, plus local plugins.)

```text
$ opencode models            # exit 0
70 lines total; providers observed: meta, muse, nan, opencode, opencode-go
32 opencode-go/* models, including:
  opencode-go/beam-contributor, claude-haiku-5-5, deepseek-v4-pro,
  deepseek-v4.1-flash, deepseek-v4.1-flash-fast, gemini-4-argon,
  glm-5.3, glm-5.3-fast, glm-5.3-flash, glm-5.4, gpt-5.6-luna,
  gpt-6-luna, grok-4.7, hy4, hy4-flash, kimi-k3, kimi-k3.1-pro, ...
(full list: /tmp/opencode/recon/opencode-models.txt)

$ opencode auth list
Meta              Meta                        stored
OpenCode Console  Personal                    stored

$ opencode service status
http://127.0.0.1:49374
```

Conclusion: CLI and background server run, auth/console credentials are stored, and a connected
`opencode-go` provider with models is visible. No LLM prompt was sent (avoided side effects/token spend).
`opencode2` is not a newer binary; it points to the same `@opencode/cli@2.3.2` executable.

Note: the `opencode` binary is an ELF Bun-compiled executable (`strings` shows `Bun v`); Node 26 is the
separate JS toolchain used for npm/tsc.

---

## 3. `@opencode/plugin` package recon

### Registry/pack

```text
$ npm view @opencode/plugin version dist-tags --json
{
  "version": "2.6.6",
  "dist-tags": {
    "reserved": "0.0.0-reserved",
    "beta": "0.0.0-beta-19507",
    "latest": "2.6.6",
    "dev": "0.0.0-dev-1541"
  }
}
# @opencode/client, @opencode/schema, @opencode/sdk: 2.6.6 latest
# @opencode/cli: 2.6.6 latest
# @opencode/plugin published versions include 2.0.26 ... 2.3.2 ... 2.6.6
# npm registry: https://registry.npmjs.org/ ; npm ping PONG 157ms
```

`npm pack @opencode/plugin@latest` -> `opencode-plugin-2.6.6.tgz` (140,704 bytes; unpacked 748,232 bytes).
Extracted to `/tmp/opencode/recon/pkg-2.6.6/package`; also packed/extracted 2.3.2, 2.4.0, 2.5.0, 2.6.0,
`@opencode/client` 2.6.6/2.3.2, `@opencode/schema` 2.6.6/2.3.2, `@opencode/util` 2.3.2.

`package.json` (2.6.6, key fields):

```json
{
  "name": "@opencode/plugin",
  "version": "2.6.6",
  "type": "module",
  "license": "MIT",
  "exports": {
    ".": { "types": "./dist/promise/index.d.ts", "import": "./dist/promise/index.js" },
    "./effect": { "types": "./dist/effect/index.d.ts", "import": "./dist/effect/index.js" },
    "./host": { "types": "./dist/host.d.ts", "import": "./dist/host.js" },
    "./runtime": { "types": "./dist/runtime.d.ts", "import": "./dist/runtime.js" },
    "./tui": { "types": "./dist/tui/index.d.ts", "import": "./dist/tui/index.js" },
    "./gui-experimental/tsconfig.json": "./gui-experimental/tsconfig.json",
    "./gui-experimental/plugin.schema.json": "./gui-experimental/plugin.schema.json",
    "./gui-experimental/opencode.d.ts": "./gui-experimental/opencode.d.ts",
    "./gui-experimental/types/*": "./gui-experimental/types/*",
    "./*": { "types": "./dist/*.d.ts", "import": "./dist/*.js" }
  },
  "dependencies": {
    "@ai-sdk/provider": "3.0.19",
    "@opencode/ai": "2.6.6",
    "@opencode/client": "2.6.6",
    "@opencode/protocol": "2.6.6",
    "@opencode/schema": "2.6.6",
    "@opencode/util": "2.6.6",
    "effect": "4.1.0"
  },
  "peerDependencies": {
    "@opencode/theme": "2.6.6",
    "@opentui/core": ">=0.8.0",
    "@opentui/solid": ">=0.8.0",
    "solid-js": ">=1.9.0"
  },
  "peerDependenciesMeta": { "@opencode/theme": {"optional": true}, "@opentui/core": {"optional": true}, "@opentui/solid": {"optional": true}, "solid-js": {"optional": true} }
}
```

2.3.2 has the same core exports but adds old GUI subpaths (`./gui`, `./gui/*`, etc.) and lacks
`./gui-experimental/*`. 2.6.6 dropped `./gui` subpaths in favor of `./gui-experimental/*`. Both have
`#plugin-source` imports conditional `bun`/`node`.

### `Plugin.define` and Context (Promise API, 2.6.6)

`dist/promise/plugin.d.ts` exact:

```ts
export interface Plugin {
    readonly id: string;
    readonly setup: (context: Context) => Promise<Cleanup | void> | Cleanup | void;
}
export type Cleanup = () => Promise<void> | void;
export declare function define(plugin: Plugin): Plugin;

export interface Context {
    readonly app: App;                         // { name, version, channel }
    readonly location: Location.Info;          // { directory, workspaceID?, project: { id, directory, canonical } }
    readonly options: PluginOptions;           // Readonly<Record<string, any>>
    readonly agent: AgentDomain;
    readonly aisdk: AISDKDomain;
    readonly command: CommandDomain;
    readonly credential: Pick<CredentialApi, "activate">;
    readonly event: EventDomain;
    readonly experimental: {
        readonly terminal: Pick<OpenCodeClient["experimental"]["persistentPty"], "read">;
        readonly generate: Omit<ExperimentalGenerateApi, "video" | "speech">;
        readonly artifact: ExperimentalArtifactDomain;
        readonly automation: Pick<OpenCodeClient["experimental"]["automation"], "create" | "list" | "delete">;
        readonly push: ExperimentalPushDomain;
    };
    readonly integration: IntegrationDomain;
    readonly mcp: MCPDomain;
    readonly model: ModelDomain;
    /** @deprecated Use `experimental.generate.text`. */
    readonly generate: Pick<ExperimentalGenerateApi, "text">;
    readonly permission: PermissionDomain;
    readonly plugin: Pick<PluginApi, "list">;
    readonly provider: ProviderDomain;
    readonly reference: ReferenceDomain;
    readonly rpc: RpcDomain;
    readonly session: SessionDomain;
    readonly shell: ShellDomain;
    readonly skill: SkillDomain;
    readonly storage: StorageDomain;
    readonly tool: ToolDomain;
    readonly vcs: VcsDomain;
    readonly websearch: WebSearchDomain;
    readonly worktree: WorktreeDomain;
}
```

2.3.2 Context differs: `experimental` only has `terminal`, `generate` (Omit video), `artifact`; there is
**no `experimental.automation` or `experimental.push`**. 2.4.0 also lacks them. 2.5.0 added both.
2.6.6 `experimental.generate` also omits `speech`; 2.3.2 omits only `video`. Agent/Tool domain methods
differ slightly (below).

Effect API (`@opencode/plugin/effect`, `dist/effect/plugin.d.ts`): same `Context` shape/domains, but methods
return Effect values, hooks callbacks return Effects, `Plugin` is `{ id, effect(context): Effect<void> }`
instead of `{ id, setup }`. Both share one `Context` shape conceptually; Promise API is simplest to author.

### Session types (exact, `@opencode/client/promise/generated/types.d.ts`, identical in 2.3.2 and 2.6.6)

Verified programmatically: `SessionCreateInput`, `SessionGetInput`, `SessionListInput`,
`SessionSwitchAgentInput`, `SessionSwitchModelInput`, `SessionPromptInput`, `SessionContextInput`,
`ExperimentalSessionWaitInput` are byte-identical between client 2.3.2 and 2.6.6.

```ts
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
export type SessionListOutput = SessionsResponse;
// SessionsResponse = { data: Array<SessionInfo>; cursor: { previous?: SessionsCursor | null; next?: SessionsCursor | null } }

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
    readonly location?: {
        readonly directory: string;
    } | null | undefined;
    readonly metadata?: {
        readonly [x: string]: JsonValue;
    } | null | undefined;
    readonly permissions?: ReadonlyArray<{
        readonly action: string;
        readonly resource: string;
        readonly effect: "allow" | "deny" | "ask";
    }> | null | undefined;
};
export type SessionCreateOutput = SessionInfo; // (extracted from { data: SessionInfo }["data"])

export type SessionGetInput = {
    readonly sessionID: string;
};
export type SessionGetOutput = SessionInfo;

export type SessionSwitchAgentInput = {
    readonly sessionID: string;
    readonly agent: string;
};
export type SessionSwitchAgentOutput = void;

export type SessionSwitchModelInput = {
    readonly sessionID: string;
    readonly model: {
        readonly id: string;
        readonly providerID: string;
        readonly variant?: string;
    };
};
export type SessionSwitchModelOutput = void;

export type SessionPromptInput = {
    readonly sessionID: string;
    readonly id?: string | null | undefined;
    readonly text: string;
    readonly files?: ReadonlyArray<{
        readonly uri: string;
        readonly source?: {
            readonly type: "inline";
        } | {
            readonly type: "uri";
            readonly uri: string;
        };
        readonly name?: string;
        readonly description?: string;
        readonly mention?: {
            readonly start: number;
            readonly end: number;
            readonly text: string;
        };
    }> | undefined;
    readonly agents?: ReadonlyArray<{
        readonly name: string;
        readonly mention?: {
            readonly start: number;
            readonly end: number;
            readonly text: string;
        };
    }> | undefined;
    readonly skills?: ReadonlyArray<{
        readonly id: string;
        readonly mention?: {
            readonly start: number;
            readonly end: number;
            readonly text: string;
        };
    }> | undefined;
    readonly metadata?: {
        readonly [x: string]: JsonValue;
    } | undefined;
    readonly delivery?: ("steer" | "queue") | null | undefined;
    readonly resume?: boolean | null | undefined;
};
export type SessionPromptOutput = SessionInboxUser; // { id, sessionID, time:{created}, type:"user", payload, delivery }

export type SessionContextInput = {
    readonly sessionID: string;
};
export type SessionContextOutput = ReadonlyArray<SessionMessageInfo>; // union of user/assistant/synthetic/skill/shell/compaction/idle/... messages

export type ExperimentalSessionWaitInput = {
    readonly sessionID: string;
};
export type ExperimentalSessionWaitOutput = void;
```

`SessionInfo` fields (decoded type):
```ts
export type SessionInfo = {
    id: SessionID; parentID?: SessionID;
    fork?: { sessionID: SessionID; boundary: SessionForkBoundary };
    projectID: ProjectID; agent?: AgentID; model?: ModelRef;
    cost: MoneyUSD; tokens: TokenUsageInfo;
    outcome?: "succeeded" | "failed" | "interrupted";
    time: { created: number; updated: number; busy?: number; idle?: number; viewed?: number; archived?: number };
    title?: string; subpath?: RelativePath; metadata?: SessionMetadata;
    permissions?: PermissionRuleset; revert?: SessionRevert;
    location: LocationPublicRef;
};
```

`SessionDomain` (2.6.6):
```ts
export type SessionDomain =
  Pick<SessionApi, "list" | "create" | "get" | "remove" | "switchAgent" | "switchModel" |
       "prompt" | "generate" | "command" | "compact" | "synthetic" | "interrupt" |
       "update" | "move" | "context" | "form"> &
  Pick<ExperimentalSessionApi, "wait" | "instructions"> &
  { readonly hook: ModelHooks<SessionHooks> };
```
2.3.2 lacks `"form"`; 2.6.6 SessionHooks adds `"experimental.step"`; both have hooks `fork`, `prompt`,
`context`, `compaction`, `generate`, `title`, `experimental.model.resolve`, `model.request`,
`http.request`, `http.response`, `experimental.ws.handshake/send/receive`, `retry`, `experimental.idle`.

**Agent/model override answer**:
- Yes, `ctx.session.create({ agent: "my-agent", model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" } })`
  sets both directly.
- `ctx.session.switchAgent({ sessionID, agent })` and `ctx.session.switchModel({ sessionID, model })` change
  subsequent requests on an existing session.
- `ctx.session.prompt` has no agent/model fields. Only prompt content/metadata/delivery/resume.
- Model ref shape everywhere: `{ id: string; providerID: string; variant?: string }`. In schema it is
  `Model.Ref`; parsed string form is `"providerID/id"` with optional `"#variant"` (see `Model.Ref.parse` in
  `@opencode/schema/model`). `SessionCreateInput`/`SwitchModelInput` use plain strings; `Agent.Info.model`
  uses the branded decoded `Model.Ref` (use `Model.Ref.parse(...)`).

### Agent

`AgentDomain` = client `AgentApi` (list/get API) + `transform` + `reload`:

```ts
export interface AgentEditor {
    list(): readonly Types.DeepMutable<Agent.Info>[];
    get(id: string): Types.DeepMutable<Agent.Info> | undefined;
    default(id: string | undefined): void;
    update(id: string, update: (agent: Types.DeepMutable<Agent.Info>) => void): void;
    remove(id: string): void;
}
// list/get API return { location: LocationPublicRef; data: AgentInfo[]/AgentInfo }

export type AgentInfo = {
    id: AgentID;
    name: string;
    model?: ModelRef;
    request: ProviderRequest; // { settings, headers, body }
    system?: string;
    instructions?: string | { selected: string; unselected: string }; // 2.6.6+ only
    description?: string;
    mode: "subagent" | "primary" | "all";
    hidden: boolean;
    color?: AgentColor;
    steps?: number;
    permissions: PermissionRuleset;
};
```

- 2.3.2 `Agent.Info` has `system` but **not** `instructions`; 2.6.6 adds `instructions`.
- `Agent.Info.default(id)` exists (mode `"primary"`, hidden `false`, permissions default allowing `*`).
- **Registering a custom agent**: no `add`; `editor.update("my-agent", (agent) => { ... })` creates it if
  missing (per docs and behavior), or edits existing. `editor.default("my-agent")` selects default.
  `editor.remove(id)` removes. `ctx.agent.reload()` replays transforms after external data changes.
- Transform callbacks are synchronous; `ctx.agent.transform(cb)` returns a Promise<Registration>.
- Verified TS sample (compiles clean against 2.6.6):
```ts
await ctx.agent.transform((editor) => {
  editor.update("recon-agent", (agent) => {
    agent.system = "You are recon."
    agent.mode = "subagent"
    agent.model = Model.Ref.parse("opencode-go/deepseek-v4.1-flash")
  })
})
```

### Tool

`dist/promise/tool.d.ts` (2.6.6):

```ts
export interface ToolContext extends Omit<Tool.Context, "progress" | "cancel"> {
    readonly signal: AbortSignal;
    readonly progress: (update: Tool.Metadata) => Promise<void>;
}
export type Info<...> = Omit<Tool.Info<...>, "execute"> & {
    readonly execute: (input, context: ToolContext) => Promise<Tool.Result<Output | CMOutput>>;
};
export interface ToolEditor {
    list(): readonly (Info & { readonly id: string })[];
    get(id: string): (Info & { readonly id: string }) | undefined;
    namespace(namespace: Tool.Namespace): void;
    add<Input, Output = undefined, CMInput = Input, CMOutput = Output>(tool: Info<...>): void;
    update(id: string, update: (tool: Types.Mutable<Info>) => void): void; // missing IDs ignored
    remove(id: string): void;
}
export interface ToolDomain {
    readonly transform: Transform<ToolEditor>;
    readonly reload: () => Promise<void>;
    readonly list: () => Promise<readonly (Info & { id: string })[]>;
    readonly hook: Hooks<ToolHooks>;
}
```

`Tool.Info` (from `@opencode/schema/tool`, 2.6.6) fields:
```ts
{
  readonly name: string;
  readonly input: ValueSchema; // Schema.Codec<A, any> | StandardSchemaV1<any, A> | JsonSchema.JsonSchema
  readonly freeform?: { type: "text" | "regex" | "lark"; field?; pattern?; grammar? };
  readonly description: string;
  readonly execute: (input, context: Tool.Context) => Effect.Effect<Result, Error>; // Promise API wraps to Promise
  readonly output?: ValueSchema;
  readonly options?: {
    namespace?: string;
    permission?: string;
    codemode?: boolean | { pinned?: boolean; description?: string; input?: CMInput; output?: CMOutput; idempotent?: boolean };
    pinned?: boolean; // deprecated
  };
}
```
`Tool.Context` (schema 2.6.6): `sessionID`, `agent`, `messageID`, `id` (CallID), `progress`, `cancel?`,
`codemode?: boolean`, `automation?: { id: Automation.ID }`, `tool: { call(name, input) }`.
Promise `ToolContext` replaces cancel with cooperative `signal: AbortSignal` and promise-based `progress`.
`Tool.Result`: `{ output?, content?: string | Content[], metadata? }`; `Content` = `{type:"text",text}` or
`{type:"file",uri,mime,name?}`; `Tool.Error` is schema class with message/error?/metadata?.
2.3.2 differences: Promise `ToolContext` has no `signal`; `Tool.Options` codemode only `boolean`/`true` +
`pinned`; no `automation`/`codemode` in Tool.Context; ValueSchema excludes nothing else.

- Docs example works with a plain JSON Schema object; `namespace` + `codemode: true` accepted.
- Tool effective IDs use the effective name; namespace dots become `_`, invalid name chars become `_`;
  `update`/`remove` use effective name (e.g. `acme_greeting`). `ToolEditor.update` ignores missing IDs;
  creating requires `add`.
- **Import gotcha**: `@opencode/plugin` Promise root exports `Agent, Artifact, Command, Connection,
  Credential, Integration, Location, Mcp, Model, PersistentPty, Provider, Reference, Rpc, Skill, Vcs,
  WebSearch, Worktree` — **no `Tool`** (Effect root does `export { Tool } from "@opencode/schema/tool"`).
  Type import works via `import type { Info } from "@opencode/plugin/promise/tool"` or
  `import type { Tool } from "@opencode/schema/tool"` (tested with tsc exit 0). For schemas, use `Schema`
  from `effect` or plain JSON Schema.
- Compile-verified tool snippet:
```ts
await ctx.tool.transform((editor) => {
  editor.namespace({ name: "recon", description: "Recon tools" })
  editor.add({
    name: "ping",
    description: "Ping",
    input: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"], additionalProperties: false },
    options: { namespace: "recon", codemode: true },
    execute: async (input, context) => {
      await context.progress({ status: "working" })
      return { content: `pong ${(input as { msg: string }).msg}` }
    },
  })
})
```

### Command

```ts
export interface CommandInvocation {
    readonly sessionID: Session.ID;
    readonly prompt: PromptInput.Prompt;   // { text, files?, agents?, skills? }
    readonly delivery: SessionInbox.Delivery; // "steer" | "queue"
}
export interface CommandDefinition {
    readonly name: string;
    readonly description?: string;
    readonly execute: (input: CommandInvocation) => Promise<void>;
}
export interface CommandEditor { add(definition: CommandDefinition): void; }
export interface CommandDomain extends Pick<CommandApi, "list"> {
    readonly transform: Transform<CommandEditor>;
    readonly reload: () => Promise<void>;
}
```
Same in 2.3.2 and 2.6.6. Compile-verified snippet:
```ts
await ctx.command.transform((editor) => {
  editor.add({
    name: "recon-hello",
    description: "Hello",
    execute: async ({ sessionID, prompt, delivery }) => {
      await ctx.session.prompt({ sessionID, text: "Hello " + prompt.text, delivery })
    },
  })
})
```

### Storage

```ts
export interface StorageDomain {
    readonly get: (key: string) => Promise<Schema.Json | undefined>;
    readonly set: (key: string, value: Schema.Json) => Promise<void>;
    readonly remove: (key: string) => Promise<void>;
    readonly scan: (options: StorageScanOptions) => Promise<StorageScanResult>;
}
export interface StorageEntry { readonly key: string; readonly value: Schema.Json; }
export interface StorageScanOptions { readonly prefix: string; readonly after?: string; readonly limit?: number; }
export interface StorageScanResult { readonly entries: readonly StorageEntry[]; readonly next?: string; }
```
Value constraint: `Schema.Json` — durable JSON only (no undefined/functions/Date/class instances). Scope is
the plugin; keys scanned by prefix. Same shape in 2.3.2 and 2.6.6. (TUI has separate `context.storage`.)

### Events

```ts
export interface EventDomain {
    readonly subscribe: <Type extends EventType = EventType>(
      options?: SubscribeOptions<Type>
    ) => AsyncIterable<SelectedEvent<OpenCodeEvent, Type>>;
}
// SubscribeOptions = { types?: ReadonlyArray<Type>; signal?: AbortSignal; onActivity?: () => void }
// EventType = Exclude<OpenCodeEvent["type"], "server.connected" | `experimental.space.${string}`>  (2.6.6)
// 2.3.2 excluded only "server.connected"
```
Plugins never receive `server.connected` (docs) and 2.6.6 excludes experimental space events. Unknown type
names are ignored with a warning in server log. Use `AbortController` and abort in cleanup. Events are
live-only (client docs); filtering happens server/client side. Event envelope fields: `id`, `created`,
`metadata?`, `type`, `location?`, optional `durable: { aggregateID, seq, version }` for durable events, and
`data`.

Session event payload shapes (`data` fields; from client 2.6.6 generated types; same event names existed in
2.3.2 except note `session.message.content.updated` may be 2.6.x; 2.3.2 generated types should be checked
if targeting 2.3.2):

```text
session.execution.started     :: sessionID
session.execution.succeeded   :: sessionID
session.execution.failed      :: sessionID; error: SessionStructuredError
session.execution.interrupted :: sessionID; reason: "user" | "shutdown" | "superseded" | "inactivity"
session.idle                  :: sessionID
session.status                :: sessionID; status: SessionStatus
session.created               :: sessionID; projectID; location; subpath?; parentID?; slug; title?; agent?; model?; metadata?; permissions?; version
session.deleted               :: sessionID
session.renamed               :: sessionID; title
session.agent.selected        :: sessionID; agent; previous?
session.model.selected        :: sessionID; model: ModelRef; previous?: ModelRef
session.moved                 :: sessionID; location; projectID; subpath?
session.permissions           :: sessionID; permissions: PermissionRuleset
session.metadata.updated      :: sessionID; metadata
session.viewed                :: sessionID; idle
session.archived/unarchived   :: sessionID
session.step.started          :: sessionID; assistantMessageID; agent; model: ModelRef; credentialID?; snapshot?; started
session.step.first-token      :: sessionID; assistantMessageID
session.step.streamed         :: sessionID; assistantMessageID
session.step.ended            :: sessionID; assistantMessageID; finish; rawFinish?; native?; cost; tokens; snapshot?; files?
session.step.failed           :: sessionID; assistantMessageID; error; finish?; rawFinish?; native?; cost?; tokens?; snapshot?; files?
session.text.started          :: sessionID; assistantMessageID; ordinal
session.text.delta            :: sessionID; assistantMessageID; ordinal; delta
session.text.ended            :: sessionID; assistantMessageID; ordinal; text; native?
session.reasoning.started     :: sessionID; assistantMessageID; ordinal; native?
session.reasoning.delta       :: sessionID; assistantMessageID; ordinal; delta
session.reasoning.ended       :: sessionID; assistantMessageID; ordinal; text; native?
session.tool.input.started    :: sessionID; assistantMessageID; id; name
session.tool.input.delta      :: sessionID; assistantMessageID; id; delta
session.tool.input.ended      :: sessionID; assistantMessageID; id; text
session.tool.called           :: sessionID; assistantMessageID; id; input: Record<string, any>; executed: boolean; native?
session.tool.progress         :: sessionID; assistantMessageID; id; metadata: Record<string, JsonValue>
session.tool.success          :: sessionID; assistantMessageID; id; content: ToolContent[]; metadata?; executed: boolean; native?
session.tool.failed           :: sessionID; assistantMessageID; id; error: SessionStructuredError; content?; metadata?; executed: boolean; native?
session.tool.durable          :: sessionID; assistantMessageID; id; data: JsonValue
session.retry.scheduled       :: sessionID; assistantMessageID; attempt; at; error
session.usage.updated         :: sessionID; cost; tokens
session.usage.recorded        :: sessionID; source: "title" | "compaction" | "generate"; cost; tokens
session.compaction.started    :: sessionID; reason: "auto" | "manual"; inputID?
session.compaction.delta      :: sessionID; text
session.compaction.ended      :: sessionID; reason; model?; credentialID?; native?; text; cost?; tokens?
session.compaction.failed     :: sessionID; reason; error; inputID?; cost?; tokens?
session.shell.started/ended   :: sessionID; shell; output? (ended)
session.inbox.enqueued        :: sessionID; inboxID; item: SessionInboxItem
session.inbox.delivered       :: sessionID; inboxID
session.inbox.cancelled       :: sessionID; inboxID
session.inbox.delivery.changed:: sessionID; inboxID; delivery: SessionInboxDelivery
session.skill.activated       :: sessionID; id; name; text
session.synthetic             :: sessionID; text; description?; metadata?
session.revert.staged/cleared/committed :: sessionID (+ revert / to)
session.asset.added/updated/removed    :: sessionID; asset/assetID
session.instructions.updated  :: sessionID; delta; text?
session.message.content.updated :: sessionID; messageID; content
```
Envelope example for durable events (`session.execution.succeeded`):
`{ id, created, metadata?, type: "session.execution.succeeded", durable: { aggregateID, seq, version: 1 }, location?, data: { sessionID } }`.

### Model domain

```ts
export interface ModelDomain extends ModelApi { // API list/default via client
    readonly transform: Transform<ModelEditor>;
    readonly reload: () => Promise<void>;
}
export interface ModelEditor {
    list(providerID?: string): readonly DeepMutable<Model.Info>[];
    get(providerID: string, modelID: string): DeepMutable<Model.Info> | undefined;
    update(providerID: string, modelID: string, update: (model: DeepMutable<Model.Info>) => void): void;
    remove(providerID: string, modelID: string): void;
    readonly default: { get(): { providerID: string; modelID: string } | undefined; set(providerID: string, modelID: string): void };
    readonly provider: { list(): readonly ProviderRecord[]; get(providerID: string): ProviderRecord | undefined };
}
```
API methods: `ctx.model.list(input?) -> Promise<{ location, data: ModelInfo[] }>`;
`ctx.model.default(input?) -> Promise<{ location, data: ModelInfo | null }>`. ModelInfo has `id`, `modelID`,
`providerID`, `name`, capabilities, variants, enabled, limit, cost, etc. `editor.list()` includes disabled
models; `editor.default.get/set` use `(providerID, modelID)` (note `modelID`, not `ModelInfo.id`).
2.3.2 ModelEditor existed too (same shape).

### Push (requires >=2.5.0 runtime)

`dist/promise/push.d.ts` 2.6.6:
```ts
export interface PushNotification {
    readonly id: string;          // resending same id replaces notification
    readonly sessionID: string;   // tapping opens this session
    readonly title?: string;      // defaults to session title
    readonly body: string;
    readonly attention?: boolean; // default false; reaches "attention" phones if true
}
export interface PushSend { // passed to hook("send")
    readonly id: string;
    readonly type: "turn" | "form" | "permission" | "plugin";
    readonly sessionID: string;
    readonly directory: string;
    readonly time: number;
    attention: boolean;
    data: Push.Data;
    title: string;
    body: string;
    skip: boolean;
}
export interface ExperimentalPushDomain {
    readonly hook: Hooks<PushHooks>; // Hooks<{ send: PushSend }>
    readonly send: (notification: PushNotification) => Promise<void>;
    readonly clear: (ids: ReadonlyArray<string>) => Promise<void>;
}
```
Docs/behavior: `send` runs the location's `send` hooks, does nothing when no phone registered; unknown
session fails; same id replaces; clears only when session archived/deleted or explicit clear. Hook can
modify only `title`, `body`, `attention`, `data`, `skip`. **Current CLI 2.3.2 has no push types/runtime**;
`@opencode/client@2.3.2` also has no push endpoints (only client 2.6.6 has `experimental.push.*`).

### Automations (requires >=2.5.0 runtime for ctx API)

In 2.6.6 `ctx.experimental.automation` is only `Pick<OpenCodeClient["experimental"]["automation"],
"create" | "list" | "delete">`. Full client has `create, list, get, update, pause, resume, run, delete`.
Plugin-facing input/output (from `@opencode/client` generated types):
```ts
type ExperimentalAutomationCreateInput = {
  sessionID?: string; directory?: string; name: string;
  trigger:
    | { type: "at"; at: string; tz?: string }
    | { type: "every"; every: string; tz?: string }
    | { type: "cron"; cron: string; tz?: string }
    | { type: "event"; server: string; event: string; args?: Record<string, JsonValue> };
  action:
    | { type: "prompt"; prompt: string; to?: { session: string; subagent?: never; model?: never }
                                        | { subagent: string; session?: never; model?: string } }
    | { type: "code"; code: string; args?: JsonValue }
    | { type: "shell"; command: string };
  expires?: string; timeout?: string; state?: JsonValue;
};
type ExperimentalAutomationListInput = { sessionID?: string; directory?: string };
type ExperimentalAutomationDeleteInput = { automationID: string };
// create/get/update/pause/resume/run return Automation.Info; list returns Automation.Info[]
```
`Automation.Info` includes `id`, `name`, `projectID`, `sessionID?`, `directory`, `trigger`, `tz`, `action`,
`expires?`, `status: "active"|"paused"|"done"`, `nextDueAt?`, `runCount`, `lastRunAt?`, `lastOutcome?`,
`lastOutput?`, `timeout?`, `running?`, `state?`, `time: {created, updated}`. Creation fails while
automations are off where they would run (config schema has `automations?: boolean`). 2.3.2: plugin Context
lacks automation (though client 2.3.2 has automation HTTP methods); 2.6.6 Tool.Context has
`automation?: { id }` and `codemode?: boolean`.

---

## 4. TUI plugin (`@opencode/plugin/tui`)

Real exports (`dist/tui/index.d.ts`): `export * as Plugin from "./plugin.js"; export { PluginContextProvider,
usePlugin } from "./solid.js"`. `@opencode/plugin/tui/context` resolves via wildcard export to
`dist/tui/context.d.ts` (types export `Context` and many UI types).

```ts
export interface Definition { readonly id: string; readonly setup: (context: Context) => Promise<Cleanup|void>|Cleanup|void; }
export declare function define(plugin: Definition): Definition;
```
`Context` fields (2.6.6):
`options: Readonly<Record<string, any>>`, `location: LocationRef | undefined`, `app: {version, channel}`,
`renderer: CliRenderer`, `client: OpenCodeClient`, `data: Data`, `attention: Attention`,
`theme: ResolvedTheme`, `themeMode: "dark"|"light"`, `markdown: { registerCodeBlockRenderer(...),
registerInlineMathRenderer(...) }`, `keymap: Keymap`, `storage: Storage` (`store(key,{initial})` returns
`[Store<Value>, update]` JSON durable synced across TUI instances; `memory(...)` ephemeral non-JSON),
`ui: UI` (`dialog` alert/confirm/prompt/select/show/...; `toast.show({title?,message,variant?,duration?,sessionID?})`;
`format.path`; `router`; `panel`; `tabs`; `model`; `slot`).

`Data`: `on<Type>(type, handler) => () => void`, `listen(handler) => () => void`, `session` collection
(list/get/root/family/cost/status/pending/message/permission/form), `project`, `job` (2.6.6+ only),
`shell`, `location` (default/sync/invalidate/vcs/agent/command/integration/mcp/model/provider/
reference/skill collections).
`Keymap`: `layer(factory: () => KeymapLayer): void`, `dispatch(id, input?)`, `shortcuts(id)`,
`commands()`, `pending()`, `active()`, `mode.current()`, `mode.push(mode)`. `KeymapLayer`: `mode?`,
`enabled?`, `target?`, `priority?`, `commands?: KeymapCommand[]`, `bindings?: string[]`. `KeymapCommand`:
`id?`, `title?`, `description?`, `group?`, `enabled?`, `bind?`, `palette?`, `slash?: {name,aliases?,arguments?}`,
`suggested?`, `run(input?, event?)`.

**Docs confirmation**: fetched https://opencode.ai/docs/build/plugins/cli (title "Building TUI plugins").
Examples match types: `import { Plugin } from "@opencode/plugin/tui"`, `context.ui.toast.show({message,
variant})`, `context.data.on("session.execution.succeeded", ...)` returns unsubscribe, `context.client.plugin.list(...)`,
`context.keymap.layer(() => ({ mode:"global", priority:10, commands:[...], bindings:["acme.status"] }))`,
slots, routes, dialogs, storage. A TSX sample matching docs compiled cleanly with tsc (`tui-sample.tsx` exit 0).
2.3.2 TUI has all key fields used in docs (keymap/client/ui.toast/data.on) but lacks 2.6.6 additions:
`data.job.list`, `markdown.registerInlineMathRenderer`, and some UI model/panel fields? (2.3.2 context
listing shows `ui.model`, `keymap`, `storage`, `client`, `data`; diff only showed job + inline math in
2.6.6 context header, so most docs examples hold on 2.3.2). TUI plugin id is separate from server plugin id.

Optional peers: `@opentui/core >=0.8.0`, `@opentui/solid >=0.8.0`, `solid-js >=1.9.0`, `@opencode/theme`
(optional). TUI-only packages per latest docs go in `cli.json`; existing install has `tui.json` with
`plugin` and `cli.json` without plugins (version drift; check target CLI docs).

---

## 5. `@opencode/client`

- Installable: `npm pack @opencode/client@2.6.6` (~1.13s, 151,354 bytes); `npm install @opencode/plugin@2.6.6`
  pulled `@opencode/client@2.6.6` + deps. Also 2.3.2 exists.
- Exports: root `.` -> Promise client; `./promise`, `./promise/api`, `./service`, `./solid`, `./effect`,
  `./effect/api`, `./mcp`. README calls it private generation target for clients derived from server
  HttpApi; Promise client uses `fetch` (browser-compatible); Effect entrypoint uses Effect HttpClient.
- Top-level API:
```ts
import { OpenCode } from "@opencode/client"
const client = OpenCode.make({ baseUrl: "http://127.0.0.1:49374", fetch?, headers? })
const session = await client.session.create({ location: { directory } })
await client.session.prompt({ sessionID: session.id, text: "..." })
for await (const event of client.event.subscribe({ types: ["config.updated"], signal })) { ... }
```
`ClientOptions = { readonly baseUrl: string; readonly fetch?: typeof fetch; readonly headers?: RequestInit["headers"] }`;
`RequestOptions = { signal?: AbortSignal; headers?: RequestInit["headers"]; onActivity?: () => void }`
on each method's optional last argument. Event subscribe options: `{ types?, signal?, onActivity? }`;
unlike plugin ctx, client event subscriptions always include `server.connected`.
- Service helper: `import { Service } from "@opencode/client/service"` -> `Service.discover()` (no start),
  `Service.ensure(options?)`, `Service.stop()`, `Service.headers(endpoint)`; docs example `OpenCode.make({
  baseUrl: endpoint.url, headers: Service.headers(endpoint) })`. Local service registration file exists
  (`~/.local/state/opencode/service.json`, not read).
- Automations: yes full `client.experimental.automation.{create,list,get,update,pause,resume,run,delete}`.
  Push: 2.6.6 `client.experimental.push.{get,device.*,session.*,settings.set}`; absent in client 2.3.2.
- Relevant types exposed from client root: `OpenCodeEvent`, `SessionInfo`, `SessionMessageInfo`,
  `SessionInboxInfo`, `AgentInfo`, `ModelInfo`, `AutomationInfo`, etc. RPC: `client.rpc(definition)` typed
  subclient; docs show `const acme = client.rpc(Acme); await acme.search({query}, {location, signal})`;
  events via `acme.events.on("updated", cb)` or `.subscribe`. Handler/contract schemas can be JSON Schema
  or Standard Schema; Promise client accepts JSON/Standard Schema (not Effect Schema) per docs.

---

## 6. Plugin loading, runtime, packaging

From docs (https://opencode.ai/docs/build/plugins and `/docs/plugins`) + `host.js`/`source.*.js`:

- Package `package.json` exports layout for published/multi-part plugins:
```json
{
  "name": "opencode-acme-plugin",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./tui": "./src/tui.tsx",
    "./gui-experimental": "./gui/plugin.toml",
    "./rpc": "./src/rpc.ts"
  },
  "files": ["src", "gui"],
  "dependencies": { "@opencode/plugin": "latest" }
}
```
  Server part is `.` or `./server`; TUI is `./tui`; RPC is `./rpc`; GUI is `./gui-experimental`
  pointing at `plugin.toml`. Host `resolve` tries `server` then root `.`; `tui`; `rpc`; GUI.
- Local plugin directory: if `package.json` has `name` + `exports`, resolves parts like a package; otherwise
  uses conventional root file names with extension fallback `.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.mjs`,
  `.cts`, `.cjs`: `server` (else `index`), `tui`, `rpc`; 2.6.6 also local `plugin.toml` for GUI; 2.3.2 local
  GUI only legacy `gui-experimental.cjs`/`.js` (no `plugin.toml` handling). Existing `sidebar-status`
  directory has no package.json and root `index.ts`, `tui.tsx`, `rpc.ts` — confirms convention.
- Auto-discovery: `.opencode/plugins/` directories (global `~/.config/opencode/plugins/`) load direct
  `.ts`/`.js` files and immediate plugin package directories. `plugins` array in `opencode.json(c)` loads
  packages (`name`, `name@version/tag/range`, git specs) and local directories (`./path`, absolute,
  `file:///...`) or object `{ package, options }`; local paths must be directories (configured single-file
  paths are skipped). Precedence: global config then project config; disabled by `-id`/wildcards.
- TUI part loaded by the TUI for plugins its server loads; TUI-only package in `cli.json`; GUI loaded by
  Desktop from global/active local project configs (asks approval).
- TS at runtime: works directly; local plugins exist as `.ts`/`.tsx` with no build step; host compiled
  binary is Bun-based (`Bun v` strings) with Node-compatible `node:module` hooks in `source.node.js`. No
  `bun`/`tsx` on PATH here; Node 26/npm/pnpm available. Use erasable TS for runtime (avoid enums/namespaces
  if unsure) and run `tsc --noEmit` yourself.
- Runtime module sharing: `dist/runtime.js` installs Bun plugin mapping for `effect` and `@opencode/plugin`
  (including subpaths) to host's instances; plugin `node_modules` copies of `effect` or `@opencode/plugin`
  are blocked with an error. README: declare `effect` as peerDependency (+ devDependency for local checks),
  do not bundle; Effect 3 not supported; only public Effect subpaths. `@opencode/plugin` is resolved from
  host too, so target the host's version contract.
- `@opencode/plugin` 2.6.6 has `#plugin-source` -> `source.bun.js` / `source.node.js`; file watcher hashes
  module graph and hot-reloads changed local files; changed unwatched local deps may need restart.
- Transform semantics: transforms are sync, composable in registration order; `reload()` replays transforms
  (does not rerun `setup`) after captured external data changes; `Registrations` have `dispose()`; plugin
  unload disposes registrations. Setup may return cleanup.

### GUI / RPC (brief)

- GUI (`@opencode/plugin/gui-experimental/*`): 2.6.6 ships `plugin.schema.json` (contract `1.22`),
  `opencode.d.ts`, `types/plugin.d.ts`, `types/ui.d.ts`, `tsconfig.json`. `plugin.toml` required keys:
  `id` (pattern `^[a-z][a-z0-9-]{0,63}$`), `name`, `version` semver, `contract` (`^\\d+\\.\\d+$`), optional
  `description`, `entry` (default `init.js`), `app`, `os`. Export `./gui-experimental` -> `plugin.toml` for
  packages; Desktop loads from global/active local configs; local folder also via `plugin.toml` in 2.6.6.
- RPC (`@opencode/plugin/rpc` re-exports `Rpc` from `@opencode/schema/rpc`): `Rpc.define({ id, methods:
  { name: { input: valueSchema, output: valueSchema, errors?: {...} } }, events: { name: { schema: objectSchema } } })`.
  Server implements in `setup`: `const reg = await ctx.rpc.register(Def, { method: async (input, ctx) =>
  ... })` (`ctx.signal`, `ctx.error(name, message, data)`), calls via `const api = ctx.rpc(Def)`, emits
  events via `reg.events.emit("event", data)`; dispose removes. Output `undefined` fails with
  `rpc.invalid_output`; event data must be object schema. Docs: https://opencode.ai/docs/build/plugins/rpc.

---

## 7. `/root/dev` project conventions (shallow)

- No git repo at `/root/dev` itself. 16 project dirs: mostly Blender/video/static/Next/Go-ish and one
  Nx/Nest/Prisma monorepo (`nepturnos-systems`), plus `dev-skills` skill library.
- `AGENTS.md` found only in `/root/dev/nepturnos-systems/AGENTS.md` (Spanish project rules, Nx/Prisma/
  multi-tenant) and `/root/dev/dev-skills/AGENTS.md` (skill style guide).
- `package.json` at maxdepth 2 in: `freelance`, `nepturnos-systems`, `orehaven`, `pileta`,
  `santo-domingo-drive`, `shrunk-kid-adventure`; package-lock.json in nepturnos, orehaven, pileta,
  santo-domingo-drive, shrunk-kid-adventure (npm convention; no pnpm/yarn/bun lockfile observed).
- `opencode.json` under `/root/dev` only in `nepturnos-systems` (mcp nx-mcp). `.opencode` dirs exist at
  least in nepturnos-systems. No other opencode.json.

---

## 8. Verification commands and outcomes (our own checks)

```text
$ time npm pack @opencode/client@2.6.6 --json
real 0m1.134s ; exit 0 ; opencode-client-2.6.6.tgz (151,354 bytes)

$ mkdir /tmp/opencode/recon/install-test && cd ... && npm install --no-audit --no-fund \
    @opencode/plugin@2.6.6 typescript@latest @types/node
real 0m17.200s ; added 222 packages in 17s ; exit 0 ; node_modules 193M
installed: @opencode/plugin 2.6.6, effect 4.1.0, typescript 7.1.2, @opencode/client 2.6.6,
           @opencode/schema 2.6.6

$ tsc --version
Version 7.1.2

$ tsc --noEmit --strict --skipLibCheck --target ESNext --module ESNext --moduleResolution bundler \
      --types node sample.ts
# First run exit 2: TS2305 Module '"@opencode/plugin"' has no exported member 'Tool';
# TS2322 string not assignable to branded Provider.ID / Model.ID for agent.model literal.
# After importing Model from @opencode/plugin and using Model.Ref.parse("opencode-go/deepseek-v4.1-flash"),
# and dropping Tool import: exit 0 (clean).

$ tsc --noEmit --strict --skipLibCheck --jsx preserve --target ESNext --module ESNext \
      --moduleResolution bundler --types node tui-sample.tsx
exit 0 (clean; TUI docs-style keymap/toast/data.on sample compiles)

$ tsc --noEmit --strict --skipLibCheck ... tooltype-test.ts
exit 0 (import type { Info } from "@opencode/plugin/promise/tool" and
        import type { Tool } from "@opencode/schema/tool" both work)
```

Sample files and extracted packages are in `/tmp/opencode/recon/`:
`sample.ts`, `tui-sample.tsx`, `tooltype-test.ts` under `install-test/`; `pkg-2.6.6/`, `pkg-2.3.2/`,
`pkg-2.4.0/`, `pkg-2.5.0/`, `pkg-2.6.0/`, `client-2.6.6/`, `client-2.3.2/`, `schema-2.6.6/`,
`schema-2.3.2/`, `util-2.3.2/`; output captures `opencode-help.txt`, `opencode-models.txt`,
`opencode-auth-list.txt`, `opencode-plugin-list.txt`, `opencode-service-status.txt`.

---

## 9. Gotchas / risks / blockers

1. **Current runtime is 2.3.2, docs/latest npm are 2.6.6.** `ctx.experimental.push` and
   `ctx.experimental.automation` are absent on 2.3.2/2.4.0 and present from 2.5.0. Upgrade CLI to >=2.5.0
   (prefer 2.6.6 matching packages) before building those features, or avoid them/route through raw HTTP
   (client 2.3.2 has automation HTTP methods but no push API). `opencode` and `opencode2` are the same
   binary; npm `@opencode/cli@latest` is 2.6.6 (upgrade possible via `opencode upgrade`/npm global install;
   not performed).
2. **Stale user config types**: `~/.config/opencode/package.json` pins `@opencode/plugin@2.0.4` with
   `effect@4.0.0-rc.112`. Existing local plugins typecheck against 2.0.4. New plugin should own its
   devDependencies and match host version; do not trust the config root's `node_modules` types. Runtime
   resolves imports to the host's copies regardless.
3. **Promise vs Effect APIs**: root `@opencode/plugin` = Promise (`setup`); `@opencode/plugin/effect` =
   Effect (`effect(ctx)` + Effect-returning methods). Do not mix. Declare `effect` peerDependency matching
   host major (4.1.0 for 2.3.2+/2.6.6); never bundle a second effect or `@opencode/plugin`; plugin
   `node_modules` copies are blocked by runtime.
4. **Root Promise export lacks `Tool`** (Effect root exports it). Use deep type import or schema import;
   tool definitions can be written inline with plain JSON Schema. JSON Schema gives `input: unknown` in TS
   unless narrowed/cast; Effect Schema/Standard Schema gives typed input.
5. **Branded model IDs in Agent.Info**: `agent.model` needs `Model.Ref.parse("provider/id#variant")` (or
   `Model.Ref.make`? parse is the documented helper); session create/switch take plain
   `{ providerID, id, variant? }`. `ctx.session.create` model field uses `id` (not `modelID`); `editor.default`
   in ModelEditor uses `modelID` (ModelInfo has both `id` and `modelID`).
6. **Prompt cannot override agent/model**; create session with `agent`/`model` or call switchAgent/
   switchModel first. `session.prompt` returns `SessionInboxUser`, not a completion; use `session.wait`
   or event subscription (`session.idle`, `session.execution.succeeded`) to know completion. Prompt
   `delivery` default `"steer"`; `"queue"` preserves queue order.
7. **Types/version differences to watch**:
   - Agent: 2.3.2 has `system`, 2.6.6 adds `instructions` (string or `{selected, unselected}`).
   - Tool: 2.3.2 Promise ToolContext has no `signal` (2.6.6 adds cooperative AbortSignal); 2.6.6
     `codemode` object options/pinned/description/input/output/idempotent; 2.3.2 only boolean/true +
     pinned; Tool.Context 2.6.6 adds `automation`, `codemode`; `freeform` only in 2.6.x.
   - Session: 2.6.6 adds `session.form` domain and `experimental.step` hook; 2.3.2 lacks both.
   - TUI: 2.6.6 adds `data.job` and inline math markdown renderer.
   - GUI: 2.3.2 has old `./gui/*` exports and host expects legacy CJS local GUI; 2.6.6 exports
     `./gui-experimental` -> `plugin.toml` and local host understands `plugin.toml`.
   - `cli.json` vs existing `tui.json`: docs latest say TUI-only plugin config in `cli.json`; this machine
     has `tui.json` with a plugin entry; verify target version's convention.
8. **Local plugin loading**: config `plugins` entries for local plugins must be directories (single-file
   path skipped when configured); `.opencode/plugins` auto-discovery accepts direct `.ts`/`.js` files.
   A directory without `package.json` uses conventional root files (`server` else `index`, `tui`, `rpc`
   with extension fallback). A directory with `package.json` `name` + `exports` uses exports; ensure
   `"type": "module"` for ESM/TS packages. `.opencode/plugins` beside a project-root `opencode.json` is
   NOT auto-discovered; must be under `.opencode/plugins` or configured explicitly.
9. **Transforms are synchronous snapshots**: don't `await` inside transform callbacks; load data before,
   register, and call domain `reload()` when external data changes (reload replays transforms, not setup).
   A later registration under the same tool name overrides; dispose registrations to remove.
10. **Events**: plugin ctx `subscribe` never delivers `server.connected`; use `types` filter + AbortSignal
    and abort in cleanup; iterable is live-only (no replay), so subscribe before prompts or inspect session
    context after. Shared client connection backpressures slow consumers (buffer/offload). Unknown type
    filter names log a warning and are ignored.
11. **Storage**: server `ctx.storage` values must be `Schema.Json`; no undefined/functions/Date. Write
    durable state as plain JSON under plugin-scoped keys; `scan` prefix + `after` cursor for pagination.
    TUI `context.storage` is separate (store vs memory; memory allows non-JSON values and is not durable).
12. **Push/automation constraints**: push `send` is a no-op without registered phone; repeated id
    replaces; only declared fields mutable in `send` hook; a hook that throws drops notification; calling
    `send` from a send hook loops forever. Automation creation fails while automations are off for that
    location; plugin ctx only create/list/delete; Tool.Context `automation.id` indicates code invoked by
    automation (must finish work in-call; no model waits). Client full API can pause/resume/run/update.
13. **Agent upsert**: use `editor.update(id, cb)`, not `add`; missing IDs start from `Agent.Info.default(id)`.
    `editor.default(id)` selects default; `editor.remove` removes. Agent list/get API returns
    `{location, data}` wrappers, not raw arrays/objects.
14. **Tools namespace/id**: effective tool IDs include namespace with dots -> `_`; use effective name for
    update/remove; `ToolEditor.update` ignores missing IDs. `list()` on ToolDomain returns Promise array
    (outside transform); editor list/get are sync. `namespace()` must precede adds using it? Docs call
    namespace then add; effective id `acme_greeting`.
15. **No bun/tsx**: local dev must use npm/pnpm + TypeScript (install `typescript` locally; global tsc
    absent). `@opencode/plugin` package scripts themselves use bun but that's internal. Node 26 supports
    type stripping; existing local `.ts`/`.tsx` plugins loaded without build.
16. **Docs mismatch**: docs examples match 2.6.6 package types (verified TUI sample + server sample compile
    on 2.6.6). When targeting installed 2.3.2, prefer 2.3.2 d.ts in `/tmp/opencode/recon/pkg-2.3.2` and
    `client-2.3.2`, and expect docs features (push/automation/instructions/tool codemode object/session
    form/agent step hook) to be missing. The docs site route is `https://opencode.ai/docs/build/plugins...`
    (`/build/plugins` alone returns 404).
```

---

# Follow-up findings (2026-12-20, appended)

## 10. Existing local plugin `sidebar-status` (working local convention) + how it is loaded

**Loading entry: NONE in `opencode.json`.** The global config's `plugins` array contains only
`["@jonathand34/opencode-plugin-muse@1.2.0"]`; a full string-value search of current
`~/.config/opencode/{opencode.json,cli.json,tui.json}` and plugins dir found **no reference to
`sidebar-status`**. It is loaded by **auto-discovery** as an immediate plugin directory under the global
plugins dir: `~/.config/opencode/plugins/sidebar-status/`. Confirmed by:

```text
$ opencode plugin list
sidebar-status    local    /root/.config/opencode/plugins/sidebar-status
```

It has **no `package.json`**; the directory uses the conventional root file names:
- server part: `index.ts` (default export `Plugin.define({ id: 'sidebar-status', async setup(ctx) {...} })`)
- TUI part: `tui.tsx` (default export `Plugin.define({ id: 'sidebar-status.tui', ... })`)
- RPC contract: `rpc.ts` (`Rpc.define({ id: 'sidebar-status', methods: {...}, events: {} })`)
- helper `odd.ts`, plus `tsconfig.json` with `paths` mapping `@opencode/plugin`, `@opencode/plugin/tui`,
  `@opencode/plugin/tui/context`, `@opencode/plugin/rpc`, `@opencode/client` to
  `/root/.config/opencode/node_modules/@opencode/plugin/...` and `@opencode/client/...` (that config
  `node_modules` is version **2.0.4**). `allowImportingTsExtensions: true`, `moduleResolution: "bundler"`,
  `jsx: "preserve"`.

### `sidebar-status/index.ts` (full)

```ts
/**
 * Server part of the sidebar-status plugin.
 *
 * Registers the `sidebar-status` RPC whose `tasks` method reads the project's
 * ODD files (relative to the plugin's location directory) and returns the
 * active task document plus its parsed task table. When `odd/ESTADO.md` is not
 * present, falls back to the most recently modified `odd/tasks/*.md` file.
 */
import { Plugin } from '@opencode/plugin';
import { parseDocumentTitle, parseEstadoDocument, parseTasks } from './odd.ts';
import { SidebarStatus } from './rpc.ts';

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

export default Plugin.define({
  id: 'sidebar-status',
  async setup(ctx) {
    const readText = async (relativePath: string): Promise<string | undefined> => {
      try {
        return await readFile(join(ctx.location.directory, relativePath), 'utf8');
      } catch {
        return undefined;
      }
    };

    const findLatestTaskDoc = async (): Promise<string | undefined> => {
      try {
        const tasksDir = join(ctx.location.directory, 'odd', 'tasks');
        const entries = await readdir(tasksDir);
        const candidates: Array<{ relativePath: string; mtimeMs: number }> = [];
        for (const name of entries) {
          if (!name.endsWith('.md')) continue;
          const relativePath = `odd/tasks/${name}`;
          try {
            const info = await stat(join(ctx.location.directory, relativePath));
            if (info.isFile()) {
              candidates.push({ relativePath, mtimeMs: info.mtimeMs });
            }
          } catch {
            // Skip unreadable entry.
          }
        }
        candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        return candidates[0]?.relativePath;
      } catch {
        return undefined;
      }
    };

    const registration = await ctx.rpc.register(SidebarStatus, {
      tasks: async () => {
        const estado = await readText('odd/ESTADO.md');
        let documentPath = estado !== undefined ? parseEstadoDocument(estado) : undefined;
        if (documentPath === undefined) {
          documentPath = await findLatestTaskDoc();
        }
        if (documentPath === undefined) {
          return { tasks: [] };
        }
        const document = await readText(documentPath);
        if (document === undefined) {
          return { document: documentPath, error: `${documentPath} not found`, tasks: [] };
        }
        return {
          document: documentPath,
          documentTitle: parseDocumentTitle(document),
          tasks: parseTasks(document),
        };
      },
    });

    return () => registration.dispose();
  },
});
```

### `sidebar-status/rpc.ts` (full)

```ts
/**
 * Typed RPC contract shared by the server part (`index.ts`) and the TUI part
 * (`tui.tsx`). JSON Schema keeps the plugin dependency-free: OpenCode
 * validates inputs and outputs against these schemas at runtime.
 */
import { Rpc } from '@opencode/plugin/rpc';

export const SidebarStatus = Rpc.define({
  id: 'sidebar-status',
  methods: {
    /** Reads `odd/ESTADO.md` or the newest `odd/tasks/*.md`, resolves the active task document and parses its `## Tasks` section. */
    tasks: {
      input: {
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          /** Repository-relative path of the active task document, omitted when not found. */
          document: { type: 'string' },
          /** Display title of the active task document, omitted when unknown. */
          documentTitle: { type: 'string' },
          /** Human-readable failure reason, omitted on success. */
          error: { type: 'string' },
          tasks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                status: { type: 'string' },
              },
              required: ['id', 'title', 'status'],
              additionalProperties: false,
            },
          },
        },
        required: ['tasks'],
        additionalProperties: false,
      },
    },
  },
  events: {},
});
```

### `sidebar-status/tui.tsx` (key parts; full file 347 lines at the path)

```tsx
import { Plugin } from '@opencode/plugin/tui';
import type { Context } from '@opencode/plugin/tui/context';
import { SidebarStatus } from './rpc.ts';

// ... presentational components SubagentRow/SubagentsBlock/TaskRow/TasksBlock use
// context.theme.text.* colors and context.data.session.* reads ...

export default Plugin.define({
  id: 'sidebar-status.tui',
  async setup(context) {
    const [odd, updateOdd] = context.storage.memory('sidebar-status.odd', {
      initial: { tasks: [] } as OddSnapshot,
    });
    const [statuses, updateStatuses] = context.storage.memory('sidebar-status.session-status', {
      initial: {} as SubagentEventStatus,
    });
    const [activity, updateActivity] = context.storage.memory('sidebar-status.activity', {
      initial: { tick: 0 },
    });

    const rpc = context.client.rpc(SidebarStatus);
    let refreshing = false;
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const result = (await rpc.tasks(
          {},
          { location: context.location ? { directory: context.location.directory } : undefined },
        )) as Partial<OddSnapshot> | undefined;
        updateOdd((draft) => {
          draft.document = result?.document;
          draft.documentTitle = result?.documentTitle;
          draft.error = result?.error;
          draft.tasks = Array.isArray(result?.tasks) ? result.tasks : [];
        });
      } catch (error) {
        updateOdd((draft) => {
          draft.error = error instanceof Error ? error.message : String(error);
        });
      } finally {
        refreshing = false;
      }
    };

    const bump = () => updateActivity((draft) => { draft.tick++; });
    let lastSessionID = '';
    const ensureSessionRefresh = (sessionID: string) => {
      if (sessionID && sessionID !== lastSessionID) {
        lastSessionID = sessionID;
        void refresh();
      }
    };

    const stops = [
      context.data.on('session.status', (event) => {
        updateStatuses((draft) => { draft[event.data.sessionID] = event.data.status.type; });
        bump();
      }),
      context.data.on('session.created', () => { bump(); void refresh(); }),
      context.data.on('session.deleted', bump),
      context.data.on('session.execution.succeeded', () => { bump(); void refresh(); }),
      context.data.on('session.execution.failed', bump),
      context.data.on('session.execution.interrupted', bump),
      context.data.on('filesystem.changed', (event) => {
        if (event.data.file.includes('odd/')) void refresh();
      }),
    ];

    const unregisterSlot = context.ui.slot({
      append: 'sidebar.content',
      render: ({ sessionID }) => {
        ensureSessionRefresh(sessionID);
        return (
          <box flexDirection="column" flexGrow={1} flexShrink={0}>
            <SubagentsBlock
              context={context}
              sessionID={sessionID}
              statuses={statuses}
              tick={activity.tick}
            />
            <TasksBlock context={context} snapshot={odd} />
          </box>
        );
      },
    });

    void refresh();

    return () => {
      for (const stop of stops) stop();
      unregisterSlot();
    };
  },
});
```

Conventions to mirror:
- root files in plugin dir (no package.json needed); `.ts` imports include extension (`./rpc.ts`).
- separate TUI id (`sidebar-status.tui`) from server id (`sidebar-status`).
- JSON-Schema RPC contract shared by server and TUI; TUI calls `context.client.rpc(Contract)` with location; server disposes registration in cleanup.
- uses `context.storage.memory(...)` (in-memory Solid stores, not `ctx.storage`), `context.data.on(...)`,
  `context.ui.slot({ append: 'sidebar.content', ... })`; returns cleanup that unsubscribes and unregisters.

## 11. Runtime automations check (installed OpenCode 2.3.2)

Automation endpoint exists in the 2.3.2 server/client. Service registration:
`~/.local/state/opencode/service.json` has `{ id, version: "2.3.2", url, pid, password }`; auth is HTTP Basic
username `opencode` + password (header built from file; secret not printed). Client 2.3.2 path is
`/api/experimental/automation` (GET list, query `sessionID?`, `directory?`; POST create; DELETE/POST by id;
see `client-2.3.2/package/dist/chunks/service-timing-d300ns9h.js` lines ~895-950).

Actual requests against the running background service (`http://127.0.0.1:49374`):

```text
GET /api/experimental/automation
-> 200 application/json
   {"data":[]}

GET /api/experimental/automation?directory=/root/dev
-> 403 application/json
   {"_tag":"ForbiddenError","message":"Automations are disabled; set experimental.automations in config"}

GET ...?directory=/tmp/opencode/recon/smoke-project
-> 403 same message
GET ...?directory=/root
-> 403 same message
```

So the endpoint is present, an unscoped list returns `{"data":[]}` (200), but a directory-scoped list is
rejected with `ForbiddenError: Automations are disabled; set experimental.automations in config`.
The GET endpoints `/api/experimental/flag/get*` returned 404 in 2.3.2 (no such route in that build/client).

Default check (`@opencode/schema@2.3.2` + CLI log):
- `schema-2.3.2/package/dist/config/experimental.js`: `experimental.automations` is optional boolean;
  generated from `ConfigFlag.registry` (`flag.js`) as a feature flag with description "Run a prompt or Code
  Mode action on a timer, or on a connected MCP server's push event when mcp_events is enabled."
- `config/flag.d.ts` comment: **"Flags default to on in local and dev builds and off in releases, except
  for `optInOnly` flags, which must be named explicitly in `experimental.<key>` or `OPENCODE_FLAGS`."**
  `automations` is NOT in `optInOnly` (only `full_codemode` is). Legacy alias `schedules` -> `automations`.
- `opencode` standalone log line: `version=2.3.2 channel=latest local=false` (release build).
- Combined with observed 403: **automations default to OFF on this installed 2.3.2 release build** unless
  `experimental.automations: true` in config (or `OPENCODE_FLAGS=automations`) is set.
- Note: `@opencode/schema@2.6.6` moved this to top-level `automations?: boolean` with annotation
  `"Defaults to true; set false to disable."` — version difference! On 2.3.2 use `experimental.automations`.

## 12. Safe local-plugin smoke test

### Command checks
`opencode run --help` (exact flags):

```text
USAGE: opencode run [flags] [<message...>]
ARGUMENTS: message... string    Message to send (optional)
FLAGS:
  --continue, -c            Continue the last session
  --session, -s string      Session ID to continue, or to create if it does not exist
  --fork                    Fork the session before continuing
  --worktree, -w [=name]    Start a new session in a new git worktree, optionally with this name
  --model, -m string        Model to use in the format provider/model#variant
  --agent string            Agent to use
  --format choice           Output format (choices: default, json)
  --file, -f string         File to attach to the message
  --title string            Session title
  --archived                Create the session archived so it stays out of session lists (useful for scripted or CI runs)
  --thinking                Show thinking blocks
  --auto                    Auto-approve permissions that are not explicitly denied
GLOBAL FLAGS: --help, --version, --wizard, --completions <...>, --log-level <...>, --print-logs,
  --standalone              Run with a private server instead of the background service
  --server string           Connect to a server URL instead of the background service
```
`opencode service` subcommands: `start`, `restart`, `status`, `stop`, `get`, `set`, `unset`.
`opencode service restart` exists; **not run** here (it would restart the user's background service
`http://127.0.0.1:49374`). Use it only when intentionally reloading global/background config; for temp
project tests use `--standalone` (private server) instead.
`opencode plugin list`: flags `--builtin`, global `--standalone`/`--server`; no directory flag/`--json`. It
reflected cwd/config? In an isolated temp project with project-local plugin, `opencode plugin list
--standalone` (and `opencode --standalone plugin list`) printed `No plugins found` (exit 0) even though the
plugin was active for the location (see below). In the real config it lists global/local/package plugins.
Use `debug config` + `debug agents` (or `run`) to verify a project-local plugin.

### Empirically verified safe sequence (no user config or background-service changes)

Ran in `/tmp/opencode/recon/smoke-project` with fresh temp HOME/XDG dirs
(`/tmp/opencode/recon/smoke-{home,xdg-config,xdg-state,xdg-data}`); nothing under `~/.config/opencode`
changed (mtimes verified unchanged):

```bash
TMP=/tmp/opencode/recon/smoke-project
mkdir -p "$TMP/bot" "$TMP/home" "$TMP/xdg-config" "$TMP/xdg-state" "$TMP/xdg-data"
cat > "$TMP/opencode.json" <<'JSON'
{ "$schema": "https://opencode.ai/config.json", "plugins": ["./bot"] }
JSON
cat > "$TMP/bot/index.ts" <<'TS'
import { Plugin } from "@opencode/plugin"
import { writeFileSync } from "node:fs"
export default Plugin.define({
  id: "bot-smoke",
  async setup(ctx) {
    writeFileSync("/tmp/opencode/recon/smoke-marker.txt", JSON.stringify({ dir: ctx.location.directory, version: ctx.app.version }))
    await ctx.agent.transform((editor) => {
      editor.update("bot-smoke-agent", (agent) => {
        agent.description = "Temporary smoke-test agent"
        agent.mode = "subagent"
        agent.system = "Smoke test only."
      })
    })
    await ctx.command.transform((editor) => {
      editor.add({ name: "bot-smoke", description: "Temporary smoke-test command", execute: async () => {} })
    })
  },
})
TS
cd "$TMP"
ENVV="HOME=$TMP/home XDG_CONFIG_HOME=$TMP/xdg-config XDG_STATE_HOME=$TMP/xdg-state XDG_DATA_HOME=$TMP/xdg-data"
# 1) confirm project config is seen
env $ENVV opencode --standalone debug config
# 2) boot the location, run plugin setup, and inspect registered agents (no model call)
env $ENVV opencode --standalone debug agents
# 3) inspect marker written by setup (proof plugin code executed)
cat /tmp/opencode/recon/smoke-marker.txt
```

Observed results:
- `debug config` showed source path `/tmp/opencode/recon/smoke-project/opencode.json` and
  `"plugins": ["./bot"]` (plus built-in defaults).
- `debug agents` exit 0 and JSON contains `"id": "bot-smoke-agent"`, description, `mode: "subagent"`,
  `system: "Smoke test only."`.
- `/tmp/opencode/recon/smoke-marker.txt` =
  `{"dir":"/tmp/opencode/recon/smoke-project","version":"2.3.2"}` — setup ran; project-local `"./bot"`
  directory (root `index.ts`, no package.json, no local node_modules) loaded with only `@opencode/plugin`
  import resolved by host.
- `opencode plugin list --standalone` printed `No plugins found` in this isolated project even though
  location plugin loaded (it appears to enumerate globally loaded plugins before/without project location
  plugins); `debug config` + `debug agents` + marker are the reliable smoke checks.
- `--standalone` uses a private server (`serve --stdio --port 0`) and did not touch the running background
  service or `~/.config/opencode`. `--print-logs --log-level info` showed `location services booted
  directory=/tmp/.../smoke-project`.

For an actual non-interactive model turn (consumes provider credits; use only after the no-LLM checks):
from the temp project, with normal HOME/config so provider auth exists (this loads global config/plugins too;
it still uses a private server via `--standalone`, not the background service):

```bash
cd "$TMP"
opencode --standalone run --format json -m opencode-go/deepseek-v4.1-flash "reply with the single word pong"
# optionally add --agent <id-from-debug-agents> or --model provider/model#variant; don't use --auto unless intended
```
If strict isolation from global config is required, isolate HOME/XDG and supply credentials separately (not
done here). No prompt was sent during this recon.

## 13. `opencode-muse@1.2.0` package inspection (read-only; not run)

Installed by OpenCode's package cache (not in `~/.config/opencode/node_modules`):
`/root/.cache/opencode/npm/@jonathand34/opencode-plugin-muse@1.2.0/1796826270228/node_modules/@jonathand34/opencode-plugin-muse`
(also cache root for `opencode-muse-code@latest`). Listed in global config `plugins` as exact version
`@jonathand34/opencode-plugin-muse@1.2.0`.

`package.json` keys:
- name `@jonathand34/opencode-plugin-muse`, version `1.2.0`, license MIT, type module.
- description: **"Use Muse models in opencode through the signed-in muse CLI. Republished build of
  @rasyid_rafi/opencode-muse with five patches."**
- homepage/repo `github.com/jond34/opencode-plugin-muse`.
- keywords: `opencode`, `opencode-plugin`, `muse`, `muse-code`, `meta`, `subscription`, `agent-harness`,
  `provider`, `mcp`.
- main/module `./dist/index.js`, types `./dist/index.d.ts`; exports `"."` (dist/index.js) and `"./tui"`
  (dist/tui.js) only — no `./rpc` export.
- dependencies include `@opencode/plugin: "2.4.6"`, `@ai-sdk/provider: "3.0.8"`, `@muse-code/sdk: "1.4.28"`,
  `@jsquash/*` image codecs; engines bun >=1.4.4, node >=22. README says tested pair **opencode 2.4.6 + muse
  1.4.28** (installed CLI is 2.3.2 — version mismatch; not tested here).

README summary / behavior:
- A **provider bridge**: makes Muse Code subscription appear as the `muse` provider; spawns the signed-in
  `muse` CLI (`muse serve` over stdio, MSP protocol) and acts as a `LanguageModelV3` provider. Muse runs inference
  turn loop; OpenCode executes tools under its own permissions and owns transcript/history/titles/compaction.
  A loopback MCP server (`127.0.0.1`, random port, per-start token) bridges OpenCode's tools to Muse; Muse's own
  tools/ workflows/subagents/observer/skill catalog are disabled and toolset pinned to `mcp__opencode__*`;
  contributor mode off per run. One option `sessionLog` (default true); env vars `MUSE_*` for bin/presets/
  containment/timeouts/etc. TUI half polls a state notice file every 5s and shows `context.ui.toast.show`
  warnings for Muse allowance and context cap (no server push API). Writes a token usage ledger under
  `$XDG_STATE_HOME/opencode-muse` (counts only, no prompt/tool content). Safety notes: OpenCode policies/
  permissions are the only authority gate (Muse host runs `allowAll`); recommends `policies`/`permissions`.
- Actual registrations in `dist/plugin.js` + `dist/tui.js`: `Plugin.define({ id: ... })` (server) and plain
  `plugin = { id: "opencode-muse", setup(ctx) }` (TUI; typed vs `Plugin`, avoids solid-js import at runtime).
  Server uses only `ctx.provider.transform` (adds `muse` provider + model catalog), `ctx.integration.transform`
  (adds a `/connect` Muse login row), `ctx.aisdk.hook("sdk")` (supplies language model), session hooks
  `model.request`, `retry`, `context`/`compaction`/`title` (via `forwardAgentContext`), read-only
  `ctx.agent.get`, `ctx.event.subscribe`, `ctx.storage.get/set` (small state), `ctx.options`. TUI only uses
  `context.ui.toast.show` + polling interval. **No tools, commands, or agents are registered** (only reads
  existing agent via `ctx.agent.get` in a hook); no session creation/automations/push.
- Overlap with planned **opencode-bot**: essentially **none / different layer**. Muse is an inference/provider
  adapter for the `muse` subscription; `opencode-bot` is a task/orchestration plugin (register agent + tools/
  commands, create background sessions, storage, events, push, maybe automations) using user's connected
  providers (`opencode-go`). Only minor shared idioms: both are V2 packages with `Plugin.define`, a `./tui` part,
  and TUI toasts/storage; both could coexist in the same `plugins` list. Watch out for both using similar TUI
  slot/toast/notice patterns and global plugin count, but no functional overlap or naming collision
  (`opencode-muse` id vs planned `opencode-bot`).
