# Native UI outlines (`ui`) for bot replies

OpenCode Desktop renders a fenced code block whose language is `ui` as a native
**Rune outline** — real frames, rows, key-value facts, status rows, chips and
controls — instead of a raw code block. This is the in-chat visual path for
bots: it needs **no plugin registration** and works in current Desktop stable
builds (verified against Desktop 2.6.4, built-in `rune-ui` renderer).

> **Responsive component system (recommended for bots):**
> [`ui-components.md`](ui-components.md) defines the standard card recipes built
> from these parts — SummaryCard, MetricGrid, BarChartCard,
> ProgressCard/ProgressList, StatusList, DataTableCard, ComparisonCard,
> CalloutCard, TimelineCard/ChecklistCard, ControlsCard and composite
> dashboards — with their narrow-width behavior and validated templates.
> `src/bot/prompt.ts` carries a compact version for bots; this file is the raw
> grammar and parts reference.

## Why `ui` instead of inline `ovin-report` today

Current Desktop stable builds (2.6.4–2.6.6, and the `v2.6.7` release tag) only
consult plugin `AddCodeBlock` renderers for the literal language `ui`; an
`ovin-report` fence is shown as highlighted code with an **Open report in
panel** hover action. The host fix is upstream issue **#74182**, fixed by
**PR #74193** (merged to dev after 2.6.6) and not yet present in a released or
tagged build.

So the split for bots is:

| Need | Fence | Renders today |
|---|---|---|
| Charts, KPI/status cards, table-like summaries, interactive-looking panels in chat | `ui` (native Rune outline) | Yes — rendered natively by Desktop, no plugin involved |
| Full stored report in the Desktop **Reports** panel | `ovin-report` JSON (see [`reports.md`](reports.md)) | Panel and hover action work; inline `AddCodeBlock` rendering waits for Desktop with PR #74193 |

Do not emit both fences for the same content. Use `ui` for normal chat visuals
and keep `ovin-report` only when a full report in the Reports panel is needed.

## Quick example

````markdown
```ui
box CI health · main
  kv Pass rate: {done} 96% · +4 pts
  kv Flaky tests: {risk} 2 · test/engine.test.ts
  kv Avg duration: {working} 4m 12s · down from 5m 30s
  rule
  item {done} Unit suite · 214 passed
  item {working} Release notes · draft
  item {proposal} Review · 2 approvals pending
  chips next: release, docs, follow-up
```
````

## Rules and limits

- Every non-blank line begins with a **part name** from the catalog below.
- Indent children **2 spaces per level** (spaces only, never tabs; the first
  line is unindented).
- Limits: at most **120 lines** per outline, **32 words** on one line, and
  **4 nested container frames**.
- Never invent part names, pixel sizes or hex colours. Colour comes only from
  `{tone}` words.
- `text` is a single line of inline Markdown; Unicode block glyphs work, which
  is how you draw charts without a chart part.
- There is **no chart part and no table part**. Approximate charts with `box` +
  `text` rows containing Unicode bars (`█`/`░`), and tables with `kv`, `item`
  or `text` rows (or a `row` of `col`s).
- Keep outlines compact and legible. The same data must still read sensibly as
  plain text in clients or contexts that do not render outlines.
- Use ` · ` only where a detail slot is drawn: `item`, `kv` (and
  `box`/`screen`/`phone` titles, which draw the whole line). In `text`, `title`,
  `toggle`, `button`, `field` and `from`, Desktop 2.6.4 parses ` · ` as an unused
  detail slot and drops everything after it; use `;`, `—`, `:` or parentheses.
- Controls (`toggle`, `button`, `field`) are visual outline widgets only; an
  outline does not execute actions or store state.

## Tone words

Use these words inside `{...}`; they map to semantic colours without hex codes:

| Group | Colour | Tone words |
|---|---|---|
| Done | green | `{done}`, `{ship}`, `{merged}`, `{after}`, `{works}`, `{pass}`, `{fixed}`, `{live}`, `{landed}`, `{built}`, `{ok}`, `{yes}`, `{on}` |
| Risk | red | `{risk}`, `{blocked}`, `{broken}`, `{bug}`, `{fail}`, `{error}`, `{warning}`, `{danger}`, `{revert}`, `{no}` |
| Proposal | amber | `{proposal}`, `{hold}`, `{draft}`, `{plan}`, `{next}`, `{pending}`, `{waiting}`, `{todo}`, `{review}`, `{decide}` |
| Working | neutral progress | `{working}`, `{running}`, `{building}` |
| Accent | highlight | `{accent}`, `{primary}`, `{pick}`, `{recommended}` |

## Parts catalog

Complete catalog of the 18 native parts. `[Title]` / `[Placeholder]` / `[· detail]`
mark optional text; `{tone}` / `{on|off}` / `{primary}` choose a keyword, not
literal punctuation.

| Syntax | Children | Draws |
|---|---|---|
| `row` | any part | kids side by side; stacks on a narrow screen |
| `col` | any part | kids stacked, as one column of a row |
| `box [Title]` | any part | a quiet filled frame, its title a faint label |
| `screen [Title]` | any part | a desktop window around its kids |
| `phone [Title]` | any part | an iPhone-shaped frame around its kids |
| `arrow` | none | points from the kid before to the next |
| `title Words` | none | a short heading inside a frame |
| `text Words` | none | a sentence; Markdown, PRs and cards draw as chips |
| `item [{tone}] Label [· detail]` | none | a row with a status mark and a quiet detail |
| `kv Label: [{tone}] value [· detail]` | none | a label and its value, ruled like facts |
| `say Who [{how}]: words` | only `tools` | a chat line: you on the right, others left |
| `tools a, b` | none | the tools the chat line above used |
| `from Name` | none | who a phone thread is from, as its header |
| `toggle {on\|off} Label` | none | a switch, right-aligned beside its label |
| `button [{primary}] Label` | none | a pill button |
| `field [Placeholder]` | none | a text field with its placeholder |
| `chips a, b, c` | none | small labels in a row |
| `rule` | none | a hairline between kids |

## Patterns and validated examples

For standard responsive cards, prefer the component recipes in
[`ui-components.md`](ui-components.md); the examples below show the raw part
patterns they build on. Every `ui` block in this document passes
`opencode --check-ui <file>` (exit `0`). Data in examples is illustrative;
bots must use real data from the work they did.

### Metrics and status card

Use `box` with `kv` facts for headline numbers and `item` rows for a checklist:

```ui
box CI health · main
  kv Pass rate: {done} 96% · +4 pts
  kv Flaky tests: {risk} 2 · test/engine.test.ts
  kv Avg duration: {working} 4m 12s · down from 5m 30s
  rule
  item {done} Unit suite · 214 passed
  item {working} Release notes · draft
  item {proposal} Review · 2 approvals pending
  chips next: release, docs, follow-up
```

### Bar chart with Unicode blocks

There is no chart part. Draw the bars in `text` rows with `█` (filled) and `░`
(empty), plus the label and value. Scale lengths to the same maximum so bars
are comparable, and state the unit in the title or a `kv` row:

```ui
box p95 latency · ms
  text POST /api/chat  ██████████  412
  text GET  /api/feed  ██████░░░░  208
  text GET  /api/users ███░░░░░░░   96
  rule
  kv Fastest: {done} GET /api/users · 96 ms
  kv Target: {proposal} under 250 ms · 2 of 3 routes
```

### Table-like layout

There is no table part. Use one `kv` or `item` line per row, repeating the
row label, or use `row` + `col` for a true column grid:

```ui
box Slowest endpoints · p95
  kv POST /api/chat: {risk} 412 ms · 1,204 calls
  kv GET /api/feed: {proposal} 208 ms · 3,480 calls
  kv GET /api/users: {done} 96 ms · 512 calls
  rule
  text Sorted by p95; **POST /api/chat** is the only route over the 250 ms target.
```

### `row` / `col` layout

`row` puts children side by side (and stacks them on narrow screens); `col`
stacks children as one column. `arrow` points from the previous child to the
next:

```ui
row
  box Before
    title Single fence
    text One report grammar
    kv Status: {done} shipped
  arrow
  box After
    title Native outline
    text Renders on Desktop 2.6.4
    kv Status: {working} rolling out
```

### Interactive-looking controls

Controls are outline parts rendered by the host — the outline itself does not
execute actions or persist state. Use them for mockups or to show settings and
state:

```ui
screen Settings · notifications
  title Delivery
  toggle {on} Instant messages
  toggle {off} Weekly digest
  field Search bots
  chips active, busy, failed
  rule
  button {primary} Save
  button Cancel
```

`say` lines render like a chat thread and may contain a `tools` child:

```ui
screen Bot chat
  say You: run the checks
  say Ovin {voice}: done.
    tools bash, read
  chips 4 passed, 0 failed
```

## Validating outlines

The installed Desktop binary ships the same parser/renderer as the app. Check
a standalone outline (exit `0` when clean; `1` with line diagnostics and
suggestions when invalid):

```sh
opencode --check-ui /tmp/outline.ui
```

(`opencode-desktop --check-ui` works too; in this workspace the installed
Desktop binary is `/home/cisco/.local/opt/opencode-desktop/2.6.4/usr/bin/opencode`.)

Pipe a fenced reply on stdin:

```sh
opencode --check-ui - < reply.md
```

The full built-in skill text is available from:

```sh
opencode --ui-skill
```

## Bot prompt guidance

The shared `bot` agent prompt (`src/bot/prompt.ts`) teaches bots to:

1. Emit a fenced `ui` block when a chart, KPI/status card, table-like summary
   or interactive-looking panel helps an answer in OpenCode Desktop.
2. Compose the responsive component system in
   [`ui-components.md`](ui-components.md): SummaryCard, MetricGrid (2–3 metric
   boxes per row, stacks narrow), BarChartCard (Unicode bars <= 10 cells, no
   padded columns), Progress/Status/DataTable/Comparison/Callout/Timeline/
   Controls cards and composite dashboards.
3. Follow the grammar: part names first, 2-space indentation, 120-line / 32-word
   / 4-frame limits, tone words only, and no invented parts.
4. Approximate charts with `text` rows and Unicode blocks, and tables with
   `kv`/`item`/`text` rows — never padded ASCII tables.
5. Use real data from the actual work — never invent numbers, labels or series
   — and keep secrets and private data out of cards.
6. Treat `ovin-report` as the full stored-report protocol for the Reports
   panel only, not as the normal in-chat chart mechanism, and never duplicate
   the same output in both fences.
