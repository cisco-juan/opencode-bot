# Responsive `ui` component system for bot cards

Native `ui` outlines (`docs/rune-ui.md`) are a small layout grammar, not a charting or widget library.
This document defines the standard **component recipes** bots compose for chat cards so every card is
responsive by construction: summary cards, metric grids, bar/progress rows, status lists, table
substitutes, comparisons, callouts, timelines and controls.

- Full reference (this file): when to use each component, what the native host does at narrow
  widths, and copy-paste validated templates.
- Compact version for bots: `src/bot/prompt.ts` teaches the component names, construction patterns
  and responsive rules. Bots only receive the prompt; keep the two in sync when adding a component.
- Raw part grammar, catalog, tone words and limits: [`rune-ui.md`](rune-ui.md).

Every `ui` block in this document is validated with the installed Desktop 2.6.4 binary
(`opencode --check-ui`; exit `0`). Example data is illustrative: **bots must use real data from the
work they did**, never invented numbers or series, and must never put secrets or private data in a
card.

## Design principles

- **Compose standard components.** Use the recipes below (and only the 18 native parts) instead of
  inventing a bespoke layout for every reply. A bot answer picks the component that matches the
  data and fills it with real values.
- **Responsive by construction, not by pixel tuning.** There are no pixel sizes, widths or hex
  colours in the grammar. Use `row` of 2–3 short metric blocks and `kv`/`item`/`text` rows; Rune
  decides side-by-side vs stacked and handles wrapping. Never fake columns with spaces.
- **Rows are for 2–3 short panes, never 4+.** On wide columns a `row` lays panes side by side; on
  narrow panes it stacks them. Long labels or sentences raise a pane's minimum width and cause an
  earlier stack, so keep each pane short.
- **Facts use `kv`, states use `item`.** `kv Label: value · detail` is the table/record primitive;
  `item {tone} Label · detail` is the status/checklist primitive; `text` is for sentences and
  inline Markdown. There is **no table part** and **no chart part**.
- **No padded ASCII tables or ASCII chart axes.** Spaces collapse/reflow on narrow widths, break
  copy/screen-reader output and look like code. Use `kv`/`item` rows, a `row` of `box`/`col`, and
  Unicode block bars in `text`.
- **Short text everywhere.** Labels 1–3 words, `kv` labels as short as possible (they truncate
  side by side), bar rows `Label ██████░░ 208` with at most **10 cells** per bar, short `item`
  details. Sentences and details wrap; long unbroken tokens cannot.
- **One outline, one card or coherent dashboard.** The 120-line limit holds one visual, not a
  series of unrelated cards. Put prose between outlines when an answer needs several visuals.
- **Tone words only.** No hex colours, no sizes, no invented parts. Use `{done}`, `{risk}`,
  `{proposal}`, `{working}`, `{accent}` (plus the synonyms in `docs/rune-ui.md`).
- **Keep plain text readable.** Copying a selection or viewing the reply where outlines are not
  rendered shows the indented source lines; keep each line meaningful on its own.

## Rules and limits

- Fence language is exactly `ui`: ```` ```ui ```` … ```` ``` ````. Surround it with normal Markdown
  prose as needed.
- Every non-blank line begins with a part name from the catalog; the first line is unindented.
- Indent child lines **2 spaces per level** (spaces only, never tabs).
- **120 lines** max per outline, **32 words** on any one line, **4 nested container frames** max.
  Containers are `row`, `col`, `box`, `screen`, `phone`; every container along a chain counts
  (for example `box > row > box > col` is 4 and valid; a fifth container inside is not). Leaves
  (`title`, `text`, `item`, `kv`, `chips`, `rule`, `arrow`, `toggle`, `button`, `field`, `say`,
  `tools`, `from`) do not count. A top-level `box` with a `row` of metric `box`es is depth 3.
- Allowed parts: `row`, `col`, `box [Title]`, `screen [Title]`, `phone [Title]`, `arrow`,
  `title Words`, `text Words`, `item [{tone}] Label [· detail]`,
  `kv Label: [{tone}] value [· detail]`, `say Who [{how}]: words` (children: `tools a, b` only),
  `from Name`, `toggle {on|off} Label`, `button [{primary}] Label`, `field [Placeholder]`,
  `chips a, b, c`, `rule`. `[Title]`, `[Placeholder]`, `[· detail]` and `[{tone}]` are optional
  slots; `{on|off}`, `{primary}` and `{tone}` are keywords, not literal punctuation.
- Tone groups (use these words inside `{...}` at the documented slot):
  - **Done / green:** `{done}`, `{ship}`, `{merged}`, `{after}`, `{works}`, `{pass}`, `{fixed}`,
    `{live}`, `{landed}`, `{built}`, `{ok}`, `{yes}`, `{on}`
  - **Risk / red:** `{risk}`, `{blocked}`, `{broken}`, `{bug}`, `{fail}`, `{error}`, `{warning}`,
    `{danger}`, `{revert}`, `{no}`
  - **Proposal / amber:** `{proposal}`, `{hold}`, `{draft}`, `{plan}`, `{next}`, `{pending}`,
    `{waiting}`, `{todo}`, `{review}`, `{decide}`
  - **Working:** `{working}`, `{running}`, `{building}`
  - **Accent:** `{accent}`, `{primary}`, `{pick}`, `{recommended}`
- `toggle` takes only `{on}` or `{off}`. `button` takes optional `{primary}` (accent pill; use
  one primary per card). `say` takes optional `{voice}`/`{how}` metadata; `tools` is its only
  child.
- Syntax notes: `item` splits ` · ` into its quiet detail; `kv` splits at the first `:` for the
  label, then ` · ` for its quiet detail (detail may keep further dots). `box`/`screen`/`phone`
  titles draw the whole line including ` · `. Avoid ` · ` in `text`, `title`, `toggle`, `button`,
  `field` and `from`: Desktop 2.6.4 parses it as an unused detail slot and drops the words after
  it, so use `;`, `—`, `:` or parentheses there. `say`, `chips` and `tools` do not split on ` · `.
  `chips` splits on commas (no commas inside a chip). `kv` labels, details, chips, box/screen
  titles and button/field labels are plain text; `text`, `title`, `item`/`kv` values, `toggle`
  labels and `say` words support inline Markdown (backticks, bold, links, PR/card refs, Unicode
  glyphs).

## How the host makes components responsive (Desktop 2.6.4)

Grounded in the v2.6.4 `rune-parts` / `session-view` source:

- **Timeline width:** an outline lays out in the timeline's content column, clamped narrower in
  a narrow window/pane (`session-view/src/genui/mod.rs`). `box` and the quiet panel for loose
  top-level lines add 10 pt padding on each side; `phone` is capped at 250 pt.
- **`row` (flow layout):** `rune-parts/src/view/flow.rs` plans each pane with a minimum floor of
  **96 pt** (raised to its widest word, and raised in 4 pt steps while any sentence would wrap
  past **2 lines**), a natural want capped at **320 pt** (phone 250 pt), 6 pt gaps and 12 pt
  arrows. If the sum of pane floors exceeds the room, **the whole row stacks into a column** and
  arrows point down. Two short panes need roughly 198 pt to stay side by side; three need roughly
  300 pt; longer words/sentences raise those thresholds. Side by side, panes equalize height.
  The 320 pt cap applies only to a pane's **want**, not its maximum: non-phone panes have
  `max = f32::INFINITY` in `Pane`, so when all wants fit, `plan_row` spreads all spare room
  across the panes (a `phone` stays capped at 250 pt; e.g. in the Wide 952 pt column two short
  non-phone panes become ≈473 pt each). This is why 2–3 short metric boxes stay legible side by
  side; avoid 4+ columns (each pane gets cramped and may stack).
- **`kv` (fact rows):** at available width **>= 480 pt** (`NARROW` in `view.rs`) the label sits
  beside the value in a column `clamp(22% of width, 64, 120) pt` plus a 12 pt gap; the label is
  single-line and **truncates** with an ellipsis. Below **480 pt** the label moves **above** the
  value and wraps. Pane `want` is capped at 320 pt, but pane width is not: once wants fit, spare
  room is spread across non-phone panes. In a 2–3 box MetricGrid each box's inner width is
  `pane − 20 pt` padding, at most ≈453 pt even in the Wide 952 pt column (two panes ≈473 pt),
  still below 480 pt, so `kv` in the grid stays label-above-value. A broader row pane can exceed
  480 pt (for example a `phone` capped at 250 pt plus a `box` in the Wide column gives the box
  pane ≈696 pt, inner ≈676 pt), and `kv` there sits side by side. The optional `· detail` sits
  beside the value when it fits and wraps onto its own line under it otherwise. Consecutive `kv`
  lines automatically get a hairline rule between them.
- **`item` (status rows):** a 7 pt tone mark (or 4 pt muted dot without a tone) sits at the
  start; label words and the optional `· detail` sit on one line when they fit, otherwise the
  detail wraps underneath. Labels and details wrap; adjacent `item` rows use tighter spacing.
- **`title` / `text`:** wrap at word boundaries; inline Markdown renders through the reply's
  Markdown style and Unicode glyphs draw as text. A bar token (`█████░░░░░`) is one unbreakable
  word, so keep it <= 10 cells and keep the rest of the line short. Long unbroken URLs/paths in a
  label/bar line can overflow or force awkward wraps.
- **`chips`:** a flex-wrap row of small mono labels, split on commas, with no internal wrapping or
  truncation. Keep each chip 1–3 words; the row wraps onto more lines as width shrinks.
- **`toggle`:** the label column grows and wraps while the 30×18 track stays fixed at the right;
  `{on}` fills the track green, `{off}` leaves it quiet. **`field`:** full width, 30 pt high;
  its placeholder is single-line and truncates. **`button`:** a pill sized to its label; the label
  does not wrap, so keep it to 1–3 words. **`screen`:** the desktop top-bar title truncates.
- **Container frames:** nested count is enforced by the checker (`rune-parts/src/check.rs`); keep
  grids to `box > row > box` (3) or `row > col > box` (3). A fourth container is the limit.
- **Controls are visual only:** `toggle`, `button`, `field`, `chips` draw an interface mockup; an
  outline cannot execute actions or store state. Use them for settings/status mockups only, and
  never promise that a drawn button will do something.

## Component catalog

Component → native parts → responsive behavior:

| Component | Native parts | Responsive behavior |
|---|---|---|
| SummaryCard / PageHeader | `box`, `title`, `text`, `chips`, `rule`, `kv` | box padding fixed; title/text wrap; chips wrap; `kv` stacks below 480 pt |
| MetricGrid | `row` > 2–3 `box` (`title`, `kv`, `text`) | side by side while pane floors fit, else stacks; `kv` label above value in panes |
| BarChartCard | `box`, `title`, `text`, `rule`, `kv`, `chips` | `text` rows wrap at spaces; keep bars <= 10 cells; `kv`/chips adapt |
| ProgressCard / ProgressList | `box`, `title`, `text`, `kv`, `rule`, `chips` | bar/percent rows wrap cleanly; `kv` stacks below 480 pt |
| StatusList | `box`, `title`, `text`, `rule`, `item`, `chips` | item detail moves under label when narrow; chips wrap |
| DataTableCard | `box`, `title`, `text`, `rule`, `kv`, `chips` | `kv` label truncates wide / stacks narrow; detail wraps under |
| ComparisonCard | `row`, 2 `box`/`col`, `arrow`, `title`/`text`/`kv`/`item` | sides fit or stack with the arrow pointing down |
| CalloutCard / InsightCard | `box`, `item`, `text`, `kv`, `chips` | headline mark stays aligned; text and chips wrap |
| TimelineCard / ChecklistCard | `box`, `item`, `chips` | item rows and details wrap; order stays visible |
| ControlsCard | `box`/`screen`, `toggle`, `field`, `chips`, `button`, `rule` | labels wrap, field fills width, buttons keep short labels |
| DashboardCard | `box` + `row` + metric/panel `box`es (depth 3) | each row stacks independently at narrow widths |

### 1. SummaryCard / PageHeader

**When:** open a card or answer with context: title, one-line takeaway, metadata chips and the key
fact(s). Use as the header of a summary or as the opener of a composite dashboard.

**Responsive:** `box` is full width with fixed 10 pt padding; box title, `title` and `text` wrap;
`chips` wrap; `kv` goes label-above-value under 480 pt. Keep the takeaway to one short sentence.

```ui
box Release summary · 20 Dec
  title v0.3.0 ready to ship
  text Native `ui` cards now ship with a compact responsive component kit.
  chips main, 214 tests, verified
  rule
  kv Status: {done} ready
  kv Report: {accent} docs/ui-components.md
```

### 2. MetricGrid

**When:** 2–3 headline KPIs or metrics of equal importance. Never 4+ columns, and avoid mixing
unrelated metrics in one grid.

**Responsive:** a top-level `row` of 2–3 short `box`es. Side by side while each pane fits its
floor (96 pt minimum, raised by long words or wrapping); stacks all boxes full width when the
available column is too narrow (the sum of pane floors exceeds the row) or a sentence would wrap
past two lines. Side by side, panes grow past 320 pt to share spare room (`want` is capped at
320 pt, not the pane maximum). In a 2–3 box grid each box's inner width (`pane − 20 pt` padding)
stays below 480 pt even in the Wide 952 pt column (at most ≈453 pt), so its `kv` shows its label
above its value; `title`/`text` wrap. Keep labels/values short.

```ui
row
  box Weekly
    title Pass rate
    kv 7 days: {done} 96% · +4 pts
    text Up from 92% last week.
  box Latency
    title P95 API
    kv Current: {working} 208 ms · target 250
    text 2 of 3 routes within target.
  box Quality
    title Flaky tests
    kv Open: {risk} 2 · engine suite
    text Same two tests as yesterday.
```

### 3. BarChartCard

**When:** compare a handful of values on one shared scale (no chart part exists). Use `text`
rows with Unicode blocks: `█` filled, `░` empty, **at most 10 cells per bar**, same maximum for
every row (`10 cells = max value`; fill `round(value / max × 10)` cells).

**Responsive:** each bar is a single unbreakable token on a `text` line; the line wraps at the
spaces around label/bar/value. Keep the label 1–2 words, the value 1–2 tokens and never pad
columns with multiple spaces; state units in the box title or subtitle. `rule` separates the
chart from the insight `kv`/`chips`.

```ui
box API latency · p95 ms
  title 7-day p95 latency
  text Last 24 h; same 10-cell scale; lower is better.
  text Search ██████████ 412
  text Feed █████░░░░░ 208
  text Users ██░░░░░░░░ 96
  rule
  kv Fastest: {done} Users · 96 ms
  kv Target: {proposal} 250 ms · 2 of 3 routes pass
  chips search, feed, users, p95
```

### 4. ProgressCard / ProgressList

**When:** one job's completion (`ProgressCard`) or a list of steps/services with percentages
(`ProgressList`). A percentage alone is read in the `kv`; a bar row adds quick visual comparison.

**Responsive:** bars use the same 10-cell Unicode token as BarChartCard, so each line stays one
short wrapping unit. `kv` stacks its label above the value below 480 pt and wraps the detail under
when it does not fit. Keep labels/percentages short and one item per line.

```ui
box Upload progress · model.gguf
  title 70% uploaded
  text Upload ███████░░░ 70%
  kv Sent: {working} 7.0 GB · 3.0 GB left
  kv Rate: {accent} 48 MB/s · 1 min left
  chips resumable, chunked
```

```ui
box Rollout progress
  text Auth ██████████ 100%
  text Billing ██████░░░░ 62%
  text Search ███░░░░░░░ 25%
  rule
  kv Current: {working} Billing · 3 services left
  kv Next: {proposal} Search index · starts after billing
```

### 5. StatusList

**When:** services, checks, jobs or bots with a state; one record per `item` row with a tone word.

**Responsive:** the tone mark stays left on the first line; label words and `· detail` sit beside
each other when they fit and the detail wraps under the label otherwise. Labels and details wrap.
Adjacent `item` rows are tightly spaced (no `rule` needed between them); `chips` wrap.

```ui
box Services · production
  title Service health
  text 4 services; updated 09:40 UTC
  rule
  item {done} API · 99.98% uptime
  item {working} Worker · rollout 62%
  item {risk} Search · index lag 4m
  item {proposal} Cache · drain pending
  chips us-east, 4 services, on-call
```

### 6. DataTableCard

**When:** records with fields (endpoints, deployments, tasks, comparisons across fixed fields).
There is **no table part** and no padded ASCII table: use one `kv Label: value · detail` row per
record, or `item {tone} Label · detail` for status-shaped rows, or `text` with inline Markdown
for the takeaway. A true multi-column grid is a 2–3-box `row` (see ComparisonCard), not spaces.

**Why no ASCII tables:** `text` wraps at word boundaries, so padded spaces and `|` columns lose
alignment at every narrow width; they also read poorly in copy/plain-text fallback and screen
readers, and no renderer treats them as a table. `kv` moves the label above the value below
480 pt and wraps the detail under the value when needed. In a 2–3 box grid panel (inner width at
most ≈453 pt in the Wide column) `kv` is therefore stacked; a broad row pane can still be side
by side (e.g. `phone` + `box` in Wide: box pane ≈696 pt, inner ≈676 pt > 480 pt). Put the
record's key in a short `kv` label (`Chat p95`, not a full path) and use inline Markdown in the
value (`kv` labels and details are plain text); use `text` for a sentence takeaway.

```ui
box Slowest endpoints · p95
  title Last 24 h requests
  text Target 250 ms; sorted slowest first.
  rule
  kv Chat p95: {risk} `POST /api/chat` · 412 ms · 1,204 calls
  kv Feed p95: {proposal} `GET /api/feed` · 208 ms · 3,480 calls
  kv Users p95: {done} `GET /api/users` · 96 ms · 512 calls
  rule
  text **POST /api/chat** is the only route above the 250 ms target.
  chips api, p95, 24h
```

### 7. ComparisonCard

**When:** before/after, option A vs B, old vs new, or two sides of a tradeoff. Use two sides (up
to three only if every side is very short) and a short `arrow` between them.

**Responsive:** a `row` of two `box`es (or `col`s) with an optional `arrow`. Side by side while
both panes fit within their floors and sentences wrap at most two lines; otherwise the row stacks
full width and the arrow turns downward. Keep each side to short title + text + 1–2 facts/items.

```ui
row
  box Before
    title Ad-hoc cards
    text Every reply invents its own layout.
    kv Setup: {risk} 3 steps
    kv Responsive: {risk} breaks narrow
    item {risk} Padded ASCII rows
  arrow
  box After
    title Component kit
    text Reuse standard responsive patterns.
    kv Setup: {done} 1 pattern
    kv Responsive: {done} stacks narrow
    item {done} Unicode rows
```

### 8. CalloutCard / InsightCard

**When:** one takeaway, warning, recommendation or win that deserves a short headline and a
sentence. Tone the `item` headline: `{risk}` problem/blocker, `{proposal}` next step/decision,
`{done}` win/resolution, `{working}` in progress.

**Responsive:** full-width `box`; the `item` mark stays aligned to the first line while its text
wraps; `text` wraps; optional `kv`/`chips` adapt like everywhere else. Keep one headline and one
short sentence (<= 32 words).

```ui
box Insight · cache
  item {risk} Hit rate fell to 71%
  text A deploy changed the key prefix; **roll back** or warm the new keys.
  kv Impact: {working} 18% slower p95 · 3 routes
  chips cache, deploy, rollback
```

### 9. TimelineCard / ChecklistCard

**When:** ordered stages (timeline) or done/todo items (checklist). One `item` per step, in order,
with a tone showing state; keep the label short (`1 Build`) and detail short (`214 tests passed`).

**Responsive:** identical to StatusList `item` rows: mark on the left, label/detail wrap, detail
drops under the label when narrow. `chips` wrap; no ASCII pipes or padded number columns.

```ui
box Release timeline · v0.3.0
  item {done} 1 Build · 214 tests passed
  item {done} 2 Stage · deployed 09:20 UTC
  item {working} 3 Canary · 2 of 3 nodes
  item {proposal} 4 Promote · waits on canary
  chips build, stage, canary, promote
```

```ui
box Launch checklist
  item {done} Tests · 214 passed
  item {done} Docs · rune-ui, components
  item {working} Canary · 2 of 3 nodes
  item {proposal} Announce · after promote
```

### 10. ControlsCard

**When:** show settings, a form mockup or available actions in an interface-looking card. These
are **visual outline widgets only**: `toggle`, `field`, `chips` and `button` do not execute
anything or persist state; never promise that clicking a drawn button will act.

**Responsive:** `toggle` labels grow and wrap while the 30×18 track stays fixed at the right;
`field` fills the width and truncates its placeholder; `chips` wrap as a group; `button` pills
size to their label and labels do not wrap, so keep them 1–3 words. List actions as separate
lines (they self-start) or in a short `row`; use one `{primary}` button per card.

```ui
box Settings · notifications
  title Delivery
  toggle {on} Instant messages
  toggle {off} Weekly digest
  field Search bots
  rule
  chips active, busy, failed
  button {primary} Save
  button Cancel
```

### 11. DashboardCard (composite)

**When:** one answer needs a compact overview combining several components. Keep it to one
coherent dashboard inside the 120-line outline; do not mix unrelated cards.

**Responsive:** top-level `box` with header (`title`/`text`/`chips`), then `row`s of 2–3 `box`
panels. Every chain here is `box > row > box` = 3 container frames (limit 4). Each `row` stacks
independently when narrow; `kv` is label-above-value in 2–3 box rows (inner width stays below
480 pt); bar rows wrap at spaces; `item` details wrap under labels; `chips` wrap. At most one
extra container inside a panel (`box > row > box > col` = 4 frames, valid); a fifth container is
rejected.

```ui
box Release dashboard · main
  title v0.3.0 ready to ship
  text 214 tests pass; two flaky tests and one slow route need attention.
  chips main, 7-day window, verified
  rule
  row
    box Tests
      kv Unit: {done} 214 passed · +4
      kv Flaky: {risk} 2 · engine suite
    box Latency
      kv P95: {working} 208 ms · target 250
      kv Slowest: {risk} 412 ms · POST /api/chat
  rule
  row
    box Latency trend · p95 ms
      text Search ██████████ 412
      text Feed █████░░░░░ 208
      text Users ██░░░░░░░░ 96
      kv Target: {proposal} 250 ms · 2 of 3 pass
    box Checklist
      item {done} Tests · 214 passed
      item {working} Canary · 2 of 3 nodes
      item {proposal} Promote · waits on canary
      chips canary, rollback, on-call
```

## Responsive checklist

Before sending a `ui` outline:

- [ ] The component matches the data (SummaryCard, MetricGrid, BarChartCard, ProgressCard/List,
      StatusList, DataTableCard, ComparisonCard, CalloutCard, TimelineCard/ChecklistCard,
      ControlsCard, DashboardCard).
- [ ] Each `row` has 2–3 short panes; no 4+ column grid, no long sentence in a pane.
- [ ] Bar tokens are `█`/`░` only, <= 10 cells, all on one shared scale; no padded columns.
- [ ] No ASCII/padded tables; records use `kv` or `item` rows, takeaways use `text` Markdown.
- [ ] Labels and chips are short (1–3 words; no commas inside chips); `kv` labels fit a narrow
      label column; buttons 1–3 words; field placeholder short.
- [ ] Limits: <= 120 lines, <= 32 words per line, <= 4 nested container frames (`row`, `col`,
      `box`, `screen`, `phone`), 2-space indent, spaces only, first line unindented.
- [ ] Tone words only (`{done}`, `{risk}`, `{proposal}`, `{working}`, `{accent}`); `toggle` only
      `{on}`/`{off}`; no hex colors, pixel sizes or invented part names.
- [ ] Real data only, no secrets/private data; controls described as visual only if mentioned.
- [ ] One card/dashboard per outline; no duplicate `ovin-report` of the same output.
- [ ] Plain-text fallback still reads sensibly; validated with `opencode --check-ui`.

## Anti-patterns

- **Padded ASCII tables** (`| name | value |`, aligned spaces). Wrapping destroys alignment, copy
  exposes raw pipes, and there is no table part. Use `kv`/`item` rows or a 2–3-box `row`.
- **Wide bars or mixed scales.** More than 10 cells per bar, different maximums per row, or
  `█`/`░` mixed with ASCII `#`/`-`. Pick one max and 10 cells per row.
- **4+ metric boxes in one `row`.** Floors add up, panes crush or wrap, and the row stacks
  unpredictably; keep 2–3.
- **Long unbroken labels.** Full URLs/paths, UUIDs, long file paths or long chip labels cannot
  wrap inside a chip, button, field or label column; shorten them, or move detail to `text`.
- **` · ` in the wrong part.** In `text`, `title`, `toggle`, `button`, `field` and `from`,
  Desktop 2.6.4 parses ` · ` as an unused detail slot and drops the rest of the line; use `;`,
  `—`, `:` or parentheses there. Keep ` · ` for `item`/`kv` details and `box`/`screen`/`phone`
  titles.
- **Deep nesting or oversized outlines.** `box > row > box > col > box` is 5 frames (invalid);
  more than 120 lines, more than 32 words on a line, tabs or odd indentation are rejected.
  Split into a second outline with prose between.
- **Huge prose lines inside the outline.** Paragraphs belong in Markdown around the fence; the
  outline is for scannable lines with <= 32 words each.
- **Multiple unrelated cards in one 120-line block.** One outline = one card or one coherent
  dashboard; compose only related components.
- **Fake interactivity.** `toggle`/`button`/`field` are visual outline widgets; do not tell the
  user a drawn button will run an action, and do not use a ControlsCard for real approvals.
- **Invented data or leaked secrets.** Never invent numbers/series; never put tokens, credentials,
  private URLs or user secrets in an outline (there is no redaction for `ui` cards).
- **Duplicate visuals or wrong fence.** Do not emit both `ui` and `ovin-report` for the same
  content; `ovin-report` is only for full Reports-panel reports. Always fence `ui` as ```` ```ui ````.

## Validating components and outlines

Check a standalone outline or a full fenced reply (exit `0` when clean; exit `1` with line numbers
and suggestions when invalid):

```sh
opencode --check-ui /tmp/card.ui
opencode --check-ui - < reply.md
```

In this workspace the Desktop binary is
`/home/cisco/.local/opt/opencode-desktop/2.6.4/usr/bin/opencode` (also `opencode-desktop --check-ui`
where installed). The full built-in part reference is printed by `opencode --ui-skill`.

Validate every component template in this file by extracting each `ui` block raw (no dedent) to a
file and running `--check-ui` on it; bots receive the compact version in `src/bot/prompt.ts`, so
when a component here changes, update the prompt and its examples and validate those too.
