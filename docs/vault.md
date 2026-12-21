# Secure credential vault (Phase 1: HTTP/HTTPS)

Bots can make an authenticated HTTP/HTTPS request through a user-approved vault
**without ever seeing the credential**, through one of two providers:

- **Desktop provider** — the OpenCode Desktop GUI plugin collects approval and
  executes the request; credential values live encrypted in the Desktop OS
  keyring.
- **CLI/TUI local vault provider** — a server-side provider for CLI/TUI (and any
  runtime exposing OpenCode's permission API) without the Desktop executor;
  non-secret metadata lives in server plugin KV and secrets are resolved at
  request time from an environment variable, an owner-only file or (Linux) the
  OS keyring via `secret-tool`.

In both cases the bot receives only the sanitized HTTP result (status,
redacted/truncated body or error). The two providers have separate storage,
approval UIs and threat models; `bot_vault_use` tries the local provider first
and falls back to Desktop when no local credential matches.

Phase 1 is intentionally narrow: **HTTP/HTTPS requests only**. Browser login is
Phase 2 and shell/SSH/arbitrary CLI command templates are Phase 3 (see
[Roadmap](#roadmap)).

## Architecture (Desktop provider)

The diagram below shows the Desktop path, used when no local CLI/TUI credential
matches the request. For the local provider see
[CLI/TUI local vault provider](#clitui-local-vault-provider).

```text
  Model / bot chat session (server plugin, src/index.ts + src/bot/vault.ts + src/bot/vault-local.ts)
        │  bot_vault_use { url, method?, headers?, body?, purpose, credential? }
        │  (never contains a secret)
        ▼
  Server plugin `opencode.bot` — validate/sanitize
        │  local vault provider: matching local credential? ── yes → native permission approval + local fetch
        │  no local match / no local credential → Desktop fallback
        ▼
  VaultBroker
        │  requestId = vreq_..., expiresAt = now + 180s
        │  emit RPC event `vaultRequest` → `rpc.bot.vaultRequest`
        ▼
  OpenCode Desktop GUI plugin (`gui/`, contract 1.22, manifest 0.3.0)
        │  approval prompt: method, URL, purpose, bounded sanitized extra headers + body preview, credential hint
        │  user approves/denies; picks/enters credential securely in Desktop
        │  origin allowlist check (exact scheme+host+port), credential injection (bearer / basic / header)
        │  HTTP/HTTPS request via Desktop `Http` service (capability `network`)
        │  response redacted + truncated (no credential/request headers returned)
        │  RPC `completeVaultRequest` → { accepted }
        ▼
  VaultBroker resolves the pending promise (one-shot, expiry-checked)
        │
        ▼
  Tool result to model: {"ok":true,"status":200,"body":"…"} or {"ok":false,"error":"…"}
```

Components:

- **Server plugin** (`src/index.ts`, `src/bot/vault.ts`, `src/bot/vault-local.ts`,
  `src/rpc.ts`) registers `bot_vault_use`, validates input, runs the local vault
  provider first (metadata/secret source/approval/execution; see
  [CLI/TUI local vault provider](#clitui-local-vault-provider)) and, if no local
  credential handles the request, emits the `vaultRequest` event, waits on the
  pending request and returns the sanitized JSON result. On the Desktop path it
  never receives, stores or logs credential values; for a local credential it
  resolves the secret in memory at request time only (never stores/logs/returns
  it to the model).
- **Local vault storage** (`src/bot/vault-local.ts`, `/bot vault`) stores only
  non-secret credential metadata in server plugin KV
  (`opencode-bot/vault/local`) and a bounded audit (`opencode-bot/vault/audit`);
  secret values stay in the environment, an owner-only file or the Linux keyring
  source referenced by metadata.
- **Desktop GUI plugin** (`gui/plugin.toml`, `gui/init.ts`, manifest version
  `0.3.0`) owns the Desktop approval dialog, credential metadata/audit, origin
  allowlist enforcement, credential injection and the outbound HTTP request for
  the Desktop path, plus the Vault panel and request visibility UI.
- **Desktop `Secrets` service** (OS keyring: macOS Keychain, Windows Credential
  Manager, Linux Secret Service) stores Desktop credential values encrypted,
  under the namespace `opencode.plugin.opencode-bot`.
- **Desktop `Store`** stores non-secret Desktop metadata and audit records
  (credential labels, auth kind, origin allowlist, last-used/audit entries);
  separate from local vault KV metadata.

### Storage and Desktop capabilities

- **Secret values (Desktop provider)** live only in the OS keyring via Desktop
  `Secrets`, namespace `opencode.plugin.opencode-bot`. Each secret value is
  limited to **2560 bytes**; oversized or unreadable values fail closed (the
  request is not executed). Nothing is written to server plugin storage,
  `opencode.json`, logs, session messages or bot memory. Local provider secrets
  are separate and never stored in Desktop `Secrets`/`Store`; see the local
  provider section.
- **Metadata and audit (Desktop provider)** live in Desktop `Store`: credential
  id/label, auth kind (`bearer`, `basic` or `header`), username for `basic`,
  header name for `header` auth, per-credential **origin allowlist**, timestamps
  and per-request `VaultAuditEntry` metadata. Audit entries record `at`, `action`
  (`create`/`update`/`delete`/`use`/`deny`/`error`), credential id/label,
  origin/host, method, path (pathname only, no query string), purpose, `botId`
  when known, `sessionId`, `requestId`, `status`, `ok` and bounded `error`
  (≤300 chars). Secret values, `Authorization`/`Cookie` headers, request body
  contents and query strings are never written to audit records.
- **Capabilities**: the GUI plugin manifest (version `0.3.0`) declares `secrets`
  and `network` (on top of `server-rpc`). Both are capability-gated by OpenCode
  Desktop; adding them, editing GUI files or bumping the manifest version
  changes the plugin hash and triggers Desktop **re-approval** before the vault
  can be used. Without `secrets` the keyring is unavailable; without `network`
  the executor cannot make the request. Either case fails closed. The **Bots**
  plugin must be enabled and approved in **Settings › Extensions › Plugins**; if
  it is not loaded in the current Desktop run, `bot_vault_use` has no Desktop
  executor, falls back to waiting for the 180 s approval timeout, and returns the
  timeout guidance (enable the Bots plugin or configure local credentials with
  `/bot vault add`).

### Credential model (Desktop side)

For the CLI/TUI local credential model (including `basic:<username>` where the
source holds the password), see
[Credential metadata and storage](#credential-metadata-and-storage).

- **Auth kinds**:
  - `bearer` — `Authorization: Bearer <secret>`.
  - `basic` — shown in the credential dialog as **Username & password (Basic
    auth)** (value stays `basic`; the dialog shows Username and Password fields).
    It sends `Authorization: Basic base64(<username>:<password>)`; the username
    is non-secret metadata and the secret is the password (≤2560-byte keyring
    value).
  - `header` — a fixed custom header name (for example `X-API-Key`) carrying the
    secret value. Header names are validated like other headers and cannot be
    hop-by-hop/forbidden headers.
- **Origin allowlist per credential**: each credential lists exact **origins**
  of the form `scheme://host[:port]` (scheme + host + optional port). Default
  ports are normalized away; paths, wildcards, userinfo, trailing-dot hostnames
  and IPv6 literals are rejected. Both `http` and `https` origins are allowed,
  but a scheme downgrade (`https`→`http`) or a different port is **not** allowed
  unless that exact origin is explicitly listed. The executor matches the
  request's normalized origin against the allowlist; the model cannot override
  the allowlist or choose arbitrary auth headers.
- **Approval**: every `bot_vault_use` request is shown to the user in Desktop
  with the method, URL, purpose, bounded sanitized extra request headers preview
  and bounded/truncated body preview (no vault secrets), and the credential
  hint. The user approves or denies and enters/selects the credential in
  Desktop; the secret is never sent back over RPC.
- **Vault UI entry points and request visibility**: the Vault panel is reachable
  from a **Vault** button in the Bots dashboard, Bots panel and Bots dialog
  toolbars and in the sidebar **Bots** header, and from the command palette
  **Bots: Open vault**. The palette command works from any route and does **not**
  require a session: it opens the `vault` panel inside a session and otherwise
  falls back to the `opencode-bot.vault` dialog. Pending requests appear in the
  Vault panel, in a global bottom banner (`window.bottom`, slot
  `opencode-bot-vault-banner`, node key `opencode-bot-vault-banner`) and as a
  persistent **Vault request** review toast (`Toast.Show` with a **Review**
  action). The toast is cleaned up on approve, deny, expiry or dispose. The
  request dialog still opens automatically when no dialog is open; otherwise the
  banner, toast and panel pending rows give access to it. The GUI subscribes to
  overlapping event prefixes (`rpc.bot.`, `rpc.`) plus the exact
  `rpc.bot.vaultRequest` type and dedupes by request id before side effects.

### Request flow

1. The model calls `bot_vault_use` with `url`, optional `method`, `headers`,
   `body`, required `purpose`, and optional `credential` hint label. The tool
   schema rejects unknown properties and never accepts secret fields.
2. `validateVaultUseInput` in `src/bot/vault.ts` validates and sanitizes the
   input for both providers (local first, then Desktop fallback):
   - `url`: required string, trimmed, ≤2000 chars, no control characters or
     backslashes; must start with literal `http://` or `https://` (so
     `http:example.com` and `http:/example.com` are rejected). The authority
     must be `hostname[:port]` with **no embedded credentials** (`user:pass@`,
     `user@`, `@host`), no bracketed IPv6 literals, and a lowercase hostname
     matching the GUI grammar (`localhost`, IPv4 or domain labels; no wildcards,
     no trailing dot). Optional port must be numeric `1..65535`. The final URL
     parse verifies protocol and host. Accepted form is
     `http(s)://hostname[:port][/path][?query]...`.
   - `method`: `GET`, `POST`, `PUT`, `PATCH`, `DELETE` or `HEAD` (default `GET`;
     normalized uppercase).
   - `purpose`: required, trimmed, non-empty, ≤300 chars.
   - `headers`: optional object with string values; at most 20 entries; header
     names must match the HTTP token grammar; values ≤1024 chars and must not
     contain CR/LF/NUL. Forbidden headers are **rejected** case-insensitively:
     `authorization`, `proxy-authorization`, `cookie`, `host`, `content-length`,
     `connection`, `transfer-encoding`, `upgrade`, `te`, `trailer`, `keep-alive`,
     `expect`, `set-cookie`.
   - `body`: optional string ≤65536 chars.
   - `credential`: optional hint label, trimmed, non-empty, ≤100 chars.
   - Unknown properties are rejected. Empty optional `headers`/`body`/hint are
     omitted from the event.
3. `src/index.ts` first calls `LocalVault.use` with the validated request, the
   tool `sessionID`, optional `botId`, abort signal and tool `source`. If a
   local credential matches and is handled (success, denial, error or fallback
   decision), it returns that JSON result and the Desktop flow below is skipped.
   Invalid input and origin errors are handled there as errors; only
   `handled: false` proceeds to the Desktop broker. See
   [Selection and fallback](#selection-and-fallback).
4. On the Desktop fallback path, the broker generates
   `requestId = vreq_<counter/random>` and `expiresAt = now + 180000`
   (`VAULT_APPROVAL_TIMEOUT_MS`, 3 minutes) and emits the `vaultRequest` RPC event
   (event type `rpc.bot.vaultRequest`) with the sanitized payload, `sessionID`
   from the tool context, `directory` from the plugin location when available,
   and `botId` when the calling session belongs to a bot.
5. Desktop receives the event, shows the approval prompt (bounded sanitized
   extra headers + body preview, no vault secrets) and (on approval) checks the
   credential's exact **origin allowlist**, injects the credential, performs the
   HTTP/HTTPS request and redacts/truncates the response.
6. Desktop calls the `completeVaultRequest` RPC method with `requestId`,
   `approved`, optional `status`/`bodyText`/`error`. The handler and broker
   defensively trim/cap the payload (`requestId` ≤128, `bodyText` ≤20,000,
   `error` ≤2,000; invalid/empty request ids return `{ accepted: false }`). The
   handler returns `{ accepted: true }` only for a live matching pending
   request; unknown, expired or already-completed requests return
   `{ accepted: false }`.
7. The broker resolves the pending request. `approved: true` with an `error`
   (for example a network/TLS failure) is treated as an error result; otherwise
   the tool returns JSON text to the model:
   - success: `{"ok":true,"status":200,"body":"…"}` — `body` is the response body
     truncated to **20,000 characters**; no response headers, request headers,
     credential hint, URL or request id are included.
   - failure/denial: `{"ok":false,"error":"…"}` — model-facing errors are
     truncated to **1,000 characters**.
8. Timeout (180 s), tool abort (`context.signal`) or plugin unload (`close()`)
   removes the pending entry, rejects its wait and returns a clear error result.
   Abort listeners and timers are cleaned up.

### RPC contract

Added to `BotRpc` (`src/rpc.ts`, RPC id `bot`); all existing methods and events
are unchanged.

Event `vaultRequest` (emitted as `rpc.bot.vaultRequest`):

```json
{
  "type": "object",
  "properties": {
    "requestId": { "type": "string" },
    "directory": { "type": "string" },
    "sessionID": { "type": "string" },
    "botId": { "type": "string" },
    "method": { "type": "string" },
    "url": { "type": "string" },
    "headers": { "type": "object", "additionalProperties": { "type": "string" } },
    "body": { "type": "string" },
    "purpose": { "type": "string" },
    "credential": { "type": "string" },
    "expiresAt": { "type": "number" }
  },
  "required": ["requestId", "sessionID", "method", "url", "purpose", "expiresAt"],
  "additionalProperties": false
}
```

Optional fields (`directory`, `botId`, `headers`, `body`, `credential`) are
included only when present/non-empty.

Method `completeVaultRequest`:

```json
{
  "input": {
    "type": "object",
    "properties": {
      "requestId": { "type": "string", "maxLength": 128 },
      "approved": { "type": "boolean" },
      "status": { "type": "integer", "minimum": 0 },
      "bodyText": { "type": "string", "maxLength": 20000 },
      "error": { "type": "string", "maxLength": 2000 }
    },
    "required": ["requestId", "approved"],
    "additionalProperties": false
  },
  "output": {
    "type": "object",
    "properties": { "accepted": { "type": "boolean" } },
    "required": ["accepted"],
    "additionalProperties": false
  }
}
```

Completion payload caps are enforced both by the RPC schema and defensively
inside the handler/broker: `requestId` is trimmed and capped at 128 characters,
`bodyText` is capped at 20,000 characters, `error` is trimmed and capped at
2,000 characters, and `status` is normalized to a non-negative integer. Empty,
non-string or oversized non-matching `requestId` values return
`{ "accepted": false }`. The model-facing error result is truncated to 1,000
characters (`vaultToolResult`), and success bodies are truncated to 20,000
characters.

`bot_vault_use` tool input schema (registered alongside the other bot tools):

```json
{
  "type": "object",
  "properties": {
    "url": { "type": "string", "maxLength": 2000 },
    "method": { "type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
    "headers": { "type": "object", "additionalProperties": { "type": "string" }, "maxProperties": 20 },
    "body": { "type": "string", "maxLength": 65536 },
    "purpose": { "type": "string", "maxLength": 300 },
    "credential": { "type": "string", "maxLength": 100 }
  },
  "required": ["url", "purpose"],
  "additionalProperties": false
}
```

### Response sanitization and redaction

- The Desktop executor returns only `status`, `bodyText` and `error` to the
  server plugin; response headers (including `Set-Cookie` and any echoed
  `Authorization` values) never cross the RPC boundary.
- Response bodies are capped at 20,000 characters before reaching the model
  (`VAULT_MAX_RESPONSE_BODY_LENGTH`); request bodies are capped at 65,536
  characters (`VAULT_MAX_BODY_LENGTH`). Completion `bodyText` is capped at
  20,000 characters and completion `error` at 2,000 characters; the
  model-facing error is capped at 1,000 characters.
- Desktop-side redaction removes the credential value wherever it appears
  verbatim in the response or error (for example an API echoing a token),
  replacing it with `[redacted]` before calling `completeVaultRequest`. For
  `basic` auth it also redacts the **pure UTF-8 base64** encoding of
  `<username>:<secret>` (non-ASCII safe, matching the host's UTF-8 basic-auth
  encoding) and `Basic <base64>`, plus `Bearer <secret>` for bearer auth and the
  custom header secret for header auth. The server plugin applies the final
  truncation and never adds request metadata to the result.
- The model prompt forbids asking for passwords/tokens in chat and forbids
  pasting secrets into arguments, memory, tasks, notes, reports or UI cards.

### Fail-closed behavior

- Invalid input (bad URL, embedded credentials, forbidden headers, oversized
  fields, unknown properties) is rejected on both providers before any Desktop
  event is emitted.
- Desktop path: if the OS keyring is unavailable, locked or the user cancels
  the unlock prompt, no request is executed and Desktop reports an error; there
  is no plaintext fallback.
- Desktop path: if Desktop is not running/connected, the **Bots** plugin is
  disabled/not loaded or its capabilities are not approved, the event has no
  executor: the request times out after 180 s and the tool returns
  `{"ok":false,"error":"…timed out…"}` with guidance to enable the Bots plugin
  or configure local credentials with `/bot vault add`. A matched local
  credential is handled server-side and does not depend on Desktop.
- If the user denies the request, the tool returns `{"ok":false,"error":"…"}`.
- Unknown, expired, duplicated or post-close Desktop completions return
  `{ accepted: false }` and never resolve a different request.
- Desktop keyring secret values over the 2560-byte limit are rejected, not
  truncated.
- Local provider: invalid input returns a handled JSON error (no Desktop
  fallback); an origin mismatch for a credential matched by hint is an error (no
  fallback); missing/failed permission API or hook registration fails closed;
  permission denial returns an error and makes no HTTP request; unreadable,
  missing, malformed, wrong-owner, group/other-readable or oversized secret
  sources fail closed; non-Linux keyring fails closed; 3xx redirects are refused
  with no follow-up request; timeout/abort/network errors return `{"ok":false,"error":"…"}`;
  local errors are audited best-effort and capped.

### Desktop connectivity, routing and audit caveats

- **Desktop must be open and connected** to the OpenCode server that runs the
  bot plugin for the Desktop provider. The Desktop vault executor lives in the
  Desktop GUI plugin (`gui/`); a headless server without a connected Desktop
  cannot execute Desktop vault requests (the CLI/TUI local vault provider is
  separate and runs server-side, requiring the native permission API and a local
  secret source on that server host). Remote servers require a local Desktop
  connected to that server for the Desktop provider (the vault itself and the
  executor stay on the user's Desktop).
- **Event routing**: the RPC event is emitted by the server plugin instance
  handling the tool call and reaches Desktop as `rpc.bot.vaultRequest`. The GUI
  subscribes to server events and routes `completeVaultRequest` back to the
  originating server/location. The payload carries `directory` (from
  `ctx.location.directory` when available) and `sessionID` so Desktop can target
  the right server/location; if `directory` is missing (older runtime) Desktop
  falls back to session/server routing, and a mismatch can result in a timeout.
- **Multi-location**: the server plugin runs one instance per workspace
  location while storage is shared server-wide. A pending vault request lives in
  the broker instance that emitted it; completion must reach that same location
  (pass the matching `directory` to the RPC call). An RPC completion sent to a
  different location returns `{ accepted: false }`.
- **Desktop Store audit**: `VaultAuditEntry` records `at`, `action`
  (`create`/`update`/`delete`/`use`/`deny`/`error`), credential id/label,
  origin/host, method, path (pathname only, no query string), purpose, `botId`
  when known, `sessionId`, `requestId`, `status`, `ok` and bounded `error`
  (≤300 chars) — never credential values, auth headers, request bodies or query
  strings. Audit entries are local to the Desktop app's Store; local-vault audit
  is separate in server plugin KV (`opencode-bot/vault/audit`).
- **No sync**: Desktop credentials, metadata and Desktop audit live on the
  machine/user where Desktop runs and are not synced across machines or servers.
  Local-vault metadata/audit live in server plugin KV and local secret sources
  live on the server host; they are not synced either.

## CLI/TUI local vault provider

The server-side local vault (`src/bot/vault-local.ts`) lets CLI/TUI runs (and any
OpenCode runtime exposing the permission API) use authenticated HTTP/HTTPS
credentials without the Desktop executor. It stores only **non-secret metadata**
in server plugin KV; secret values are resolved at request time from an
environment variable, an owner-only file or the Linux OS keyring (`secret-tool`).
Secrets are never stored in plugin KV, Desktop Store/keyring, chat, tasks,
memory, audit or logs, and local requests are approved through OpenCode's
native permission prompt. The local vault is tried first on every
`bot_vault_use`; it falls back to the Desktop provider when no local credential
matches.

### Architecture and flow

```text
Model / bot chat session
  │  bot_vault_use { url, method?, headers?, body?, purpose, credential? }
  ▼
validateVaultUseInput (src/bot/vault.ts) — strict URL/header/body caps
  ▼
LocalVault.use (src/bot/vault-local.ts, src/index.ts)
  │  read metadata: opencode-bot/vault/local
  │  selection: request origin + optional credential hint
  ├─ no local match → handled:false → Desktop VaultBroker flow
  ├─ selection/validation error → audit error → {"ok":false,"error":"…"}
  ▼ selected local credential
resolve secret at request time: env / owner-only file / Linux keyring
  ▼
permission approval:
  hook("evaluate") forces effect:"ask" + message for action bot.vault.use
  permission.assert({ sessionID, action:"bot.vault.use",
                      resources:["METHOD URL"], metadata: sanitized metadata,
                      source? })
  ├─ denied/error → audit deny → {"ok":false,"error":"…"}
  ▼ approved
fetch(url, { method, headers: injected auth, body?, redirect:"manual" })
  ├─ 3xx → refused (no redirect followed); timeout 30 s + caller abort
  │  response body redacted + truncated ≤20,000 chars
  ▼
tool result {"ok":true,"status":…,"body":"…"} or {"ok":false,"error":"…"}
```

### Credential metadata and storage

- **Storage keys** (server-wide plugin KV): `opencode-bot/vault/local`
  (array of credential metadata) and `opencode-bot/vault/audit` (bounded audit
  array, last 100 entries). No secret value is ever written to either key.
- **Credential metadata** (`LocalVaultCredential`): `id` (`lv_...`, pattern
  `^lv_[A-Za-z0-9_-]{1,80}$`), `label` (≤100 chars, unique case-insensitively),
  `kind` (`bearer`, `basic` or `header`), optional `username` (required for
  `basic`, ≤200 chars), optional `headerName` (required for `header`, ≤64 chars,
  valid HTTP token, not a forbidden/auth/hop-by-hop header or object-prototype
  key), `origins` (1–20 normalized exact origins, each ≤320 chars), `source`
  (non-secret reference), `createdAt`, `updatedAt`, optional `lastUsedAt`.
- **Secret source references** (`LocalVaultSecretSource`): `{ type: "env", name }`,
  `{ type: "file", path }` (≤1000 chars, no control characters) or
  `{ type: "keyring", name }`. The source reference is non-secret metadata: it is
  stored in KV, shown in `/bot vault` replies, and omitted from permission
  approval metadata.
- **Bounds and upsert rules**: at most **50 credentials**; labels are unique
  case-insensitively; `/bot vault add` with an existing label updates it in place
  (keeps `id`, `createdAt` and `lastUsedAt`, updates `updatedAt` and fields);
  `/bot vault remove` deletes metadata only and leaves the secret in its source.
  Stored entries are defensively normalized; malformed entries are ignored and
  duplicate ids/labels dropped. Adding a credential warns non-fatally if its
  source cannot currently be read; replies never include the secret value.
- **Separation**: local metadata/audit live in server plugin KV, distinct from
  Desktop `Store` (`opencode-bot.vault` / `opencode-bot.vault.pending`) and the
  Desktop OS keyring namespace `opencode.plugin.opencode-bot`. Local secrets live
  on the server host, not in the Desktop keyring.

### Secret sources and validation

Secret text validation (all source types): non-empty and not whitespace-only,
**≤2560 UTF-8 bytes**, and no control characters (`\u0000-\u001f`, `\u007f`).

- **`env:<VAR>`** — variable name matches `[A-Za-z_][A-Za-z0-9_]{0,127}` and is
  read from the OpenCode server process environment (own property only). Missing
  or non-string variables fail closed; the error identifies the variable name,
  never its value.
- **`file:<path>`** — `~` and `~/...` expand to the home directory. Resolution
  uses `lstat`, so a missing file (`ENOENT`) or **symlink** fails closed, as does
  any non-regular file. On POSIX (`platform !== "win32"`): the file must be owned
  by the current effective user (when `getuid` is available) and must have **no
  group/other permission bits** (`mode & 0o077 === 0`, i.e. `0600`/`0400` style).
  Ownership/mode checks are skipped on Windows. The file must be **≤4096 bytes**,
  valid UTF-8, and after stripping **one trailing CR/LF**, meet the secret text
  validation (≤2560 bytes, no control characters). Errors may name the path but
  never contain the secret.
- **`keyring:<name>`** — **Linux only** via
  `secret-tool lookup service opencode-bot username <name>` (name matches
  `[A-Za-z0-9._-]{1,64}`; executed with `execFile`/no shell, 5 s default timeout,
  16 KiB stdout buffer). One trailing newline in stdout is stripped before
  validation. Non-Linux platforms, missing `secret-tool`, non-zero exit or
  timeout fail closed; errors never include the secret or raw stdout.
- Secret resolution happens **at request time** for each use; updating or
  removing the underlying environment variable, file or keyring entry changes or
  breaks future requests (metadata can remain). `/bot vault add` reads the source
  once only to warn if it is not currently ready.

### `/bot vault` commands

The `/bot` command handler (`src/bot/commands.ts`) parses and executes local
vault metadata commands; replies are plain text and never include secret values.

| Command | Behaviour |
|---|---|
| `/bot vault` or `/bot vault list` | List local credential metadata: id, label, auth kind (`bearer`, `basic:<username>`, `header:<Header-Name>`), exact origins, source reference, last used. `/bot vault list` with extra arguments shows vault help. |
| `/bot vault add <label> <auth> <origins> <source...>` | `label` is the first token (unique case-insensitively; ≤100 chars); `auth` is `bearer`, `basic:<username>` or `header:<Header-Name>`; `origins` is a comma-separated list of exact origins (`scheme://host[:port]`, no paths/queries/wildcards/credentials; 1–20); `source` is the command remainder (`env:VAR`, `file:path` or `keyring:name`), so **file paths may contain spaces**. For `basic:<username>` the secret source holds the **password** and the request sends `Authorization: Basic base64(username:password)`. Creates or updates in place; replies include created/updated id, label, auth, normalized origins and source, plus a non-fatal warning if the source is not readable. |
| `/bot vault show <id\|label>` | Show one credential's metadata and source reference (resolves id or label case-insensitively), never the secret. |
| `/bot vault remove <id\|label>` (aliases `rm`, `delete`) | Remove metadata; reports that the secret in its source was not deleted. |
| `/bot vault help` | Local vault usage and examples (also shown for unknown `/bot vault` subcommands or missing add arguments). |

Examples:

```text
/bot vault add ExampleAPI bearer https://api.example.com env:EXAMPLE_TOKEN
/bot vault add BasicAPI basic:alice https://api.example.com env:BASIC_API_PASSWORD
/bot vault add FilesAPI bearer https://files.example.com https://uploads.example.com file:~/.config/opencode-bot/secrets/files-token
/bot vault add LinuxAPI header:X-API-Key https://api.example.com keyring:linux-api
/bot vault show exampleapi
/bot vault remove exampleapi
```

Auth and source prefixes are matched case-insensitively; usernames, header names
and source values preserve their case. Origins are split on commas, trimmed and
normalized; duplicate normalized origins are collapsed. Invalid labels, auth,
origins or source return an `Error:` reply and do not modify the vault.

### Helper binary (`opencode-bot-vault-secret`)

The package ships `bin/opencode-bot-vault-secret.mjs` (executable, registered as
`opencode-bot-vault-secret` in `package.json` `bin`). It stores a secret without
passing it on the command line and prints the exact source spec plus a ready
`/bot vault add <name> bearer https://api.example.com <source>` example.

```text
Usage: opencode-bot-vault-secret <name> [--mode auto|keyring|file] [--stdin] [--force]
```

```bash
# Installed command (from a checkout, use: node bin/opencode-bot-vault-secret.mjs …)
opencode-bot-vault-secret example-token --mode file
printf '%s' "$TOKEN" | opencode-bot-vault-secret example-token --mode file --stdin
opencode-bot-vault-secret linux-api --mode keyring
```

- The secret is read from a hidden TTY prompt (raw mode, no echo; Enter
  finishes; Ctrl-C exits 130) or from stdin with `--stdin`; it is **never passed
  in argv**. Stdin is capped at 16 KiB and interactive input at 8 KiB; one
  trailing CR/LF is stripped on stdin; final secret validation is the same as
  the vault (non-empty/not whitespace, ≤2560 UTF-8 bytes, no control characters).
- `<name>` must match `[A-Za-z0-9._-]{1,64}` and must not be `.` or `..`.
- **`--mode auto`** (default): Linux keyring when `secret-tool` is found in
  `PATH`, otherwise `file`. **`--mode keyring`** is Linux-only and fails closed
  on other platforms or when `secret-tool` is missing. **`--mode file`** writes
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode-bot/secrets/<name>` (directory
  created `0700` and chmod best-effort to `0700`, file created `0600`,
  temp-file + atomic rename, chmod best effort) and refuses to overwrite an
  existing file without `--force`.
- Keyring mode stores with
  `secret-tool store --label "opencode-bot vault <name>" service opencode-bot username <name>`,
  feeding the secret over stdin (10 s timeout; stderr is redacted of the secret
  and capped to 200 chars in errors).
- Output is the source spec (`keyring:<name>` or `file:<absolute path>`) and the
  add-command example; the secret itself is never printed. Env secrets have no
  helper mode: export the variable on the server host and use `env:<VAR>`.

### Selection and fallback

`LocalVault.use` validates the request first with the shared
`validateVaultUseInput` and returns a handled JSON error for invalid input
(never falling back to Desktop). It then computes the normalized request origin
and applies `selectLocalVaultCredential`:

1. Empty local vault → `fallback`.
2. If the optional `credential` hint is present:
   - find a credential by id or label (trimmed, case-insensitive);
   - no local match → `fallback` (so a hint naming a Desktop credential still
     reaches Desktop);
   - matched local credential whose origin allowlist does **not** include the
     request origin → handled **error** (no Desktop fallback);
   - otherwise the matched credential is selected.
3. No hint:
   - collect local credentials whose origins include the request origin;
   - none → `fallback`;
   - exactly one → selected;
   - more than one → handled **error** listing the matching labels and asking for
     the credential hint (label or id).

A `fallback` outcome returns `{ handled: false }` from the local provider and
`src/index.ts` submits the validated request to the Desktop `VaultBroker` flow.
A handled outcome returns the JSON result (or error) directly. After selection,
a missing `sessionID` is a handled error; no HTTP request is made until the
permission approval succeeds.

### Approval flow

The plugin wires the local approval callback only when
`ctx.permission.hook` and `ctx.permission.assert` are available
(`src/index.ts`). Before prompting (after checking session and approval
API availability), `LocalVault.use` resolves the secret so the approval
metadata/message and previews can be redacted; if resolution fails it returns a
handled error without prompting or making an HTTP request, and the secret itself
is never included in the prompt or metadata. It registers
`ctx.permission.hook("evaluate", callback)`; for an evaluation whose `action`
is `"bot.vault.use"`, the callback forces `effect = "ask"` and sets the
human-readable `message` via `formatVaultPermissionMessage(metadata)`. The hook
registration is disposed with the plugin. If the permission API is missing or
hook registration throws, local approval is unavailable and local-credential
requests **fail closed** (default permission rules cannot auto-allow them).

For an approved request the plugin calls `ctx.permission.assert` with:

- `sessionID` — the tool session;
- `action: "bot.vault.use"`;
- `resources: ["<METHOD> <URL>"]`;
- `metadata` — sanitized, non-secret metadata from
  `buildLocalVaultPermissionMetadata`: `requestId`, `method`, `url`, `purpose`,
  `credential` (the credential **label**), `credentialKind`, `origins`, optional
  `headersPreview` (up to 10 header entries, secret-redacted and each value
  ≤200 chars) and optional `bodyPreview` (secret-redacted, ≤500 chars). It
  contains **no secret value**, no source reference and no credential id;
- `source` — `{ type: "tool", messageID, id }` when the tool context exposes
  both, so the permission UI can associate the prompt with the tool call.

The assert call intentionally has **no `save`** (approval is per request and
never persisted) and **no top-level `message`** (the evaluate hook sets it).
The permission message contains a bounded summary (≤4000 chars): request line
`Local vault request: <METHOD> <URL>`, `Purpose: …`, `Credential: <label>
(<kind>, local vault)`, `Allowed origins: …`, optional redacted headers/body
previews, and statements that the secret is never shown to the model and that
the approval applies to this request only. URL/purpose/header/body previews are
truncated (500/300/500/400 chars; origins joined and truncated to 240 chars).

If the user denies the request (assert rejects), the error text is redacted of
secret tokens and truncated to ≤1000 chars; the audit records `deny` with a
bounded error (≤300 chars), and the tool returns
`{"ok":false,"error":"…"}` with no HTTP request. If the permission API is
missing entirely, the tool returns a clear error telling the user to enable the
Desktop Bots plugin or update OpenCode.

**Permission-mode caveat:** OpenCode CLI behavior applies. `opencode run --auto`
auto-approves permission asks, so local vault requests can proceed without a
human prompt in that mode. Non-interactive `opencode run` without `--auto`
auto-rejects permission asks (fail closed). There is no runtime API to detect
these modes, so the plugin cannot distinguish them; do not run untrusted tasks
with `--auto` when local vault use requires human review.

### Execution, redaction and caps

- Reuses the shared strict request validation: `url` ≤2000, method in
  `GET/POST/PUT/PATCH/DELETE/HEAD` (default `GET`), ≤20 headers (names HTTP
  tokens; values ≤1024; no CR/LF/NUL; forbidden auth/cookie/host/hop-by-hop
  headers rejected), body ≤65,536, purpose ≤300, credential hint ≤100, no
  unknown properties. The local executor re-checks that the request origin is
  in the selected credential's origin allowlist.
- **Auth injection**: `bearer` replaces any case-insensitive `Authorization`
  header with `Authorization: Bearer <secret>`; `basic` requires a non-empty
  username (metadata) and sets `Authorization: Basic <base64(UTF-8 username:password)>`;
  `header` validates the custom header name, removes any existing same-name
  header case-insensitively and sets it to the secret. Request body is sent only
  for methods other than `GET`/`HEAD` when provided.
- **Network and timeout**: `fetch` with `redirect: "manual"` and a 30 s timeout
  (`LOCAL_VAULT_HTTP_TIMEOUT_MS`) combined with the tool's abort signal. Any
  **3xx** response (`300..399`) is refused with
  `HTTP redirect (<status>) is not allowed; the local vault does not follow redirects.`;
  its body is cancelled and credentials are never forwarded. Other statuses
  (including 4xx/5xx) return `ok:true` with normalized non-negative integer
  status and body. Timeout returns `Local vault request timed out after 30s.`;
  caller abort returns `Vault request aborted.` / `Local vault request aborted.`;
  network errors map to `HTTP request failed (<CODE>).` (uppercase code only) or
  `HTTP request failed.`; body-read failure returns `Could not read the HTTP
  response body.`; unexpected failures return `Local vault request failed.`.
- **Response caps/redaction**: the response stream is read with a UTF-8 decoder
  and capped at 20,000 + 8,192 chars (cancelling the reader at the cap), then
  redacted and truncated to **20,000 chars** (`VAULT_MAX_RESPONSE_BODY_LENGTH`).
  Redaction replaces occurrences of the raw secret, its JSON-escaped form,
  `Bearer <secret>`/`bearer <secret>`, and for `basic` credentials the UTF-8
  base64 of `<username>:<secret>` plus `Basic`/`basic`/`BASIC` variants with
  `[redacted]`. The same token redaction is applied to approval previews and
  error text. No response headers, request headers, URL or request id are
  returned to the model.
- **Tool results**: success is JSON text
  `{"ok":true,"status":<number>,"body":"<redacted truncated>"}`; failure/denial
  is `{"ok":false,"error":"<redacted ≤1000 chars>"}`. No secret is ever included.

### Audit

Local audit entries are stored in server plugin KV
`opencode-bot/vault/audit`, capped to the **last 100** entries, written
best-effort (audit failures never break vault operations) and defensively
normalized. Each `LocalVaultAuditEntry` has `at`, `action` (`create`, `update`,
`delete`, `use`, `deny`, `error`), optional `credentialId`, `label`, `origin`,
`method`, `purpose`, `requestId`, `sessionID`, `status`, `ok` and bounded
`error` (≤300 chars after normalization). Field lengths are capped
(label/credentialId ≤100, origin ≤320, method ≤16, purpose ≤300, requestId/
sessionID ≤128). Create/update/delete record metadata actions; selection errors,
missing session/approval API, secret-resolution failures, permission denials
(`deny`), execution failures/timeouts and aborts (`error`) are recorded; a
successful request records `use` with status and `ok: true` and updates the
credential's `lastUsedAt` best-effort. Audit records never contain secret
values (error text is redacted/capped; source-resolution errors may name a
variable, keyring name or file path but never secret contents). Local audit is
separate from Desktop Store audit.

### Failure and network behavior

- **Fail closed** on validation errors, missing/unknown session, missing
  permission API, evaluate-hook registration failure, permission denial, abort,
  unreadable/invalid secret source, non-Linux keyring, origin mismatch and
  request timeout. Local fallback to Desktop happens only when no local
  credential matches (or the hint matches none); a matched local credential's
  origin mismatch or ambiguity errors instead of falling back.
- **Firewall/proxy failures**: outbound `fetch` failures (including blocked
  connections) surface as a sanitized `{"ok":false,"error":"HTTP request failed (CODE)."}`
  or generic error; there are no automatic retries and no redirect following.
  A proxy/firewall returning a 3xx is refused like any other 3xx; a 4xx/5xx
  response is returned as `ok:true` with status and truncated body (HTTP-level
  errors are not vault failures). Response reading stops and cancels the stream
  once the cap is exceeded. Each request is an independent `fetch` with a 30 s
  timeout and caller abort; pending approvals are not stored.
- **Remote host requirement**: local metadata/audit live in the server's plugin
  KV and local secret sources (env var, file, keyring entry) must exist on that
  server host; deploying the server plugin version to the remote server is
  required. Nothing is fetched from the Desktop machine's keyring/env/files.
  `--auto`/non-interactive permission behavior applies wherever the OpenCode
  session runs.

### Threat model additions for the local provider

Additional assets and trust boundaries:

- **Local secrets** — environment variable values, owner-only files and Linux
  keyring entries on the server host. The server plugin resolves them in memory
  only at request time for injection/redaction; it must not persist or expose
  them.
- **Local metadata/audit** — non-secret credential metadata (labels, auth kind,
  username, header name, origins, source reference, timestamps) and bounded
  audit in server plugin KV. Anyone who can read plugin KV sees labels, origins
  and source references (not secrets).
- **Permission prompt / evaluator** — the user-facing approval surface; shows
  label/kind/origins and redacted previews, never the secret or source
  reference. OpenCode's permission API/host controls the prompt; the plugin
  forces `ask` via the evaluate hook and fails closed if hooks are unavailable.
- **Server host / local OS** — trusted boundary for local secret sources:
  environment variables are visible to processes of the same OS user; file
  protection relies on filesystem ownership/permissions (`0600`/`0400` style,
  owner check on POSIX); Linux keyring access depends on the user's keyring
  session and `secret-tool`.

| Threat | Mitigation |
|---|---|
| Prompt injection asks the model to reveal or store a local secret | Secret never enters tool args, prompt, chat, memory or task records; `bot_vault_use` schema has no secret field; metadata/previews/messages never include the secret; model receives only sanitized result; source reference is never in approval metadata. |
| Local secret leaks into logs/audit/KV/RPC/errors | Secrets resolved at request time only and never stored in `opencode-bot/vault/local` or `/audit`; previews and response/errors redacted (raw, JSON-escaped, `Bearer`, Basic base64 variants) and capped; errors name source but not value; `/bot vault` replies show metadata/source only. |
| Local credential sent to a non-allowlisted origin | Per-credential exact origin allowlist; selection requires origin match; hint matched to a disallowed local credential errors (no Desktop fallback); permission prompt shows method, URL, purpose, origins and redacted previews; executor re-checks origin. |
| Redirect exfiltration | `fetch` uses `redirect: "manual"`; all 3xx (300–399) are refused with body cancelled; unlike the Desktop host limitation, no redirect is ever followed and credentials are not forwarded. |
| Header injection / auth override | Shared validation rejects forbidden auth/cookie/host/hop-by-hop headers and CR/LF/NUL values; local auth injection deletes any existing case-insensitive auth/custom header and sets its own; custom header names validated and forbidden names rejected at add time. |
| Secret file unsafe (symlink, group-readable, wrong owner, oversized, invalid UTF-8) | `lstat` rejects symlinks/non-regular files; POSIX requires current-user owner and no group/other bits; ≤4096 bytes; valid UTF-8; strips one trailing CR/LF; ≤2560-byte non-empty secret with no control chars; failures are errors with no request. |
| Approval bypass or weak auto-allow | Evaluate hook forces `effect: "ask"` for `bot.vault.use`; hook registration failure disables local approval (fail closed); assert has no `save` and approval is per request; `--auto` auto-approval and non-interactive auto-rejection are documented operational caveats with no runtime detection. |
| Local secret source command/argument injection or DoS | Env/keyring names validated; file path rejects control chars and symlinks; `secret-tool` invoked via `execFile` argv with no shell, 5 s timeout and capped stdout; helper reads secret from hidden TTY/stdin never argv. |
| Oversized input/response or local DoS | Shared caps (URL/body/headers/purpose/hint); local max 50 credentials, ≤20 origins, ≤4096-byte secret file, ≤2560-byte secret, bounded previews (10×200 headers, 500 body), 20,000-char response cap with streaming cancel (20,000+8192 read cap), 100 audit entries, 30 s HTTP timeout, 5 s keyring timeout, 4000-char permission message, 1000-char model error. |
| Permission metadata leaks source path or secret | `buildLocalVaultPermissionMetadata` includes only requestId/method/url/purpose/label/kind/origins/redacted previews; `credentialMetadata` omits `source`; assert input carries no secret. |
| Local secrets not available/unreadable | Fail closed with explicit error and audit; `/bot vault add` warns non-fatally when source is not ready; metadata remains so the user can fix env/file/keyring and retry. |

### Known limitations (local provider)

- **Secrets live on the server host**, not in Desktop's OS keyring or Store and
  not synced across machines/servers; env vars are visible to the same OS user
  and files rely on filesystem permissions. Remote servers need the plugin
  version deployed and the secret source provisioned on that remote host.
- **Keyring source is Linux-only** via `secret-tool`; non-Linux platforms must
  use `env:` or `file:`. File ownership/mode checks are POSIX-only (skipped on
  Windows), and file sources reject symlinks and >4096-byte files.
- **`opencode run --auto` auto-approves** local permission asks, while
  non-interactive `opencode run` without `--auto` auto-rejects; there is no
  runtime API to detect these modes. Approval is per request with no saved
  grant. Local approval shows the credential label/kind/origins and redacted
  previews in permission metadata; the source reference is visible in
  `/bot vault` replies and KV metadata but omitted from permission metadata.
- **Local metadata and audit are server-wide plugin KV** (not Desktop Store),
  capped at 50 credentials and 100 audit entries; audit is best effort. Local
  fast path never contacts Desktop; a fallback to Desktop still depends on an
  open, connected Desktop with the Bots plugin enabled/approved.
- **HTTP/HTTPS only; redirects refused; no retries.** The local provider does
  not follow redirects and returns 4xx/5xx as `ok:true` with status/body. The
  response body is visible to the model (redacted/truncated to 20,000 chars);
  use 30 s timeout per request. The Desktop provider's redirect limitation is
  separate and unchanged.

## Threat model

### Assets

- Credential values (passwords, API keys, tokens) in the Desktop OS keyring.
- Local vault secrets on the server host (environment variables, owner-only
  files, Linux keyring via `secret-tool`) and non-secret local metadata/audit in
  server plugin KV.
- Authenticated sessions/cookies produced by HTTP requests.
- Request/response data handled by the bot (the response body is visible to the
  model by design, subject to approval and truncation).

### Trust boundaries

- **Model / bot session** — untrusted for secrets: may be prompt-injected by
  web pages, memory, tool output or task text. It can request a vault use, but
  never receives or supplies the credential.
- **Server plugin** — on the Desktop path sees sanitized request metadata and
  the sanitized HTTP response and never sees credential values. On the local
  vault path it resolves the local secret in memory at request time for
  injection/redaction, never stores or returns it to the model, and returns only
  the sanitized HTTP result. Session transcripts and bot memory may contain the
  response body, so secrets echoed in a response are a residual risk.
- **Desktop GUI plugin** — trusted with the Desktop approval UI, keyring access
  and outbound request; capability-gated (`secrets`, `network`) and hash-approved
  by the user; also surfaces the Vault panel, global banner and review toast for
  pending requests.
- **Local secret sources / server host** — environment variables, owner-only
  files and Linux keyring entries are trusted on the server host; same-user
  processes can read env vars, file protection relies on ownership/mode checks
  (POSIX), and keyring access relies on the OS keyring session/`secret-tool`.
  Local metadata/audit in plugin KV expose labels/origins/source references but
  no secret values.
- **OS keyring** — protects Desktop secrets at rest, subject to the OS user
  session and keyring lock policy.
- **Network / target origin** — untrusted; may return malicious content,
  redirect to another origin, or echo credentials in responses.

### Threats and mitigations

| Threat | Mitigation |
|---|---|
| Prompt injection asks the model to reveal or store a secret | The model never has the secret; prompt forbids asking for/pasting secrets; tool schema rejects unknown/secret properties; credential hint is a label only. Local metadata/previews/errors never contain the secret. |
| Secret leaks into chat, memory, task records, logs or RPC | The `vaultRequest` event carries no credential; the tool result is only `ok/status/body` or `ok/error`; Desktop stores secrets only in the OS keyring; local secrets are resolved at request time and never stored in KV/audit; previews/response/errors are redacted; audit metadata excludes secrets; response truncation. |
| Malicious URL sends a credential to an attacker origin | Per-credential exact origin allowlist enforced Desktop-side and by the local provider (selection requires origin match; executor re-checks); URL validation rejects embedded userinfo, non-http(s) schemes, backslashes, IPv6 literals, trailing dots and invalid ports; user sees the full URL and purpose before approving. Local provider refuses redirects; Desktop redirects remain an open limitation (see below). |
| Header injection / forbidden auth headers | Header names must be HTTP tokens; values reject CR/LF/NUL and are capped at 1024 chars; `authorization`, `cookie`, `host` and hop-by-hop headers are rejected server-side and never accepted from the model; local auth injection replaces any case-insensitive auth/custom header. |
| Oversized payloads / DoS | Strict caps on URL (2000), headers (20 × 1024), body (65536), purpose (300), credential hint (100), completion requestId (128), completion bodyText (20000), completion error (2000), model error (1000), response body (20000) and approval timeout (180 s); local provider caps 50 credentials, 100 audit entries, 4096-byte secret files, 2560-byte secrets, 30 s HTTP timeout and 5 s keyring timeout. |
| Replay or forged completion | Random `requestId`, one-shot pending map, `expiresAt` check, `{ accepted: false }` for unknown/expired/duplicate completions; RPC is local to the OpenCode server/Desktop connection. Local requests use per-request `lvreq_…` ids and native permission approval. |
| Keyring unavailable or locked | Fail closed with an error; no plaintext fallback; oversized (>2560 bytes) values rejected. Local keyring (`keyring:`) is Linux-only via `secret-tool`, fails closed elsewhere. |
| Local secret file/source unsafe | Local file sources reject symlinks/non-regular files, require current-user ownership and no group/other bits on POSIX, ≤4096 bytes, valid UTF-8, ≤2560-byte secret; env/keyring names validated; `secret-tool` invoked without a shell with timeout/capped output. |
| Approval bypass or auto-approval mode | Local approval forces `effect: "ask"` via `permission.hook("evaluate")` and fails closed if the permission API/hook is unavailable; `opencode run --auto` auto-approve and non-interactive auto-reject are documented caveats with no runtime detection, so operators must avoid `--auto` where human review is required. |
| Malicious or modified Desktop plugin | Desktop capability approval is bound to the plugin file hash; adding `secrets`/`network`, editing GUI files or bumping the manifest version (`0.3.0`) forces re-approval; capabilities are default-deny for third-party plugins. |
| Bot plugin unload leaves pending requests | `close()` rejects pending requests, clears timers and abort listeners; late completions return `{ accepted: false }`; GUI disposes request toasts/secret editors and resets pending UI. |

### Known limitations

- **HTTP/HTTPS only in Phase 1.** Both providers (Desktop executor and CLI/TUI
  local vault) support HTTP/HTTPS requests only. Browser logins, cookie jars,
  shell, SSH and arbitrary CLI command templates are not supported yet.
- **Redirects are an open security limitation for the Desktop provider.** Desktop's host
  `Http.FetchAsync` uses a ureq agent that follows redirects automatically.
  Credential headers, `basicAuth` and custom header credentials can be forwarded
  on redirect. The current Phase 1 contract cannot disable redirects, and the
  origin allowlist is enforced only on the initial URL. Treat redirecting
  endpoints as unsafe. A future mitigation requires host API support for
  no-redirect (or disabling automatic redirects) or a controlled proxy that
  re-checks the origin on every hop and strips credentials before cross-origin
  redirects. SSRF within an allowlisted origin (for example an internal
  metadata endpoint or a compromised allowlisted domain) is also not fully
  mitigated; keep origin allowlists narrow and reviewed. The local provider
  refuses all 3xx redirects (`redirect: "manual"`).
- **Response content reaches the model.** The response body is returned to the
  model (truncated), so an origin can echo secrets or return sensitive data; the
  user approves each request and Desktop-side or local-provider redaction
  (including pure UTF-8 base64 Basic-auth redaction) is best-effort. No secret
  is placed in the model/session/logs by the vault itself.
- **Keyring locked prompts.** The OS may prompt to unlock the keyring; a locked
  or unavailable keyring fails the request. Users must unlock it and retry.
- **Multi-location directory routing.** Completion must target the same server
  location that emitted the event; missing/mismatched `directory` can cause
  `accepted: false` or timeout.
- **Remote server needs a local Desktop executor (Desktop provider).** For the
  Desktop provider, the server plugin only emits events; without an open,
  connected Desktop (with the Bots plugin enabled and `secrets`/`network`
  approved) the request times out. The Desktop must be able to reach the remote
  OpenCode server. The CLI/TUI local provider is separate: it runs on the server
  host and only needs the native permission API and a local secret source on
  that host (the plugin version must be deployed there).
- **Vault is not synced.** Desktop credentials and audit metadata live on the
  Desktop machine/OS user; local vault metadata/audit live in server plugin KV
  and local secrets live on the server host. Each machine/server needs its own
  credentials and approvals.
- **Approval is per request** in Phase 1 for both providers; there is no
  automatic long-lived grant to the model (`permission.assert` is called without
  `save`).
- **Local vault specifics.** Local secrets are not encrypted by the vault
  (env vars visible to the same OS user; file protection via permissions; Linux
  keyring via `secret-tool`); keyring source is Linux-only; `opencode run --auto`
  auto-approves local permission prompts while non-interactive runs without
  `--auto` auto-reject and there is no runtime API to detect these modes; local
  metadata/source references are visible in `/bot vault` replies and plugin KV
  but omitted from permission metadata. See
  [Known limitations (local provider)](#known-limitations-local-provider).

## Roadmap

### Phase 2 — browser login

- A controlled Desktop browser/embed (using Desktop `Browser`/`Embeds` with
  capability gating) performs login flows and injects credentials/cookies
  directly into the controlled browser.
- The model never receives session cookies, tokens or page credentials; it gets
  only sanitized page results/status (for example "login succeeded" or
  allowlisted extracted fields).
- Per-credential origin allowlists and user approval per login/domain; cookies
  stay in the Desktop-controlled browser profile and are never returned over
  RPC or written to server storage.
- The same `bot_vault_use` approval channel can surface a "browser login" action
  with explicit origin/scope.

### Phase 3 — shell, SSH and CLI

Phase 1 already includes a **local CLI/TUI HTTP(S) vault provider** (see
[CLI/TUI local vault provider](#clitui-local-vault-provider)) for authenticated
HTTP/HTTPS requests without the Desktop executor. Shell, SSH and arbitrary CLI
command execution remain future work:

- Credential-scoped **allowlisted command templates/scripts**, approved per run
  in Desktop; the model selects a template and non-secret parameters, never the
  raw command or credential.
- Secrets are delivered via **stdin or askpass**, never via argv or environment
  variables (which leak through process lists, crash dumps or child processes).
- Output is redacted (credential patterns/known secret values removed) and
  truncated before returning to the model; audit records command template,
  target, decision and exit status without secrets.
- SSH uses Desktop-managed keys/askpass with per-target allowlists and
  known-hosts checks; arbitrary model shell commands must **never** receive
  vault secrets. The existing OpenCode shell tool remains separate and
  secret-unaware.

## Troubleshooting

- **`bot_vault_use` times out after 180 s** — no Desktop executor: Desktop is
  closed/disconnected, the **Bots** plugin is not loaded/enabled (check
  **Settings › Extensions › Plugins**), or its `secrets`/`network` capabilities
  are not approved. The timeout error tells you to enable the Bots plugin or
  configure a local credential with `/bot vault add`. Loading/editing the plugin
  (manifest `0.3.0`) changes its file hash and requires re-approval.
- **Vault UI or pending request is not visible** — confirm the loaded GUI
  manifest is `0.3.0` and Bots is approved. Pending requests appear in the Vault
  panel, the global bottom `opencode-bot.vault-banner`, and a persistent Review
  toast; the request dialog auto-opens only when no dialog is open. The **Vault**
  button exists in Bots dashboard/panel/dialog toolbars and the sidebar Bots
  header; **Bots: Open vault** works without a session and falls back to the
  `opencode-bot.vault` dialog outside sessions.
- **Desktop credentials fail** — lock/unavailable keyring or unapproved
  capabilities fail closed; unlock the keyring and verify approvals. Remote
  servers require Desktop connected to that server.
- **Local vault fails** — inspect `/bot vault list` / `/bot vault show`: source
  unreadable/missing, file permissions (owner-only, no group/other bits, owner
  match on POSIX, ≤4096 bytes, valid UTF-8), non-Linux `keyring:` source (use
  `env:`/`file:`), or missing `secret-tool`. Multiple matching credentials or a
  hint matched to a disallowed origin return an error; fix origins or pass the
  `credential` hint. Remember `opencode run --auto` auto-approves and
  non-interactive runs without `--auto` auto-reject. Remote servers need the
  plugin version and secret source provisioned on that host.

## Live validation checklist

Use OpenCode Desktop 2.6.x+ with the GUI plugin enabled/approved (manifest
version `0.3.0`, contract 1.22, capabilities `server-rpc`, `secrets`, `network`)
and a local OpenCode server running the bot plugin. Re-approval is required
after edits or version bumps because approval is bound to the plugin file hash.

1. **Capability approval** — `gui/plugin.toml` (manifest `0.3.0`) includes
   `secrets` and `network`; Desktop prompts for re-approval (plugin hash changed)
   and shows the new capabilities. Confirm **Settings › Extensions › Plugins**
   shows **Bots** enabled/approved; editing GUI files or bumping the version
   requires re-approval. Deny/disable and confirm Desktop vault requests fail
   closed (timeout/error, no request executed).
2. **Keyring storage** — create a `bearer`, a `basic` (dialog **Username &
   password (Basic auth)**: Username + Password fields) and a `header`
   credential in Desktop; confirm the `basic` request sends `Authorization:
   Basic base64(username:password)`, values are in the OS keyring namespace
   `opencode.plugin.opencode-bot`, not in Desktop Store, server storage or logs.
   Test a value over 2560 bytes is rejected.
3. **Happy path** — call `bot_vault_use` for an allowlisted origin; confirm the
   approval prompt shows method, URL, purpose, bounded sanitized extra headers
   preview, bounded/truncated body preview (no vault secret) and hint; approve,
   enter/select credential, confirm the tool returns
   `{"ok":true,"status":...,"body":"..."}` and the target received the injected
   auth header.
4. **Denial** — deny a request; tool returns `{"ok":false,"error":"..."}` and
   no outbound request is made.
5. **Origin allowlist** — request a non-allowlisted origin, a scheme downgrade
   (`https`→`http`), or a different port with a credential; the executor rejects
   it. Confirm exact origin matching (default ports normalized away; paths,
   wildcards, userinfo, trailing-dot hostnames and IPv6 literals are rejected in
   the allowlist UI; `http` and `https` are allowed only when listed).
6. **Validation** — `ftp://`, `http:example.com`, `http:/example.com`,
   `https://example.com.`, `http://[::1]:8080/`, backslashes, embedded
   `user:pass@`, invalid ports (`0`, `65536`, non-numeric), `Authorization`
   header, CR/LF header value, 21 headers, oversized body/URL/purpose, unknown
   property all return `{"ok":false,"error":"..."}` and emit no `vaultRequest`
   event.
7. **Timeout/abort** — leave a request unapproved for 180 s (or use a broker test
   timeout) → timeout error; abort the tool call (`context.signal`) → abort error;
   a late `completeVaultRequest` returns `{ accepted: false }`.
8. **Completion semantics and caps** — unknown request id, duplicate completion,
   expired completion, empty/non-string request id all return
   `{ accepted: false }`. Send oversized completion `bodyText` (>20,000),
   `error` (>2,000) and `requestId` (>128) and confirm handler/broker capping
   (model result body ≤20,000, model error ≤1,000).
9. **Desktop closed/disconnected** — with Desktop closed, plugin disabled/not
   loaded, or capabilities denied, confirm a request with no matching local
   credential fails closed with a clear timeout/error and no Desktop executor
   fallback; confirm the timeout message suggests enabling Bots or configuring
   `/bot vault add`.
10. **Routing** — with multiple locations/servers, confirm `directory`/`sessionID`
    route the prompt to the right server and completion reaches the emitting
    location; wrong-location completion returns `{ accepted: false }`.
11. **Response handling** — verify response headers/cookies are not returned,
    body is truncated at 20,000 chars, and Desktop-side redaction removes echoed
    credential values (including pure UTF-8 base64 Basic-auth encoding for
    non-ASCII credentials).
12. **Audit/privacy** — inspect Desktop Store `VaultAuditEntry` records and
    server session/logs: `at`, `action`, credential id/label, origin/host,
    method, path (pathname only, no query string), purpose, `botId` when known,
    `sessionId`, `requestId`, `status`, `ok`, bounded `error` — no credential
    value, auth header, request body or query string in memory/tasks/chat.
13. **Keyring lock** — lock the OS keyring and retry; confirm fail-closed error
    and no plaintext fallback.
14. **Redirects (Desktop)** — confirm the documented open limitation: a
    redirecting endpoint can forward credential headers/basicAuth/custom header
    because the host `Http.FetchAsync` ureq agent follows redirects and the
    origin allowlist is checked only on the initial URL; treat redirecting
    endpoints as unsafe until a no-redirect or controlled-proxy mitigation
    ships.
15. **Desktop vault UI visibility** — confirm the **Vault** button appears in
    the Bots dashboard, Bots panel and Bots dialog toolbars and in the sidebar
    **Bots** header; **Bots: Open vault** works from any route without a session
    (opens the Vault panel in a session, `opencode-bot.vault` dialog fallback
    outside). Trigger a `bot_vault_use` request (no local match): confirm the
    global bottom `opencode-bot.vault-banner`, the persistent **Vault request**
    Review toast (Review opens the request dialog) and pending rows in the Vault
    panel; with another dialog open the request stays reachable via
    banner/toast/panel; the request dialog auto-opens only when no dialog is
    open; toast disappears on approve/deny/expiry/dispose; `rpc.bot.`, `rpc.`
    and exact `rpc.bot.vaultRequest` subscriptions do not duplicate entries.

### CLI/TUI local vault checklist

16. **Commands and metadata** — `/bot vault` / `/bot vault list` show metadata
    only (id, label, auth, origins, source, last used); add/update/show/remove
    (`rm`/`delete`) work; the same label case-insensitively updates in place;
    label uniqueness and max 50 credentials are enforced; `/bot vault help`
    documents forms; replies never print a secret; adding with an unreadable
    source succeeds with a non-fatal warning; `basic:<username>` example adds a
    username and stores the source as the password.
17. **Env source and approval** — export `VAR` on the server host; add
    `env:VAR`; call `bot_vault_use` for an allowlisted origin. Confirm the native
    `bot.vault.use` permission prompt shows method/URL/purpose/credential
    label-kind-origins/redacted previews and no secret or source reference;
    approve and confirm the target received the injected auth (Bearer/Basic/header)
    and the tool returned the sanitized result; audit records `use` and
    `lastUsedAt` updates. Deny a second request: `{"ok":false,"error":"…"}`,
    audit `deny`, no outbound request.
18. **File source** — create via helper `--mode file` or manually; verify `~`
    expansion and one trailing CR/LF stripped; reject group/other-readable
    permissions (0600/0400 style required), wrong owner (POSIX), symlink,
    non-regular file, >4096 bytes, invalid UTF-8, empty/whitespace and >2560-byte
    secrets; errors never contain the secret.
19. **Keyring source** — Linux: store via helper `--mode keyring` and add
    `keyring:<name>`; confirm `secret-tool lookup service opencode-bot username
    <name>` resolution works; missing `secret-tool` and non-Linux platforms fail
    closed.
20. **Helper binary** — run both `opencode-bot-vault-secret …` and
    `node bin/opencode-bot-vault-secret.mjs …`; hidden TTY prompt has no echo
    and `--stdin` reads a pipe; secret never appears in argv/process list; default
    `--mode auto` picks keyring on Linux when `secret-tool` exists, else file;
    `--mode file` creates `${XDG_CONFIG_HOME:-$HOME/.config}/opencode-bot/secrets/<name>`
    with 0700 dir/0600 file atomically and refuses overwrite without `--force`;
    output prints exact source spec and ready `/bot vault add` example; invalid
    name/secret rejected; keyring mode requires Linux.
21. **Selection and fallback** — no local match/empty vault falls back to the
    Desktop event flow; a hint matching a local credential with disallowed origin
    returns a handled error and no Desktop event; multiple matching credentials
    without a hint error asking for the hint; hint by id or label selects; invalid
    URL/input returns a handled error without any `vaultRequest` event or HTTP
    request.
22. **Redirect refusal** — point an allowlisted local credential at an origin
    returning 3xx (including cross-origin redirect): confirm `ok:false` with the
    redirect error, response body cancelled, no second request and no credential
    forwarding; confirm 4xx/5xx returns `ok:true` with status/body.
23. **Timeout/abort/network** — a slow endpoint times out around 30 s with
    `Local vault request timed out after 30s.`; caller abort returns an abort
    error; blocked/firewalled connection returns a sanitized `ok:false`; model
    errors ≤1000 chars; audit records `error`.
24. **Approval metadata/privacy** — inspect evaluate/assert calls: action
    `bot.vault.use`, resource `METHOD URL`, tool `source` when available,
    metadata has requestId/method/url/purpose/label/kind/origins/redacted previews
    only (no secret, source reference or credential id), hook forces `effect:
    "ask"` + message, assert has no `save` or top-level `message`, previews
    redact echoed secret (raw, JSON-escaped, Bearer, Basic base64); hook
    registration failure fails closed with no assert/HTTP request.
25. **`--auto` and non-interactive caveats** — confirm documented CLI behavior:
    `opencode run --auto` auto-approves the local permission ask (request can
    proceed without a prompt) and non-interactive `opencode run` without
    `--auto` auto-rejects (fails closed); no runtime API detects these modes.
26. **Local storage separation and remote host** — inspect plugin KV
    `opencode-bot/vault/local` (≤50 non-secret metadata entries) and
    `opencode-bot/vault/audit` (last 100 bounded entries, no secrets); confirm
    Desktop Store/keyring namespace contains no local secrets/metadata
    cross-writes; a remote server needs the current plugin version and the
    env/file/keyring source provisioned on that server host.
