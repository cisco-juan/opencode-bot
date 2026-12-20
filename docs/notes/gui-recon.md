> Reference notes from the dev session — 2026-12-20. Source: /tmp/opencode/gui-recon/REPORT.md (dev-environment paths may not exist locally).

# GUI plugin recon — OpenCode Desktop GUI API (contract 1.22) + multi-server support

Date: 2026-12-20. Workdir: `/tmp/opencode/gui-recon`. Nothing under `/root/dev` was modified.

## 0. Sources fetched (local copies in this folder)

| File | Source | Notes |
|---|---|---|
| `api.md` (6014 lines) | `https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/desktop/crates/opencode-plugin-spec/docs/api.md` | Generated from `contract.json`; full contract 1.22 reference |
| `writing-a-plugin-fetched.md` | `https://raw.githubusercontent.com/anomalyco/opencode/dev/packages/desktop/crates/opencode-plugin-spec/docs/writing-a-plugin.md` | Walkthrough, layout/run/install rules |
| `gui-docs.md` | `https://opencode.ai/docs/build/plugins/gui.md` | Docs page (same contract 1.22) |
| `plugins-fetched.md` | `https://opencode.ai/docs/plugins.md` | Configuration / Desktop section |
| `pkg/package/gui-experimental/*` | `npm pack @opencode/plugin@2.6.6` | Exact TS declarations: `opencode.d.ts` (560 KB), `types/plugin.d.ts`, `types/ui.d.ts`, `plugin.schema.json`, `tsconfig.json` |
| `examples/limits-go-*` | `https://github.com/cusvv/opencode-limits-go` (`gui/`) | New-format 1.22 real plugin (`plugin.toml`, `init.js`, `app.js`, `state.js`, `view.js`) |
| `examples/phux-*` | `https://github.com/no-phux/phux` (`integrations/opencode-v2/gui/`) | New-format 1.20 plugin (`plugin.toml`, `init.js`) |
| `official/*` | `https://github.com/anomalyco/opencode/tree/dev/packages/desktop/plugins/` | Official built-in Rune plugins (`details`, `sources`, `ssh`, `usage`, `context`) |
| `hermes` snippets | `https://github.com/morgancheus/opencode-hermes-panel` (`gui/`) | New-format 1.22 plugin using `window.right` + `window.overlay` slots and `ui.embed` |
| `ui-props-summary.txt` | extracted from `pkg/.../opencode.d.ts` | All `ui.*` props signatures (minus comments) |

Not reachable: `packages/desktop/crates/opencode-plugin-spec/docs/gui.md` → HTTP 404 (does not exist; gui docs are on opencode.ai).

---

## 1. Installed desktop state on this machine

**No `opencode-desktop` binary is installed.**

Commands run:

```
$ which opencode-desktop opencode
/root/.nvm/versions/node/v26.13.1/bin/opencode
# (opencode-desktop: command not found)

$ opencode --version
opencode v2.3.2

$ opencode-desktop --version          # bash: opencode-desktop: command not found
$ opencode-desktop --plugin-index     # not available
$ opencode-desktop --plugin-dir --help # not available
```

Searches for a desktop install / config (read-only):

```
find / -xdev \( -iname '*opencode*desktop*' -o -iname '*opencode-desktop*' \) ...   -> (nothing)
ls -d ~/.config/opencode-desktop ~/.local/share/opencode-desktop ~/.local/state/opencode-desktop ~/.cache/opencode-desktop  -> none
~/.local/bin: ba, claude, gentle-shell, muse, muse-bin-1.5.1-R11278.1
~/.cache/opencode/bin: opencode-pty, rg
~/.nvm/versions/node/v26.13.1/lib/node_modules/@opencode: cli (only)
~/.config: opencode (no desktop dir)
~/.local/share: opencode, baku, claude ... (no desktop dir)
~/.local/state: opencode, opencode-muse (no desktop dir)
```

Installed OpenCode CLI state:
- `opencode v2.3.2` (global CLI package `@opencode/cli`, plus project devDep `@opencode/plugin@2.3.2`).
- `opencode plugin list` → `- local /root/.config/opencode/plugins/sidebar-status`.
- `~/.config/opencode/opencode.json` plugins array currently: `["@jonathand34/opencode-plugin-muse@1.2.0"]` (opencode-bot is not wired into the global config).
- `opencode` CLI has no desktop/plugin-index flags; subcommands include `plugin`, `serve`, `api`, `debug`, `session`, `service`, `pair`, `acp` (confirmed via `opencode --help`).

### Does the installed stack support `./gui-experimental` → `plugin.toml` (contract 1.22)?

**No.** Evidence:

1. Installed `@opencode/plugin@2.3.2` (in `/root/dev/opencode-bot/node_modules/@opencode/plugin/package.json`) exports the **legacy Electron** `./gui` API only:
   ```json
   "exports": {
     ".": { "types": "./dist/promise/index.d.ts", "import": "./dist/promise/index.js" },
     "./tui": { ... },
     "./gui": { "types": "./dist/gui/index.d.ts", "import": "./dist/gui/index.js" },
     "./gui/main": { ... },
     "./gui/file": { ... },
     "./gui/vite": { ... }
   }
   ```
   Its `dist/gui/` declares Solid/Electron types (`Plugin.define`, `ctx.provide`, `.cjs` bundles built by Vite). It has **no** `./gui-experimental/*` subpath exports (`opencode.d.ts`, `plugin.schema.json`, `tsconfig.json`).
2. npm registry check per version (`https://unpkg.com/@opencode/plugin@<v>/package.json`):
   - `2.3.2`, `2.4.2`, `2.5.0` → **no** `./gui-experimental/*` exports (legacy `./gui` only).
   - `2.6.0` … `2.6.6` (current `latest` = **2.6.6**) → **has** `./gui-experimental/*`:
     ```json
     "./gui-experimental/types/*": "./gui-experimental/types/*",
     "./gui-experimental/opencode.d.ts": "./gui-experimental/opencode.d.ts",
     "./gui-experimental/tsconfig.json": "./gui-experimental/tsconfig.json",
     "./gui-experimental/plugin.schema.json": "./gui-experimental/plugin.schema.json"
     ```
3. Docs (`gui-docs.md` / `api.md` contract 1.22) explicitly say OpenCode Desktop no longer loads legacy Electron `.cjs` bundles built with `@opencode/plugin/gui`; the current target is contract `1.22`.
4. Third-party example README (`cusvv/opencode-limits-go`): "Requires **OpenCode v2.6.0+** — Desktop 2.6.x loads the Psychoscript GUI (`gui/plugin.toml`, contract 1.22); the legacy Electron `.cjs` bundle was removed in 2.6."

**Conclusion:** Only CLI v2.3.2 is installed here. The new-format GUI part can be authored/written, but it can only be **loaded/tested by OpenCode Desktop 2.6.x or newer**, which is not present. Also the repo's devDependency `@opencode/plugin: 2.3.2` cannot provide `@opencode/plugin/gui-experimental/tsconfig.json` or `plugin.schema.json`; the GUI folder needs types from `@opencode/plugin@2.6.6+` (or copied `opencode.d.ts`/types from `pkg/`), while keeping the server part's runtime compatibility in mind.

---

## 2. `plugin.toml` manifest (contract 1.22)

Schema (`pkg/package/gui-experimental/plugin.schema.json`, title "OpenCode plugin manifest (contract 1.22)"):

| Key | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | pattern `^[a-z][a-z0-9-]{0,63}$`; prefixes commands `<id>.<command>` and contracts |
| `name` | string | yes | display name |
| `version` | string | yes | semver `^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$` |
| `contract` | string | yes | `^\d+\.\d+$`, e.g. `"1.22"` |
| `description` | string | no | one sentence |
| `entry` | string | no | window half module matching `^[A-Za-z0-9_./-]+\.(js|jsx|ts|tsx)$`, default `"init.js"` |
| `app` | string | no | optional app half module |
| `os` | array enum `windows\|macos\|linux\|web` | no | omit for all |
| `channels` | array enum `local\|dev\|beta\|prod` | no | omit for all |
| `capabilities` | array enum | no | see below; default-deny for third-party/package plugins |
| `authors` | string[] | no | |
| `homepage` | string (uri) | no | |
| `license` | string | no | SPDX expression |
| `stores` | table[] | no | `{ name: string (required), scope?: "global"\|"session" (default "global") }` |
| `settings_search` | table[] | no | `{ id, page, title, description?, keywords? }` |

Working example (`examples/limits-go-plugin.toml`):

```toml
#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json
id = "opencode-limits-go"
name = "OpenCode Go limits"
version = "2.5.0"
contract = "1.22"
description = "OpenCode Go quota (5h / 1w / 1m) in the desktop strip, limits dialog and settings."
entry = "init.js"
app = "app.js"
capabilities = ["server-rpc", "workspace-write"]
license = "MIT"
authors = ["cusvv"]

[[stores]]
name = "prefs"

[[stores]]
name = "alerts"
```

Docs example (TS entry, `gui-docs.md`):

```ts
import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")

  ctx.AddCommand({
    id: "open",
    title: "Acme: Toggle panel",
    bind: "mod+shift+a",
    slash: { name: "acme" },
    run: () => Layout.TogglePanel("main"),
  })

  ctx.AddPanel({
    id: "main",
    title: "Acme",
    render: (_view, props) => ui.text(`Session ${props.sessionId}`, { color: "text-weak" }),
  })
})
```

Halves:
- **Window half** (`entry` / `init.ts`): `plugin.defineWindow((ctx) => ...)`, runs once per window. Panels, slots, menus, pills, dialogs, commands, shaders, titlebar items.
- **App half** (`app.js`): `plugin.defineApp((ctx) => ...)`, runs once per process before windows. Menubar items, server sources, MCP tools, shared state.
- `.js` = CommonJS (`require`/`module.exports`). Desktop compiles `.ts`/`.jsx`/`.tsx` on load (ESM `import`/`export default` or CommonJS; JSX lowered via `__rune_jsx`/`__rune_frag`). No build step required. Files read from plugin folder: `plugin.toml`, `*.js`, `*.jsx`, `*.ts`, `*.tsx`, `*.json`, `*.html`, `*.css`, `*.wgsl`, `icons/**/*.svg` up to depth 3. Each file < 2 MiB, target ES2021.

### Capabilities (`Capability` enum, api.md line 1885+)

| Value | Allows |
|---|---|
| `process` | Spawn local processes / Askpass |
| `network` | Outbound HTTP/WebSocket (`Http`, `WebSocket`) |
| `workspace-write` | Write/rename/delete/download/open workspace files |
| `terminal` | `Terminal` |
| `server-write` | **Mutating** `Server.RequestAsync` (non-GET/HEAD), `Server.PairAsync`, `Server.RpcAsync`, `Composer.SendAttachment`, session-mutating `Commands.Run` ids (`session.undo`, `session.redo`, `session.compact`, `prompt.stop`). Implies `server-rpc`. High-impact. |
| `server-rpc` | `Server.RpcAsync` only (`POST /api/rpc/<rpcId>/<method>`). Implied by `server-write`. Since 1.22. |
| `servers` | `ctx.AddServerSource`, `Servers.Connect` |
| `secrets` | `Secrets` (OS keychain) |
| `embeds` | `Embeds`, `Browser`, `Contracts.Use("browser")` |
| `windows` | `ctx.AddWindow`, `Windows` |
| `microphone` | `Audio.StartCaptureAsync` |
| `clipboard-read` | `System.ClipboardImageAsync` / `ClipboardTextAsync` |
| `power` | `Power.KeepAwake` |
| `shaders` | WGSL shaders + whole-window filter (high-impact) |

**Needed by the Bots dashboard GUI part:**
- Calling server RPC (`Server.RpcAsync("bot", ...)`): **`server-rpc`** (or `server-write`).
- Reading server HTTP API via **GET**: **no capability** (`Server.RequestAsync("GET", ...)`, `Server.Resource(...)` are allowed without `server-write`; `server-write` only gates non-GET/HEAD).
- Creating/updating sessions (`POST /api/session`, `PATCH /api/session/:id`): **`server-write`**.
- Opening a session (`Tabs.Open({ server, sessionId })`), opening a draft (`Layout.OpenDraft`): **no capability**.
- Listing servers (`Servers.List`, `Servers.Current`, `Servers.Health`, `Servers.Endpoint`): **no capability**.
- Switching/showing a server on Home (`Servers.Connect`): **`servers`**.
- `Sessions.SetOwner`, `Sessions.List/Get/Routed`, `App.Route`, `Dialog`, `Toast`, `Store`, `ctx.AddSlot/AddPanel/AddCommand/AddDialog`: **no capability**.
- Note: capabilities are checked per `Add*` / service call; third-party/package plugins are default-deny. Approval is tied to a SHA-256 hash of plugin files (editing files asks again).

---

## 3. Contexts, signals, reactivity

### `WindowContext` (api.md lines 61-95, `opencode.d.ts`)

| Member | Signature |
|---|---|
| `id`, `half`, `contract` | `string`, `Half`, `string` |
| `options` | `Readonly<Record<string, unknown>>` (read-only plugin options from `opencode.json(c)`) |
| `CreateSignal` | `<T extends unknown[] = []>() => ScriptSignal<T>` |
| `CreateEditor` | `(initial?: string) => Editor` (host-owned text field; n-th editor survives hot reload) |
| `BindHotState` | `(save: () => any, load: (state: any) => void) => void` (plain data across hot reload) |
| `services` | `WindowServices` lazy map (`const { Server, I18n } = ctx.services`) |
| `GetService` | `(name) => <Name>Service` — one of: `Sessions`, `Models`, `Server`, `Servers`, `Http`, `Process`, `Store`, `Contracts`, `Console`, `Toast`, `Popover`, `Dialog`, `Tabs`, `Menu`, `Layout`, `Links`, `Commands`, `Theme`, `App`, `System`, `Notifications`, `Workspace`, `Diff`, `Terminal`, `Browser`, `Composer`, `Office`, `Updater`, `Diagnostics`, `Power`, `Qr`, `Images`, `Video`, `Audio`, `I18n`, `WebSocket`, `Plugins`, `Embeds`, `Windows`, `Timeline`, `Comments`, `Shaders`, `Secrets` |
| `AddCommand`, `AddPanel`, `AddSetting`, `AddSettingsPage`, `AddMenuItem`, `AddLinkHandler`, `AddTitlebarItem`, `AddComposerPill`, `AddCodeBlock`, `AddCodeBlockAction`, `AddSlot`, `AddTheme`, `AddFileViewer`, `AddServerSource`, `AddDialog`, `AddPopover`, `AddMcpTool`, `AddWindow`, `AddMentionProvider` | see specs below |
| `Disposing` | `Signal<[DisposeReason]>` (`"quit"\|"reload"\|"disable"\|"window-close"`) |
| `FocusChanged` | `Signal<[boolean]>` |

`AppContext` adds `AddMenubarItem`, `AddServerSource`, `AddMcpTool`; no window-only methods.

### Signals / View / task / Editor

- Every event source is a `Signal`: `.Connect(cb)`, `.Once(cb)`, `.Wait()`; connections end with the half/reload (`api.md` line 566+).
- `ScriptSignal` (from `ctx.CreateSignal()` or `require("@rune/signal").new()`): `.Fire(...args)`, `.Version()` (counts fires), `.Connect`, `.Once`, `.Wait`. Put `.Version()` in a memo version string after mutating local variables.
- `task`: `spawn(cb, ...args)` (runs now, catches sync/Promise errors), `defer`, `delay(seconds, cb)`, `wait(seconds?) => Promise<number>`, `cancel(handle)`.
- `View` passed to `render(view, props)`:
  - `view.dark`, `view.reducedMotion`
  - `view.Memo(key: string, version: MemoVersion, build: () => UiNode | null | undefined) => UiNode | null`
  - `view.Handler(callback: UiHandler) => UiHandler` (handler may be `async`)
- `ctx.CreateEditor(initial?)` → `Editor`: `.Text()`, `.SetText()`, `.Version()`, `.Focus()`, `.Blur()`, `.SelectAll()`, `.Focused()`, `.Selection()/.SetSelection()` (UTF-8 bytes), `.SelectionUtf16()/.SetSelectionUtf16()` (UTF-16), `.Insert()`, `.Undo()`, `.Redo()`, `.Changed` (Signal<[string]>), `.Submitted` (Signal<[string]>), `.FocusChanged`, `.KeyPressed`.
- `ctx.BindHotState(save, load)` carries plain objects across hot reload.

Canonical reactive async pattern (`gui-docs.md`, `writing-a-plugin-fetched.md`):

```ts
const Server = ctx.GetService("Server")
const changed = ctx.CreateSignal()

Server.OnEvent("session.updated", { allServers: true }).Connect((event) => {
  if (event.server) changed.Fire()
})

function refresh(sessionId: string) {
  task.spawn(async () => {
    const res = await Server.RequestAsync("GET", `/api/session/${sessionId}`)
    if (res.ok) changed.Fire()
  })
}

render: (view, props) => {
  const live = Server.IsLive()
  return view.Memo("panel", `${props.sessionId}:${live}:${changed.Version()}`, () =>
    ui.col({ w: "full", pad: 16, gap: 12, fill: "bg-base" }, [
      ui.text("Context tokens", { size: 12, color: "text-weak" }),
      ui.button({
        text: "Compact",
        size: "small",
        disabled: !live,
        onPress: view.Handler(() => Commands.Run("session.compact")),
      }),
    ]),
  )
}
```

Rules:
- Render callbacks (`render`, `label`, `show`, `match`, `enabled`/`hidden` fn) must be **synchronous**; read cached/`Resource` data there.
- Read reactive host services **before** `view.Memo` and include those values in the version string.
- Render returns fresh tree; never mutate earlier nodes. `ui.each(items, key, version, build)` memoizes list rows per item.
- `view.Memo` key unique within render; `Object.freeze` shared style objects for cheap decode.

---

## 4. Server identity + multi-server (CRITICAL ANSWERS)

### `Server` service (`opencode.d.ts` lines 12298-12336)

> "The OpenCode server this window works with: the server of the session or draft it shows, so a panel in a tab from another server talks to that server. A path that starts with `local:` goes to the app's own server. In the app half, the app's own server."

```ts
interface ServerService {
    RequestAsync<T = any>(method: HttpMethod, path: string, body?: any, options?: ServerRequestOptions): Promise<ServerResponse<T>>;
    Resource<T = any>(path: string, version: MemoVersion, items?: boolean, options?: ServerResourceOptions): Resource<T>;
    Resource<T = any>(path: string, version: MemoVersion, options?: ServerResourceOptions): Resource<T>;
    Invalidate(prefix: string): void;
    OnEvent<T = any>(prefix: string, options?: ServerEventOptions): Signal<[ServerEvent<T>]>;
    EncodeUri(text: string): string;
    Version(): string | null;
    IsLocal(): boolean;
    IsLive(): boolean;
    CanWrite(): boolean;
    PairAsync(options?: ServerRequestOptions): Promise<PairingCode | null>;      // server-write
    RpcAsync<T = any, TInput = any>(rpcId: string, method: string, input?: TInput, options?: ServerRequestOptions): Promise<ServerResponse<T>>; // server-rpc
    readonly Connected: Signal<[boolean]>;
}
```

`ServerRequestOptions` (`api.md` line 5192):

```ts
interface ServerRequestOptions {
    server?: string;      // "Target server key (ServerInfo.key, `local` for the app's own server). Defaults to the window's active server. Since 1.14."
    directory?: string;   // optional workspace directory scope sent as the request location. Since 1.15
    headers?: Record<string, string>;
    timeout?: number;     // seconds, clamped 1..300
}
```

`ServerEventOptions` (line 5211):

```ts
interface ServerEventOptions {
    server?: string;      // ServerInfo.key, `local`, or `*` for all connected servers
    allServers?: boolean; // "When true (and `server` is omitted), deliver events from all connected servers (`server: "*"`). Since 1.22."
}
```

`ServerResponse` (`api.md` line 3578): `{ ok: boolean; status: number; json?: any; text: string; error?: string }`.
`ServerEvent` (line 3590): `{ type: string; data: any; serverId: string; server?: string /* alias, populated on multi-server OnEvent */; directory?: string }`.
`Resource`: `{ status: "loading"|"ready"|"error"; json?: any; items?: ResourceItem[]; text?: string; error?: string; generation: number }` — synchronous, cached GET, safe in render; pass `{ server }` options overload.

**RPC result shape:** `POST /api/rpc/<rpcID>/<method>` returns `{ output?: unknown }` (protocol `RpcOutput`); in practice `await Server.RpcAsync("bot", "status", {}, { server })` → `res.ok === true`, `res.json.output` is the method result. Real-world unwrap (`examples/limits-go-state.js:140`):

```js
function unwrapRpc(json) {
    if (plain(json) && "output" in json) return json.output
    return json
}
const res = await server.RpcAsync(RPC_ID, method, input, { timeout: 35 })
if (!res || res.ok !== true) return { ok: false, data: null, error: (res && res.error) || `HTTP ${(res && res.status) || 0}` }
return { ok: true, data: unwrapRpc(res.json), error: "" }
```

### `Servers` service (`opencode.d.ts` lines 12338-12358)

> "The servers the app lists."

```ts
interface ServersService {
    List(): ServerInfo[];              // Every listed server.
    Current(): string | null;          // The key of the server this window works with now.
    Health(key: string): ServerHealth | null;
    Connect(key: string): void;        // @capability servers — Shows a listed server on Home. Every listed server stays connected, so nothing switches and no tab closes.
    Endpoint(key?: string): ServerEndpointInfo | null; // { key, url, sameMachine } — never exposes credentials. Since 1.15.
    readonly Changed: Signal<[]>;
}
```

`ServerInfo` (`api.md` line 3679):

```ts
interface ServerInfo {
    key: string;        // "local" for the app's own server, "<plugin>:<id>" for a contributed server, or the address of a server added by address
    name: string;       // display name
    label?: string;     // badge, such as "SSH"
    state: "stopped" | "starting" | "auth" | "ready" | "failed" | "incompatible";
    isLocal: boolean;
    current: boolean;   // "This window works with it now: the server of the session or draft it shows, or of its Home."
    version?: string;
}
```

`ServerHealth`: `{ healthy: boolean; version?: string; incompatible?: boolean; checking?: boolean }`.
`ServerEndpointInfo`: `{ key: string; url: string; sameMachine: boolean }`.

### Answers to the critical multi-server questions

1. **Can a GUI plugin enumerate the Desktop's configured server connections?** **Yes.** `ctx.GetService("Servers").List()` returns every listed server (`ServerInfo[]` with `key`, `name`, `label`, `state`, `isLocal`, `current`, `version`). Subscribe to `Servers.Changed` (a `Signal<[]>`) to re-render when list/state changes. `Servers.Health(key)` gives live health; `Servers.Endpoint(key)` gives `{ key, url, sameMachine }`.

2. **Can it target a specific server per request/RPC?** **Yes.** Every server call takes `options.server = ServerInfo.key`:
   - `Server.RequestAsync(method, path, body, { server: key, directory, timeout })`
   - `Server.Resource(path, version, items?, { server: key })` (sync cached GET, render-safe)
   - `Server.RpcAsync(rpcId, method, input, { server: key })`
   - `Server.OnEvent(prefix, { allServers: true })` (or `{ server: key }`) → payload has `serverId` and `server` alias.
   - `Sessions.List({ server: "*" })` or `{ server: key }`; `Sessions.Get(sessionId, server)`.
   - `Tabs.Open({ server: key, sessionId })` opens a session tab on any connected server.

3. **Is there a `Server.Info()` / `Server.Id()` / `Server.Name()`?** **No — not in contract 1.22** (`grep "Info(" api.md` and `opencode.d.ts` → none). To know which server the current window/panel is bound to, use:
   - `Servers.Current(): string | null` — key of the server this window works with now.
   - `App.Route(): RouteInfo` — `{ kind: "home"|"draft"|"session"|"automations"|"settings"; server?: string; sessionId?: string; directory?: string; settingsPage?: string }` (since 1.22), plus `App.RouteChanged`.
   - `Sessions.Routed(): Session | null` — `.serverId` is the session's server key.
   - `SlotProps.server` — active server key for `home.main`, `new-session.composer.after`, `sidebar.section`, `sidebar.header`, `sidebar.footer`, `window.top`, `window.bottom`, `window.right`, `window.overlay`, `composer.before`, `composer.toolbar`, `titlebar.end` (since 1.14/1.22).
   - `Server.IsLocal()`, `Server.Version()`, `Server.IsLive()`, `Server.CanWrite()` describe the window's active server only (not its key or name). Map key→`ServerInfo` from `Servers.List()` to get the display `name`/`label`.
   - In the **app half**, `Server` is always the app's own server, `Sessions.Routed()` is always `null`; use explicit `{ server: key }` options.

4. **How does multi-server actually map to windows/panels?** The Desktop app keeps every listed server connected simultaneously (`Servers.Connect` docs: "Every listed server stays connected, so nothing switches and no tab closes"). Each window has a *current/active* server derived from its routed session/draft (or Home's selected server). The `Server` service inside a window points to that active server, but `{ server: key }` explicitly targets any other connected server. Slot props expose `server` (active key). `PanelProps` does **not** carry a `server` field — inside a panel use `Sessions.Routed()?.serverId` or `Servers.Current()` (panel is always tied to the routing session's server). Official built-in `details/init.js` uses this for multi-server headings:
   ```js
   function heading() {
       const all = Servers.List();
       if (all.length < 2) return I18n.T("server");
       for (const s of all) { if (s.current) return s.name; }
       return I18n.T("server");
   }
   ```

5. **`AddServerSource` / `servers` capability:** `ctx.AddServerSource(spec)` **registers new server sources the plugin manages** (e.g., SSH hosts, WSL distributions, tunnels) — it is **not** how you enumerate existing servers. Spec (`api.md` line 5070):
   ```ts
   interface ServerSourceSpec {
       id: string;                 // entry key becomes `<plugin>:<id>`
       title: string;              // name in Settings › Servers
       order?: number;
       row?: (view: View, props: ServerRowProps) => UiNode | null;          // window half only
       cover?: (view: View, props: ServerCoverProps) => UiNode | null;      // window half only
       connect?: (id: string) => boolean;     // may be async, 120s budget
       reconnect?: (id: string) => void;
       remove?: (id: string) => void;
   }
   ```
   Returns `ServerSource` with `.SetEntries(entries: ServerEntry[], ready: boolean)` and `.Withdraw()`. Add in app half so every window shares the list; window half draws `row`/`cover` and handles connect/reconnect/remove. Requires `capabilities = ["servers"]`. `ServerEntry` = `{ id, name, label?, state, listed?, managed?, http?: { url, password? } }`. `Servers.Connect(key)` "Shows a listed server on Home" and requires `servers`; **there is no documented API to make an arbitrary listed server globally "active" in the current window except opening its session/draft (`Tabs.Open` / `Layout.OpenDraft`) or showing it on Home (`Servers.Connect`).** Menu extension points for server rows: `AddMenuItem({ menu: "server.add" | "server.row", ... })`.

   For the Bots dashboard, `AddServerSource` is **not needed** unless the plugin itself starts/tunnels servers; `Servers.List()` + `{ server: key }` on requests is enough. `capabilities = ["servers"]` only needed if calling `Servers.Connect`.

---

## 5. Sessions, opening chats, layout, routes

### `Sessions` service (`opencode.d.ts` lines 12252-12273)

```ts
interface SessionsService {
    Get(sessionId: string, server?: string): Session | null;
    List(options?: SessionListOptions): Session[];        // { server?: string; directory?: string } — server may be "*"
    Routed(): Session | null;                              // the session this window shows (null in app half)
    Open(): Session[];                                     // sessions of open tabs
    SetOwner(sessionId: string, spec?: SessionOwnerSpec): void;  // since 1.22
    readonly Changed: Signal<[Session]>;
    readonly RoutedChanged: Signal<[Session | undefined]>;
}
```

`Session` (`api.md` line 3453) relevant fields: `id`, `serverId` (server key or `"local"`), `directory`, `title`, `parentId?`, `projectId?`, `agent?`, `variant?`, `busy: boolean`, `version: number` (memo version), `messagesVersion: number`, `cost`, `usage?`, `providerId?`, `modelId?`, `created?`, `updated?`, `messages?`, `lastErrorStatus?`, `status?: "idle"|"busy"|"waiting-permission"|"waiting-question"|"error"`.

`SessionOwnerSpec` (`api.md` line 4785):

```ts
interface SessionOwnerSpec {
    hideFromList?: boolean; // hides the session row from sidebar/session/tab lists while owned
    icon?: IconName;        // stored for future sidebar icon support
    badge?: string;         // short badge label appended to owned session rows
}
```
`Sessions.SetOwner(sessionId, { badge: "Muse" })`, `Sessions.SetOwner(sessionId, null)` clears. **No `server` parameter**; takes only `sessionId` (owner annotations are app/window-level; `Sessions.Get(id, server)` is the cross-server read).

### `Tabs` service (`opencode.d.ts` lines 12499-12530) — window half only, since 1.14

```ts
interface TabsService {
    List(): TabInfo[];
    Open(spec?: TabOpenSpec): string | null;   // opens or focuses a session or draft tab on ANY connected server
    Focus(tabId: string): void;
    Close(tabId: string): void;
    Move(tabId: string, index: number): void;
    readonly Changed: Signal<[]>;
}
interface TabOpenSpec {
    server?: string;     // "Target server key (`ServerInfo.key`, `local` for the app's own server). Defaults to the window's current server."
    sessionId?: string;  // "Session id to open or focus. When omitted, opens a new draft tab."
    directory?: string;  // workspace folder for a new draft tab
    focus?: boolean;     // default true
}
interface TabInfo {
    id: string; kind: "session" | "draft"; title: string; server: string;
    directory: string; sessionId?: string; active: boolean;
}
```

**To OPEN an existing session's chat in the main view:** `Tabs.Open({ server: key, sessionId, focus: true })` (no capability). This is the documented API: "Opens or focuses a session or draft tab on any connected server, returning its tab id or `null | undefined`." There is no separate `Layout.OpenSession`/`Sessions.Open(id)`.

### `Layout` service (`opencode.d.ts` lines 12538-12613)

```ts
interface LayoutService {
    OpenPanel(panelId: string, options?: OpenPanelOptions): void;
    TogglePanel(panelId: string, options?: OpenPanelOptions): void;
    ClosePanel(panelId: string, options?: OpenPanelOptions): void;
    HidePanel(panelId: string, options?: OpenPanelOptions): void;
    PanelState(panelId: string, sessionId?: string): "closed"|"listed"|"selected"|"visible";
    SideWidth(): number; ResizeSide(width: number): void;
    SetPanelCompact(panelId: string, compact: boolean): void;
    StoredPanels(sessionId?: string): string[];
    ScrollGet(key: string): number | null; ScrollSet(key: string, offset: number): void;
    OpenSettings(pageId?: string): void;
    NewDraft(directory: string, prompt?: string): void;
    OpenDraft(spec: DraftSpec): void;             // { serverKey?: string; directory: string; prompt?: string }
    OpenProject(serverKey: string, title?: string): void;
    Narrow(): boolean;
    PanelSidebar(): PanelSidebarInfo; TogglePanelSidebar(): void; MovePanelSidebar(side): void;
    OpenDrawerView(title: string, data?: Record<string, any>): void;
    RegionOpen(sessionId?: string): boolean;
    RegionFocused(): boolean;
    Focus(key: string): void;
}
```
`OpenPanelOptions`: `{ sessionId?, instance?, background?, transition?, mode?: "open"|"preview"|"append"|"select", pane?: "side"|"split"|"bottom" }`.

`Layout.OpenDraft({ serverKey, directory, prompt })` = new draft (new session composer) on a listed server; "Does nothing while the server is not listed." `Layout.NewDraft(directory, prompt?)` on the window's current server. `Layout.OpenSettings(pageId?)`.

### `App` service — route & commands

```ts
interface RouteInfo {
    kind: "home" | "draft" | "session" | "automations" | "settings"; // contract text says string, one of these
    server?: string;       // active server key, when applicable
    sessionId?: string;    // active session id on "session" route
    directory?: string;
    settingsPage?: string;
}
AppService.Route(): RouteInfo;                 // since 1.22; reactive in render
AppService.RouteChanged: Signal<[RouteInfo]>;  // since 1.22
AppService.PluginOptions(): Record<string, any>;
AppService.Version / Channel / Platform / Commit; AppService.Locale(), Arg(name), LogsDir(), DownloadsDir(), CliCommand();
AppService.PluginDataDir(), TempDir(), ReadDataFileAsync/ReadDataBytesAsync/WriteDataFileAsync/ListDataDirAsync/DeleteDataFileAsync;
AppService.SetBadge(count?); AppService.Announce(msg, politeness?);
AppService.VisibilityChanged: Signal<[boolean]>; AppService.HostWindowCount(); AppService.BeforeQuit; AppService.HostWindowClosed;
```

**Navigate to home:** no explicit `NavigateHome()` method in contract 1.22. The docs list "Thirty-nine navigation, picker, and drawer commands run without extra capabilities" via `Commands.Run(commandId)` — but the command ids for navigation are not enumerated in `api.md` (only `session.undo|redo|compact|prompt.stop` and `"settings"` are named). `App.Route()` can detect `kind === "home"`. `Servers.Connect(key)` shows a server on Home (needs `servers`). Flag as a documentation gap to verify against Desktop's command palette ids (e.g., via `opencode-desktop --plugin-index` / built-in commands) once Desktop 2.6.x is available.

### Create / update sessions via HTTP (`Server.RequestAsync`)

Endpoints from `@opencode/protocol/dist/groups/session.js` (v2.3.2 protocol; same `/api/session` shapes in 2.6.x docs):

- **List**: `GET /api/session` — query `limit?` (default newest 50), `order?`, `search?`, `parentID?`, `archived?`, `directory?`, `project?`, `subpath?`, `cursor?`. Success: `{ data: SessionInfo[], cursor: { previous?, next? } }`. **GET = no capability.**
- **Create**: `POST /api/session` — payload:
  ```ts
  {
    id?: string;
    parentID?: string;
    title?: string;
    agent?: string;                                    // e.g. "bot"
    model?: { id: string; providerID: string; variant?: string };
    location?: { directory: string };
    metadata?: Record<string, JsonValue>;
    permissions?: Array<{ action: string; resource: string; effect: "allow"|"deny"|"ask" }>;
  }
  ```
  Success: `{ data: PublicSessionInfo }`. **Requires `server-write`.**
  Call: `await Server.RequestAsync("POST", "/api/session", body, { server: key, directory })` → `res.json.data.id`.
- **Update**: `PATCH /api/session/:sessionID` — payload `{ title?, metadata?, permissions?, archived? }` → `204 No Content`. **Requires `server-write`.**
- **Get**: `GET /api/session/:sessionID` → `{ data: PublicSessionInfo }` (GET, no capability).
- **Prompt**: `POST /api/session/:sessionID/prompt` — payload `{ id?, text, files?, ... }` → requires `server-write`.
- **Delete**: `DELETE /api/session/:sessionID` → requires `server-write`.
- **RPC**: `POST /api/rpc/:rpcID/:method` — payload `{ input?: unknown }`, success `{ output?: unknown }`; `Server.RpcAsync` wraps this.

### `Commands` service

```ts
Commands.Run(commandId: string, input?: string): boolean;  // "<plugin>.<id>" or host id; false when unknown/disabled
Commands.Keybind(commandId: string): string | null;
```
Unprivileged plugins may pass `input` only to their own commands; host calls reject `input`. `session.compact/undo/redo` and `prompt.stop` need `server-write`. 39 navigation/picker/drawer commands need no capability.

### `Workspace` / other useful services

- `Workspace`: `.ReadFileAsync`, `.ListDirAsync`, `.StatAsync`, `.SearchFilesAsync`, `.OpenDocument`, `.OpenTree`, `.OpenFile(sessionId, path, options)`, `.OpenIn`, `.OpenInApps`, `.PickFileAsync`, `.PickDirectoryAsync`, `.WatchPath`, `.FileChanged`; on remote servers reads fall back to `/api/fs/*` (`size`/`modified` = 0).
- `Models`: `.Get`, `.List`, `.SetBadges`, `.SetGoUsage`, `.Changed`.
- `Notifications`: `.Notify({ id?, title, body?, sessionId?, server?, variant?: "default"|"error", sound?, onClick? })` — clicking with `sessionId` (+`server`) opens that session.
- `Plugins`: `.ListAsync(dir?)` etc. (bundled restrictions for update methods).

---

## 6. Contributions: panels, slots, commands, titlebar, dialogs, popovers, menus

### `ctx.AddPanel(spec: PanelSpec)` — tab in a session's side region

```ts
interface PanelSpec {
    id: string;
    title: string;
    description?: string;
    icon?: IconName;
    order?: number;
    wide?: boolean;
    width?: number;
    transient?: boolean;       // tabs not restored
    launcher?: boolean;        // offered in + menu / New tab view (default true)
    first?: boolean;
    fallback?: boolean;
    mobile?: PanelMobileView;  // { title, order, kind: "tab"|"menu"|"drawer", icon?, cached? }
    enabled?: boolean | ((sessionId: string) => boolean);
    pane?: "side" | "bottom" | "dock";
    closed?: ClosedTab;
    isWide?: () => boolean;
    tabTitle?: (sessionId: string) => string;
    list?: (sessionId: string, open: string[]) => PanelTab[];
    render: (view: View, props: PanelProps) => UiNode | null | undefined;
    label?: (view: View, props: PanelTabLabelProps) => UiNode | null | undefined;
    onClose?: (props: PanelProps) => void;
    onFocus?: (props: PanelProps) => void;
    closedTab?: (props: PanelProps) => ClosedTab | null | undefined;
    restore?: (props: PanelProps, data?: string) => void;
}
interface PanelProps {
    sessionId: string; directory: string; instance?: string;
    active: boolean; placement: "side" | "mobile";
    restored?: boolean; width: number; height: number;
    drawer?: Record<string, any>; pane?: "side"|"split"|"bottom"; compact?: boolean;
}
```
`PanelProps` has **no `server` field**. A panel is always tied to a routed session; it is not a global dashboard surface. `Layout.OpenPanel("main")` / `TogglePanel("main")` opens it in the routed session (defaults to routed session; pass `{ sessionId }` for a specific session tab).

### `ctx.AddSlot(spec: SlotSpec)` — shell slots

```ts
interface SlotSpec {
    id: string;
    at: SlotName;
    order?: number;
    render: (view: View, props: SlotProps) => UiNode | null | undefined;
}
```
**19 SlotName targets** (`api.md` lines 1081-1105, `opencode.d.ts` line 103):

| Group | Names + props |
|---|---|
| Window chrome | `window.top` (full-width strip above body; `{server?,directory?,sessionId?,width?,height?}`; 1.22), `window.bottom` (full-width strip under content, above toasts), `window.right` (full-height trailing column clear of titlebar; `{...width?,height?}`; 1.17), `window.overlay` (above chrome, below modals), `titlebar.end` (titlebar trailing cluster; 1.22) |
| Sidebar/home | `sidebar.header` (compact header actions; 1.15), `sidebar.section` (custom section in left nav sidebar; receives `{server?,directory?}`), `sidebar.footer` (below session list; 1.21), `home.main` (Home view above session list; `{server?,directory?}`), `new-session.composer.after` (below draft composer; `{server?,directory?}`) |
| Session/panels | `session.header`, `session.location.menu`, `session.panel.end`, `session.panel.new`, `session.panel.new.list`, `session.message.footer`, `session.message.menu` |
| Composer | `composer.before` (`{server?,directory?,sessionId?,draft?}`), `composer.toolbar` (`{...compact}`) |
| Menus (`MenuName`) | `session.panel`, `session.row`, `session.message`, `composer.add`, `server.add`, `server.row` |

`SlotProps` (api.md line 4929) includes `sessionId?`, `directory?`, `active?`, `compact?`, `shown?`, `pane?`, `width?`, `height?`, `focusToken?`, `server?` (active server key for home/draft/sidebar/overlay slots), `messageId?`, `role?`, `text?`, `draft?` (composer.before), plus message footer token/cost fields.

**Persistent cross-server bots dashboard surface options:**
- `sidebar.section` — always-visible in left nav sidebar, `props.server`; ideal for a "Bots" section listing all bots grouped by server. (Official usage: build a `ui.col({gap})` with rows.)
- `home.main` — rendered in Home view above session list; good for a richer dashboard with cards/tables (but only on Home route).
- `window.right` — full-height column at trailing edge; hermes-panel uses `window.right` + `window.overlay` for a persistent dock (needs `Layout`? no capability; slots render in window half).
- `window.bottom` / `window.top` — strips (usage/limits style).
- `AddPanel` — full session-side panel, but tied to a session tab; use as the detailed bot view/dashboard that opens from the sidebar/home list, or a `Launcher` via `session.panel.new` menu.

### `ctx.AddCommand(spec: CommandSpec)` (api.md line 4531)

```ts
interface CommandSpec {
    id: string; title: string; description?: string; keywords?: string;
    group?: string; order?: number;
    section?: "general"|"session"|"navigation"|"model"|"terminal"|"prompt"; // Settings › Shortcuts section, default general
    bind?: string;                 // default keybind e.g. "mod+shift+t"
    follows?: string;              // share another command's keybind
    slash?: CommandSlash;          // { name: string; arguments?: boolean; after?: string }
    hidden?: boolean | (() => boolean);
    suggested?: boolean; featured?: boolean;
    enabled?: boolean | (() => boolean);
    editable?: boolean;            // keybind fires while a text field has focus
    requiresSession?: boolean;
    run: (input?: string) => any;  // may be async; slash args passed as input; return false to decline key
}
```
`slash: { name: "acme" }` also publishes the command as `/acme` in the composer; `slash.arguments: true` passes the raw text after the name to `run(input)`; `slash.after: "<name>"` orders it after another slash entry. Command id is published as `<pluginId>.<id>`.

### `ctx.AddTitlebarItem(spec: TitlebarItemSpec)` (api.md line 4838)

```ts
interface TitlebarItemSpec {
    id: string;
    show: () => TitlebarItemView | null | undefined;   // { label: string; title?: string; icon?: IconName; busy?: boolean; pressed?: boolean }
    run?: () => void;
    alwaysInTitlebar?: boolean;  // keep in top bar in Side-Tabs layout (1.22)
}
```
`show` is called again after `Contribution.Refresh()` and after any signal the plugin fires.

### `ctx.AddMenuItem(spec: MenuItemSpec)` / `ctx.AddMenubarItem` / `ctx.AddComposerPill` / `ctx.AddSettingsPage` / `ctx.AddSetting`

- `MenuItemSpec`: `{ menu: MenuName; id; title; order?; icon?; keybind?; description?; primary?; when?(target, context?); opened?(sessionId); detail?(sessionId); enabled?(target, context?); hover?(sessionId); run(target?, context?) }`.
  - `server.row` passes row's server key to `when/enabled/run` — useful for "New bot on this server" in Settings › Servers.
  - `session.row` passes session id (1.22).
- `MenubarItemSpec` (app half only): `{ menu: "app"|"file"|"edit"|"view"|"go"|"window"|"help"; id; label; order?; after?; bind?; enabled?; run() }`.
- `ComposerPillSpec`: `{ id; order?; show(props: {sessionId, directory}): ComposerPillView|null; renderMenu?(view, props); run?(props) }`, `ComposerPillView = { label, icon?, tone?, title?, rows?: ComposerPillRow[] }`, rows `{ id, label, icon?, tone?, detail?, run? }`.
- `SettingsPageSpec`: `{ id; title; description?; icon?; page?: "general"|"servers"; about?; entries?: SettingEntry[]; render(view, props: {target?}); renderActions?(view) }`. Open with `Layout.OpenSettings(pageId)`.
- `SettingSpec` adds a row in Settings › Plugins: `{ id, title, description?, keywords?, render(view) }`; `SettingEntry` for SettingsPage search: `{ id, title, description?, keywords? }`.
- `AddTopicBarItem` not needed.

### Dialogs, Popovers, Menus, Toasts, Notifications

```ts
interface DialogSpec {
    id: string; title?: string;
    size?: "normal"|"tall"|"large"|"x-large"|"fullscreen"|"small"|"medium"; // normal=480w auto height; large=680x600; x-large=880x680; fullscreen inset 16
    layer?: "standard" | "elevated";  // default elevated
    radius?: number; hideScrollbar?: boolean;
    render: (view: View, props: { data?: Record<string, any> }) => UiNode | null;
    onDismiss?: () => void;
}
```
- Register with `ctx.AddDialog(spec)` (window half); open `Dialog.Open(id, data?)`; close `Dialog.Close()`; `Dialog.IsOpen(id)`; `Dialog.AnyOpen()`.
- Host prompt helpers (since 1.14):
  - `Dialog.ConfirmAsync({ title, body?, confirmLabel?, cancelLabel?, destructive? }): Promise<boolean>`
  - `Dialog.AlertAsync({ title, body?, okLabel? }): Promise<void>`
  - `Dialog.PromptAsync({ title, body?, initial?, placeholder?, confirmLabel?, cancelLabel?, secret? }): Promise<string | null>`
  - `Dialog.SelectAsync({ title, body?, options: {value,label,description?,group?}[], value?, placeholder? }): Promise<string | null>`
- Modal pattern: put async state in one object with incrementing `attempt` counter (late responses ignored); `state = ...; changed.Fire();` in `task.spawn(async () => { ... })`; root `ui.frame` with `focusReturn` and `ui.dialogHeader({title, description?, badge?, hideClose?, closeLabel?, wrapTitle?})`.
- `ctx.AddPopover({ id, title?, width?, render(view, props: {data?}) })`; `Popover.Open({ id, anchorKey? | x?, y?, offset?, triggerKey?, side?, align?, gap?, data?, transition? })`, `Toggle`, `Close`, `IsOpen(id)`. Anchoring at `{x,y,offset}` without anchorKey supported since 1.22.
- `Menu.OpenAsync({ anchorKey? | x?, y?, items: MenuEntry[], label?, side?, align?, minWidth?, width? }): Promise<string | null>`; `MenuEntry = { kind?: "item"|"group"|"separator"; id?; title?; icon?; detail?; keybind?; keys?; shortcut?; enabled?; danger?; checked?; children? }`.
- `Toast.Show({ title, description?, variant?: "default"|"success"|"error"|"loading", icon?, duration? (default 5s), persistent?, actions?: {label, revealPath?, openUrl?, run?, variant?: "primary"|"secondary"}[] }) => { Dismiss(), Update(spec) }`; shortcuts `Toast.Info(title, desc?)`, `Toast.Success`, `Toast.Error`.
- `Notifications.Notify({ id?, title, body?, sessionId?, server?, variant?, sound?, onClick? })` (system notifications, click opens session).
- `App.SetBadge(count?)` dock/taskbar badge.
- `Console.Log/Warn/Error/Lines/Clear` plugin console.

---

## 7. State / stores

| Need | API |
|---|---|
| Persisted across app restarts, shared by all windows | `Store.Value<T>(name, defaultValue)` → `{ Get(), Set(v), Version(), Changed: Signal<[T]> }`. Declare `[[stores]] name = "..."` (scope default `"global"`). |
| Per-session persisted (kept apart for each server; last 50 sessions) | `Store.SessionValue<T>(name, defaultValue)` → `{ Get(sessionId), Set(sessionId, v), Version(), Changed: Signal<[string, T]> }`. Declare `[[stores]] name = "..." scope = "session"`. |
| Reactive in-memory only (survives hot reload, no disk, resets on restart) | `Store.Memory<T>(name, initial)` → same handle as `StoreValue` (since 1.14; no `[[stores]]` entry). |
| Text typed in a field (undo/selection/IME in host) | `ctx.CreateEditor(initial?)` + `ui.field({ editor, ... })`. |
| Plain locals across hot reload | `ctx.BindHotState(save, load)`. |
| Confined JSON/data files (no capability, 64 MiB shared quota) | `App.PluginDataDir()`, `App.WriteDataFileAsync(relPath, content)`, `App.ReadDataFileAsync(relPath)`, `App.ReadDataBytesAsync`, `App.ListDataDirAsync`, `App.DeleteDataFileAsync`; `{ temp: true }` uses `TempDir()`. |
| Plugin options | `ctx.options` (frozen read-only object from `opencode.json` entry `{ package, options }`; `{}` when unset); also `App.PluginOptions()` (since 1.15). |

Docs note: every store of a plugin is in memory before setup runs, declared or not; `[[stores]]` is documentation + validation. `Set` persists within 250 ms and on window hide/close/app quit.

---

## 8. UI toolkit (`ui.*`) — contract 1.22

All nodes take `UiLayoutProps`: `key`, `w`/`h` (`UiSize = number | "full" | "<n>%"`), `minW/minH/maxW/maxH`, `grow`, `shrink`, `pad/px/py/pt/pr/pb/pl`, `m/mx/my/mt/mr/mb/ml`, `pin`, `opacity`, `role`, `label`, `help/helpSide/helpOpen`, `dir`, `cursor`.

Layout:
- `ui.box(props, children?)`, `ui.row`, `ui.col` — `UiBoxProps` includes `gap, align ("start"|"center"|"end"|"stretch"), justify ("start"|"center"|"end"|"between"), center?, wrap?, cols?, aspect?, fill?: Color, gradient?, hover?, press?, selected?, border?, borderWidth?, outline?, outlineWidth?, radius?, corners?, shadow? ("raised"|"floating"|"overlay"), clip?, scrollY?, scrollX?, stickBottom?, focusable?, disabled?, onPress?, onMiddlePress?, onHover?, onScroll?, onDrag?, onLink?, hoverTransition?, ...` (borders on box/row/col paint inset and take no layout space).
- `ui.frame(props, children?)` — same layout props plus `direction?: "col"|"row"|"box"`, `borderSides?: number[]`, `focusReturn?: string`, `focusGroup?`, `keys?: string[]`, `onKey?`, `onContextMenu?`, `stickyTop?: number` (opaque bg-base fallback), `onFileDrop?`; border/borderSides occupy layout space.
- `ui.spacer(props?)`, `ui.divider({ vertical?, color? })`.

Content:
- `ui.text(content: string|number, props?, ...args)` — `UiTextProps`: `size?: number`, `weight?: "regular"|"medium"|"semibold"|"bold"|number`, `lineHeight?`, `tracking?`, `color?: Color`, `mono?`, `tabular?`, `wrap?`, `noWrap?`, `truncate?`, `fadeOut?`, `selectable?`, `textAlign?`, `maxLines?`, `onLink?`. Template `{1}`, `{2}` fill from extra args: `ui.text("{1} / {2}", VALUE, read, write)`.
- `ui.rich(items: UiRichItem[], props?)`, `ui.shimmer(content, props?)`, `ui.metric({ value: number; text: string; ... })`, `ui.keybind(props)`
- `ui.icon(name: IconName, props?)` — `UiIconProps`: `size?, color?, tone?: "success"|"warning"|"danger"|"accent", spin?, essential?`. Built-ins include `server`, `globe`, `monitor`, `brain`, `comment`, `speech-bubble`, `bubble-5`, `status`, `task`, `clock`, `refresh`, `plus`, `trash`, `stop`, `terminal`, `sliders`, `settings-gear`, `info`, `warning`, `circle-check`, `circle-x`, `dot-grid`, `layout-right`, ...; custom icons: `icons/<name>.svg` in plugin folder referenced as `<id>:<name>` or `<name>`, or `file:<ext>` type icons.
- `ui.image(props, fallback?)`, `ui.video(props)`, `ui.canvas(props, children?)`, `ui.surface(props, fallback?)`, `ui.shader(props, children?)`.

Controls:
- `ui.button({ text?, icon?, variant?: "neutral"|"contrast"|"primary"|"ghost"|"ghost-muted"|"outline"|"danger"|"submit", size?: "small"|"normal"|"large", disabled?, loading?, pressed?, onPress?, menuTrigger?, autofocus?, focusReturn? })`
- `ui.iconButton({ icon, variant?, size?, disabled?, pressed?, expanded?, color?, keybind?, onPress?, menuTrigger?, autofocus?, focusReturn? })`
- `ui.switch({ checked, disabled?, onChange? })`, `ui.checkbox({ text, description?, checked, indeterminate?, surface?, presentation?, disabled?, onChange? })`, `ui.radio(props)`
- `ui.field({ editor: Editor, placeholder?, size?, invalid?, secure?, disabled?, readOnly?, multiline?, mono?, lineNumbers?, variant?: "default"|"filter"|"bare", icon?, clearable?, focusDown?, keys?, onSubmit?, onPaste? })` — `onSubmit` receives event with `text`; `ui.field` requires an `Editor` from `ctx.CreateEditor()`.
- `ui.select({ value?, placeholder?, options: UiSelectOption[], disabled?, onChange? })` (onChange event `.value`)
- `ui.segmented({ items: UiSegmentedItem[], value, onChange?, showLabels? })`
- `ui.listbox(props?, children?)` / `ui.option(props?, children?)`
- `ui.loader(props?)`, `ui.progressCircle(props)`, `ui.progressBar({ value?, max?, tone?: "accent"|"success"|"warning"|"danger"|"neutral", height?, indeterminate? })`
- `ui.tabs({ items: {id,label,icon?,badge?,disabled?}[], value, variant?: "pill"|"underline", size?: "small"|"normal", onChange? })` — onChange event `.value`
- `ui.collapsible({ title, open, icon?, badge?, arrow?: "start"|"after-title"|"end", ghost?, size?, onToggle? }, children)`
- `ui.slider({ value, min?, max?, step?, showValue?, disabled?, size?, onChange? })` — onChange emits `{ numberValue, committed }`
- `ui.table({ columns: {title,width?,align?,mono?,sortable?}[], rows: Record<string, any>[], rowKey?, sortKey?, sortDir?: "asc"|"desc", selectedKey?, stickyHeader?, striped?, compact?, onSort?, onRowPress? })` — controlled sorting; caps 64 cols / 2000 rows; `onRowPress` event has `{index, row}`
- `ui.tree({ items: TreeNodeSpec[], selectedId?, expandedIds?, indent?, onSelect?, onToggle? })`
- `ui.chart({ kind: "line"|"bar"|"sparkline", labels?, series: {name?, values?, color?}[], range?, horizontal?, hoveredIndex?, height?, onHover? })`
- `ui.badge({ text, variant?: "neutral"|"accent"|"subtle"|"warning"|"danger"|"success", icon?, mono?, standard?, highContrast? })`
- `ui.pill({ text, icon?, tone?: "success"|"warning"|"danger"|"accent", pressed?, onPress? })`
- `ui.serverIndicator({ health?: ServerHealth, auth?: boolean, connecting?: boolean })` — same health indicator as Settings › Servers rows
- `ui.dialogHeader({ title, description?, badge?, hideClose?, closeLabel?, wrapTitle? })`
- `ui.settingsRow({ id, title, description? }, control?)`, `ui.settingsList(props, rows)`, `ui.flyoutRow(props)`, `ui.tooltip(props, [trigger, content])`, `ui.dragItem`, `ui.dropZone`, `ui.splitPane`
- `ui.markdown({ source, size?, lineHeight?, highlights?, selectable?, streaming?, onLink? })`, `ui.code(props)`, `ui.virtualList({ count, estimatedRowHeight, version, rowVersions?, scrollY?, renderRow(index), rowKey?, gap?, onVisibleRows?, onScroll?, scrollToIndex? })`
- Native: `ui.terminalSurface`, `ui.browserSurface`, `ui.codeView`, `ui.diffView`, `ui.fileTree`, `ui.panelSidebar`, `ui.openInButton`, `ui.officePages`, `ui.officeSheet`, `ui.genUi`, `ui.embed`, `ui.perfChart`.

Semantic color tokens: `bg-base`, `bg-weak`, `bg-strong`, `surface-1..4`, `surface-hover`, `surface-press`, `surface-selected`, `surface-inverse`, `text-strong/base/weak/weaker/muted/faint/chrome/on-accent/interactive`, `icon-*`, `border-strong/base/weak/focus`, `accent`, `accent-hover`, `accent-subtle`, `status-success/warning/danger/info`, `status-*-bg`, `status-danger-strong`, `avatar-orange/yellow/cyan/green/red/pink/blue/purple/text/ring`, `markdown-*`. Literal colors only via `ui.hex("#RRGGBB")`.

Examples of real UI code (limits-go `view.js`):

```js
ui.row({ key: row.key ?? row.label, align: "center", gap: 5 }, rowChildren)
ui.button({
    key: `ssh-row-auth-${id}`,
    text: pending ? I18n.T("session.connecting") : I18n.T("action.authenticate"),
    variant: "ghost-muted",
    size: "small",
    loading: pending,
    disabled: pending,
    onPress: () => { env.connect(id); },
})
return ui.col({ key: "composer-menu", w: "full", gap: 8 }, body)
```
(These snippets are from official `ssh_row.js` and limits-go `view.js`; note official plugins use the `ui.row(FROZEN_STYLE, { key }, children)` overload with a frozen style + per-node props object.)

---

## 9. Real open-source GUI plugin examples

### A. `cusvv/opencode-limits-go` — new format, contract 1.22 (primary reference)

`gui/plugin.toml` (above) + `gui/init.js` (4.3 KB), `gui/app.js` (1.5 KB), `gui/state.js` (32 KB), `gui/view.js` (83 KB), `gui/core.js` (generated CJS bundle), `gui/format.js`.

Working patterns:
- Window half (`init.js`): `const plugin = require("@opencode/plugin"); const ui = require("@opencode/ui"); module.exports = plugin.defineWindow((ctx) => { ... })`.
- Services: `App`, `Server`, `Server?`, `Store`, `Toast`, `Notifications`, `Dialog`, `System`, `Layout`, `Plugins`, `Workspace`, `Models`.
- Registers: 3 `AddCommand` (palette + keybind `mod+shift+l` + slash `/limits`, `/limits-analytics`, `/limits-settings`), `AddDialog({id:"limits", size:"normal", render})`, `AddSettingsPage({id, title, description, icon:"sliders", entries, render, renderActions})`, `AddPanel({id:"analytics", title, description, icon:"status", order:50, width:360, tabTitle:()=>..., mobile:{title,order:50,kind:"drawer",icon:"status"}, onFocus:()=>state.openAnalytics(), render})`, three `AddSlot` (`window.bottom` order 10, `session.header` order 20, `titlebar.end` order 30), `AddComposerPill`, `AddSetting`.
- App half (`app.js`): `plugin.defineApp((ctx) => { const store = ctx.GetService("Store"); const action = store.Value("menuAction", {id:"", at:0}); ... ctx.AddMenubarItem({menu:"view", id, label, order, run: () => action.Set({id, at: Date.now()})}) })`. Window half watches `store.Value` via `menuStore.Changed.Connect(...)` — cross-half bridge through a persisted store.
- RPC pump: `server.RpcAsync(RPC_ID, method, input, { timeout: 35 })`, `res.ok`, `unwrapRpc(res.json)` (`res.json.output`), error → `{ ok:false, error: res.error || "HTTP <status>" }`. No `server` option (single-server plugin; calls window's active server).
- HTTP GET: `server.RequestAsync("GET", path, undefined, { timeout: 15 })` for `/api/experimental/usage/limits`, `/api/experimental/session/stats?...` (no `server-write`; capabilities are `["server-rpc", "workspace-write"]`).
- State: `Store.Value("prefs", defaults)` and `Store.Value("alerts", ...)`; `Changed.Connect`; `ctx.CreateSignal()`; `bump()` fires signal; `view.Memo(key, `${state.version()}:${state.lang()}`, () => build())`.
- Lifecycle: `server.Connected.Connect`, `app.VisibilityChanged.Connect`, `ctx.FocusChanged.Connect`, `ctx.Disposing.Connect`, timers via `setInterval` (poll schedule).
- UI: frozen style objects, `ui.icon("bolt", ...)`, `ui.row`/`ui.col`/`ui.text`/`ui.button`, `ui.badge` via view, tokens (`text-weak`, `status-warning`, `status-danger-strong`, `surface-1`, `bg-weak`, `border-base`), `tabular: true` for numbers.

### B. `no-phux/phux` — new format, contract 1.20 (`integrations/opencode-v2/gui/`)

`plugin.toml`:
```toml
id = "phux-terminal"
name = "Phux"
version = "1.0.0"
contract = "1.20"
description = "Open one Phux resource in an OpenCode terminal tab."
capabilities = ["terminal"]
```
`init.js` patterns:
- `const plugin = require("@opencode/plugin")`, `ctx.GetService("Terminal")`, `"Server"`, `"Sessions"`, `"Layout"`, `"Toast"`.
- Command: `ctx.AddCommand({ id:"open", title:"Phux: Open terminal", description, section:"terminal", slash:{name:"phux", arguments:true}, enabled: available, requiresSession:true, run(input) { const session = sessions.Routed(); if (session?.serverId !== "local") return; ... } })` — shows `session.serverId` and `sessions.Routed()` usage.
- Opens panel with instance: `layout.OpenPanel("terminal:main", { sessionId, instance: id })`.
- Reads `ctx.options` (`{ executable = "phux", socket } = ctx.options`).
- Poll reveal loop with `setTimeout` (40 × 50 ms) because terminal list updates asynchronously.

### C. `morgancheus/opencode-hermes-panel` — new format, contract 1.22

`gui/plugin.toml`: `id="hermes-panel"`, `version="2.2.0"`, `contract="1.22"`, `entry="init.js"`, `capabilities=["process","network","embeds"]`.
Patterns: window half services `App`, `Embeds`, `Process`, `Http`, `Console`, `Layout`, `System`; `const changed = ctx.CreateSignal()`; local mutable state + `fire()`; `ctx.options` with fallback to `App.PluginOptions()`; registers 3 `AddCommand` + 3 `AddSlot` (`window.right` for dock, `window.overlay` for rail/tab, another slot); async connect with monotonic `attempt`/busy/queued flags; `Embeds.Available()`, `Embeds.CreateAsync`, `Embeds.Navigate`, `Embeds.InsertCss`, `Embeds.State`, `Embeds.Close`; `ui.embed`.

### D. Official built-in plugins (`anomalyco/opencode` `packages/desktop/plugins/`, CommonJS `.js`, various contracts)

- `details/` (`contract = "1.0"`): `Servers.List()` for multi-server heading, `Servers.Current()`, `Sessions.Routed()`, `Server.Resource`, `Server.OnEvent("plugin.updated"/"skill.updated"/"mcp.status.changed")`, `Popover.Toggle` with `anchorKey/triggerKey`, `Popover.IsOpen`, `AddPopover`, `AddDialog`, `AddPanel` with `list: () => []` (instance panel) and `mobile: { kind: "drawer" }`, `Layout.OpenDrawerView`, `ctx.CreateEditor` connected to `Changed`/`Submitted`.
- `ssh/` (`contract` similar): `AddServerSource` in app half (`source.SetEntries(entries, true)`, `Contracts.Provide("ssh", api)`) + window half `AddServerSource({id, title, order, row, cover, connect, reconnect, remove})`, `AddMenuItem({menu: "server.add"})`, `AddMenuItem({menu: "server.row", when(key), enabled(key), run(key)})`, `ui.serverIndicator`, `ui.iconButton`, `v.Memo`. Capability `["servers", ...]`.
- `sources/` (`contract = "1.0"`): panel tab + slots, `Layout.OpenPanel("turn", { instance })`, `Server.Resource(path, pageVersion)` sync reads with cached parsed state and `Server.Invalidate(prefix)` on events (`Server.OnEvent("...")`), `Sessions.Get(session)`.
- `usage/` (`contract = "1.5"`): `Servers.Current()`, `Server.IsLive()`, `Server.RequestAsync("GET", path, null, { timeout })`, `Server.OnEvent("credential.switched" | "credential.updated" | "integration.updated" | "session.execution.succeeded")`, `Server.Connected`, `Models.SetBadges/SetGoUsage`, `AddCommand` + dialogs.
- `context/` (`contract = "1.15"`): `AddPanel({id:"main", title, description, icon:"status", launcher:false, first:true, fallback:true, mobile:{title, order:40, kind:"menu", icon:"status"}, render, label})`; `register()` + `I18n.Changed.Connect(() => register())` (re-register contributions when locale changes if cached titles depend on it).
- Repo note: built-ins keep CommonJS `.js` ("Psychoscript"); `scripts/guardrails.sh` rejects ESM in `packages/desktop/plugins`, but the docs say `.ts`/`.tsx` ESM is supported for third-party GUI folders on Desktop.

Legacy Electron examples (NOT compatible with contract 1.22; do not copy): `chucky747/opencode-scheduled`, `meiyx7/opencode-schedule-center`, `valeriobelli/opencode-openrouter-budget` — all export `./gui-experimental -> ./dist/gui-experimental.cjs` and use `@opencode/plugin/gui` (`Plugin.define`, Solid JSX, `vite build`). `api.md` says Desktop no longer loads these.

---

## 10. `opencode-bot` server surface relevant to the GUI part

From `/root/dev/opencode-bot`:
- Server part exports `.` → `src/index.ts`; TUI part `./tui` → `src/tui.tsx`; RPC contract `./rpc` → `src/rpc.ts`. `package.json` currently has **no `./gui-experimental`** export and no `gui/` folder.
- RPC contract id **`"bot"`** (`Rpc.define({ id: "bot", methods: {...}, events: {} })`). Methods and schemas (from `src/rpc.ts`; `additionalProperties: false`):
  - `status`: input `{}` → `{ name: string, paused: boolean, model: string|null, agent: "bot", counts: { queued, running, scheduled, done, failed, cancelled } }` (all counts integers ≥0).
  - `listTasks`: input `{ limit?: integer ≥1, status?: string }` → `{ tasks: BotTask[] }` (newest first).
  - `getTask`: input `{ id: string }` → `{ task: BotTask | null }`.
  - `submitTask`: input `{ goal: string, title?: string, model?: string, every?: string, originSessionID?: string }` → `{ task: BotTask }`. `every` e.g. `"1h30m"` creates a routine.
  - `cancelTask`: input `{ id: string }` → `{ task: BotTask | null }`.
  - `retryTask`: input `{ id: string }` → `{ task: BotTask | null }`.
  - `getSettings`: `{}` → `{ settings: { name, model: string|null, notify: boolean, paused: boolean } }`.
  - `updateSettings`: `{ model?: string|null, notify?: boolean, paused?: boolean }` → `{ settings }`.
  - `BotTask` fields: `id, title, goal, status: "queued"|"running"|"scheduled"|"done"|"failed"|"cancelled", createdAt, updatedAt, attempts, startedAt?, finishedAt?, sessionID?, originSessionID?, model?, lastModel?, result?, error?, routine?: { everyMs, nextRunAt }`.
- Server plugin options (`parseOptions`): `{ name (default "Bot"), model (default null), notify (true), timeoutMs (1800000), tickMs (15000), maxTasks (100) }` — read from `ctx.options`, NOT in RPC `status` except `name`, `paused`, `model`, `notify` (settings).
- Storage keys: `opencode-bot/settings`, `opencode-bot/tasks`, `opencode-bot/memory` (server plugin `ctx.storage`).
- **Important gap:** there is **no persistent bot chat session** in the current plugin. `BotEngine` creates a **fresh session per run** (`runtime.createSession({ title: truncate("Bot: " + task.title, 80), ... })` → `task.sessionID = session.id; runtime.prompt(...)`), and stores `sessionID` on each task. RPC `status`/`getSettings` don't return any chat/session id; tasks (via `listTasks`) do carry `sessionID` (and `originSessionID`). The GUI requirement "open each bot's persistent chat session" therefore needs a server-side addition (e.g., add `chatSessionID: string | null` to `status`/settings or a new RPC method `ensureChatSession` that creates/reuses a persistent session, plus maybe a metadata marker/title and `Sessions.SetOwner` badge). Also each bot instance = one OpenCode server running the plugin (own options/storage), so multi-server = multiple bot instances.

Calling the bot RPC from GUI:

```ts
const Server = ctx.GetService("Server")
const Servers = ctx.GetService("Servers")
const res = await Server.RpcAsync("bot", "status", {}, { server: key, timeout: 15 })
if (res.ok) {
  const status = (res.json && "output" in res.json) ? res.json.output : res.json // { name, paused, model, agent, counts }
}
```

Capabilities needed for the GUI part to do all of this: `["server-rpc"]` if only RPC; add `"server-write"` if the GUI creates/updates sessions (`POST /api/session`, `PATCH /api/session/:id`), sends prompts, or runs mutating host commands; add `"servers"` only if calling `Servers.Connect(key)`.

---

## 11. Recommended architecture — multi-server Bots dashboard GUI part

### Data model / discovery

1. **Window half** (`gui/init.ts` or `gui/init.js`, loaded by Desktop; `plugin.defineWindow((ctx) => ...)`).
2. Services: `Server`, `Servers`, `Sessions`, `Tabs`, `Layout`, `App`, `Dialog`, `Toast`, `Notifications`, `Store`, `Console`, `I18n`, `Theme`, `Commands` as needed.
3. Enumerate connections: `const servers = Servers.List()`; subscribe `Servers.Changed.Connect(() => { ... reload ...; changed.Fire(); })`. Filter/annotate with `state === "ready"`; show non-ready servers with `ui.serverIndicator({ health: Servers.Health(key), connecting: state === "starting", auth: state === "auth" })` and a "not connected / no bot" row. Use `Servers.Endpoint(key)` for `{ url, sameMachine }` if a tooltip needs the address (never shows credentials). `ServerInfo.name`, `label`, `isLocal`, `key` give the server identity badge (e.g., "This PC" / "Ares" / "SSH"). Note: `name` is whatever Desktop calls the listed server (remote added by address, or plugin source title); `label` is badge (e.g., "SSH").
4. **Bot instance detection per server:** for each ready server key, call bot RPC with `{ server: key }`:
   - `status({})` → bot exists + name, paused, model, counts
   - `listTasks({ limit: 20 })` → recent tasks (and their `sessionID`s)
   - optionally `getSettings({})`
   Cache the result per `key` in a plain `Map`/object in module scope (or `Store.Memory` so it survives hot reload), with `task.spawn(async () => ...)` and a `ctx.CreateSignal()` `changed`; put `changed.Version()` in `view.Memo`. Errors → mark `{ error }` (e.g., "No bot on this server" if RPC returns unknown id; don't crash). Use an incrementing request/attempt counter per server to avoid stale responses.
5. **Refresh triggers:**
   - `Server.OnEvent("session.updated", { allServers: true })` (also `"session.created"`, `"session.deleted"`, `"session.idle"`, `"session.status"`, `"session.renamed"`, `"session.archived"` — event names exist in protocol) → if `event.server`/`event.serverId` matches a bot server, debounce and re-fetch that server's bot status/tasks. Note: the bot plugin's task queue changes are not necessarily emitted as server events (the bot does not emit custom events; protocol has `rpc.${string}` event type but emission by plugin RPC is not documented in contract 1.22 — verify on a real Desktop; safest is explicit Refresh + polling while visible).
   - `Server.Connected.Connect((up) => { if (up) refreshAll() })`; `ctx.FocusChanged` / `App.VisibilityChanged`; `Servers.Changed`; a `task.delay` / `setInterval` ticker (e.g. 10–30 s) while visible; a manual Refresh button in the UI; after every mutation (`submitTask`, `cancelTask`, `retryTask`, `updateSettings`).
   - `Sessions.SetOwner(sessionId, { badge: botName })` for bot sessions (from task `sessionID` or persistent chat session) to show a badge on session rows; `hideFromList: false` keeps them visible; `null` clears.
   - `Server.OnEvent("session.updated", { allServers: true })` connection ends automatically on reload/dispose.

### UI surface

Recommended: **`sidebar.section` slot** (always visible across routes) for the compact cross-server bots list, plus **`home.main` slot** for a fuller dashboard, plus an optional **`AddPanel`** ("Bots") for the detailed per-bot dashboard with tabs/tasks; optionally a **`titlebar.end`** / **`AddTitlebarItem`** button or **`AddCommand`** (`Bot: open dashboard`, `bind: "mod+shift+b"`, `slash: { name: "bots" }`).

Why not `AddPanel` alone: panels live in a session's side region and `PanelProps` has no server; the dashboard must be reachable without a session and show all servers. `sidebar.section` receives `{ server?, directory? }` (active server key) and renders anywhere in the shell; `home.main` is rendered above the Home session list and receives the active server. `window.right` is an alternative persistent dock (hermes-panel pattern, full height) but occupies layout permanently.

Section layout: group bots by `Servers.List()` order, one `ui.collapsible` or header row per connection:

```
ui.col({ w: "full", gap: 10, pad: 10 }, [
  ui.row({ align: "center", gap: 6 }, [
    ui.text("Bots", { size: 12, weight: "semibold", color: "text-weak" }),
    ui.spacer(),
    ui.iconButton({ icon: "refresh", size: "small", variant: "ghost-muted", onPress: view.Handler(() => refreshAll()) }),
  ]),
  ...servers.map(s => ui.col({ key: s.key, gap: 4 }, [
    ui.row({ align: "center", gap: 6 }, [
      ui.serverIndicator({ health: Servers.Health(s.key), connecting: s.state === "starting", auth: s.state === "auth" }),
      ui.text(s.name, { size: 12, weight: "medium", truncate: true }),
      s.label ? ui.badge({ text: s.label, variant: "subtle" }) : null,
      s.isLocal && !s.label ? ui.badge({ text: "local", variant: "subtle" }) : null,
      s.current ? ui.badge({ text: "active", variant: "accent" }) : null,
      ui.spacer(),
      ui.badge({ text: String(counts.queued + counts.running) + " active", variant: "neutral" }),
    ]),
    // per bot row: bot name, paused badge, model, task counts; click opens chat
    ui.row({ key: bot.key, align: "center", gap: 6, px: 8, py: 5, radius: 6, hover: "surface-hover", cursor: "pointer",
      onPress: view.Handler(() => openBot(s)) }, [...]),
  ])),
])
```

Use `ui.badge` / `ui.pill` for per-connection identity (server `name` + `label`; e.g., `"Ares"` with `"SSH"` badge), `ui.tabs` for Overview / Tasks / Memory per bot in the panel, `ui.table` or `ui.virtualList` for tasks (cap rows), `ui.progressBar` for counts, `ui.markdown` for task results. Use semantic tokens only.

### Opening a bot's chat session

- **Existing session** (from a task `sessionID` or a future persistent `chatSessionID`):
  ```ts
  const Tabs = ctx.GetService("Tabs")
  Tabs.Open({ server: serverKey, sessionId, focus: true })   // opens/focuses the session tab in this window on that server
  ```
  This is the only documented "open session in main view" call; it works across connected servers and requires no capability. After it routes, `App.Route()` becomes `{ kind: "session", server, sessionId, directory }`; `Sessions.Routed()` gives the Session; `Server` service in the window now targets that server.
- **Persistent chat session (recommended addition to `opencode-bot`):**
  - Add a persistent session concept to the server plugin: e.g., a RPC method `ensureChatSession` (or extend `status` with `chatSessionID: string | null`) that:
    1. reuses a stored `chatSessionID` if it still exists (`GET /api/session/:id` or internal session API),
    2. else creates it via the server plugin `ctx.session.create({ title: `${name}`, agent: "bot", location: { directory } })` and persists the id in `ctx.storage` under e.g. `opencode-bot/chat` (or WS `opencode-bot/settings`),
    3. returns `{ sessionID, directory }`.
  - GUI then calls `RpcAsync("bot", "ensureChatSession", {}, { server: key })` and `Tabs.Open({ server: key, sessionId })`.
  - Alternative if GUI creates it directly: `POST /api/session` with `{ title: "Muse", agent: "bot", location: { directory } }` via `Server.RequestAsync("POST", "/api/session", body, { server: key, directory })` (requires `server-write`), persist `{ sessionId, serverKey }` in `Store.Value("botChats", {})`, then `Tabs.Open({ server: key, sessionId })`. Note the directory needed for `location` — take it from an existing bot task (`task.sessionID` → `Sessions.Get(id, key)?.directory`) or a new RPC/settings field.
  - Mark the chat session with `Sessions.SetOwner(sessionId, { badge: botName })` so the row shows the bot name badge; use `hideFromList: false` (or `true` if the dedicated chat shouldn't appear in the sidebar list).
- **New session if no chat exists / open new draft**: `Layout.OpenDraft({ serverKey: key, directory, prompt })` (does nothing if server not listed) or `Tabs.Open({ server: key, directory })` (opens draft tab). To create a saved session directly: `POST /api/session` as above, then `Tabs.Open`.
- **"New bot" dialog**: `ctx.AddDialog({ id: "new-bot", title: "New bot", size: "normal", render: (view, props) => ... })` with `ui.dialogHeader`, a `ui.field` bound to `ctx.CreateEditor()`, `ui.select` for server key (from `Servers.List()`), optional agent/model fields; on submit call `Server.RpcAsync("bot", "submitTask", { goal, title, every? }, { server: key })` or create a session + prompt; then `Dialog.Close()`, `Toast.Success(...)`, refresh. Confirm destructive actions (`cancelTask`, deleting sessions) with `await Dialog.ConfirmAsync({ title, body, destructive: true, confirmLabel })`; alerts with `Dialog.AlertAsync`; pick a server/bot with `Dialog.SelectAsync({ title, options: servers.map(s => ({ value: s.key, label: s.name, description: s.label || s.url })) })`.
- **Per-server actions**: `Servers.Connect(key)` (needs `servers`) to show a server's Home; `Layout.OpenProject(key)` to ask for a folder and open a draft on that server; `AddMenuItem({ menu: "server.row", ... })` for "New bot on this server" in Settings › Servers (run receives server key).
- **Pause/resume/settings**: `Server.RpcAsync("bot", "updateSettings", { paused: true }, { server: key })` → refresh; `submitTask` for new goals/routines; `cancelTask`/`retryTask` for tasks. All need `server-rpc`.
- **Notifications:** `Notifications.Notify({ id: `bot-${serverKey}-${task.id}`, title, body, sessionId: task.sessionID, server: serverKey })` — click opens that session on that server (since 1.15 `server` paired with `sessionId`).

### Recommended `plugin.toml` for the GUI part (new `gui/` folder)

```toml
#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json
id = "opencode-bot"
name = "Bots"
version = "0.1.0"
contract = "1.22"
description = "Show opencode-bot instances across connected OpenCode servers and open their chats."
entry = "init.ts"
capabilities = ["server-rpc"]
# add "server-write" if the GUI creates/updates sessions or sends prompts directly,
# and "servers" if it calls Servers.Connect or registers server sources.

[[stores]]
name = "dashboard"
```

`package.json` addition (docs):

```json
"exports": {
  ".": "./src/index.ts",
  "./tui": "./src/tui.tsx",
  "./rpc": "./src/rpc.ts",
  "./gui-experimental": "./gui/plugin.toml"
},
"files": ["src", "docs", "README.md", "examples", "gui"]
```
Also add `gui/tsconfig.json`:
```json
{ "extends": "@opencode/plugin/gui-experimental/tsconfig.json" }
```
requires `@opencode/plugin` `2.6.x` (`2.6.6` currently) in devDependencies (or copy `pkg/package/gui-experimental` type files for offline typechecking — note server part currently pins `2.3.2`; consider adding `2.6.6` only for GUI types or bumping after verifying server API compatibility).

### API limitations / risks (with evidence)

1. **OpenCode Desktop 2.6.x is required and not installed here.** Cannot run `opencode-desktop --plugin-index` / `--plugin-dir` or verify loading, approval flow, or slot mounting on this machine. CLI 2.3.2 does not load GUI plugins. Evidence: section 1.
2. **No `Server.Info()`/`Server.Id()`/`Server.Name()`.** Active server identity only via `Servers.Current()`, `App.Route().server`, `Sessions.Routed()?.serverId`, or `SlotProps.server`. `Server` service itself has only `Version/IsLocal/IsLive/CanWrite`.
3. **`PanelProps` has no `server`.** A panel attached to a session tab should use `Sessions.Routed()?.serverId`/`Servers.Current()`; for cross-server dashboard use `sidebar.section`/`home.main`/`window.right` slots.
4. **`Sessions.SetOwner(sessionId, spec)` has no server parameter.** For multi-server use, session ids are unique (random), but ownership annotation is app-level; verify badge rendering on remote-server session rows on Desktop 2.6.x.
5. **No global "switch active server" call.** `Servers.Connect(key)` only "shows a listed server on Home"; all listed servers stay connected. Opening a session via `Tabs.Open({server, sessionId})` is what routes the window to that server. `AddServerSource` is for registering new servers, not enumerating existing ones.
6. **No explicit `Layout.NavigateHome`/`App.Navigate` documented.** Navigation is via `Commands.Run("<id>")` ("thirty-nine navigation, picker, and drawer commands run without extra capabilities") but ids aren't listed in `api.md`; `App.Route()` reports `kind` including `"home"`. Need Desktop 2.6.x to discover command ids (e.g., console / `--plugin-index`).
7. **RPC response is wrapped**: `ServerResponse.json` for `RpcAsync` is `{ output: ... }` (protocol `RpcOutput`), not the bare method result. Handle both `res.json.output` and bare shapes defensively.
8. **`Server.OnEvent` prefix semantics**: `OnEvent("session.updated", { allServers: true })` fires with events from every connected server; `event.serverId`/`event.server` identify origin. Without `allServers`/`server`, only the window's active server fires. Bot task queue updates (`opencode-bot` engine) have no custom emitted events (RPC contract has `events: {}`), so GUI needs polling/refresh for live queue changes; protocol does list a generic `` `rpc.${string}` `` event type but emission by plugin RPC is not documented in contract 1.22.
9. **No persistent bot chat session exists in `opencode-bot` today.** `BotTask.sessionID` is a fresh session per run; RPC has no chat/session endpoint. Add `ensureChatSession`/`chatSessionID` server-side (or have GUI create one via `POST /api/session` with `server-write`) before "open each bot's persistent chat" can be implemented as specified.
10. **Capability approval friction:** `server-write` is labeled high-impact; the desktop asks the user to enable the plugin listing its provenance and exact capabilities; any file edit changes the SHA-256 and re-prompts. Prefer `server-rpc` only if the GUI doesn't create/update sessions itself (let the server part create sessions through a new RPC).
11. **`@opencode/plugin` types mismatch:** devDependency `@opencode/plugin@2.3.2` lacks `gui-experimental` types; `@opencode/plugin@2.6.0+` has them (verified 2.6.0–2.6.6). Use `@opencode/plugin@2.6.6` for the GUI tsconfig or vendor types; ensure server plugin still typechecks against its runtime target (v2.3.2 server, expected 2.3.2+ compatibility).
12. **`ui.field` needs `ctx.CreateEditor()`**, not raw value binding; editor n-th editor identity survives hot reload; `view.Memo` version should include `editor.Version()`.
13. **`ui.virtualList` indices are 0-based** (`0..count-1`); `ui.table` caps 64 columns / 2000 rows and sorting is caller-owned; `ui.icon` `IconName` is string-typed but arbitrary names fall back to a default icon.
14. **Multi-server Home semantics:** `home.main` slot receives `{ server?, directory? }` of the active Home server; if the user wants all servers at once, use `sidebar.section` (or a slot that renders all `Servers.List()` groups) instead of assuming Home's server is the one whose bots to draw.

---

# Addendum — precision follow-ups (verified against Desktop + server source, 2026-12-20)

Additional source fetched into `core/` and `desktop/` (raw GitHub `anomalyco/opencode` `dev`):
`packages/server/src/location.ts`, `packages/server/src/api.ts`, `packages/server/src/handlers/{rpc,model,location}.ts`, `packages/server/src/handlers/session.ts`;
`packages/core/src/{plugin.ts,rpc.ts,kv.ts,location.ts,plugin/host.ts,plugin/module.ts,plugin/source-directory.ts}`;
`packages/protocol/src/groups/{model,location}.ts` (v2.3.2 local protocol matches);
desktop `apps/desktop/src/plugin_host/services/{net/mod.rs,net/response.rs,session.rs,session_peer.rs,tabs.rs}`,
`apps/desktop/src/plugin_host/ui/slots.rs`, `apps/desktop/src/shell/view/{sidebar.rs,home.rs,mod.rs,narrow.rs,regions.rs}`,
`apps/desktop/src/workspace/servers/{registry.rs,indicator.rs}`, `crates/opencode-kit/src/integration.rs`,
`crates/opencode-servers/src/{health.rs,tabs.rs,registry.rs}`; docs `server.md`, `plugins.md`.

## A1. `Server.RpcAsync` / `Server.RequestAsync` options, headers, location routing

**Options type** (`ServerRequestOptions`, api.md line 5192) — both `RequestAsync(method, path, body?, options?)` and `RpcAsync(rpcId, method, input?, options?)` take it:

```ts
interface ServerRequestOptions {
    server?: string;      // ServerInfo.key, `local` for app's own; defaults to window's active server (app half: own server, `local:` auto-prefix)
    directory?: string;   // optional workspace directory scope sent as the request location
    headers?: Record<string, string>; // extra headers; auth/cookie/host/hop-by-hop/x-opencode-* stripped
    timeout?: number;     // seconds clamped 1..300
}
```

**Exactly what Desktop sends when `options.directory` is set** (`opencode-kit/src/integration.rs:331-390`):

```rust
pub fn with_location_query(path: &str, dir: Option<&str>) -> String {
    let Some(dir) = dir.filter(|d| !d.is_empty()) else { return path.to_owned(); };
    if path.contains("location[directory]=") || path.contains("location%5Bdirectory%5D=") { return path.to_owned(); }
    let sep = if path.contains('?') { '&' } else { '?' };
    format!("{path}{sep}location%5Bdirectory%5D={}", encode_component(dir))
}
pub async fn plugin_request(&self, method, path, body, directory, headers, timeout) -> ... {
    let path = with_location_query(path, directory);
    // Match `packages/server/src/location.ts:94`: percent-encode `x-opencode-directory` so Unicode
    // and `%`-containing project paths survive HTTP header transport on both Web and native.
    let encoded_dir = directory.filter(|d| !d.is_empty()).map(encode_component);
    let mut extra: Vec<(&str, &str)> = ...;
    if let Some(dir) = encoded_dir.as_deref() { extra.push(("x-opencode-directory", dir)); }
    ...
}
```

So `directory` is sent **twice**: appended query `?location%5Bdirectory%5D=<percent-encoded>` (unless the path already has one) **and** header `x-opencode-directory: <percent-encoded>`. Plugin `headers` cannot set `x-opencode-*`, `authorization`, `cookie`, `host`, hop-by-hop headers, etc. (`plugin_request` filters the names; desktop also validates path starts with `/` and blocks `//`, `\`, controls).

GET with no custom options has a fast path: `srv.get_text_ready(path)` (503 retry loop 0.25/0.5/1/2/4 s); `ok=true`, `status=200` fixed on this path. With `directory`/headers/timeout it uses `plugin_request` and reads real status. `Server.Resource` always uses `get_text_ready(&path)` — it has **only** `{ server? }` in `ServerResourceOptions`, no `directory`, so location must be embedded in `path` as `?location%5Bdirectory%5D=...`.

**Server side (`packages/server/src/location.ts`):**

```ts
export function requestRef(request: HttpServerRequest.HttpServerRequest, fallback = process.cwd()): Location.Ref {
  const query = new URL(request.url, "http://localhost").searchParams;
  const directory =
    query.get("location[directory]") ||
    (request.headers["x-opencode-directory"]
      ? decode(request.headers["x-opencode-directory"])
      : fallback);
  return Location.Ref.make({ directory: AbsolutePath.make(directory) });
}
export const layer = Layer.effect(LocationMiddleware, Effect.gen(function* () {
  const locations = yield* LocationServiceMap.Service;
  return LocationMiddleware.of((effect) => Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    return yield* effect.pipe(Effect.provide(locations.get(requestRef(request))), locationErrors);
  }));
}));
```

`Api = makeDefaultApi({ locationMiddleware: LocationMiddleware, ... })` applies it to the location-scoped routes (including `rpc.call` `/api/rpc/:rpcID/:method`, `session.*`, `model.*`, `plugin.*`, `config`, `skill`, etc.).

**How `/api/rpc/<rpcId>/<method>` chooses the plugin instance:** the RPC registry lives in `Rpc.Service`, and `Rpc.node = makeLocationNode({ service, layer, deps: [Bus.node, Location.node] })` — **one registry per Location (directory)**. `handlers/rpc.ts` yields `Rpc.Service` from the request's location middleware, then calls `rpc.call(params.rpcID, params.method, payload.input)`; `core/src/rpc.ts::call` looks up `registrations.get(rpcID)?.at(-1)` (last registered handler for that id) in that location's map and validates the input schema. So:
- With `directory` (or explicit `?location[directory]=` / `x-opencode-directory`): routes to that directory's Location graph → that location's plugin activation. Each Location has its own `Plugin.Service`, plugin `setup`, `Rpc` registrations, `ctx.location`, Agents/Sessions/Models/Config etc. (`Plugin.node` and `Rpc.node` are both Location nodes).
- **Without any directory/header: `fallback = process.cwd()`** — the server process working directory = the server's **default location**. It is not "last used location" and not "all locations". If the plugin is enabled globally (global `opencode.json` / `~/.config/opencode/plugins`), the default location has its own activation, so the call succeeds. If the plugin is only configured in a project's `opencode.json`, the default location has no `"bot"` registration → RPC fails with `RpcError`/`rpc.unavailable` ("RPC is unavailable: <id>" maps to HTTP error).
- GET routes (`/api/session`, `/api/model`, `/api/config`, `/api/experimental/usage/limits`, ...) use the same `LocationMiddleware`/`requestRef`: `location[directory]` query, else `x-opencode-directory`, else default location (`process.cwd()`). Do not confuse `/api/session`'s own `directory` query (a session filter: "only sessions whose directory is exactly this absolute path") with `location[directory]` (the location whose services run the request). `/api/session` success shape is `{ data: SessionInfo[], cursor: { previous?, next? } }` (no `location` wrapper); `/api/session` POST/PATCH success `{ data }` / 204. `/api/model` **is** wrapped by `Location.response`: `{ location: Location.PublicRef, data: Model.Info[] }`.
- `/api/rpc` response shape: `{ output?: unknown }` (undefined output serialized as `{}`), errors `RpcError { type, message, data? }` / `RpcInternalError`.
- `/api/location` (`GET`, no wrapper) returns `Location.PublicInfo` (fields include `directory`, `project: { id, directory, canonical }`, optional `workspaceID`) for the default location when no query is given — useful to discover a server's default directory.

**What official built-ins do about directory:**
- `details` (`official/details_lists.js`): resolves `directory` from the routed session (`Sessions.Routed()` → `session.directory`) or `home.main` view, builds a cached query suffix `?location%5Bdirectory%5D=${Server.EncodeUri(directory)}` (`lists.location(env, directory)`; `""` → no query = server default), and calls `env.Server.Resource(path + loc, version)` for `/api/mcp`, `/api/plugin`, `/api/skill` and `env.Server.RequestAsync("GET", "/api/config" + loc)` for config. Because `Server.Resource` lacks a `directory` option, it must encode the query in the path. It keys caches and invalidation by `(server, directory)` and calls `Server.Invalidate(prefix)` on `Server.OnEvent("plugin.updated"|"skill.updated"|"mcp.status.changed")` (note those `OnEvent` calls use no `{server}` → only active server fires; this plugin is active-server scoped).
- `usage` (`official/usage_init.js`): `const directory = Composer.Directory(); const path = \`/api/experimental/usage/limits?location%5Bdirectory%5D=${Server.EncodeUri(directory)}\`; ... await Server.RequestAsync("GET", path, null, { timeout })`. It does not use `options.directory` (older plugin, contract 1.5), but the effect is the same as passing `{ directory }` on `RequestAsync`. `Models.List()` is used for catalog reading (active server only).

## A2. Plugin storage scope (`ctx.storage`) and per-location instantiation

**Storage is per OpenCode server (global DB), NOT per location.** From `packages/core/src/plugin/host.ts`:

```ts
export function storage(kv: KV.Interface, pluginID: string): Plugin.Context["storage"] {
  const namespace = `plugin:${pluginID.split("").map(v => v.charCodeAt(0).toString(16).padStart(4, "0")).join("")}:`;
  return {
    get: (key) => kv.get(namespace + key),
    set: (key, value) => kv.set(namespace + key, value),
    remove: (key) => kv.remove(namespace + key),
    scan: (options) => kv.scan({ prefix: namespace + options.prefix, ... }),
  };
}
```

`KV.node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })` (`packages/core/src/kv.ts`) — one SQLite DB (`~/.local/share/opencode/opencode.db`, `KVTable`) per server process, global across locations. The namespace includes **only** the hex of `pluginID`; no directory/workspace/location component. Server docs (`server.md` §Storage): "Store, read, or remove durable JSON values scoped to the plugin." — says scoped to the plugin, not to the location.

**Plugin instances are per location.** `Plugin.node`:

```ts
export const node: LayerNode.Provider<Service, ...> = Node.makeLocationNode({
  service: Service, layer, deps: [PluginHost.requirements],
});
```
`LocationServiceMap` boots a separate `Instance` graph (and thus separate `Plugin.Service`, `Rpc.Service`, config, agents, providers, etc.) per `Location.Ref` (directory). `PluginHost` builds `baseContext` with `location: locationInfo()` = `Location.Info { directory, workspaceID?, project }`; docs (`server.md` lines 47-57): "`ctx.location` describes the location where this plugin instance is loaded... This is the plugin instance's location, not the location of every session it can access or event it receives."

**Implication for a global plugin** (`~/.config/opencode/plugins/...` or global `opencode.json`): config is resolved per location (global + project layers), so the plugin's `setup`/BotEngine runs **once per loaded location** on that server (e.g., once per project directory opened/booted), and each instance's `ctx.storage` points at the **same** `plugin:<hex(id)>:` keys on that server. Different servers (local sidecar vs remote "Ares") have separate DBs → separate storage → separate bot state, which is the desired per-server bot identity.

**Practical consequences / where a server-wide bot list should live:**
- In `opencode-bot`, `SETTINGS_KEY = "opencode-bot/settings"`, `TASKS_KEY = "opencode-bot/tasks"`, `MEMORY_KEY = "opencode-bot/memory"` are already effectively **per-server** (shared across directories on one server) because of the storage scoping above. A GUI querying any location on a server sees the same tasks/settings.
- Risks to flag: (a) if the plugin is active in N locations of one server, `engine.start()` runs N timers/engines against the same keys (double-processing/recovery races); add a server-wide leader lock in storage or only run the engine in a designated instance; (b) if the plugin is enabled only in a project location, RPC without `directory` hits the default location and fails `rpc.unavailable` — GUI must either pass a `directory` where the plugin is active, or the plugin should be installed globally; (c) a "bot instance" per server is really "one shared storage namespace per plugin id per server".
- GUI-side persistence: Desktop `Store.Value` lives in the Desktop app DB (shared across windows, per plugin) — good for caching `{ serverKey, name, chatSessionId }` last-known list, but the authoritative queue/memory should stay in server plugin storage (`ctx.storage`). For "server-wide regardless of session directory", target RPC with `{ server, directory }` where `directory` is a stable project directory for that server (or omit for default location if the bot plugin is globally installed; `GET /api/location` resolves the default directory). Best is a new RPC independent of directory, served by an engine guarded to one leader per server.

## A3. `Servers.List()` / `Server.IsLocal` / `Servers.Health` / `ui.serverIndicator`

`ServerInfo` exact fields (`api.md` 3679, `opencode.d.ts`, encoded in records): `{ key, name, label?, state, isLocal, current, version? }`.

Desktop construction (`apps/desktop/src/plugin_host/services/session_peer.rs::ServersHost::list`):
- list comes from `settings::pages::servers::inventory::list(app)` (filtered by plugin `listed`), names/keys via `server_id` (`"local"` for sidecar; otherwise key string, `<plugin>:<id>` or normalized URL/address for HTTP servers).
- `state`: non-plugin entries are `"ready"`; plugin entries use `rec.state_name` (`stopped|starting|auth|ready|failed|incompatible`).
- `label`: only plugin entries with non-empty `rec.label` (e.g. "SSH", "WSL"); `undefined` for sidecar and address-added HTTP servers.
- `isLocal`: `connection.local(own_url)` (sidecar / loopback local).
- `current`: `window && key == active` (app half: always false).
- `version`: `health::version(x.health)`.

Local server typical values: `key: "local"`, `name`: display name from `servers::registry::label(conn)` = custom `displayName` if set, else hostname last reported by `/api/info`, else localized `"This computer"` (i18n key `server.thisComputer`); `label: undefined`; `state: "ready"`; `isLocal: true`; `current: true` when this window's active server is own server; `version`: reported server version (e.g. `"2.3.2"`). Address-added remote: `key` = normalized address/URL, `name` = custom displayName else redacted address (no userinfo), `label: undefined`, `state: "ready"`, `isLocal: false`, `current` per active. Plugin server: `key: "<plugin>:<id>"`, `name: rec.name`, `label?: rec.label`, `state` from plugin stage.

`Server.IsLocal()` (`session.rs`): window half `matches!(&*app.source, Source::Live { server, .. } if server.is_local())`; app half `own_server().is_some_and(|s| s.is_local())` (i.e., local sidecar, false for remote/`--server` remote).

`Servers.Health(key)` return (`session_peer.rs::health_record`, `opencode-servers/src/health.rs`):

```ts
interface ServerHealth { healthy: boolean; version?: string; incompatible?: boolean; checking?: boolean }
```
Mapping: Healthy probe → `{ healthy: true, version? }`; `Checking { managed: true }` → `{ healthy: false, checking: true }`; Unreachable **or** Unauthorized → `{ healthy: false }` (no reason field); `Incompatible` → `{ healthy: false, incompatible: true }`; Staged (`stopped`/`starting`/`auth`) or no entry → **`null`/undefined**. `Servers.Endpoint(key?)` → `{ key, url, sameMachine }` (URL sanitized: no username/password) or `null`.

`ui.serverIndicator` exact props (`api.md` 2845, `opencode.d.ts`): `{ health?: ServerHealth; auth?: boolean; connecting?: boolean }` plus all `UiLayoutProps` (`key, w, h, ... help, label, ...`). Rendering (`workspace/servers/indicator.rs`, `shell/view/home/servers.rs`): healthy → 6-pt green dot (`status_ink("connected")`); `health.healthy === false` (unreachable) → red dot; no health/unknown → faint dot; `auth: true` → lock icon; `connecting: true` → 12-pt spinner (`Loader`); `health.incompatible` → warning icon. Pattern:
```js
ui.serverIndicator({ health: Servers.Health(s.key), connecting: s.state === "starting", auth: s.state === "auth" })
```

## A4. Models list for a new-bot dialog

**HTTP route:** `GET /api/model` (operation id `model.list`) — `packages/protocol/src/groups/model.ts`:
```ts
const ListQuery = Schema.Struct({
  ...LocationQuery.fields,           // location[directory]
  types: Schema.optional(Schema.ArrayEnsure(Model.Type)), // Model.Type: "chat"|"decision"|"image"|"video"|string; defaults to chat
});
.add(HttpApiEndpoint.get("model.list", "/api/model", {
  query: ListQuery,
  success: Location.response(Schema.Array(Model.Info)), // { location: Location.PublicRef, data: Model.Info[] }
  error: ServiceUnavailableError,
}))
```
Response shape (client API `ModelListOutput`): `{ location: Location.PublicRef, data: ReadonlyArray<Model.Info> }` (desktop parses `res.json.data`; handler is `response(models.available(ctx.query.types))` from `handlers/model.ts`). `GET /api/model/default` → `{ location, data: Model.Info | undefined }`. Ordered by release date within each type; snapshot may precede plugin settlement; `503 ServiceUnavailableError` possible while loading. GET requires no capability. `Model.Info` key fields (`schema/model.d.ts`, docs): `id`, `modelID`, `providerID`, `name`, `canonical?`, `type?`, `family?`, `status: "alpha"|"beta"|"deprecated"|"active"`, `enabled: boolean`, `capabilities`, `variants[]`, `cost[]`, `limit`, `package?`, `settings?`, ... (for picker use `providerID`, `id`/`modelID`, `name`, `status`, `enabled`).

Call from GUI for a specific server/directory:
```ts
const res = await Server.RequestAsync("GET", "/api/model", undefined, { server: key, directory, timeout: 15 })
if (res.ok) {
  const models = (res.json?.data ?? []).filter(m => m.enabled !== false && m.status !== "deprecated")
  // each: { providerID, id, modelID, name, ... }
}
```
(`options.directory` appends `?location[directory]=` + `x-opencode-directory`; or embed `?location%5Bdirectory%5D=` yourself.)

**GUI `Models` service** (`opencode.d.ts` lines 12275-12296, `ModelsHost` in `session_peer.rs`):
```ts
interface ModelsService {
  Get(providerId: string, modelId: string): ModelInfo;   // { providerName?, modelName?, contextLimit?, outputLimit?, paid? }
  List(): ModelEntry[];                                   // { providerId, modelId, name, providerName?, integration?, free, paid }
  SetBadges(badges: ModelBadge[]): void;                  // window half only
  SetGoUsage(go?: GoUsage): void;                         // window half only
  readonly Changed: Signal<[]>;
}
```
`ModelsHost` reads `app.composer_ext.pickers.catalog` — the **active window server's** catalog (per-server snapshot); `Models.List` returns `[]` when a remote plugin origin mismatches the app's server; `Models.Get` calls `require_active_server`. Built-in `usage` uses exactly `ctx.GetService("Models")`: `Models.List()` for provider/model catalog scanning, `Models.SetBadges(...)`, `Models.SetGoUsage(...)`, `Models.Changed.Connect(...)` and `Composer.Directory()`; it does not fetch `/api/model` over HTTP. For a new-bot dialog on the **active** server `Models.List()` is the cleanest; for another server in the list, call `GET /api/model` with `{ server: key, directory }` (or open that server first) — `Models` cannot target another server.

## A5. `Tabs.Open({ server, sessionId, focus })` across directories — behavior & caveats

Desktop `apps/desktop/src/plugin_host/services/tabs.rs::apply_open`:

```rust
if let Some(sid) = session_id {
  if focus {
    app.close_settings();
    crate::servers::runtime::switch(app, &server);
    let root = app.root_of(&sid).to_owned();
    let existing_uid = existing_session_tab(app, &server, &root).map(Tab::uid);
    if let Some(uid) = existing_uid.filter(|_| root == sid) {
      app.select_tab(&uid, tx);       // focus existing tab
    } else {
      app.open(&sid, tx);             // opens session tab + routes to it
    }
  } else { /* background tab on active server, or push a saved-title/dir tab on another server */ }
  return;
}
```
- **Yes, it routes correctly regardless of the current route's directory.** With `focus: true` (default) it closes Settings, switches the window's active server to `server`, opens the session (route `Route::Session { server, id }`); the session route uses the session's own `directory` (`route_session_dir`/`session.info.directory`) — no requirement that you were on the same directory/project. `app.open(&sid)` sets the routed session and its tab; the sidebar/panel context follows the session's server+directory. After this, `Server` service in the window points at the new active server; `App.Route()` = `{ kind: "session", server, sessionId, directory }`; `Sessions.Routed()?.serverId` is the server.
- **Caveats:**
  1. `open()` returns `null` if `server` is signed out or not listed (unless it is the active server); `apply_open` silently no-ops for a signed-out server.
  2. It does not validate that `sessionId` exists before opening; a bad id opens a tab/route with no session data. Verify with `Sessions.Get(sessionId, server)` or `GET /api/session/:id` first.
  3. Subagent/child session ids: `peer_root_of` / `app.root_of` maps to the root session's tab; the opened tab keeps the child in `routeSessionId` (so main view routes to the child within the root tab).
  4. `focus: false` on a **non-active** server pushes a background tab using saved title/directory from the peer cache when available, else the `directory` option, else `""`; pass `directory` if known.
  5. Calls are queued as UI requests (`cx::ask` → `Request::OpenTab`, applied on the next carry-out); do not assume the active server/route changed synchronously in the same handler. Always pass explicit `{ server }` on follow-up RPC/HTTP calls if you need to be certain.
  6. Without `sessionId`, a draft tab opens: `focus: true` switches active server, uses `directory` or default/first project dir, routes `Route::Draft(id)`.
  7. For a package/remote-half plugin, `Tabs.Open` to another server is refused (`"Remote plugin cannot target another server"`); window half owned by the app can target any listed server.

## A6. `sidebar.section` / `home.main` props and visibility

**Exact props (`SlotProps` subset sent by Desktop):** both receive only `{ server?: string; directory?: string }` (undefined omitted; `server` is the active server key, `directory` may be empty/undefined).
- `sidebar.section`: `slots.rs::context_slots(SlotName::SidebarSection)` → `active_context(app)`:
  - `Route::Session { server, id }` → `(server, route_session_dir(server, id))`
  - `Route::Draft(id)` → draft tab's `(server, directory)`
  - `Route::Home | Route::Automations` → `(servers::runtime::active(app), app.home_selected().map(|p| p.directory))`
  - (Settings is a flag overlaying the current route; `active_context` still derives from the underlying route; `App.Route()` in the JS contract reports `kind: "settings"` when settings is open.)
- `home.main`: `slots.rs::home_main_slots` → `{ server: servers::runtime::active(app), directory: app.home_selected().map(|proj| proj.directory) }`; rendered in `shell/view/home.rs` inside `col.key("plugin-home-main")` **after the sticky search header and before the session list** whenever the Home sessions column is shown (`Home` route with projects / sessions view). Not rendered on Session/Draft/Automations/Settings; hidden in the Home connection/empty-project screen (that is `home::connection`).

**Where `sidebar.section` shows:** in `shell/view/sidebar.rs::contents`, between the action row and the tab/session list: `col().key("plugin-sidebar-sections")` renders `crate::plugin_host::sidebar_section_slots(s, p)`. The sidebar region is a root sibling of the main panel in `shell()` on **all top-level routes** (Session, Draft, Home, Automations) and while inline Settings is open (Settings renders inside `panel_body`; sidebar is still mounted). Visibility gating is `shows_sidebar = s.tab_layout().has_sidebar() && !narrow(s)` (`shell/narrow.rs`):
- shown in **Side-Tabs layout (vertical sidebar)** on a wide window — on all routes incl. Home/Automations/Draft/Session and Settings;
- **not shown** in Top-Tabs layout (`has_sidebar() == false`; aside has width 0 and `a11y_hidden`) and **not shown** in narrow windows (< narrow breakpoint; sidebar folds away; `sidebar.section` has no mobile view). If the user switches layout/narrow, the slot disappears; for a persistent dashboard across layouts use `window.top`/`window.bottom`/`titlebar.end`/`home.main` as fallback or a titlebar item.
