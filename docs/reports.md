# Ovin reports (`ovin-report`)

A **report** is a data-only document that a bot emits inside a chat answer so the
client can render charts, KPI tiles, tables, progress bars, callouts, tabs and
collapsible sections instead of a wall of text. The wire format is one fenced
code block whose language is `ovin-report` and whose body is a single JSON
object:

> **Status on current Desktop stable:** Desktop 2.6.4–2.6.6 (and the `v2.6.7`
> release tag) never invoke plugin `AddCodeBlock` renderers for custom fence
> languages — upstream issue **#74182**, fixed on dev by **PR #74193** and not
> yet in any released or tagged build. In chat an `ovin-report` block therefore
> shows as highlighted code, not an inline card. The block's hover **Open
> report in panel** action (`AddCodeBlockAction`), the **Reports** panel and
> **Bots: Open reports** work today. For in-chat visuals use native `ui`
> outlines ([`rune-ui.md`](rune-ui.md)); reserve `ovin-report` for full reports
> shown in the Reports panel. The protocol and renderer below stay the contract
> and render inline once Desktop ships PR #74193.

````markdown
```ovin-report
{ "version": 1, "title": "Weekly build health", "components": [{ "type": "callout", "text": "Pass rate is 96%." }] }
```
````

- **One valid JSON object per block.** No comments, no trailing commas, no
  multiple objects, no surrounding prose inside the fence.
- **Data only.** The JSON never contains HTML, JavaScript, CSS, or URLs. The
  renderer interprets only the fields documented below; any unknown key or
  component type is ignored.
- **Self-explanatory fallback.** Clients that do not invoke the custom renderer
  (CLI, TUI, current Desktop stable before PR #74193, older Desktop) show the
  raw JSON fence, so keep `title`, `summary` and field names readable on their
  own. Render errors are the exception: in builds that run the renderer they
  show a visible diagnostic instead of silently falling back (see below).

This document is the contract shared by the bot prompt (`src/bot/prompt.ts`)
and the Desktop GUI renderer + `Reports` panel (`gui/init.ts`).

## Top level

| Field | Type | Required | Rules |
|---|---|---|---|
| `version` | `1` | yes | Literal number `1`. A different version is rejected (renderer falls back to raw code). |
| `title` | `string` | yes | 1..160 chars after trimming. Empty/missing title is invalid. |
| `subtitle` | `string` | no | ≤ 240 chars. |
| `summary` | `string` | no | Markdown, ≤ 4000 chars. Plain inline markdown only (no raw HTML). |
| `components` | `ReportComponent[]` | yes | 1..40 top-level components. |

All strings are decoded as UTF-8 text and rendered as text (or markdown where
noted); none are interpolated into HTML. Length limits are measured in UTF-16
code units (JavaScript `string.length`) unless stated otherwise; renderers
clamp/truncate overlong strings and ignore entries past count limits.

## Components

`ReportComponent` is a tagged object: `type` selects the shape. Unknown `type`
values are skipped silently. Every component may carry an optional `title`
(≤ 160 chars) unless noted, rendered above the component. Exceptions: `tabs`
has no `title` (it uses its own tab labels), and `details` uses `label` as its
header text instead of a `title`.

### 1. `metrics` — KPI tiles

```json
{
  "type": "metrics",
  "title": "Key numbers",
  "items": [
    { "label": "Open PRs", "value": 7, "detail": "2 waiting review", "tone": "warning" }
  ]
}
```

- `items`: 1..12 entries.
- `label`: string (≤ 80 chars), required.
- `value`: string (≤ 80 chars) or finite number, required.
- `detail`: optional string (≤ 160 chars).
- `tone`: `"neutral"` | `"positive"` | `"warning"` | `"danger"` (default `"neutral"`).

### 2. `chart` — line, bar or sparkline

```json
{
  "type": "chart",
  "title": "Requests per day",
  "chart": "bar",
  "labels": ["Mon", "Tue", "Wed"],
  "series": [{ "name": "Requests", "values": [120, 135, 98] }],
  "horizontal": false,
  "height": 200,
  "range": [0, 150]
}
```

- `chart`: `"line"` | `"bar"` | `"sparkline"`, required.
- `labels`: optional string array, ≤ 500 entries (each ≤ 40 chars).
- `series`: 1..8 entries; each has optional `name` (≤ 80 chars) and required
  `values`: number[] of ≤ 500 finite numbers (no `NaN`, no `Infinity`). Values
  are plotted in index order; missing labels simply omit the x label.
- `horizontal`: optional boolean (bar charts only; default `false`).
- `height`: optional number in 60..400 pixels (clamped).
- `range`: optional `[min, max]` pair of finite numbers with `min < max`;
  fixes the y-axis range.
- Rendering: the Desktop renderer does **not** use host `ui.chart` for now
  (intentional, for compatibility). Every chart kind (`line`/`bar`/`sparkline`)
  renders with a native primitive bar view built from `ui.row`/`ui.box`/
  `ui.text`: one row per label with a scaled bar and value, up to 12 rows with
  longer series evenly sampled (and a `Showing N of M points` hint when
  sampled), the **first series** only (multi-series charts show a note naming
  the plotted series), negative values in the danger color, and the optional
  `range` honored when set. `horizontal` and `height` are accepted by the
  schema but have no effect in the native view.

### 3. `table` — sortable data table

```json
{
  "type": "table",
  "title": "Slowest endpoints",
  "columns": [
    { "key": "endpoint", "label": "Endpoint", "align": "left", "mono": true },
    { "key": "ms", "label": "p95 (ms)", "align": "right" }
  ],
  "rows": [
    { "endpoint": "/api/search", "ms": 412 },
    { "endpoint": "/api/feed", "ms": 208 }
  ],
  "compact": false
}
```

- `columns`: 1..12 entries. Each column: `key` (string, required, ≤ 64 chars),
  `label` (string, required, ≤ 120 chars), optional `align` (`"left"` |
  `"center"` | `"right"`, default `"left"`), optional `mono` boolean.
- `rows`: 0..200 objects. Each cell value must be a primitive: `string` (≤ 500
  chars), finite `number`, `boolean`, or `null`. The renderer normalizes cells:
  `null`/missing keys become empty cells, and nested objects/arrays or
  non-finite numbers become `—`.
- `compact`: optional boolean (dense row spacing).
- Rendering: the renderer maps columns to host `ui.table` columns (`title =
  label`, `align` mapped to `"start" | "center" | "end"`, `mono`, `sortable:
  true`, `stickyHeader: true`) and makes rows sortable by clicking a header.
  Sorting is a client-side interaction: the renderer calls the host `onSort`
  callback (`{ key, dir }`), updates its controlled `sortKey`/`sortDir` state
  and re-sorts a copy of the rows (numbers numerically, booleans false<true,
  strings locale-aware numeric, empty/`null`/missing last; descending inverts
  the non-empty order). Rows in the JSON keep their authored order; sorting
  never mutates the stored report (the rendered rows are fresh copies).

### 4. `progress` — progress bars

```json
{
  "type": "progress",
  "title": "Migration progress",
  "items": [
    { "label": "Tests ported", "value": 0.72, "detail": "18 of 25 files" }
  ]
}
```

- `items`: 1..12 entries.
- `label`: string, required (≤ 120 chars).
- `value`: finite number in `0..1` (clamped; values outside the range are
  clamped to 0 or 1).
- `detail`: optional string (≤ 160 chars).

### 5. `callout` — highlighted note

```json
{
  "type": "callout",
  "tone": "warning",
  "title": "Heads up",
  "text": "The nightly job did not run; numbers are from the previous day."
}
```

- `tone`: optional `"info"` | `"success"` | `"warning"` | `"danger"` (default `"info"`).
- `title`: optional string (≤ 160 chars).
- `text`: required string (≤ 2000 chars), rendered as markdown text.

### 6. `tabs` — tabbed sections

```json
{
  "type": "tabs",
  "tabs": [
    {
      "id": "overview",
      "label": "Overview",
      "components": [{ "type": "callout", "text": "All systems healthy." }]
    },
    {
      "id": "errors",
      "label": "Errors",
      "components": []
    }
  ]
}
```

- No component-level `title`: tabs are titled by their own `label`s.
- `tabs`: 1..12 entries. Each tab: `id` (string, required, unique within the
  tab set, ≤ 64 chars), `label` (string, required, ≤ 80 chars), optional
  `badge` is **not** part of the protocol (renderer does not emit one),
  `components`: 0..20 components (empty arrays or missing/invalid components
  are allowed and render a muted "Nothing in this tab." line).
- Tab contents may use any component except `tabs` (no nested tabs).
- Interaction: clicking a tab sets the active `value` passed to host `ui.tabs`
  (`onChange` carries the tab id in `event.value`) and renders that tab's
  components in the panel below. The first tab is active by default; state is
  remembered per report + component path.

### 7. `details` — collapsible section

```json
{
  "type": "details",
  "label": "Raw per-file results",
  "open": false,
  "components": [
    {
      "type": "table",
      "columns": [{ "key": "file", "label": "File", "mono": true }],
      "rows": [{ "file": "src/bot/prompt.ts" }]
    }
  ]
}
```

- `label`: required string (≤ 160 chars).
- `open`: optional boolean (initial expanded state; default `false`).
- `components`: 0..20 components, same rules as a tab body (no `tabs`; empty
  arrays are allowed).
- Nesting: `details` inside `details` is allowed to a **maximum depth of 2**
  (a top-level `details` may contain another `details`); deeper nesting is
  dropped by the parser and renderer. Components inside `details` may not be
  `tabs`.
- Interaction: host `ui.collapsible` with controlled `open` state toggled on
  click (`onToggle` carries `event.open`); state is remembered per report +
  component path.

### Nesting summary

- Top level: any component, 1..40 entries.
- `tabs` body and `details` body: any component except `tabs`, 0..20 entries.
- `details` depth: at most 2 levels. Parser and renderer drop components nested
  deeper.

## Interaction plan

The chat renderer is registered with
`ctx.AddCodeBlock({ id: "ovin-report", languages: ["ovin-report"], render })`.
When the host invokes it (Desktop builds with PR #74193; see the status note
above), it parses `props.code` with the data-only parser and returns `null` when
the block is incomplete or invalid — invalid JSON, wrong `version`, missing/empty
`title`, or no valid `components` — so the host keeps showing the raw
highlighted code while the reply streams. As soon as the complete JSON is
present, the card renders even if trailing prose is still streaming. It never
throws and never renders HTML/JS.

**Error and fallback behavior:**

- Invalid or incomplete JSON (parse failure) returns `null`; the host keeps the
  raw highlighted code block. This is the normal streaming path.
- Render errors (exceptions while building the card, or while evaluating the
  memoized card) do **not** silently return `null`: the block shows a compact
  visible diagnostic card — **Report render failed** plus the error message —
  and logs the exception with `console.error` (best effort, guarded).
- A component that throws while rendering no longer vanishes: it renders an
  inline danger line `Could not render <type>: <message>` in its place (and is
  logged). `null` components (unknown/invalid types dropped by the parser) are
  still skipped.
- A `chart` component always renders with the native primitive bar view
  (`ui.row`/`ui.box`/`ui.text`); host `ui.chart` is intentionally not used for
  now, for compatibility.

- **Header** — a small `window-analytics` icon, the report `title`, optional
  `subtitle`, and an **"Open in panel"** button that stores the report and opens
  the `Reports` panel.
- **Summary** — `summary` rendered with host `ui.markdown` (`source` field).
- **Body** — top-level components, in order, inside a card
  (`surface-1` fill, `border-base`, radius 10, pad 12, gap 8):
  - `metrics` → wrapping row of tiles (label, value, optional detail; tone
    mapped to `text-strong` / `status-success` / `status-warning` /
    `status-danger`).
  - `chart` → native primitive bar view (`ui.row`/`ui.box`/`ui.text`), one row
    per label (up to 12 rows, evenly sampled with a `Showing N of M points`
    hint), scaled to the value range, value labels, negative values in the
    danger color, first series only (with a note naming it for multi-series
    charts). Host `ui.chart` is intentionally not used for now, for
    compatibility; there is no hover readout.
  - `table` → host `ui.table` with all columns sortable (`stickyHeader: true`).
    Header clicks arrive via `onSort` as `{ key, dir }`; the renderer updates
    its controlled `sortKey`/`sortDir` for that report + component path and
    re-sorts a copy of the rows (numbers numerically, booleans false<true,
    strings locale-aware numeric, empty/missing last; descending inverts).
  - `progress` → one host `ui.progressBar` per item (`value = value * 100`,
    `max: 100`) with label, percent and detail.
  - `callout` → toned box (`status-info-bg`, `status-success-bg`,
    `status-warning-bg`, `status-danger-bg`; icons `info`, `circle-check`,
    `warning`, `circle-x`) with optional title and `ui.markdown` text.
  - `tabs` → host `ui.tabs` (`items`, controlled `value`, `onChange` reads
    `event.value`) plus the active tab's components; defaults to the first
    tab and falls back to the first tab when the remembered id is gone. Empty
    tabs show "Nothing in this tab.".
  - `details` → host `ui.collapsible` (`title = label`, controlled `open`,
    `onToggle` reads `event.open`) wrapping its components; nesting deeper
    than 2 is dropped.
- **Chat preview** — shows the header, summary and the **first 3 top-level
  components**, then (when more exist) a muted `+N more sections` line and a
  **"See full report"** button. Both buttons store the report, select it for
  the session and open the `Reports` panel.
- **Code block action** — `ctx.AddCodeBlockAction({ id: "open-report",
  languages: ["ovin-report"], icon: "window-analytics", title: "Open report in
  panel", order: 1 })`: parses the block; when the complete valid JSON is
  present (even while streaming) it stores/selects the report and opens the
  `Reports` panel; incomplete or invalid blocks are ignored.
- **Interaction state** — kept in the window setup closure as maps keyed
  `r:<reportId>:<component path>` (table sort, active tab, details open)
  plus the selected report id per session; every handler
  updates its map and fires the plugin `changed` signal so the UI refreshes
  (maps are pruned at 500 entries).
- **`Reports` panel** — registered with `ctx.AddPanel({ id: "reports",
  title: "Reports", description: "Full reports from your bots", icon:
  "window-analytics", width: 560 })` (non-transient) and opened in session
  routes via `Layout.OpenPanel("reports")`. It renders the **whole** report
  (all top-level components, full tables, all tabs). When the session has
  several stored reports, a small `ui.tabs` picker switches between them
  (titles truncated to 28 chars); with none it shows an empty state: "No
  reports yet. When a bot posts an `ovin-report` block in chat, open it here
  to see the full report." Memoized on `changed.Version()`,
  `reportsStore.Version()`, session id, selected id and width.

## Storage and navigation plan

Implemented in `gui/init.ts` on the Desktop plugin contract 1.22:

- **Store** — the plugin `Store` service holds one global plain JSON array
  under the key `opencode-bot.reports` (type
  `{ id, sessionId, title, report, createdAt, updatedAt }[]`); both halves and
  every window share the same value. `reportsStore.Changed` is connected to the
  UI `changed` signal, and `reportsStore.Version()` is part of the panel memo
  version so the panel updates across windows.
- **ID / dedupe** — `id = "r_" + <16-hex deterministic hash of
  "${sessionId}\n${code}">`, so opening the same block in the same session
  upserts the entry (preserves `createdAt`, updates `updatedAt`, `title` and
  the normalized `report`) and moves it to the top.
- **Cap** — at most **40** stored reports in total; when exceeded the oldest
  `updatedAt` entries are dropped. Reading filters to the session's entries
  (or all entries if the panel receives no session id) sorted newest
  `updatedAt` first.
- **Selection** — opening a report selects its id for that session; the panel
  uses the selected report or falls back to the newest one when the id is not
  present.
- **Navigation** — `openReportsPanel` requires a session route and calls
  `Layout.OpenPanel("reports")`; on other routes or when the call throws it
  shows a `Toast.Error("Could not open Reports", …)`. The command palette
  entry is `ctx.AddCommand({ id: "reports", title: "Bots: Open reports",
  description: "View full reports from your bots", group: "Bots",
  requiresSession: true })` (no slash command).
- The panel renders the full report with the same component renderer as the
  chat preview.

## Safety and compatibility

- **Data only**: no HTML, no scripts, no styles, no external URLs, no image
  sources. Every string is rendered as text or host markdown; the renderer
  never injects raw HTML and never `eval`s anything.
- **Clamp and drop**: string lengths, item/row/series counts, heights, ranges
  and progress values are validated/clamped; unknown types and invalid
  components are skipped rather than failing the whole report. An incomplete or
  invalid block (or a top-level validation failure) returns `null` so the raw
  fence stays visible; a complete valid block renders even while the reply is
  still streaming.
- **No secrets**: bots must keep secrets and private data out of reports (or
  wrap fragments in `<private>` as usual); the JSON fence is plain chat
  content.
- **Requires Desktop GUI with plugin contract 1.22 and `@opencode/plugin` 2.6.x
  types** (`CodeBlockSpec` renderers, `ui.table`, `ui.tabs`, `ui.collapsible`,
  `ui.progressBar`, `ui.markdown`). Host `ui.chart` is intentionally not used
  for now, for compatibility.
- **Graceful fallback**: CLI, TUI, current Desktop stable (custom
  `AddCodeBlock` renderers are not invoked until PR #74193 ships) and older
  Desktop clients render the fenced JSON block as highlighted code. Reports are
  written to be readable that way. In Desktop builds that invoke the renderer,
  render failures surface as visible diagnostics (see Interaction plan), and
  charts are always drawn with native primitive bars.
- **No external dependencies**: the protocol is plain JSON; parsing, sorting
  and validation use only built-in JS features.
- **Verification**: `gui/init.ts` is typechecked against Desktop 2.6.6 GUI
  types and smoke-tested against a mocked host; live Desktop rendering requires
  a real OpenCode Desktop 2.6.x+ install.

## Examples

### (a) Quick answer — chart + metrics + callout

````markdown
```ovin-report
{
  "version": 1,
  "title": "Weekly build health",
  "subtitle": "CI runs on main, last 7 days",
  "summary": "Pass rate improved to **96%** after the flaky test fix.",
  "components": [
    {
      "type": "metrics",
      "items": [
        { "label": "Pass rate", "value": "96%", "detail": "+4 pts vs last week", "tone": "positive" },
        { "label": "Avg duration", "value": "4m 12s", "detail": "down from 5m 30s", "tone": "neutral" },
        { "label": "Flaky failures", "value": 2, "tone": "warning" }
      ]
    },
    {
      "type": "chart",
      "title": "Pass rate per day",
      "chart": "bar",
      "labels": ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      "series": [
        { "name": "Pass rate (%)", "values": [92, 94, 95, 93, 97, 96, 96] }
      ],
      "height": 220,
      "range": [80, 100]
    },
    {
      "type": "callout",
      "tone": "warning",
      "title": "Still flaky",
      "text": "`test/engine.test.ts` failed twice on Thursday. Tracked as a follow-up."
    }
  ]
}
```
````

### (b) Full report — tabs with table, details and progress

````markdown
```ovin-report
{
  "version": 1,
  "title": "Dependency audit",
  "subtitle": "opencode-bot workspace, 2026-12-20",
  "summary": "Scanned 42 packages. 3 patches recommended, 0 critical advisories.",
  "components": [
    {
      "type": "metrics",
      "items": [
        { "label": "Packages", "value": 42 },
        { "label": "Outdated", "value": 9, "tone": "warning" },
        { "label": "Critical", "value": 0, "tone": "positive" }
      ]
    },
    {
      "type": "tabs",
      "tabs": [
        {
          "id": "updates",
          "label": "Updates",
          "components": [
            {
              "type": "table",
              "title": "Patches to apply",
              "columns": [
                { "key": "name", "label": "Package", "mono": true },
                { "key": "current", "label": "Current", "mono": true },
                { "key": "wanted", "label": "Wanted", "mono": true },
                { "key": "major", "label": "Major?", "align": "center" }
              ],
              "rows": [
                { "name": "vitest", "current": "3.1.0", "wanted": "3.1.4", "major": false },
                { "name": "typescript", "current": "5.8.2", "wanted": "5.9.1", "major": false },
                { "name": "eslint", "current": "9.22.0", "wanted": "10.0.0", "major": true }
              ],
              "compact": true
            },
            {
              "type": "details",
              "label": "Audit command output",
              "open": false,
              "components": [
                {
                  "type": "callout",
                  "tone": "info",
                  "text": "Ran `npm outdated --json` and `npm audit --json`; 0 high/critical findings."
                }
              ]
            }
          ]
        },
        {
          "id": "coverage",
          "label": "Test coverage",
          "components": [
            {
              "type": "progress",
              "title": "Coverage by area",
              "items": [
                { "label": "src/bot", "value": 0.88, "detail": "88%" },
                { "label": "gui", "value": 0.64, "detail": "64%" }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```
````
