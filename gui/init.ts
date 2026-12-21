import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

/**
 * Window half of the opencode-bot GUI plugin.
 *
 * Shows every opencode-bot instance across the servers OpenCode Desktop is
 * connected to, grouped by server connection. Bot state is read from the
 * server plugin RPC contract `bot` (listBots/getBot/createBot/updateBot/
 * deleteBot/ensureChat/...). Each server's plugin registry is per workspace
 * location, so calls target the active location directory when one is known
 * and fall back to the server's default location.
 */

const RPC_ID = "bot"
const POLL_INTERVAL_MS = 5000
const EVENT_DEBOUNCE_MS = 500
const REQUEST_TIMEOUT_S = 15
const LOCATION_TIMEOUT_S = 8
const MAX_MODEL_OPTIONS = 200
const DEFAULT_MODEL_VALUE = "__default__"

const DIALOG_DASHBOARD = "opencode-bot.dashboard"
const DIALOG_NEW_BOT = "opencode-bot.new"
const DIALOG_EDIT_BOT = "opencode-bot.edit"
const PANEL_BOTS = "bots"
const SIDEBAR_MAIN_BOTS = 4
/** Bot cards start at the minimum width, grow up to the max and wrap when the row lacks room. */
const BOT_CARD_MIN_WIDTH = 240
const BOT_CARD_MAX_WIDTH = 420
const BOT_COLOR_SWATCHES = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#22c55e",
  "#14b8a6",
  "#06b6d4",
  "#6b7280",
]

const BOT_ICON_NAMES = ["ovin", "spark", "bolt", "code", "leaf", "orbit", "shield", "wrench", "bird", "bird-spark", "bird-bolt", "bird-code"] as const
type BotIconName = (typeof BOT_ICON_NAMES)[number]

const BOT_ICON_LABELS: Record<BotIconName, string> = {
  ovin: "Ovin",
  spark: "Spark",
  bolt: "Bolt",
  code: "Code",
  leaf: "Leaf",
  orbit: "Orbit",
  shield: "Shield",
  wrench: "Wrench",
  bird: "Bird",
  "bird-spark": "Bird Spark",
  "bird-bolt": "Bird Bolt",
  "bird-code": "Bird Code",
}

interface BotCounts {
  queued: number
  running: number
  scheduled: number
  done: number
  failed: number
  cancelled: number
}

interface BotContext {
  messages: number
  tokens: number
  window: number
  percent: number
}

interface BotInfo {
  id: string
  name: string
  model: string | null
  system: string | null
  color: string | null
  icon: string | null
  sessionID: string | null
  createdAt: number
  updatedAt: number
  active: boolean
  busy: boolean
  counts: BotCounts
  context: BotContext | null
}

interface ServerView {
  key: string
  name: string
  label: string
  state: string
  isLocal: boolean
  current: boolean
  version: string
  health: ServerHealth | null
}

type ServerPhase = "idle" | "loading" | "ready" | "unavailable" | "error"

interface ServerRuntime {
  phase: ServerPhase
  bots: BotInfo[]
  error: string
  fetchedAt: number
  epoch: number
  running: boolean
  dirty: boolean
}

interface MainBotEntry {
  server: ServerView
  bot: BotInfo
}

type RpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: "unavailable" | "error"; message: string }

interface ModelOption {
  value: string
  label: string
}

interface NewBotForm {
  attempt: number
  server: string
  submitting: boolean
  submitAttempt: number
  error: string
  nameInvalid: boolean
  iconPick: string
  modelPick: string
  models: ModelOption[]
  modelsFor: string
  modelsLoading: boolean
  modelsError: string
  modelsAttempt: number
}

interface EditBotForm {
  attempt: number
  server: string
  botId: string
  botName: string
  submitting: boolean
  submitAttempt: number
  error: string
  nameInvalid: boolean
  colorInvalid: boolean
  iconPick: string
  modelPick: string
  models: ModelOption[]
  modelsFor: string
  modelsLoading: boolean
  modelsError: string
  modelsAttempt: number
}

// Pure helpers -----------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

function normalizeCounts(raw: unknown): BotCounts {
  const source = isRecord(raw) ? raw : {}
  const count = (name: string): number => Math.max(0, Math.floor(finiteNumber(source[name], 0)))
  return {
    queued: count("queued"),
    running: count("running"),
    scheduled: count("scheduled"),
    done: count("done"),
    failed: count("failed"),
    cancelled: count("cancelled"),
  }
}

function normalizeContext(raw: unknown): BotContext | null {
  if (!isRecord(raw)) return null
  return {
    messages: Math.max(0, finiteNumber(raw.messages, 0)),
    tokens: Math.max(0, finiteNumber(raw.tokens, 0)),
    window: Math.max(0, finiteNumber(raw.window, 0)),
    percent: finiteNumber(raw.percent, 0),
  }
}

function normalizeBot(raw: unknown): BotInfo | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === "string" ? raw.id : ""
  if (!id) return null
  return {
    id,
    name: typeof raw.name === "string" && raw.name.length > 0 ? raw.name : id,
    model: nullableString(raw.model),
    system: nullableString(raw.system),
    color: nullableString(raw.color),
    icon: nullableString(raw.icon),
    sessionID: nullableString(raw.sessionID),
    createdAt: finiteNumber(raw.createdAt, 0),
    updatedAt: finiteNumber(raw.updatedAt, 0),
    active: raw.active === true,
    busy: raw.busy === true,
    counts: normalizeCounts(raw.counts),
    context: normalizeContext(raw.context),
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  try {
    const text = String(error)
    if (text && text !== "[object Object]") return text
  } catch {}
  return "Unexpected error"
}

function safeJson(value: unknown): string {
  if (value === undefined || value === null) return ""
  try {
    const text = JSON.stringify(value)
    return typeof text === "string" ? text.slice(0, 500) : ""
  } catch {
    return ""
  }
}

function contextPercent(context: BotContext | null): number | null {
  if (!context) return null
  if (context.window > 0 && context.tokens >= 0) {
    const pct = (context.tokens / context.window) * 100
    if (Number.isFinite(pct)) return Math.max(0, Math.min(100, pct))
  }
  if (Number.isFinite(context.percent)) {
    const p = context.percent
    return Math.max(0, Math.min(100, p > 0 && p <= 1 ? p * 100 : p))
  }
  return null
}

function serverStateLabel(state: string): string {
  switch (state) {
    case "starting":
      return "Connecting…"
    case "auth":
      return "Sign-in required"
    case "stopped":
      return "Stopped"
    case "failed":
      return "Failed to connect"
    case "incompatible":
      return "Incompatible server version"
    default:
      return "Not ready"
  }
}

const BOT_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

function isBotIconName(value: string): value is BotIconName {
  return (BOT_ICON_NAMES as readonly string[]).includes(value)
}

/**
 * Pick the avatar glyph for a bot: its explicit `icon` when valid, else the
 * mascot mark used as the automatic avatar for every bot.
 */
function botAvatarIcon(bot: BotInfo): BotIconName | "mascot" {
  const explicit = bot.icon ? bot.icon.trim().toLowerCase() : ""
  if (isBotIconName(explicit)) return explicit
  return "mascot"
}

/** Display label for an icon picker value: `""` or an invalid value is Auto. */
function botIconPickLabel(value: string): string {
  const normalized = value.trim().toLowerCase()
  return isBotIconName(normalized) ? BOT_ICON_LABELS[normalized] : "Auto"
}

/** Glyph for an icon picker value: Auto and invalid values use the mascot mark. */
function botIconPickGlyph(value: string): BotIconName | "mascot" {
  const normalized = value.trim().toLowerCase()
  return isBotIconName(normalized) ? normalized : "mascot"
}

const BOT_AVATAR_DEFAULT_FILL: HexColor = "#6D3DC4"

/**
 * Exact bird glyphs are traced with the circle edge already baked into the
 * silhouette (viewBox radius 12/24), so they map 1:1 onto the avatar disc when
 * centred at full size instead of being pinned and cropped like other glyphs.
 */
function isExactBirdGlyph(name: BotIconName | "mascot"): boolean {
  return name === "mascot" || name === "bird" || name === "bird-spark" || name === "bird-bolt" || name === "bird-code"
}

/** Avatar disc color: the bot's valid hex color, else the brand purple. */
function botAvatarFill(bot: BotInfo): HexColor {
  if (bot.color && BOT_COLOR_RE.test(bot.color)) return bot.color as HexColor
  return BOT_AVATAR_DEFAULT_FILL
}

interface BotAvatarOptions {
  key?: string
  active?: boolean
  busy?: boolean
}

/** Rounded avatar badge with the bot's glyph: white glyph on its color disc. */
function botAvatar(bot: BotInfo, size: number, opts: BotAvatarOptions = {}): UiNode {
  const active = opts.active === true || bot.active
  const busy = opts.busy === true || bot.busy
  const radius = Math.round(size / 2)
  const glyph = botAvatarIcon(bot)
  const exactBird = isExactBirdGlyph(glyph)
  // Exact bird glyphs carry the circle-edge cut and fill the disc 1:1; other
  // glyphs fill the disc and hang below its bottom edge so the circular clip
  // cuts the lower part, like the brand mark stamped on the disc.
  const iconSize = exactBird ? size : Math.max(10, Math.round(size))
  const pin = exactBird
    ? { left: 0, top: 0 }
    : { left: Math.round((size - iconSize) / 2), bottom: -Math.round(size * 0.2) }
  return ui.box(
    {
      key: opts.key ?? "avatar",
      w: size,
      h: size,
      radius,
      clip: radius,
      fill: botAvatarFill(bot),
      border: active ? "accent" : busy ? "border-strong" : "border-base",
      borderWidth: 1,
      shrink: false,
    },
    [
      ui.icon(glyph, {
        key: "glyph",
        size: iconSize,
        color: "#ffffff",
        pin,
      }),
    ],
  )
}

function botMeta(bot: BotInfo): string {
  const parts: string[] = [`Model: ${bot.model || "default model"}`]
  const pct = contextPercent(bot.context)
  if (pct !== null) parts.push(`Context: ${Math.round(pct)}%`)
  return parts.join(" · ")
}

function personaPreview(system: string | null): string {
  if (!system) return ""
  const flat = system.replace(/\s+/g, " ").trim()
  if (!flat) return ""
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat
}

function botMetaHelp(bot: BotInfo): string {
  const lines = [`Model: ${bot.model || "default model"}`]
  const context = bot.context
  if (context) {
    lines.push(`Messages: ${context.messages}`)
    lines.push(`Tokens: ${Math.round(context.tokens)} / ${Math.round(context.window)}`)
    lines.push(`Context: ${Math.round(contextPercent(context) ?? 0)}%`)
  }
  const persona = personaPreview(bot.system)
  if (persona) lines.push(`Persona: ${persona}`)
  return lines.join("\n")
}

function searchTokens(query: string): string[] {
  const text = query.trim().toLowerCase()
  if (!text) return []
  return text.split(/\s+/).filter((token) => token.length > 0)
}

function botMatchesTokens(bot: BotInfo, server: ServerView, tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const haystack = [bot.name, bot.id, bot.model ?? "", server.name, server.label].join(" ").toLowerCase()
  return tokens.every((token) => haystack.indexOf(token) >= 0)
}

function extractDirectory(json: unknown): string | undefined {
  if (!isRecord(json)) return undefined
  const candidates: unknown[] = [
    json.directory,
    isRecord(json.data) ? json.data.directory : undefined,
    isRecord(json.location) ? json.location.directory : undefined,
    isRecord(json.project) ? json.project.directory : undefined,
  ]
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) return candidate
  }
  return undefined
}

function modelOptionFromParts(provider: string, id: string, name: string, providerName: string): ModelOption {
  const value = `${provider}/${id}`
  const trimmedName = name.trim()
  const trimmedProvider = providerName.trim()
  let label = value
  if (trimmedName && trimmedName !== id && trimmedName !== value) label = `${trimmedName} — ${value}`
  else if (!trimmedName && trimmedProvider) label = `${trimmedProvider} — ${value}`
  return { value, label }
}

/** Maps the host `Models.List()` catalog (`ModelEntry[]`) to selector options. */
function modelOptionsFromHost(entries: unknown): ModelOption[] {
  if (!Array.isArray(entries)) return []
  const seen: Record<string, boolean> = {}
  const options: ModelOption[] = []
  for (const item of entries) {
    if (options.length >= MAX_MODEL_OPTIONS) break
    if (!isRecord(item)) continue
    const provider = typeof item.providerId === "string" ? item.providerId.trim() : ""
    const id = typeof item.modelId === "string" ? item.modelId.trim() : ""
    if (!provider || !id) continue
    const value = `${provider}/${id}`
    if (seen[value]) continue
    seen[value] = true
    const name = typeof item.name === "string" ? item.name : ""
    const providerName = typeof item.providerName === "string" ? item.providerName : ""
    options.push(modelOptionFromParts(provider, id, name, providerName))
  }
  return options
}

function extractModelList(json: unknown): unknown[] {
  if (Array.isArray(json)) return json
  if (!isRecord(json)) return []
  if (Array.isArray(json.data)) return json.data
  if (Array.isArray(json.models)) return json.models
  if (isRecord(json.data)) {
    if (Array.isArray(json.data.models)) return json.data.models
    if (Array.isArray(json.data.data)) return json.data.data
  }
  if (Array.isArray(json.providers)) return json.providers
  return []
}

function extractModels(json: unknown): ModelOption[] {
  if (!json) return []
  const raw = extractModelList(json)
  const seen: Record<string, boolean> = {}
  const options: ModelOption[] = []
  const add = (item: Record<string, any>, fallbackProvider: string): void => {
    if (options.length >= MAX_MODEL_OPTIONS) return
    if (item.enabled === false) return
    if (typeof item.status === "string") {
      const status = item.status.toLowerCase()
      if (status === "deprecated" || status === "disabled") return
    }
    const rawProvider = item.providerID ?? item.providerId ?? item.provider
    let provider = ""
    if (typeof rawProvider === "string" && rawProvider) provider = rawProvider
    else if (isRecord(rawProvider)) {
      if (typeof rawProvider.id === "string" && rawProvider.id) provider = rawProvider.id
      else if (typeof rawProvider.providerID === "string" && rawProvider.providerID) provider = rawProvider.providerID
      else if (typeof rawProvider.providerId === "string" && rawProvider.providerId) provider = rawProvider.providerId
    }
    if (!provider) provider = fallbackProvider
    const rawId = item.modelID ?? item.modelId ?? item.id
    let id = typeof rawId === "string" ? rawId : ""
    if (!id && typeof item.model === "string") id = item.model
    if (!provider || !id) return
    const value = `${provider}/${id}`
    if (seen[value]) return
    seen[value] = true
    const name = typeof item.name === "string" ? item.name : ""
    const providerName =
      typeof item.providerName === "string"
        ? item.providerName
        : typeof item.provider_name === "string"
          ? item.provider_name
          : isRecord(rawProvider) && typeof rawProvider.name === "string"
            ? rawProvider.name
            : ""
    options.push(modelOptionFromParts(provider, id, name, providerName))
  }
  for (const item of raw) {
    if (options.length >= MAX_MODEL_OPTIONS) break
    if (!isRecord(item)) continue
    const nested = item.models
    if (Array.isArray(nested)) {
      const rawProvider = item.providerID ?? item.providerId ?? item.provider
      const groupProvider =
        typeof rawProvider === "string"
          ? rawProvider
          : isRecord(rawProvider) && typeof rawProvider.id === "string"
            ? rawProvider.id
            : typeof item.id === "string"
              ? item.id
              : ""
      for (const child of nested) {
        if (options.length >= MAX_MODEL_OPTIONS) break
        if (isRecord(child)) add(child, groupProvider)
      }
      continue
    }
    add(item, "")
  }
  return options
}

function messageFromResponse(res: ServerResponse<any>): string {
  if (typeof res.error === "string" && res.error.length > 0) return res.error
  const json = res.json
  if (isRecord(json)) {
    if (typeof json.message === "string" && json.message) return json.message
    if (typeof json.error === "string" && json.error) return json.error
    if (isRecord(json.error) && typeof json.error.message === "string") return json.error.message
  }
  if (typeof res.text === "string" && res.text.length > 0) return res.text.slice(0, 300)
  return `HTTP ${res.status}`
}

function isUnavailableRpc(res: ServerResponse<any>, message: string): boolean {
  const haystack = `${message} ${typeof res.text === "string" ? res.text : ""} ${safeJson(res.json)}`.toLowerCase()
  if (/rpc is unavailable|rpc\.unavailable/.test(haystack)) return true
  if (res.status === 404 && /\brpc\b|unavailable/.test(haystack)) return true
  return false
}

// Reports (`ovin-report`) protocol ---------------------------------------------------------------
// Data-only JSON documents emitted by bots in fenced code blocks; see docs/reports.md. Parsing is
// pure and defensive: unknown fields/components are ignored, strings/counts are clamped, and a
// report that fails validation returns null so the host keeps showing the raw highlighted code.

const PANEL_REPORTS = "reports"
const REPORT_STORE_KEY = "opencode-bot.reports"
const REPORT_MAX_STORED = 40
const CHAT_PREVIEW_COMPONENTS = 3
const REPORT_MAX_DETAILS_DEPTH = 2
const REPORT_MAX_NESTED_COMPONENTS = 20
const STATE_MAP_CAP = 500

type ReportTone = "neutral" | "positive" | "warning" | "danger"
type ReportCalloutTone = "info" | "success" | "warning" | "danger"
type ReportChartKind = "line" | "bar" | "sparkline"
type ReportAlign = "left" | "center" | "right"

interface ReportMetricItem {
  label: string
  value: string | number
  detail?: string
  tone: ReportTone
}

interface ReportMetricsComponent {
  type: "metrics"
  title?: string
  items: ReportMetricItem[]
}

interface ReportChartSeries {
  name?: string
  values: number[]
}

interface ReportChartComponent {
  type: "chart"
  title?: string
  chart: ReportChartKind
  labels?: string[]
  series: ReportChartSeries[]
  horizontal?: boolean
  height?: number
  range?: [number, number]
}

interface ReportTableColumn {
  key: string
  label: string
  align?: ReportAlign
  mono?: boolean
}

type ReportCell = string | number | boolean

interface ReportTableComponent {
  type: "table"
  title?: string
  columns: ReportTableColumn[]
  rows: Array<Record<string, ReportCell>>
  compact?: boolean
}

interface ReportProgressItem {
  label: string
  value: number
  detail?: string
}

interface ReportProgressComponent {
  type: "progress"
  title?: string
  items: ReportProgressItem[]
}

interface ReportCalloutComponent {
  type: "callout"
  tone: ReportCalloutTone
  title?: string
  text: string
}

interface ReportTab {
  id: string
  label: string
  components: ReportComponent[]
}

interface ReportTabsComponent {
  type: "tabs"
  tabs: ReportTab[]
}

interface ReportDetailsComponent {
  type: "details"
  label: string
  open?: boolean
  components: ReportComponent[]
}

type ReportComponent =
  | ReportMetricsComponent
  | ReportChartComponent
  | ReportTableComponent
  | ReportProgressComponent
  | ReportCalloutComponent
  | ReportTabsComponent
  | ReportDetailsComponent

interface ReportDoc {
  version: 1
  title: string
  subtitle?: string
  summary?: string
  components: ReportComponent[]
}

interface StoredReport {
  id: string
  sessionId: string
  title: string
  report: ReportDoc
  createdAt: number
  updatedAt: number
}

function requiredReportString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

function optionalReportString(value: unknown, max: number): string | undefined {
  return requiredReportString(value, max) ?? undefined
}

function normalizeMetricTone(value: unknown): ReportTone {
  return value === "positive" || value === "warning" || value === "danger" ? value : "neutral"
}

function normalizeCalloutTone(value: unknown): ReportCalloutTone {
  return value === "success" || value === "warning" || value === "danger" ? value : "info"
}

function normalizeReportCell(value: unknown): ReportCell {
  if (typeof value === "string") return value.length > 500 ? value.slice(0, 500) : value
  if (typeof value === "number") return Number.isFinite(value) ? value : "—"
  if (typeof value === "boolean") return value
  if (value === null || value === undefined) return ""
  return "—"
}

function parseReportComponent(raw: unknown, detailsDepth: number, allowTabs: boolean): ReportComponent | null {
  if (!isRecord(raw)) return null
  const title = optionalReportString(raw.title, 160)
  switch (raw.type) {
    case "metrics": {
      if (!Array.isArray(raw.items)) return null
      const items: ReportMetricItem[] = []
      for (const entry of raw.items) {
        if (items.length >= 12) break
        if (!isRecord(entry)) continue
        const label = requiredReportString(entry.label, 80)
        if (!label) continue
        let value: string | number | null = null
        if (typeof entry.value === "string") {
          const text = entry.value.trim()
          if (text) value = text.length > 80 ? text.slice(0, 80) : text
        } else if (typeof entry.value === "number" && Number.isFinite(entry.value)) {
          value = entry.value
        }
        if (value === null) continue
        const item: ReportMetricItem = { label, value, tone: normalizeMetricTone(entry.tone) }
        const detail = optionalReportString(entry.detail, 160)
        if (detail) item.detail = detail
        items.push(item)
      }
      if (items.length === 0) return null
      const component: ReportMetricsComponent = { type: "metrics", items }
      if (title) component.title = title
      return component
    }
    case "chart": {
      const kind = raw.chart
      if (kind !== "line" && kind !== "bar" && kind !== "sparkline") return null
      if (!Array.isArray(raw.series)) return null
      const series: ReportChartSeries[] = []
      for (const entry of raw.series) {
        if (series.length >= 8) break
        if (!isRecord(entry) || !Array.isArray(entry.values)) continue
        const values: number[] = []
        for (const value of entry.values) {
          if (values.length >= 500) break
          if (typeof value === "number" && Number.isFinite(value)) values.push(value)
        }
        if (values.length === 0) continue
        const name = optionalReportString(entry.name, 80)
        series.push(name ? { name, values } : { values })
      }
      if (series.length === 0) return null
      const component: ReportChartComponent = { type: "chart", chart: kind, series }
      if (title) component.title = title
      if (Array.isArray(raw.labels)) {
        const labels: string[] = []
        for (const label of raw.labels) {
          if (labels.length >= 500) break
          if (typeof label !== "string") continue
          labels.push(label.length > 40 ? label.slice(0, 40) : label)
        }
        if (labels.length > 0) component.labels = labels
      }
      if (raw.horizontal === true) component.horizontal = true
      if (typeof raw.height === "number" && Number.isFinite(raw.height)) {
        component.height = Math.max(60, Math.min(400, Math.round(raw.height)))
      }
      if (Array.isArray(raw.range) && raw.range.length >= 2) {
        const min = raw.range[0]
        const max = raw.range[1]
        if (
          typeof min === "number" &&
          typeof max === "number" &&
          Number.isFinite(min) &&
          Number.isFinite(max) &&
          min < max
        ) {
          component.range = [min, max]
        }
      }
      return component
    }
    case "table": {
      if (!Array.isArray(raw.columns) || !Array.isArray(raw.rows)) return null
      const columns: ReportTableColumn[] = []
      for (const entry of raw.columns) {
        if (columns.length >= 12) break
        if (!isRecord(entry)) continue
        const key = requiredReportString(entry.key, 64)
        const label = requiredReportString(entry.label, 120)
        if (!key || !label) continue
        const column: ReportTableColumn = { key, label }
        if (entry.align === "left" || entry.align === "center" || entry.align === "right") column.align = entry.align
        if (entry.mono === true) column.mono = true
        columns.push(column)
      }
      if (columns.length === 0) return null
      const rows: Array<Record<string, ReportCell>> = []
      for (const entry of raw.rows) {
        if (rows.length >= 200) break
        if (!isRecord(entry)) continue
        const row: Record<string, ReportCell> = {}
        for (const column of columns) row[column.key] = normalizeReportCell(entry[column.key])
        rows.push(row)
      }
      const component: ReportTableComponent = { type: "table", columns, rows }
      if (title) component.title = title
      if (raw.compact === true) component.compact = true
      return component
    }
    case "progress": {
      if (!Array.isArray(raw.items)) return null
      const items: ReportProgressItem[] = []
      for (const entry of raw.items) {
        if (items.length >= 12) break
        if (!isRecord(entry)) continue
        const label = requiredReportString(entry.label, 120)
        if (!label || typeof entry.value !== "number" || !Number.isFinite(entry.value)) continue
        const item: ReportProgressItem = { label, value: Math.max(0, Math.min(1, entry.value)) }
        const detail = optionalReportString(entry.detail, 160)
        if (detail) item.detail = detail
        items.push(item)
      }
      if (items.length === 0) return null
      const component: ReportProgressComponent = { type: "progress", items }
      if (title) component.title = title
      return component
    }
    case "callout": {
      const text = requiredReportString(raw.text, 2000)
      if (!text) return null
      const component: ReportCalloutComponent = {
        type: "callout",
        tone: normalizeCalloutTone(raw.tone),
        text,
      }
      if (title) component.title = title
      return component
    }
    case "tabs": {
      if (!allowTabs || !Array.isArray(raw.tabs)) return null
      const seen: Record<string, boolean> = {}
      const tabs: ReportTab[] = []
      for (const entry of raw.tabs) {
        if (tabs.length >= 12) break
        if (!isRecord(entry)) continue
        const id = requiredReportString(entry.id, 64)
        const label = requiredReportString(entry.label, 80)
        if (!id || !label || seen[id]) continue
        seen[id] = true
        const components = parseReportComponents(entry.components, detailsDepth, false, REPORT_MAX_NESTED_COMPONENTS)
        tabs.push({ id, label, components })
      }
      if (tabs.length === 0) return null
      return { type: "tabs", tabs }
    }
    case "details": {
      if (detailsDepth >= REPORT_MAX_DETAILS_DEPTH) return null
      const label = requiredReportString(raw.label, 160)
      if (!label) return null
      const components = parseReportComponents(
        raw.components,
        detailsDepth + 1,
        false,
        REPORT_MAX_NESTED_COMPONENTS,
      )
      const component: ReportDetailsComponent = { type: "details", label, open: raw.open === true, components }
      return component
    }
    default:
      return null
  }
}

function parseReportComponents(
  raw: unknown,
  detailsDepth: number,
  allowTabs: boolean,
  limit: number,
): ReportComponent[] {
  if (!Array.isArray(raw)) return []
  const components: ReportComponent[] = []
  for (const entry of raw) {
    if (components.length >= limit) break
    const component = parseReportComponent(entry, detailsDepth, allowTabs)
    if (component) components.push(component)
  }
  return components
}

/** Parse an `ovin-report` code block body into a normalized report, or null when invalid. */
function parseReport(code: unknown): ReportDoc | null {
  try {
    if (typeof code !== "string" || !code.trim()) return null
    let raw: unknown
    try {
      raw = JSON.parse(code)
    } catch {
      return null
    }
    if (!isRecord(raw)) return null
    if (raw.version !== 1) return null
    const title = requiredReportString(raw.title, 160)
    if (!title) return null
    if (!Array.isArray(raw.components)) return null
    const components = parseReportComponents(raw.components, 0, true, 40)
    if (components.length === 0) return null
    const report: ReportDoc = { version: 1, title, components }
    const subtitle = optionalReportString(raw.subtitle, 240)
    if (subtitle) report.subtitle = subtitle
    const summary = optionalReportString(raw.summary, 4000)
    if (summary) report.summary = summary
    return report
  } catch {
    return null
  }
}

function reportHash(input: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b1
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193) >>> 0
    second = Math.imul(second + code, 0x85ebca6b) >>> 0
  }
  return `${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`
}

function reportDocumentId(sessionId: string, code: string): string {
  return `r_${reportHash(`${sessionId}\n${code}`)}`
}

function isStoredReport(value: unknown): value is StoredReport {
  if (!isRecord(value)) return false
  if (typeof value.id !== "string" || !value.id) return false
  if (typeof value.sessionId !== "string") return false
  if (typeof value.title !== "string") return false
  if (typeof value.createdAt !== "number" || typeof value.updatedAt !== "number") return false
  const report = value.report
  if (!isRecord(report) || report.version !== 1 || typeof report.title !== "string") return false
  return Array.isArray(report.components)
}

function truncateReportLabel(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(1, max - 1))}…`
}

// Vault (Phase 1) -------------------------------------------------------------------------------
// Secure credentials for bots. Only credential metadata and audit records live in Desktop `Store`
// (never secrets). Secret values live exclusively in the OS keyring through `Secrets`, are entered
// through masked fields, and are only read on the Desktop side to inject auth into an approved
// HTTP/HTTPS request executed with `Http.FetchAsync`. Metadata stored here is defensively rebuilt
// from allowlisted fields so nothing secret can ever be persisted through this module.

const VAULT_PANEL = "vault"
const VAULT_DIALOG = "opencode-bot.vault"
const VAULT_STORE_KEY = "opencode-bot.vault"
const VAULT_PENDING_KEY = "opencode-bot.vault.pending"
const VAULT_CREDENTIAL_DIALOG = "opencode-bot.vault.credential"
const VAULT_REQUEST_DIALOG = "opencode-bot.vault.request"
const VAULT_SLOT_REQUEST = "opencode-bot.vault-request"
const VAULT_SLOT_BANNER = "opencode-bot.vault-banner"
const VAULT_NEW_CREDENTIAL = "__new__"
const VAULT_SECRET_MAX_BYTES = 2560
const VAULT_AUDIT_MAX = 100
const VAULT_MAX_CREDENTIALS = 200
const VAULT_MAX_PENDING = 20
const VAULT_MAX_ORIGINS = 50
const VAULT_MAX_LABEL = 80
const VAULT_MAX_USERNAME = 120
const VAULT_MAX_HEADER_NAME = 64
const VAULT_MAX_HEADERS = 20
const VAULT_MAX_HEADER_VALUE = 1024
const VAULT_MAX_URL = 4096
const VAULT_MAX_BODY = 100000
const VAULT_MAX_PURPOSE = 500
const VAULT_MAX_AUDIT_PURPOSE = 300
const VAULT_MAX_PATH = 500
const VAULT_MAX_BOT_ID = 120
const VAULT_PREVIEW_MAX = 2000
const VAULT_MAX_RESPONSE_TEXT = 20000
const VAULT_MAX_AUDIT_ERROR = 300
const VAULT_REQUEST_TIMEOUT_S = 30
const VAULT_METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]
const VAULT_FORBIDDEN_HEADERS: string[] = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "keep-alive",
  "expect",
  "set-cookie",
]
const VAULT_HOST_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
const VAULT_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const VAULT_CREDENTIAL_ID_RE = /^[A-Za-z0-9._-]{1,96}$/

function isVaultCredentialId(value: unknown): value is string {
  if (typeof value !== "string" || !VAULT_CREDENTIAL_ID_RE.test(value)) return false
  const lower = value.toLowerCase()
  return (
    lower !== "__proto__" &&
    lower !== "constructor" &&
    lower !== "prototype" &&
    lower !== "__new__"
  )
}

type VaultCredentialKind = "bearer" | "basic" | "header"
type VaultAuditAction = "create" | "update" | "delete" | "use" | "deny" | "error"

interface VaultCredential {
  id: string
  label: string
  kind: VaultCredentialKind
  origins: string[]
  username?: string
  headerName?: string
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
}

interface VaultAuditEntry {
  at: number
  action: VaultAuditAction
  credentialId?: string
  label?: string
  host?: string
  path?: string
  purpose?: string
  botId?: string
  method?: string
  status?: number
  ok?: boolean
  sessionId?: string
  requestId?: string
  error?: string
}

interface VaultState {
  credentials: VaultCredential[]
  audit: VaultAuditEntry[]
}

interface VaultPending {
  requestId: string
  serverId: string
  directory: string
  sessionID: string
  botId?: string
  method: HttpMethod
  url: string
  headers?: Record<string, string>
  body?: string
  purpose: string
  credential?: string
  expiresAt: number
  receivedAt: number
}

interface VaultCredentialForm {
  attempt: number
  mode: "create" | "edit"
  credentialId: string
  kind: VaultCredentialKind
  submitting: boolean
  error: string
  labelInvalid: boolean
  originsInvalid: boolean
  userInvalid: boolean
  headerInvalid: boolean
  secretInvalid: boolean
}

interface VaultRequestForm {
  attempt: number
  requestId: string
  choice: string
  kind: VaultCredentialKind
  submitting: boolean
  action: "" | "approve" | "deny"
  error: string
  labelInvalid: boolean
  originsInvalid: boolean
  userInvalid: boolean
  headerInvalid: boolean
  secretInvalid: boolean
}

interface VaultCredentialDraft {
  label: string
  kind: VaultCredentialKind
  origins: string[]
  username?: string
  headerName?: string
}

type VaultSaveResult = { ok: true; credential: VaultCredential } | { ok: false; error: string }

interface VaultExecutionResult {
  ok: boolean
  status: number
  bodyText: string
  error: string
}

interface VaultParsedUrl {
  protocol: "http:" | "https:"
  hostname: string
  origin: string
  pathname: string
  path: string
}

function vaultKindLabel(kind: VaultCredentialKind): string {
  if (kind === "basic") return "Username & password"
  if (kind === "header") return "Header"
  return "Bearer"
}

function vaultUtf8Bytes(text: string): number[] {
  const bytes: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        index += 1
      } else {
        code = 0xfffd
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd
    }
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return bytes
}

function utf8ByteLength(text: string): number {
  return vaultUtf8Bytes(text).length
}

function vaultBase64Encode(text: string): string {
  const bytes = vaultUtf8Bytes(text)
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  let output = ""
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0
    const chunk = (first << 16) | (second << 8) | third
    output += alphabet.charAt((chunk >>> 18) & 63)
    output += alphabet.charAt((chunk >>> 12) & 63)
    output += index + 1 < bytes.length ? alphabet.charAt((chunk >>> 6) & 63) : "="
    output += index + 2 < bytes.length ? alphabet.charAt(chunk & 63) : "="
  }
  return output
}

function isForbiddenVaultHeader(lowerName: string): boolean {
  if (
    lowerName === "__proto__" ||
    lowerName === "prototype" ||
    lowerName === "constructor"
  ) {
    return true
  }
  return VAULT_FORBIDDEN_HEADERS.indexOf(lowerName) >= 0
}

function normalizeVaultHeaderName(value: unknown): string | null {
  if (typeof value !== "string") return null
  const name = value.trim()
  if (!name || name.length > VAULT_MAX_HEADER_NAME) return null
  if (!VAULT_HEADER_NAME_RE.test(name)) return null
  if (isForbiddenVaultHeader(name.toLowerCase())) return null
  return name
}

function normalizeVaultHost(value: unknown): string | null {
  if (typeof value !== "string") return null
  const host = value.trim().toLowerCase()
  if (!host || host.length > 253) return null
  if (!VAULT_HOST_RE.test(host)) return null
  return host
}

function buildVaultOrigin(protocol: string, hostname: string, portText: string): string | null {
  const scheme = protocol.toLowerCase() === "https:" ? "https:" : protocol.toLowerCase() === "http:" ? "http:" : null
  if (!scheme) return null
  const host = hostname.toLowerCase()
  if (!host || host.length > 253 || !VAULT_HOST_RE.test(host)) return null
  let port = ""
  if (typeof portText === "string" && portText.length > 0) {
    if (!/^\d{1,5}$/.test(portText)) return null
    const portNumber = Number(portText)
    if (!Number.isFinite(portNumber) || portNumber < 1 || portNumber > 65535) return null
    const defaultPort = scheme === "https:" ? 443 : 80
    if (portNumber !== defaultPort) port = `:${portNumber}`
  }
  return `${scheme}//${host}${port}`
}

function normalizeVaultOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (!text || text.length > 320) return null
  if (/[\u0000-\u001f\u007f]/.test(text) || text.indexOf("\\") >= 0) return null
  const scheme = /^(https?):\/\//i.exec(text)
  if (!scheme) return null
  const rest = text.slice(scheme[0].length)
  if (!rest || /[/?#@\[\]\s]/.test(rest)) return null
  const colon = rest.indexOf(":")
  let hostPart = rest
  let portPart = ""
  if (colon >= 0) {
    if (rest.indexOf(":", colon + 1) >= 0) return null
    hostPart = rest.slice(0, colon)
    portPart = rest.slice(colon + 1)
    if (!/^\d{1,5}$/.test(portPart)) return null
    const portNumber = Number(portPart)
    if (!Number.isFinite(portNumber) || portNumber < 1 || portNumber > 65535) return null
    portPart = String(portNumber)
  }
  const hostname = normalizeVaultHost(hostPart)
  if (!hostname) return null
  const protocol = scheme[1].toLowerCase() === "https" ? "https:" : "http:"
  return buildVaultOrigin(protocol, hostname, portPart)
}

function parseVaultOriginsInput(raw: unknown): { origins: string[]; error: string } {
  const source = typeof raw === "string" ? raw : ""
  const tokens = source.split(",")
  const origins: string[] = []
  const invalid: string[] = []
  for (const token of tokens) {
    const trimmed = token.trim()
    if (!trimmed) continue
    if (origins.length >= VAULT_MAX_ORIGINS) {
      return { origins: [], error: `Use at most ${VAULT_MAX_ORIGINS} allowed origins.` }
    }
    const origin = normalizeVaultOrigin(trimmed)
    if (!origin) {
      if (invalid.length < 3) invalid.push(trimmed.length > 50 ? `${trimmed.slice(0, 49)}…` : trimmed)
      continue
    }
    if (origins.indexOf(origin) >= 0) continue
    origins.push(origin)
  }
  if (invalid.length > 0) {
    return {
      origins: [],
      error: `Use exact origins only (http:// or https://, with optional port; no paths, queries, wildcards or credentials): ${invalid.join(", ")}`,
    }
  }
  if (origins.length === 0) return { origins: [], error: "Enter at least one allowed origin." }
  return { origins, error: "" }
}

function normalizeVaultMethod(value: unknown): HttpMethod | null {
  if (typeof value !== "string") return null
  const method = value.trim().toUpperCase()
  for (const allowed of VAULT_METHODS) {
    if (allowed === method) return allowed
  }
  return null
}

function parseVaultUrl(raw: unknown): VaultParsedUrl | null {
  if (typeof raw !== "string") return null
  const text = raw.trim()
  if (!text || text.length > VAULT_MAX_URL) return null
  if (/[\u0000-\u001f\u007f]/.test(text)) return null
  if (text.indexOf("\\") >= 0) return null
  const scheme = /^(https?):\/\//i.exec(text)
  if (!scheme) return null
  const afterScheme = text.slice(scheme[0].length)
  const authorityEnd = afterScheme.search(/[/?#]/)
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)
  if (!authority || authority.indexOf("@") >= 0) return null
  const UrlCtor = (globalThis as any).URL
  if (typeof UrlCtor === "function") {
    try {
      const parsed = new UrlCtor(text)
      const protocol = String(parsed.protocol || "").toLowerCase()
      if (protocol !== "http:" && protocol !== "https:") return null
      const username = typeof parsed.username === "string" ? parsed.username : ""
      const password = typeof parsed.password === "string" ? parsed.password : ""
      if (username || password) return null
      const hostname = String(parsed.hostname || "").toLowerCase()
      if (!hostname || hostname.length > 253) return null
      if (!VAULT_HOST_RE.test(hostname)) return null
      const port = typeof parsed.port === "string" ? parsed.port : ""
      const origin = buildVaultOrigin(protocol, hostname, port)
      if (!origin) return null
      const pathname = typeof parsed.pathname === "string" && parsed.pathname ? parsed.pathname : "/"
      const search = typeof parsed.search === "string" ? parsed.search : ""
      const hash = typeof parsed.hash === "string" ? parsed.hash : ""
      return {
        protocol: protocol as "http:" | "https:",
        hostname,
        origin,
        pathname,
        path: `${pathname}${search}${hash}`,
      }
    } catch {
      return null
    }
  }
  let host = authority
  let portText = ""
  if (host.startsWith("[")) return null
  const colon = host.lastIndexOf(":")
  if (colon >= 0) {
    portText = host.slice(colon + 1)
    if (!/^\d{1,5}$/.test(portText)) return null
    const port = Number(portText)
    if (!Number.isFinite(port) || port < 1 || port > 65535) return null
    portText = String(port)
    host = host.slice(0, colon)
  }
  const hostname = host.toLowerCase()
  if (!hostname || hostname.length > 253 || !VAULT_HOST_RE.test(hostname)) return null
  const protocol: "http:" | "https:" = scheme[1].toLowerCase() === "https" ? "https:" : "http:"
  const origin = buildVaultOrigin(protocol, hostname, portText)
  if (!origin) return null
  const rest = text.slice(scheme[0].length + authority.length)
  const path = rest && rest.length > 0 ? rest : "/"
  const pathname = path.indexOf("/") === 0 ? path.split(/[?#]/, 1)[0] || "/" : "/"
  return {
    protocol,
    hostname,
    origin,
    pathname,
    path,
  }
}

function sanitizeVaultRequestHeaders(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) return null
  const headers: Record<string, string> = {}
  const seenLower: string[] = []
  let count = 0
  for (const name of Object.keys(raw)) {
    if (count >= VAULT_MAX_HEADERS) break
    if (typeof name !== "string" || !name || name.length > VAULT_MAX_HEADER_NAME) continue
    if (!VAULT_HEADER_NAME_RE.test(name)) continue
    const lower = name.toLowerCase()
    if (isForbiddenVaultHeader(lower) || seenLower.indexOf(lower) >= 0) continue
    const value = raw[name]
    if (typeof value !== "string") continue
    if (value.length > VAULT_MAX_HEADER_VALUE || /[\r\n\0]/.test(value)) continue
    seenLower.push(lower)
    headers[name] = value
    count += 1
  }
  return headers
}

function deleteVaultHeaderCaseInsensitive(headers: Record<string, string>, lowerName: string): void {
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === lowerName) delete headers[name]
  }
}

function vaultOriginForUrl(url: string): string {
  const parsed = parseVaultUrl(url)
  return parsed ? parsed.origin : ""
}

function isVaultOriginAllowed(credential: VaultCredential, origin: string): boolean {
  const value = typeof origin === "string" ? origin.toLowerCase() : ""
  if (!value) return false
  for (const allowed of credential.origins) {
    if (allowed.toLowerCase() === value) return true
  }
  return false
}

function vaultSecretTokens(secret: string, credential?: VaultCredential | null): string[] {
  const tokens: string[] = []
  const add = (value: unknown): void => {
    if (typeof value !== "string" || value.length === 0) return
    if (tokens.indexOf(value) < 0) tokens.push(value)
  }
  add(secret)
  if (secret) {
    add(`Bearer ${secret}`)
    add(`bearer ${secret}`)
    if (credential && credential.kind === "basic") {
      const user = typeof credential.username === "string" ? credential.username : ""
      const token = vaultBase64Encode(`${user}:${secret}`)
      if (token.length > 0) {
        add(token)
        add(`Basic ${token}`)
        add(`basic ${token}`)
        add(`BASIC ${token}`)
      }
    }
  }
  tokens.sort((a, b) => b.length - a.length)
  return tokens
}

function redactVaultText(text: unknown, secret: string, credential?: VaultCredential | null): string {
  if (typeof text !== "string" || text.length === 0) return ""
  let output = text
  if (typeof secret === "string" && secret.length > 0) {
    for (const token of vaultSecretTokens(secret, credential)) {
      if (!token) continue
      output = output.split(token).join("[redacted]")
    }
  }
  return output
}

function formatVaultRelativeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "Never"
  const diff = Math.max(0, Date.now() - ms)
  if (diff < 60_000) return "just now"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`
  try {
    return new Date(ms).toLocaleDateString()
  } catch {
    return "earlier"
  }
}

function formatVaultTimeLeft(expiresAt: number, now: number = Date.now()): string {
  const remaining = expiresAt - now
  if (!Number.isFinite(remaining) || remaining <= 0) return "Expired"
  const seconds = Math.ceil(remaining / 1000)
  if (seconds < 60) return `${seconds}s left`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest > 0 ? `${minutes}m ${rest}s left` : `${minutes}m left`
}

function shortVaultSession(sessionID: string): string {
  const value = typeof sessionID === "string" ? sessionID.trim() : ""
  if (value.length <= 12) return value
  return `${value.slice(0, 8)}…`
}

function boundedVaultPreview(text: string, max: number = VAULT_PREVIEW_MAX): string {
  if (typeof text !== "string" || text.length === 0) return ""
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(1, max - 1))}…`
}

function isVaultAuditAction(value: unknown): value is VaultAuditAction {
  return (
    value === "create" ||
    value === "update" ||
    value === "delete" ||
    value === "use" ||
    value === "deny" ||
    value === "error"
  )
}

function normalizeStoredVaultCredential(raw: unknown): VaultCredential | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === "string" ? raw.id : ""
  if (!isVaultCredentialId(id)) return null
  const label = typeof raw.label === "string" ? raw.label.trim() : ""
  if (!label || label.length > VAULT_MAX_LABEL) return null
  const kind: VaultCredentialKind | null =
    raw.kind === "bearer" || raw.kind === "basic" || raw.kind === "header" ? raw.kind : null
  if (!kind) return null
  if (!Array.isArray(raw.origins)) return null
  const origins: string[] = []
  for (const entry of raw.origins) {
    if (origins.length >= VAULT_MAX_ORIGINS) break
    const origin = normalizeVaultOrigin(entry)
    if (!origin || origins.indexOf(origin) >= 0) continue
    origins.push(origin)
  }
  if (origins.length === 0) return null
  const createdRaw = typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) ? raw.createdAt : 0
  const updatedRaw = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdRaw
  const credential: VaultCredential = {
    id,
    label,
    kind,
    origins,
    createdAt: Math.max(0, Math.floor(createdRaw)),
    updatedAt: Math.max(0, Math.floor(updatedRaw)),
  }
  if (kind === "basic") {
    const username = typeof raw.username === "string" ? raw.username.trim() : ""
    if (!username || username.length > VAULT_MAX_USERNAME) return null
    credential.username = username
  }
  if (kind === "header") {
    const headerName = normalizeVaultHeaderName(raw.headerName)
    if (!headerName) return null
    credential.headerName = headerName
  }
  if (typeof raw.lastUsedAt === "number" && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0) {
    credential.lastUsedAt = Math.floor(raw.lastUsedAt)
  }
  return credential
}

function normalizeStoredVaultAuditEntry(raw: unknown): VaultAuditEntry | null {
  if (!isRecord(raw)) return null
  if (!isVaultAuditAction(raw.action)) return null
  const atRaw = typeof raw.at === "number" && Number.isFinite(raw.at) ? raw.at : 0
  const entry: VaultAuditEntry = { at: Math.max(0, Math.floor(atRaw)), action: raw.action }
  if (typeof raw.credentialId === "string" && raw.credentialId) entry.credentialId = raw.credentialId.slice(0, 96)
  if (typeof raw.label === "string" && raw.label) entry.label = raw.label.slice(0, VAULT_MAX_LABEL)
  if (typeof raw.host === "string" && raw.host) entry.host = raw.host.slice(0, 253)
  if (typeof raw.path === "string" && raw.path) entry.path = raw.path.slice(0, VAULT_MAX_PATH)
  if (typeof raw.purpose === "string" && raw.purpose) entry.purpose = raw.purpose.slice(0, VAULT_MAX_AUDIT_PURPOSE)
  if (typeof raw.botId === "string" && raw.botId) entry.botId = raw.botId.slice(0, VAULT_MAX_BOT_ID)
  if (typeof raw.method === "string" && raw.method) entry.method = raw.method.slice(0, 16)
  if (typeof raw.status === "number" && Number.isFinite(raw.status)) entry.status = Math.max(0, Math.floor(raw.status))
  if (typeof raw.ok === "boolean") entry.ok = raw.ok
  if (typeof raw.sessionId === "string" && raw.sessionId) entry.sessionId = raw.sessionId.slice(0, 200)
  if (typeof raw.requestId === "string" && raw.requestId) entry.requestId = raw.requestId.slice(0, 160)
  if (typeof raw.error === "string" && raw.error) entry.error = raw.error.slice(0, VAULT_MAX_AUDIT_ERROR)
  return entry
}

function normalizeStoredVaultState(raw: unknown): VaultState {
  if (!isRecord(raw)) return { credentials: [], audit: [] }
  const credentials: VaultCredential[] = []
  if (Array.isArray(raw.credentials)) {
    for (const entry of raw.credentials) {
      if (credentials.length >= VAULT_MAX_CREDENTIALS) break
      const credential = normalizeStoredVaultCredential(entry)
      if (!credential) continue
      if (credentials.some((item) => item.id === credential.id)) continue
      credentials.push(credential)
    }
  }
  const audit: VaultAuditEntry[] = []
  if (Array.isArray(raw.audit)) {
    for (const entry of raw.audit) {
      if (audit.length >= VAULT_AUDIT_MAX) break
      const normalized = normalizeStoredVaultAuditEntry(entry)
      if (normalized) audit.push(normalized)
    }
  }
  return { credentials, audit }
}

function normalizeStoredVaultPending(raw: unknown): VaultPending | null {
  if (!isRecord(raw)) return null
  const requestId = typeof raw.requestId === "string" ? raw.requestId.trim() : ""
  if (!requestId || requestId.length > 160 || /[\u0000-\u0020\u007f]/.test(requestId)) return null
  const serverId = typeof raw.serverId === "string" ? raw.serverId.trim() : ""
  if (!serverId || serverId.length > 200) return null
  const sessionID = typeof raw.sessionID === "string" ? raw.sessionID.trim() : ""
  if (!sessionID || sessionID.length > 200 || /[\u0000-\u001f\u007f]/.test(sessionID)) return null
  const method = normalizeVaultMethod(raw.method)
  if (!method) return null
  const url = typeof raw.url === "string" ? raw.url.trim() : ""
  if (!parseVaultUrl(url)) return null
  const purpose = typeof raw.purpose === "string" ? raw.purpose.trim() : ""
  if (!purpose || purpose.length > VAULT_MAX_PURPOSE) return null
  const expiresAt =
    typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? Math.floor(raw.expiresAt) : 0
  if (expiresAt <= 0) return null
  const receivedAt =
    typeof raw.receivedAt === "number" && Number.isFinite(raw.receivedAt) ? Math.floor(raw.receivedAt) : 0
  const directory =
    typeof raw.directory === "string" && raw.directory.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(raw.directory)
      ? raw.directory
      : ""
  const headers = sanitizeVaultRequestHeaders(raw.headers)
  if (headers === null) return null
  const pending: VaultPending = {
    requestId,
    serverId,
    directory,
    sessionID,
    method,
    url,
    purpose,
    expiresAt,
    receivedAt,
  }
  if (typeof raw.botId === "string" && raw.botId.trim())
    pending.botId = raw.botId.trim().slice(0, 160)
  if (Object.keys(headers).length > 0) pending.headers = headers
  if (typeof raw.body === "string" && raw.body.length > 0 && raw.body.length <= VAULT_MAX_BODY)
    pending.body = raw.body
  if (typeof raw.credential === "string" && raw.credential.trim())
    pending.credential = raw.credential.trim().slice(0, 160)
  return pending
}

/**
 * Extract the RPC event payload from `ServerEvent.data`. Desktop may surface
 * the RPC event `data` directly or wrapped once (`{ data: payload }`, `{ payload }`
 * or `{ properties }`), so unwrap defensively before validating fields.
 */
function extractVaultPayload(raw: unknown): Record<string, any> | null {
  let current: unknown = raw
  for (let depth = 0; depth < 4; depth += 1) {
    if (typeof current === "string") {
      const text = current.trim()
      if (!text || text.length > 200000 || text.charAt(0) !== "{") return null
      try {
        current = JSON.parse(text)
      } catch {
        return null
      }
    }
    if (!isRecord(current)) return null
    if (typeof current.requestId === "string" || typeof current.sessionID === "string") return current
    if ("data" in current && current.data !== current) {
      current = current.data
      continue
    }
    if ("payload" in current && current.payload !== current) {
      current = current.payload
      continue
    }
    if (isRecord(current.properties)) {
      current = current.properties
      continue
    }
    return null
  }
  return null
}

function extractVaultRequestEvent(event: ServerEvent): VaultPending | null {
  if (!event || typeof event !== "object") return null
  const type = typeof event.type === "string" ? event.type : ""
  if (type !== "rpc.bot.vaultRequest" && !type.endsWith("vaultRequest")) return null
  const payload = extractVaultPayload((event as ServerEvent).data)
  if (!payload) return null
  const rawRequestId = typeof payload.requestId === "string" ? payload.requestId.trim() : ""
  if (!rawRequestId || rawRequestId.length > 160 || /[\u0000-\u0020\u007f]/.test(rawRequestId)) return null
  const sessionID = typeof payload.sessionID === "string" ? payload.sessionID.trim() : ""
  if (!sessionID || sessionID.length > 200 || /[\u0000-\u001f\u007f]/.test(sessionID)) return null
  const method = normalizeVaultMethod(payload.method)
  if (!method) return null
  const url = typeof payload.url === "string" ? payload.url.trim() : ""
  if (!parseVaultUrl(url)) return null
  const purpose = typeof payload.purpose === "string" ? payload.purpose.trim() : ""
  if (!purpose || purpose.length > VAULT_MAX_PURPOSE) return null
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(purpose)) return null
  if (typeof payload.expiresAt !== "number" || !Number.isFinite(payload.expiresAt) || payload.expiresAt <= 0)
    return null
  const expiresAt = Math.floor(payload.expiresAt)
  const serverIdRaw =
    typeof event.server === "string" && event.server
      ? event.server
      : typeof event.serverId === "string"
        ? event.serverId
        : ""
  const serverId = serverIdRaw.trim()
  if (!serverId || serverId.length > 200) return null
  const payloadDirectory = typeof payload.directory === "string" ? payload.directory : ""
  const eventDirectory = typeof event.directory === "string" ? event.directory : ""
  let directory = payloadDirectory || eventDirectory || ""
  if (!directory) {
    const rawData = (event as ServerEvent).data
    if (isRecord(rawData)) {
      if (typeof rawData.directory === "string") directory = rawData.directory
      if (!directory && isRecord(rawData.location) && typeof rawData.location.directory === "string") {
        directory = rawData.location.directory
      }
    }
    const eventLocation = (event as any).location
    if (!directory && isRecord(eventLocation) && typeof eventLocation.directory === "string") {
      directory = eventLocation.directory
    }
  }
  if (directory.length > 4096 || /[\u0000-\u001f\u007f]/.test(directory)) directory = ""
  const headers = sanitizeVaultRequestHeaders(payload.headers)
  if (headers === null) return null
  const pending: VaultPending = {
    requestId: rawRequestId,
    serverId,
    directory,
    sessionID,
    method,
    url,
    purpose,
    expiresAt,
    receivedAt: Date.now(),
  }
  if (typeof payload.botId === "string" && payload.botId.trim()) pending.botId = payload.botId.trim().slice(0, 160)
  if (Object.keys(headers).length > 0) pending.headers = headers
  if (payload.body !== undefined && payload.body !== null) {
    if (typeof payload.body !== "string" || payload.body.length > VAULT_MAX_BODY) return null
    if (payload.body.length > 0) pending.body = payload.body
  }
  if (typeof payload.credential === "string" && payload.credential.trim())
    pending.credential = payload.credential.trim().slice(0, 160)
  return pending
}

// Window half ------------------------------------------------------------------------------------

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Tabs = ctx.GetService("Tabs")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const App = ctx.GetService("App")
  const Layout = ctx.GetService("Layout")
  const Store = ctx.GetService("Store")
  let Models: ModelsService | null = null
  try {
    Models = ctx.GetService("Models")
  } catch {
    Models = null
  }
  let Secrets: SecretsService | null = null
  try {
    Secrets = ctx.GetService("Secrets")
  } catch {
    Secrets = null
  }
  let Http: HttpService | null = null
  try {
    Http = ctx.GetService("Http")
  } catch {
    Http = null
  }

  const changed = ctx.CreateSignal()
  const nameEditor = ctx.CreateEditor("")
  const systemEditor = ctx.CreateEditor("")
  const editNameEditor = ctx.CreateEditor("")
  const editSystemEditor = ctx.CreateEditor("")
  const editColorEditor = ctx.CreateEditor("")
  const searchEditor = ctx.CreateEditor("")
  const vaultSecretEditor = ctx.CreateEditor("")
  const vaultLabelEditor = ctx.CreateEditor("")
  const vaultOriginsEditor = ctx.CreateEditor("")
  const vaultUserEditor = ctx.CreateEditor("")
  const vaultHeaderEditor = ctx.CreateEditor("")

  let disposed = false
  let windowVisible = true
  let pollTimer: number | null = null
  let eventTimer: number | null = null
  let vaultTickTimer: number | null = null
  let lastServerSignature = ""

  const runtimes: Record<string, ServerRuntime> = {}
  const directoryCache: Record<string, string> = {}
  const directoryPending: Record<string, Promise<string | undefined> | undefined> = {}
  const directoryHints: Record<string, string> = {}
  const pendingActions: Record<string, boolean> = {}
  const eventRefreshKeys: Record<string, boolean> = {}
  let eventRefreshAll = false

  let form: NewBotForm = {
    attempt: 0,
    server: "",
    submitting: false,
    submitAttempt: 0,
    error: "",
    nameInvalid: false,
    iconPick: "",
    modelPick: "",
    models: [],
    modelsFor: "",
    modelsLoading: false,
    modelsError: "",
    modelsAttempt: 0,
  }

  let edit: EditBotForm = {
    attempt: 0,
    server: "",
    botId: "",
    botName: "",
    submitting: false,
    submitAttempt: 0,
    error: "",
    nameInvalid: false,
    colorInvalid: false,
    iconPick: "",
    modelPick: "",
    models: [],
    modelsFor: "",
    modelsLoading: false,
    modelsError: "",
    modelsAttempt: 0,
  }

  const disposers: Array<() => void> = []

  // Reports: persisted in the app-wide Store (both halves and windows share the value) and UI
  // interaction state kept per report + component path for the lifetime of this window.
  const reportsStore = Store.Value<StoredReport[]>(REPORT_STORE_KEY, [])
  const tableSorts = new Map<string, { key: string; dir: "asc" | "desc" }>()
  const activeTabs = new Map<string, string>()
  const detailsOpen = new Map<string, boolean>()
  const selectedReports = new Map<string, string>()

  // Vault metadata is the only vault data persisted in Store (never secrets); pending approval
  // requests are ephemeral in-memory values shared across windows through Store.Memory.
  const vaultStore = Store.Value<VaultState>(VAULT_STORE_KEY, { credentials: [], audit: [] })
  const vaultPending = Store.Memory<VaultPending[]>(VAULT_PENDING_KEY, [])
  let vaultCredentialForm: VaultCredentialForm = {
    attempt: 0,
    mode: "create",
    credentialId: "",
    kind: "bearer",
    submitting: false,
    error: "",
    labelInvalid: false,
    originsInvalid: false,
    userInvalid: false,
    headerInvalid: false,
    secretInvalid: false,
  }
  let vaultRequestForm: VaultRequestForm = {
    attempt: 0,
    requestId: "",
    choice: "",
    kind: "bearer",
    submitting: false,
    action: "",
    error: "",
    labelInvalid: false,
    originsInvalid: false,
    userInvalid: false,
    headerInvalid: false,
    secretInvalid: false,
  }
  let vaultIdSeq = 0
  const vaultDeleting: Record<string, boolean> = {}
  const vaultRequestToasts = new Map<string, ToastHandle>()
  let vaultDialogOpening = false

  function bump(): void {
    if (!disposed) changed.Fire()
  }

  function track(connection: { Disconnect(): void }): void {
    disposers.push(() => {
      try {
        connection.Disconnect()
      } catch {}
    })
  }

  function editorText(editor: Editor): string {
    try {
      const text = editor.Text()
      return typeof text === "string" ? text : ""
    } catch {
      return ""
    }
  }

  // Server snapshots ---------------------------------------------------------------------------

  function snapshotServers(): ServerView[] {
    let listed: ServerInfo[] = []
    try {
      const value = Servers.List()
      if (Array.isArray(value)) listed = value
    } catch {
      listed = []
    }
    const views: ServerView[] = []
    for (const raw of listed) {
      if (!raw || typeof raw !== "object") continue
      const key = typeof raw.key === "string" ? raw.key : ""
      if (!key) continue
      let health: ServerHealth | null = null
      try {
        const probed = Servers.Health(key)
        if (probed && typeof probed === "object") health = probed
      } catch {
        health = null
      }
      views.push({
        key,
        name: typeof raw.name === "string" && raw.name ? raw.name : key,
        label: typeof raw.label === "string" ? raw.label : "",
        state: typeof raw.state === "string" ? raw.state : "ready",
        isLocal: raw.isLocal === true,
        current: raw.current === true,
        version: typeof raw.version === "string" ? raw.version : "",
        health,
      })
    }
    return views
  }

  function serverSignature(servers: ServerView[]): string {
    const parts: string[] = []
    for (const server of servers) {
      const health = server.health
      const healthTag = health
        ? `${health.healthy ? "h" : "u"}${health.checking ? "c" : ""}${health.incompatible ? "i" : ""}${health.version ?? ""}`
        : "n"
      parts.push(
        [
          server.key,
          server.name,
          server.label,
          server.state,
          server.isLocal ? "L" : "R",
          server.current ? "C" : "-",
          server.version,
          healthTag,
        ].join(","),
      )
    }
    return parts.join(";")
  }

  function currentServerKey(servers: ServerView[]): string {
    try {
      const key = Servers.Current()
      if (typeof key === "string" && key) return key
    } catch {}
    for (const server of servers) {
      if (server.current) return server.key
    }
    return ""
  }

  function defaultServerKey(servers: ServerView[], preferred?: string): string {
    let ready: ServerView[] = []
    try {
      ready = servers.filter((server) => server.state === "ready")
    } catch {
      ready = []
    }
    if (preferred && ready.some((server) => server.key === preferred)) return preferred
    let current: string | null = null
    try {
      current = Servers.Current()
    } catch {
      current = null
    }
    if (current && ready.some((server) => server.key === current)) return current
    const flagged = ready.find((server) => server.current)
    if (flagged) return flagged.key
    return ready.length > 0 ? ready[0].key : ""
  }

  function noteSlotProps(props: { server?: string; directory?: string } | null | undefined): void {
    if (!props) return
    const server = props.server
    const directory = props.directory
    if (typeof server === "string" && server && typeof directory === "string" && directory) {
      directoryHints[server] = directory
    }
  }

  // RPC + location routing ---------------------------------------------------------------------

  async function resolveDirectory(key: string): Promise<string | undefined> {
    const cached = directoryCache[key]
    if (cached) return cached
    const pending = directoryPending[key]
    if (pending) return pending
    const request = (async () => {
      try {
        const res = await Server.RequestAsync("GET", "/api/location", undefined, {
          server: key,
          timeout: LOCATION_TIMEOUT_S,
        })
        if (res && res.ok) {
          const directory = extractDirectory(res.json)
          if (directory) {
            directoryCache[key] = directory
            return directory
          }
        }
      } catch {}
      return undefined
    })()
    directoryPending[key] = request
    const clear = (): void => {
      if (directoryPending[key] === request) delete directoryPending[key]
    }
    request.then(clear, clear)
    return request
  }

  async function callRpc<T>(key: string, method: string, input: unknown, directory?: string): Promise<RpcResult<T>> {
    let res: ServerResponse<any> | undefined
    try {
      const options: ServerRequestOptions = { server: key, timeout: REQUEST_TIMEOUT_S }
      if (directory) options.directory = directory
      res = await Server.RpcAsync(RPC_ID, method, input, options)
    } catch (error) {
      return { ok: false, kind: "error", message: describeError(error) }
    }
    if (!res || typeof res !== "object") return { ok: false, kind: "error", message: "No response from server" }
    if (res.ok !== true) {
      const message = messageFromResponse(res)
      return { ok: false, kind: isUnavailableRpc(res, message) ? "unavailable" : "error", message }
    }
    const json = res.json
    if (!isRecord(json)) return { ok: false, kind: "error", message: "Empty RPC response" }
    if (!("output" in json)) {
      if (typeof json.type === "string" || typeof json.message === "string") {
        const message = typeof json.message === "string" && json.message ? json.message : messageFromResponse(res)
        return { ok: false, kind: isUnavailableRpc(res, message) ? "unavailable" : "error", message }
      }
      return { ok: false, kind: "error", message: "Empty RPC response" }
    }
    const output = (json as { output?: unknown }).output
    if (output === undefined || output === null) return { ok: false, kind: "error", message: "Empty RPC response" }
    return { ok: true, data: output as T }
  }

  function hintFor(key: string): string | undefined {
    const direct = directoryHints[key]
    if (direct) return direct
    try {
      const route = App.Route()
      if (route && route.server === key && typeof route.directory === "string" && route.directory) {
        return route.directory
      }
    } catch {}
    return undefined
  }

  async function rpcForServer<T>(key: string, method: string, input: unknown): Promise<RpcResult<T>> {
    const hint = hintFor(key)
    if (hint) {
      const first = await callRpc<T>(key, method, input, hint)
      if (first.ok || first.kind !== "unavailable") return first
      // The plugin may be installed at the server's default location instead
      // of the workspace directory the window is looking at.
      const second = await callRpc<T>(key, method, input, undefined)
      if (second.ok) return second
      return second.kind === "unavailable" ? second : first
    }
    const directory = await resolveDirectory(key)
    return callRpc<T>(key, method, input, directory)
  }

  // Per-server bot state -----------------------------------------------------------------------

  function runtimeFor(key: string): ServerRuntime {
    const existing = runtimes[key]
    if (existing) return existing
    const created: ServerRuntime = {
      phase: "idle",
      bots: [],
      error: "",
      fetchedAt: 0,
      epoch: 0,
      running: false,
      dirty: false,
    }
    runtimes[key] = created
    return created
  }

  function refreshServer(key: string): void {
    if (disposed) return
    const rt = runtimeFor(key)
    if (rt.running) {
      rt.dirty = true
      return
    }
    rt.running = true
    rt.dirty = false
    const epoch = rt.epoch
    if (rt.phase === "idle") rt.phase = "loading"
    task.spawn(async () => {
      let outcome: RpcResult<{ bots: unknown }>
      try {
        outcome = await rpcForServer<{ bots: unknown }>(key, "listBots", {})
      } catch (error) {
        outcome = { ok: false, kind: "error", message: describeError(error) }
      }
      if (disposed) return
      if (rt.epoch !== epoch) {
        rt.running = false
        return
      }
      try {
        if (outcome.ok) {
          const rawBots =
            isRecord(outcome.data) && Array.isArray((outcome.data as { bots?: unknown }).bots)
              ? ((outcome.data as { bots: unknown[] }).bots)
              : []
          const bots: BotInfo[] = []
          for (const raw of rawBots) {
            const bot = normalizeBot(raw)
            if (bot) bots.push(bot)
          }
          rt.bots = bots
          rt.phase = "ready"
          rt.error = ""
          rt.fetchedAt = Date.now()
        } else if (outcome.kind === "unavailable") {
          rt.bots = []
          rt.phase = "unavailable"
          rt.error = ""
          rt.fetchedAt = Date.now()
        } else {
          rt.phase = "error"
          rt.error = outcome.message || "Could not load bots"
          rt.fetchedAt = Date.now()
        }
        bump()
      } finally {
        rt.running = false
        if (!disposed && rt.epoch === epoch && rt.dirty) {
          rt.dirty = false
          refreshServer(key)
        }
      }
    })
  }

  function syncRuntimes(servers: ServerView[]): void {
    const ready: Record<string, boolean> = {}
    for (const server of servers) {
      if (server.state !== "ready") continue
      ready[server.key] = true
      const rt = runtimeFor(server.key)
      if (rt.phase === "idle") refreshServer(server.key)
    }
    for (const key of Object.keys(runtimes)) {
      if (ready[key]) continue
      const rt = runtimes[key]
      if (rt) rt.epoch += 1
      delete runtimes[key]
    }
  }

  function refreshReadyServers(servers?: ServerView[]): void {
    if (disposed) return
    const list = servers || snapshotServers()
    for (const server of list) {
      if (server.state === "ready") refreshServer(server.key)
    }
  }

  function onServersChanged(): void {
    if (disposed) return
    const servers = snapshotServers()
    const signature = serverSignature(servers)
    if (signature !== lastServerSignature) {
      lastServerSignature = signature
      syncRuntimes(servers)
    }
    bump()
  }

  function onSessionEvent(event: ServerEvent): void {
    if (disposed || !event) return
    const key =
      typeof event.server === "string" && event.server
        ? event.server
        : typeof event.serverId === "string"
          ? event.serverId
          : ""
    if (!key) eventRefreshAll = true
    else eventRefreshKeys[key] = true
    if (eventTimer !== null) return
    eventTimer = setTimeout(() => {
      eventTimer = null
      if (disposed) return
      const all = eventRefreshAll
      eventRefreshAll = false
      const keys = Object.keys(eventRefreshKeys)
      for (const item of keys) delete eventRefreshKeys[item]
      if (all) {
        refreshReadyServers()
        return
      }
      const servers = snapshotServers()
      for (const server of servers) {
        if (server.state === "ready" && keys.indexOf(server.key) >= 0) refreshServer(server.key)
      }
    }, EVENT_DEBOUNCE_MS)
  }

  function pollOnce(): void {
    if (disposed) return
    const servers = snapshotServers()
    const signature = serverSignature(servers)
    if (signature !== lastServerSignature) {
      lastServerSignature = signature
      syncRuntimes(servers)
    }
    if (!windowVisible) return
    refreshReadyServers(servers)
  }

  // Actions ------------------------------------------------------------------------------------

  function closeOpenDialog(): void {
    try {
      Dialog.Close()
    } catch {}
  }

  function openDashboardDialog(): void {
    try {
      Dialog.Open(DIALOG_DASHBOARD)
    } catch (error) {
      try {
        Toast.Error("Could not open Bots", describeError(error))
      } catch {}
    }
  }

  /**
   * Open the dedicated Bots panel in a session route; on other routes (or if
   * the panel cannot open) fall back to the dashboard dialog so it always works.
   */
  function openBotsInterface(): void {
    closeOpenDialog()
    refreshReadyServers()
    let opened = false
    try {
      if (App.Route().kind === "session") {
        Layout.OpenPanel(PANEL_BOTS)
        opened = true
      }
    } catch {
      opened = false
    }
    if (!opened) openDashboardDialog()
  }

  async function openBotChat(server: ServerView, bot: BotInfo): Promise<void> {
    const actionKey = `open:${server.key}:${bot.id}`
    if (pendingActions[actionKey]) return
    pendingActions[actionKey] = true
    bump()
    try {
      const res = await rpcForServer<{ sessionID?: unknown; directory?: unknown }>(server.key, "ensureChat", {
        id: bot.id,
      })
      if (disposed) return
      if (!res.ok) {
        const description =
          res.kind === "unavailable"
            ? `opencode-bot is not available on ${server.name}.`
            : res.message || `Could not reach ${server.name}.`
        try {
          Toast.Error("Could not open bot chat", description)
        } catch {}
        return
      }
      const sessionID = isRecord(res.data) && typeof res.data.sessionID === "string" ? res.data.sessionID : ""
      if (!sessionID) {
        try {
          Toast.Error("Could not open bot chat", "The bot did not return a chat session.")
        } catch {}
        return
      }
      refreshServer(server.key)
      let tabId: string | null = null
      try {
        tabId = Tabs.Open({ server: server.key, sessionId: sessionID, focus: true }) ?? null
      } catch (error) {
        try {
          Toast.Error("Could not open bot chat", describeError(error))
        } catch {}
        return
      }
      if (!tabId) {
        try {
          Toast.Error("Could not open bot chat", `The chat session on ${server.name} could not be opened.`)
        } catch {}
        return
      }
      closeOpenDialog()
    } finally {
      delete pendingActions[actionKey]
      bump()
    }
  }

  async function deleteBot(server: ServerView, bot: BotInfo): Promise<void> {
    let confirmed = false
    try {
      confirmed = await Dialog.ConfirmAsync({
        title: `Delete bot "${bot.name}"?`,
        body: `This removes ${bot.name} from ${server.name}. Its chat session stays in the session list.`,
        confirmLabel: "Delete bot",
        destructive: true,
      })
    } catch (error) {
      try {
        Toast.Error("Could not delete bot", describeError(error))
      } catch {}
      return
    }
    if (!confirmed || disposed) return
    const actionKey = `delete:${server.key}:${bot.id}`
    if (pendingActions[actionKey]) return
    pendingActions[actionKey] = true
    bump()
    try {
      const res = await rpcForServer<{ deleted?: unknown }>(server.key, "deleteBot", { id: bot.id })
      if (disposed) return
      if (!res.ok) {
        const description =
          res.kind === "unavailable"
            ? `opencode-bot is not available on ${server.name}.`
            : res.message || `Could not reach ${server.name}.`
        try {
          Toast.Error("Could not delete bot", description)
        } catch {}
        return
      }
      const deleted = isRecord(res.data) && res.data.deleted === true
      if (deleted) {
        try {
          Toast.Success("Bot deleted", `${bot.name} was removed from ${server.name}.`)
        } catch {}
      } else {
        try {
          Toast.Error("Could not delete bot", `${server.name} did not confirm that ${bot.name} was deleted.`)
        } catch {}
      }
      refreshServer(server.key)
    } finally {
      delete pendingActions[actionKey]
      bump()
    }
  }

  // New bot dialog state -----------------------------------------------------------------------

  function resetNewBotForm(): void {
    form = {
      attempt: form.attempt + 1,
      server: "",
      submitting: false,
      submitAttempt: form.submitAttempt + 1,
      error: "",
      nameInvalid: false,
      iconPick: "",
      modelPick: "",
      models: [],
      modelsFor: "",
      modelsLoading: false,
      modelsError: "",
      modelsAttempt: form.modelsAttempt + 1,
    }
    try {
      nameEditor.SetText("")
    } catch {}
    try {
      systemEditor.SetText("")
    } catch {}
  }

  /** Host catalog for the window's current server; empty for other servers or when unavailable. */
  function hostModelOptions(serverKey: string): ModelOption[] {
    if (!Models || !serverKey) return []
    try {
      const current = currentServerKey(snapshotServers())
      if (!current || current !== serverKey) return []
      return modelOptionsFromHost(Models.List())
    } catch {
      return []
    }
  }

  function fetchModels(serverKey: string): void {
    form.modelsAttempt += 1
    const attempt = form.modelsAttempt
    form.modelsFor = serverKey
    form.models = []
    form.modelsError = ""
    form.modelsLoading = serverKey.length > 0
    if (!serverKey) {
      form.modelPick = ""
      bump()
      return
    }
    const hostOptions = hostModelOptions(serverKey)
    if (hostOptions.length > 0) {
      form.models = hostOptions
      form.modelsLoading = false
      if (form.modelPick && !hostOptions.some((option) => option.value === form.modelPick)) form.modelPick = ""
      bump()
      return
    }
    bump()
    task.spawn(async () => {
      let options: ModelOption[] = []
      let failure = ""
      try {
        const directory = hintFor(serverKey) || (await resolveDirectory(serverKey))
        const requestOptions: ServerRequestOptions = { server: serverKey, timeout: REQUEST_TIMEOUT_S }
        if (directory) requestOptions.directory = directory
        const res = await Server.RequestAsync("GET", "/api/model", undefined, requestOptions)
        if (disposed || form.modelsAttempt !== attempt) return
        if (!res || res.ok !== true) {
          failure = "Could not load models from this server."
        } else {
          options = extractModels(res.json)
          if (options.length === 0) failure = "No models reported by this server."
        }
      } catch {
        if (disposed || form.modelsAttempt !== attempt) return
        failure = "Could not load models from this server."
      }
      if (disposed || form.modelsAttempt !== attempt) return
      form.models = options
      form.modelsLoading = false
      form.modelsError = failure
      if (form.modelPick && !options.some((option) => option.value === form.modelPick)) form.modelPick = ""
      bump()
    })
  }

  function openNewBotDialog(preferred?: string): void {
    const servers = snapshotServers()
    const server = defaultServerKey(servers, preferred)
    resetNewBotForm()
    form.server = server
    fetchModels(server)
    try {
      Dialog.Open(DIALOG_NEW_BOT, { server })
    } catch (error) {
      try {
        Toast.Error("Could not open New bot", describeError(error))
      } catch {}
    }
  }

  function closeNewBotDialog(): void {
    closeOpenDialog()
    resetNewBotForm()
    bump()
  }

  async function submitNewBot(): Promise<void> {
    if (form.submitting || disposed) return
    const servers = snapshotServers()
    const server = servers.find((item) => item.key === form.server && item.state === "ready")
    const name = editorText(nameEditor).trim()
    form.nameInvalid = name.length === 0
    if (!server) {
      form.error = "Select a ready server for the bot."
      bump()
      return
    }
    if (!name) {
      form.error = "Enter a name for the bot."
      bump()
      try {
        nameEditor.Focus()
      } catch {}
      return
    }
    const input: Record<string, unknown> = { name }
    const model = form.modelPick.trim()
    if (model) input.model = model
    const system = editorText(systemEditor).trim()
    if (system) input.system = system
    if (form.iconPick) input.icon = form.iconPick
    form.submitting = true
    form.error = ""
    form.submitAttempt += 1
    const attempt = form.submitAttempt
    bump()
    let failure = ""
    let createdName = name
    try {
      const res = await rpcForServer<{ bot?: unknown }>(server.key, "createBot", input)
      if (form.submitAttempt !== attempt) return
      if (!res.ok) {
        failure =
          res.kind === "unavailable"
            ? `opencode-bot is not available on ${server.name}.`
            : res.message || "Could not create the bot."
      } else if (isRecord(res.data)) {
        const bot = normalizeBot((res.data as { bot?: unknown }).bot)
        if (bot) createdName = bot.name
      }
    } catch (error) {
      if (form.submitAttempt !== attempt) return
      failure = describeError(error)
    }
    if (disposed || form.submitAttempt !== attempt) return
    form.submitting = false
    if (failure) {
      form.error = failure
      bump()
      return
    }
    resetNewBotForm()
    closeOpenDialog()
    try {
      Toast.Success("Bot created", `${createdName} is ready on ${server.name}.`)
    } catch {}
    refreshServer(server.key)
    bump()
  }

  // Edit bot dialog state ----------------------------------------------------------------------

  function resetEditBotForm(): void {
    edit = {
      attempt: edit.attempt + 1,
      server: "",
      botId: "",
      botName: "",
      submitting: false,
      submitAttempt: edit.submitAttempt + 1,
      error: "",
      nameInvalid: false,
      colorInvalid: false,
      iconPick: "",
      modelPick: "",
      models: [],
      modelsFor: "",
      modelsLoading: false,
      modelsError: "",
      modelsAttempt: edit.modelsAttempt + 1,
    }
    try {
      editNameEditor.SetText("")
    } catch {}
    try {
      editSystemEditor.SetText("")
    } catch {}
    try {
      editColorEditor.SetText("")
    } catch {}
  }

  function fetchEditModels(serverKey: string): void {
    edit.modelsAttempt += 1
    const attempt = edit.modelsAttempt
    edit.modelsFor = serverKey
    edit.models = []
    edit.modelsError = ""
    edit.modelsLoading = serverKey.length > 0
    if (!serverKey) {
      bump()
      return
    }
    const hostOptions = hostModelOptions(serverKey)
    if (hostOptions.length > 0) {
      edit.models = hostOptions
      edit.modelsLoading = false
      bump()
      return
    }
    bump()
    task.spawn(async () => {
      let options: ModelOption[] = []
      let failure = ""
      try {
        const directory = hintFor(serverKey) || (await resolveDirectory(serverKey))
        const requestOptions: ServerRequestOptions = { server: serverKey, timeout: REQUEST_TIMEOUT_S }
        if (directory) requestOptions.directory = directory
        const res = await Server.RequestAsync("GET", "/api/model", undefined, requestOptions)
        if (disposed || edit.modelsAttempt !== attempt) return
        if (!res || res.ok !== true) {
          failure = "Could not load models from this server."
        } else {
          options = extractModels(res.json)
          if (options.length === 0) failure = "No models reported by this server."
        }
      } catch {
        if (disposed || edit.modelsAttempt !== attempt) return
        failure = "Could not load models from this server."
      }
      if (disposed || edit.modelsAttempt !== attempt) return
      edit.models = options
      edit.modelsLoading = false
      edit.modelsError = failure
      bump()
    })
  }

  function openEditBotDialog(server: ServerView, bot: BotInfo): void {
    resetEditBotForm()
    edit.server = server.key
    edit.botId = bot.id
    edit.botName = bot.name
    edit.modelPick = (bot.model ?? "").trim()
    const icon = bot.icon ? bot.icon.trim().toLowerCase() : ""
    edit.iconPick = isBotIconName(icon) ? icon : ""
    try {
      editNameEditor.SetText(bot.name)
    } catch {}
    try {
      editSystemEditor.SetText(bot.system ?? "")
    } catch {}
    try {
      editColorEditor.SetText(bot.color ?? "")
    } catch {}
    fetchEditModels(server.key)
    try {
      Dialog.Open(DIALOG_EDIT_BOT, { server: server.key, botId: bot.id })
    } catch (error) {
      try {
        Toast.Error("Could not open Edit bot", describeError(error))
      } catch {}
    }
  }

  function closeEditBotDialog(): void {
    closeOpenDialog()
    resetEditBotForm()
    bump()
  }

  function setEditColor(value: string): void {
    if (edit.submitting) return
    try {
      editColorEditor.SetText(value)
    } catch {}
    edit.colorInvalid = false
    if (edit.error) edit.error = ""
    bump()
  }

  async function submitEditBot(): Promise<void> {
    if (edit.submitting || disposed) return
    const servers = snapshotServers()
    const server = servers.find((item) => item.key === edit.server)
    const name = editorText(editNameEditor).trim()
    const model = edit.modelPick.trim()
    const system = editorText(editSystemEditor).trim()
    const color = editorText(editColorEditor).trim()
    edit.nameInvalid = name.length === 0
    edit.colorInvalid = color.length > 0 && !BOT_COLOR_RE.test(color)
    if (!server) {
      edit.error = "The server for this bot is no longer available."
      bump()
      return
    }
    if (!edit.botId) {
      edit.error = "This bot is no longer available."
      bump()
      return
    }
    if (!name) {
      edit.error = "Enter a name for the bot."
      bump()
      try {
        editNameEditor.Focus()
      } catch {}
      return
    }
    if (edit.colorInvalid) {
      edit.error = "Enter a hex color like #7c9cff, or leave it blank."
      bump()
      try {
        editColorEditor.Focus()
      } catch {}
      return
    }
    const input: Record<string, unknown> = {
      id: edit.botId,
      name,
      icon: edit.iconPick ? edit.iconPick : null,
      color: color ? color : null,
      model: model ? model : null,
      system: system ? system : null,
    }
    edit.submitting = true
    edit.error = ""
    edit.submitAttempt += 1
    const attempt = edit.submitAttempt
    const serverKey = server.key
    bump()
    let failure = ""
    let updatedName = name
    try {
      const res = await rpcForServer<{ bot?: unknown }>(serverKey, "updateBot", input)
      if (edit.submitAttempt !== attempt) return
      if (!res.ok) {
        failure =
          res.kind === "unavailable"
            ? `opencode-bot is not available on ${server.name}.`
            : res.message || "Could not update the bot."
      } else {
        const updated = isRecord(res.data) ? normalizeBot((res.data as { bot?: unknown }).bot) : null
        if (updated) updatedName = updated.name
        else failure = `${server.name} did not return the updated bot.`
      }
    } catch (error) {
      if (edit.submitAttempt !== attempt) return
      failure = describeError(error)
    }
    if (disposed || edit.submitAttempt !== attempt) return
    edit.submitting = false
    if (failure) {
      edit.error = failure
      bump()
      return
    }
    resetEditBotForm()
    closeOpenDialog()
    try {
      Toast.Success("Bot updated", `${updatedName} was updated on ${server.name}.`)
    } catch {}
    refreshServer(serverKey)
    bump()
  }

  // Bots search and summary --------------------------------------------------------------------

  function currentSearchTokens(): string[] {
    return searchTokens(editorText(searchEditor))
  }

  function clearBotsSearch(): void {
    try {
      searchEditor.SetText("")
    } catch {}
    bump()
  }

  function countBots(servers: ServerView[], tokens: string[]): { total: number; matching: number } {
    let total = 0
    let matching = 0
    for (const server of servers) {
      if (server.state !== "ready") continue
      const rt = runtimes[server.key]
      if (!rt) continue
      for (const bot of rt.bots) {
        total += 1
        if (botMatchesTokens(bot, server, tokens)) matching += 1
      }
    }
    return { total, matching }
  }

  function botSummary(servers: ServerView[]): string {
    let bots = 0
    let busy = 0
    let running = 0
    for (const server of servers) {
      if (server.state !== "ready") continue
      const rt = runtimes[server.key]
      if (!rt) continue
      for (const bot of rt.bots) {
        bots += 1
        if (bot.busy) busy += 1
        running += bot.counts.running
      }
    }
    const parts: string[] = [`${bots} bot${bots === 1 ? "" : "s"}`]
    if (busy > 0) parts.push(`${busy} busy`)
    if (running > 0) parts.push(`${running} running task${running === 1 ? "" : "s"}`)
    parts.push(`${servers.length} server${servers.length === 1 ? "" : "s"}`)
    return parts.join(" · ")
  }

  function buildBotsSearchField(): UiNode {
    const text = editorText(searchEditor)
    return ui.field({
      key: "search",
      grow: 1,
      shrink: true,
      minW: 0,
      editor: searchEditor,
      icon: "magnifying-glass",
      placeholder: "Search bots…",
      clearable: text.length > 0,
    })
  }

  // Shared node builders -----------------------------------------------------------------------

  /**
   * Visual bot-icon picker shared by the New bot and Edit bot dialogs: the current
   * selection is named in the field header and highlighted on its tile (accent
   * border, tinted fill and check mark). Tiles wrap on narrow dialog widths.
   */
  function buildBotIconPicker(
    view: View,
    selected: string,
    disabled: boolean,
    onPick: (value: string) => void,
  ): UiNode {
    const chosen = botIconPickGlyph(selected)
    const chosenValue = chosen === "mascot" ? "" : chosen
    const option = (value: string, label: string): UiNode => {
      const active = chosenValue === value
      const glyph = botIconPickGlyph(value)
      return ui.col(
        {
          key: `icon-${value || "auto"}`,
          minW: 60,
          maxW: 88,
          grow: 1,
          shrink: true,
          gap: 2,
          px: 6,
          py: 6,
          radius: 8,
          fill: active ? "accent-subtle" : "bg-weak",
          border: active ? "accent" : "border-base",
          borderWidth: active ? 2 : 1,
          selected: active,
          role: "button",
          focusable: true,
          label: `Use ${label} icon`,
          help: value ? `Use the ${label} glyph` : "Automatic: uses the mascot mark",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.55 : 1,
          disabled,
          hover: active || disabled ? undefined : "surface-hover",
          press: disabled ? undefined : "surface-press",
          onPress: view.Handler(() => {
            if (disabled) return
            onPick(value)
          }),
        },
        [
          ui.icon(glyph, { key: "glyph", size: 18, color: active ? "accent" : "icon-base", shrink: false }),
          ui.row({ key: "label-row", w: "full", align: "center", justify: "center", gap: 3, minW: 0 }, [
            ui.text(label, {
              key: "label",
              size: 11,
              weight: active ? "semibold" : "regular",
              color: active ? "text-strong" : "text-weak",
              truncate: true,
              shrink: true,
              minW: 0,
            }),
            active ? ui.icon("circle-check", { key: "check", size: 10, color: "accent", shrink: false }) : null,
          ]),
        ],
      )
    }
    const chosenLabel = botIconPickLabel(selected)
    return ui.col({ key: "field-icon", w: "full", minW: 0, gap: 4 }, [
      ui.row({ key: "label-row", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
        ui.text("Icon (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak", shrink: true, minW: 0 }),
        ui.badge({
          key: "picked",
          text: chosenLabel,
          variant: "accent",
          icon: botIconPickGlyph(selected),
          help: `Selected icon: ${chosenLabel}`,
          shrink: true,
          minW: 0,
        }),
      ]),
      ui.row(
        {
          key: "picker",
          w: "full",
          align: "start",
          gap: 6,
          wrap: true,
          minW: 0,
          role: "group",
          label: "Choose bot icon",
        },
        [option("", "Auto"), ...BOT_ICON_NAMES.map((name) => option(name, BOT_ICON_LABELS[name]))],
      ),
      ui.text("Auto uses the mascot mark.", { key: "hint", size: 11, color: "text-muted", wrap: true }),
    ])
  }

  function actionButton(view: View, key: string, label: string, icon: IconName, variant: ButtonVariant, onPress: () => void): UiNode {
    return ui.button({
      key,
      text: label,
      icon,
      variant,
      size: "small",
      onPress: view.Handler(() => {
        onPress()
      }),
    })
  }

  function buildBotCard(view: View, server: ServerView, bot: BotInfo): UiNode {
    const opening = pendingActions[`open:${server.key}:${bot.id}`] === true
    const deleting = pendingActions[`delete:${server.key}:${bot.id}`] === true
    const actionPending = Object.keys(pendingActions).some(
      (key) => pendingActions[key] === true && key.endsWith(`:${server.key}:${bot.id}`),
    )
    const counts = bot.counts
    const pct = contextPercent(bot.context)
    const persona = personaPreview(bot.system)
    const stats: (UiNode | null)[] = []
    if (counts.running > 0) stats.push(ui.badge({ key: "st-running", text: `${counts.running} running`, variant: "accent" }))
    if (counts.queued > 0) stats.push(ui.badge({ key: "st-queued", text: `${counts.queued} queued`, variant: "neutral" }))
    if (counts.scheduled > 0) stats.push(ui.badge({ key: "st-scheduled", text: `${counts.scheduled} scheduled`, variant: "neutral" }))
    if (counts.failed > 0) stats.push(ui.badge({ key: "st-failed", text: `${counts.failed} failed`, variant: "danger" }))
    if (counts.done > 0) stats.push(ui.badge({ key: "st-done", text: `${counts.done} done`, variant: "subtle" }))
    if (stats.length === 0) stats.push(ui.text("No tasks yet", { key: "st-none", size: 11, color: "text-muted" }))
    return ui.col(
      {
        key: `bot-${server.key}-${bot.id}`,
        w: BOT_CARD_MIN_WIDTH,
        minW: BOT_CARD_MIN_WIDTH,
        maxW: BOT_CARD_MAX_WIDTH,
        grow: 1,
        shrink: true,
        gap: 6,
        pad: 10,
        radius: 8,
        fill: "bg-weak",
        border: "border-base",
        borderWidth: 1,
      },
      [
        ui.row({ key: "top", w: "full", align: "center", gap: 8, minW: 0 }, [
          botAvatar(bot, 32, { key: "avatar" }),
          ui.col({ key: "heading", grow: 1, shrink: true, minW: 0, gap: 3 }, [
            ui.row({ key: "name-row", w: "full", align: "center", gap: 4, wrap: true, minW: 0 }, [
              ui.text(bot.name, {
                key: "name",
                size: 13,
                weight: "semibold",
                color: "text-strong",
                truncate: true,
                grow: 1,
                shrink: true,
                minW: 0,
                help: bot.name,
              }),
              bot.busy ? ui.pill({ key: "busy", text: "busy", tone: "accent" }) : null,
              bot.active
                ? ui.badge({ key: "active", text: "active", variant: "accent", help: "The active bot on this server" })
                : null,
            ]),
            ui.row({ key: "server-row", w: "full", align: "center", gap: 4, wrap: true, minW: 0 }, [
              ui.badge({
                key: "server",
                text: server.name,
                variant: "subtle",
                icon: server.isLocal ? "monitor" : "server",
                help: `${server.name}${server.label ? ` · ${server.label}` : ""} (${server.isLocal ? "local" : "remote"})`,
              }),
            ]),
          ]),
        ]),
        ui.row({ key: "meta-row", w: "full", align: "center", gap: 5, minW: 0 }, [
          ui.text(botMeta(bot), {
            key: "meta",
            size: 11,
            color: "text-weak",
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
            help: botMetaHelp(bot),
          }),
          persona
            ? ui.icon("prompt", {
                key: "persona",
                size: 12,
                color: "icon-weak",
                shrink: false,
                help: `Persona: ${persona}`,
              })
            : null,
        ]),
        pct === null
          ? null
          : ui.progressBar({
              key: "context-bar",
              w: "full",
              value: pct,
              max: 100,
              height: 3,
              tone: pct >= 90 ? "danger" : pct >= 75 ? "warning" : "accent",
              label: `Context usage ${Math.round(pct)}%`,
              help: `Context usage: ${Math.round(pct)}%`,
            }),
        ui.row({ key: "stats", w: "full", align: "center", gap: 4, wrap: true, minW: 0 }, stats),
        ui.row({ key: "actions", w: "full", align: "center", gap: 6, pt: 2, wrap: true, minW: 0 }, [
          ui.button({
            key: "open",
            text: "Open chat",
            icon: "comment",
            variant: "primary",
            size: "small",
            grow: 1,
            shrink: true,
            minW: 0,
            loading: opening,
            disabled: deleting,
            onPress: view.Handler(() => {
              void openBotChat(server, bot)
            }),
          }),
          ui.iconButton({
            key: "edit",
            icon: "edit",
            label: `Edit ${bot.name}`,
            help: `Edit ${bot.name}`,
            variant: "ghost-muted",
            size: "small",
            shrink: false,
            disabled: actionPending,
            onPress: view.Handler(() => {
              openEditBotDialog(server, bot)
            }),
          }),
          deleting
            ? ui.box(
                {
                  key: "delete",
                  w: 26,
                  h: 26,
                  center: true,
                  align: "center",
                  justify: "center",
                  shrink: false,
                  role: "status",
                  label: `Deleting ${bot.name}`,
                  help: `Deleting ${bot.name}…`,
                },
                [ui.loader({ key: "loader", size: 12 })],
              )
            : ui.iconButton({
                key: "delete",
                icon: "trash",
                label: `Delete ${bot.name}`,
                help: `Delete ${bot.name}`,
                variant: "ghost-muted",
                size: "small",
                shrink: false,
                disabled: opening,
                onPress: view.Handler(() => {
                  void deleteBot(server, bot)
                }),
              }),
        ]),
      ],
    )
  }

  function renderServerSection(view: View, server: ServerView, activeKey: string, tokens: string[]): UiNode {
    const active = server.current || server.key === activeKey
    const rt = server.state === "ready" ? runtimes[server.key] : undefined
    const filtering = tokens.length > 0
    const visibleBots = rt && filtering ? rt.bots.filter((bot) => botMatchesTokens(bot, server, tokens)) : rt ? rt.bots : []
    const query = editorText(searchEditor).trim()
    const body: (UiNode | null)[] = []
    if (server.state !== "ready") {
      body.push(ui.text(serverStateLabel(server.state), { key: "state", size: 12, color: "text-weak", wrap: true }))
    } else if (!rt) {
      body.push(
        ui.row({ key: "loading", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          ui.loader({ key: "loader", size: 12 }),
          ui.text("Loading bots…", { key: "text", size: 12, color: "text-weak", shrink: true, minW: 0 }),
        ]),
      )
    } else if (rt.phase === "unavailable") {
      body.push(
        ui.text("opencode-bot not available on this server", {
          key: "unavailable",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      )
    } else if (rt.bots.length === 0) {
      if (rt.phase === "error") {
        body.push(ui.text(rt.error || "Could not load bots from this server.", { key: "error", size: 12, color: "status-danger", wrap: true }))
      } else if (rt.phase === "ready") {
        body.push(ui.text("No bots on this server yet.", { key: "empty", size: 12, color: "text-weak", wrap: true }))
      } else {
        body.push(
          ui.row({ key: "loading", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
            ui.loader({ key: "loader", size: 12 }),
            ui.text("Loading bots…", { key: "text", size: 12, color: "text-weak", shrink: true, minW: 0 }),
          ]),
        )
      }
    } else {
      if (rt.phase === "error") {
        body.push(ui.text(rt.error || "Could not refresh bots.", { key: "error", size: 12, color: "status-danger", wrap: true }))
      }
      if (visibleBots.length === 0) {
        body.push(
          ui.text(`No bots match "${query}" on this server.`, {
            key: "no-match",
            size: 12,
            color: "text-weak",
            wrap: true,
          }),
        )
      } else {
        body.push(
          ui.row(
            { key: "bot-row", w: "full", gap: 8, align: "start", wrap: true, minW: 0 },
            visibleBots.map((bot) => buildBotCard(view, server, bot)),
          ),
        )
      }
    }
    const canCreate = server.state === "ready" && (!rt || rt.phase !== "unavailable")
    const header = ui.row({ key: "head", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
      ui.serverIndicator({
        key: "indicator",
        health: server.health ?? undefined,
        auth: server.state === "auth",
        connecting: server.state === "starting",
      }),
      ui.row({ key: "server-summary", grow: 1, shrink: true, minW: 0, align: "center", gap: 6, wrap: true }, [
        ui.text(server.name, {
          key: "name",
          size: 13,
          weight: "semibold",
          color: "text-strong",
          truncate: true,
          shrink: true,
          minW: 0,
          help: server.name,
        }),
        server.label ? ui.badge({ key: "label", text: server.label, variant: "neutral" }) : null,
        ui.badge({
          key: "scope",
          text: server.isLocal ? "local" : "remote",
          variant: "subtle",
          icon: server.isLocal ? "monitor" : "server",
        }),
        active ? ui.badge({ key: "active", text: "active", variant: "accent" }) : null,
        filtering && rt && rt.bots.length > 0
          ? ui.badge({
              key: "matches",
              text: `${visibleBots.length}/${rt.bots.length}`,
              variant: "subtle",
              help: `${visibleBots.length} of ${rt.bots.length} bots match the search`,
            })
          : null,
      ]),
      canCreate
        ? actionButton(view, "new", "New bot", "plus", "ghost-muted", () => openNewBotDialog(server.key))
        : null,
    ])
    return ui.col(
      {
        key: `server-${server.key}`,
        w: "full",
        minW: 0,
        gap: 8,
        pad: 10,
        radius: 10,
        fill: "surface-1",
        border: "border-base",
        borderWidth: 1,
      },
      [header, ...body],
    )
  }

  function buildDashboardActions(view: View, servers: ServerView[]): UiNode {
    const readyCount = servers.filter((server) => server.state === "ready").length
    return ui.row({ key: "actions", align: "center", gap: 6, wrap: true, minW: 0 }, [
      ui.button({
        key: "new",
        text: "New bot",
        icon: "plus",
        variant: "neutral",
        size: "small",
        disabled: readyCount === 0,
        help: readyCount === 0 ? "Connect a server first" : "Create a bot on a server",
        onPress: view.Handler(() => openNewBotDialog(defaultServerKey(servers))),
      }),
      ui.button({
        key: "vault",
        text: "Vault",
        icon: "lock",
        variant: "neutral",
        size: "small",
        help: "Manage encrypted credentials for your bots",
        onPress: view.Handler(() => openVaultPanel()),
      }),
      ui.button({
        key: "refresh",
        text: "Refresh",
        icon: "refresh",
        variant: "ghost-muted",
        size: "small",
        onPress: view.Handler(() => refreshReadyServers()),
      }),
    ])
  }

  function buildDashboardBody(view: View, servers: ServerView[], activeKey: string): (UiNode | null)[] {
    const tokens = currentSearchTokens()
    const readyCount = servers.filter((server) => server.state === "ready").length
    const body: (UiNode | null)[] = []
    if (servers.length === 0) {
      body.push(
        ui.col({ key: "no-servers", w: "full", minW: 0, pad: 16, align: "center" }, [
          ui.text("No servers are connected yet. Add one in Settings › Servers to see its bots here.", {
            key: "text",
            size: 12,
            color: "text-weak",
            wrap: true,
            textAlign: "center",
          }),
        ]),
      )
    } else {
      if (tokens.length > 0) {
        const counts = countBots(servers, tokens)
        body.push(
          ui.row({ key: "filter-summary", w: "full", align: "center", gap: 8, wrap: true, minW: 0 }, [
            ui.text(`Showing ${counts.matching} of ${counts.total} bot${counts.total === 1 ? "" : "s"}`, {
              key: "text",
              size: 11,
              color: "text-weak",
              grow: 1,
              shrink: true,
              minW: 0,
              truncate: true,
            }),
            ui.button({
              key: "clear",
              text: "Clear search",
              variant: "ghost-muted",
              size: "small",
              onPress: view.Handler(() => clearBotsSearch()),
            }),
          ]),
        )
      }
      if (readyCount === 0) {
        body.push(
          ui.text("No server is ready yet. Bots appear here once a connection is up.", {
            key: "no-ready",
            size: 12,
            color: "text-weak",
            wrap: true,
          }),
        )
      }
      for (const server of servers) body.push(renderServerSection(view, server, activeKey, tokens))
    }
    return body
  }

  function buildDashboard(view: View, inDialog: boolean, servers: ServerView[], activeKey: string): UiNode {
    const actions = buildDashboardActions(view, servers)
    const body = buildDashboardBody(view, servers, activeKey)
    if (inDialog) {
      return ui.col({ key: "opencode-bot-dashboard-dialog", w: "full", h: "full", fill: "bg-base" }, [
        ui.dialogHeader({
          key: "header",
          title: "Bots",
          description: "Every opencode-bot across your connected servers, grouped by where it runs.",
        }),
        ui.row({ key: "toolbar", w: "full", align: "center", gap: 8, px: 16, pb: 6, wrap: true, minW: 0 }, [
          buildBotsSearchField(),
          actions,
        ]),
        ui.row({ key: "summary", w: "full", align: "center", gap: 8, px: 16, pb: 6, minW: 0 }, [
          ui.text(botSummary(servers), {
            key: "count",
            size: 11,
            color: "text-weak",
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ]),
        ui.col(
          { key: "body", w: "full", grow: 1, shrink: true, minH: 0, gap: 12, px: 16, pt: 4, pb: 14, scrollY: true },
          body,
        ),
      ])
    }
    return ui.col({ key: "opencode-bot-home", w: "full", gap: 10, pb: 8 }, [
      ui.row({ key: "home-head", w: "full", align: "center", gap: 8, pt: 4, wrap: true, minW: 0 }, [
        ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
          ui.row({ key: "title-row", align: "center", gap: 6, minW: 0 }, [
            ui.image(
              { key: "brand-logo", src: "icons/mascot-logo.svg", w: 16, h: 16, fit: "contain", label: "Ovin", shrink: false },
              ui.icon("mascot", { key: "icon", size: 16, color: "accent", shrink: false }),
            ),
            ui.text("Bots", { key: "title", size: 14, weight: "semibold", color: "text-strong" }),
          ]),
          ui.text("Your bots across every connected server.", {
            key: "sub",
            size: 11,
            color: "text-weak",
            truncate: true,
            shrink: true,
            minW: 0,
          }),
        ]),
        actions,
      ]),
      ...body,
    ])
  }

  function buildBotsPanel(view: View, servers: ServerView[], activeKey: string): UiNode {
    const actions = buildDashboardActions(view, servers)
    const body = buildDashboardBody(view, servers, activeKey)
    const brand = ui.box(
      {
        key: "brand",
        w: 32,
        h: 32,
        radius: 16,
        fill: "bg-weak",
        border: "border-base",
        borderWidth: 1,
        center: true,
        align: "center",
        justify: "center",
        shrink: false,
      },
      [
        ui.image(
          { key: "brand-logo", src: "icons/mascot-logo.svg", w: 22, h: 22, fit: "contain", label: "Ovin", shrink: false },
          ui.icon("mascot", { key: "glyph", size: 19, color: "accent" }),
        ),
      ],
    )
    return ui.col({ key: "opencode-bot-panel", w: "full", h: "full", fill: "bg-base", gap: 0 }, [
      ui.row({ key: "head", w: "full", align: "center", gap: 8, px: 14, pt: 12, pb: 6, wrap: true, minW: 0 }, [
        brand,
        ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
          ui.text("Bots", { key: "title", size: 15, weight: "semibold", color: "text-strong" }),
          ui.text(botSummary(servers), {
            key: "sub",
            size: 11,
            color: "text-weak",
            truncate: true,
            shrink: true,
            minW: 0,
            help: "Your bots across every connected server.",
          }),
        ]),
      ]),
      ui.row({ key: "toolbar", w: "full", align: "center", gap: 8, px: 14, pb: 8, wrap: true, minW: 0 }, [
        buildBotsSearchField(),
        actions,
      ]),
      ui.col(
        { key: "body", w: "full", grow: 1, shrink: true, minH: 0, gap: 12, px: 14, pt: 4, pb: 14, scrollY: true },
        body,
      ),
    ])
  }

  function renderDashboardDialog(view: View): UiNode | null {
    const servers = snapshotServers()
    const activeKey = currentServerKey(servers)
    const version = `dialog|${changed.Version()}|${searchEditor.Version()}|${editorText(searchEditor)}|${activeKey}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.dashboard", version, () => buildDashboard(view, true, servers, activeKey))
  }

  function renderHome(view: View, props: HomeSlotProps): UiNode | null {
    noteSlotProps(props)
    const servers = snapshotServers()
    const activeKey = props.server || currentServerKey(servers)
    const version = `home|${changed.Version()}|${searchEditor.Version()}|${editorText(searchEditor)}|${activeKey}|${props.directory ?? ""}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.home", version, () => buildDashboard(view, false, servers, activeKey))
  }

  function renderBotsPanel(view: View, props: PanelProps): UiNode | null {
    const servers = snapshotServers()
    const activeKey = currentServerKey(servers)
    noteSlotProps({ server: activeKey, directory: props.directory })
    const version = `panel|${changed.Version()}|${searchEditor.Version()}|${editorText(searchEditor)}|${activeKey}|${props.directory ?? ""}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.panel", version, () => buildBotsPanel(view, servers, activeKey))
  }

  // Sidebar section ----------------------------------------------------------------------------

  function collectMainBots(servers: ServerView[]): MainBotEntry[] {
    const entries: MainBotEntry[] = []
    for (const server of servers) {
      if (server.state !== "ready") continue
      const rt = runtimes[server.key]
      if (!rt || rt.bots.length === 0) continue
      for (const bot of rt.bots) entries.push({ server, bot })
    }
    entries.sort((a, b) => {
      if (a.bot.active !== b.bot.active) return a.bot.active ? -1 : 1
      if (a.bot.busy !== b.bot.busy) return a.bot.busy ? -1 : 1
      const aPending = a.bot.counts.running + a.bot.counts.queued + a.bot.counts.scheduled > 0 ? 1 : 0
      const bPending = b.bot.counts.running + b.bot.counts.queued + b.bot.counts.scheduled > 0 ? 1 : 0
      if (aPending !== bPending) return bPending - aPending
      if (a.bot.updatedAt !== b.bot.updatedAt) return b.bot.updatedAt - a.bot.updatedAt
      const byName = a.bot.name.localeCompare(b.bot.name)
      if (byName !== 0) return byName
      return a.server.name.localeCompare(b.server.name)
    })
    return entries
  }

  function buildSidebarBotTile(view: View, server: ServerView, bot: BotInfo): UiNode {
    const pending = pendingActions[`open:${server.key}:${bot.id}`] === true
    const flags: (UiNode | null)[] = []
    if (bot.active) flags.push(ui.box({ key: "active", w: 6, h: 6, radius: 3, fill: "accent", help: "Active bot" }))
    if (bot.busy) flags.push(ui.loader({ key: "busy", size: 8 }))
    if (pending) flags.push(ui.loader({ key: "pending", size: 8 }))
    const help = [
      `${bot.name} · ${server.name} (${server.isLocal ? "local" : "remote"})`,
      bot.active ? "active" : "",
      bot.busy ? "busy" : "",
      botMeta(bot),
      "Open chat",
    ]
      .filter((part) => part.length > 0)
      .join(" · ")
    return ui.col(
      {
        key: `bot-${server.key}-${bot.id}`,
        w: 52,
        shrink: false,
        align: "center",
        gap: 1,
        py: 2,
        px: 2,
        radius: 8,
        hover: "surface-hover",
        cursor: "pointer",
        focusable: true,
        role: "button",
        label: `${bot.name} on ${server.name}. Open chat.`,
        help,
        onPress: view.Handler(() => {
          void openBotChat(server, bot)
        }),
      },
      [
        botAvatar(bot, 42, { key: "avatar" }),
        ui.text(bot.name, {
          key: "name",
          size: 10,
          weight: bot.active ? "semibold" : "regular",
          color: bot.active ? "text-strong" : "text-base",
          truncate: true,
          w: "full",
          textAlign: "center",
        }),
        ui.row({ key: "flags", w: "full", h: 8, align: "center", justify: "center", gap: 3 }, flags),
      ],
    )
  }

  /** Compact diagnostic lines kept beneath the main-bot rail when a server has a problem. */
  function buildSidebarNotices(view: View, servers: ServerView[]): (UiNode | null)[] {
    const nodes: (UiNode | null)[] = []
    for (const server of servers) {
      if (server.state !== "ready") {
        const label = serverStateLabel(server.state)
        nodes.push(
          ui.text(`${server.name}: ${label}`, {
            key: `notice-state-${server.key}`,
            w: "full",
            size: 10,
            color: "text-muted",
            px: 8,
            truncate: true,
            shrink: true,
            minW: 0,
            help: `${server.name}: ${label}`,
          }),
        )
        continue
      }
      const rt = runtimes[server.key]
      if (!rt) continue
      if (rt.phase === "unavailable") {
        nodes.push(
          ui.text(`${server.name}: opencode-bot not available`, {
            key: `notice-unavailable-${server.key}`,
            w: "full",
            size: 10,
            color: "text-muted",
            px: 8,
            truncate: true,
            shrink: true,
            minW: 0,
            help: "opencode-bot not available on this server",
          }),
        )
      } else if (rt.phase === "error") {
        const message = rt.error || "Could not load bots"
        nodes.push(
          ui.text(`${server.name}: ${message}`, {
            key: `notice-error-${server.key}`,
            w: "full",
            size: 10,
            color: "status-danger",
            px: 8,
            truncate: true,
            shrink: true,
            minW: 0,
            help: message,
          }),
        )
      }
    }
    return nodes
  }

  function buildSidebarServer(view: View, server: ServerView, activeKey: string): UiNode {
    const active = server.current || server.key === activeKey
    const rt = server.state === "ready" ? runtimes[server.key] : undefined
    const body: (UiNode | null)[] = []
    if (server.state !== "ready") {
      body.push(
        ui.text(serverStateLabel(server.state), {
          key: "state",
          w: "full",
          size: 11,
          color: "text-muted",
          truncate: true,
          shrink: true,
          minW: 0,
        }),
      )
    } else if (!rt) {
      body.push(
        ui.row({ key: "loading", w: "full", align: "center", gap: 5, px: 4, wrap: true, minW: 0 }, [
          ui.loader({ key: "loader", size: 11 }),
          ui.text("Loading bots…", { key: "text", size: 11, color: "text-muted", shrink: true, minW: 0 }),
        ]),
      )
    } else if (rt.phase === "unavailable") {
      body.push(
        ui.text("opencode-bot not available", {
          key: "unavailable",
          w: "full",
          size: 11,
          color: "text-muted",
          px: 4,
          truncate: true,
          shrink: true,
          minW: 0,
          help: "opencode-bot not available on this server",
        }),
      )
    } else if (rt.bots.length === 0) {
      if (rt.phase === "error") {
        body.push(
          ui.text(rt.error || "Could not load bots", {
            key: "error",
            w: "full",
            size: 11,
            color: "status-danger",
            px: 4,
            truncate: true,
            shrink: true,
            minW: 0,
            help: rt.error,
          }),
        )
      } else if (rt.phase === "ready") {
        body.push(
          ui.row({ key: "empty", w: "full", align: "center", gap: 4, px: 4, wrap: true, minW: 0 }, [
            ui.text("No bots yet", {
              key: "text",
              size: 11,
              color: "text-muted",
              grow: 1,
              shrink: true,
              minW: 0,
              truncate: true,
              help: "No bots yet",
            }),
            ui.button({
              key: "new",
              text: "New bot",
              variant: "ghost-muted",
              size: "small",
              shrink: true,
              minW: 0,
              onPress: view.Handler(() => openNewBotDialog(server.key)),
            }),
          ]),
        )
      } else {
        body.push(
          ui.row({ key: "loading", w: "full", align: "center", gap: 5, px: 4, wrap: true, minW: 0 }, [
            ui.loader({ key: "loader", size: 11 }),
            ui.text("Loading bots…", { key: "text", size: 11, color: "text-muted", shrink: true, minW: 0 }),
          ]),
        )
      }
    } else {
      if (rt.phase === "error") {
        body.push(
          ui.text(rt.error || "Could not refresh bots", {
            key: "error",
            w: "full",
            size: 11,
            color: "status-danger",
            px: 4,
            truncate: true,
            shrink: true,
            minW: 0,
            help: rt.error,
          }),
        )
      }
      body.push(
        ui.row(
          { key: "bot-rail", w: "full", gap: 2, align: "start", wrap: false, scrollX: true, pb: 2 },
          rt.bots.map((bot) => buildSidebarBotTile(view, server, bot)),
        ),
      )
    }
    const header = ui.row({ key: "head", w: "full", align: "center", gap: 5, wrap: true, minW: 0 }, [
      ui.serverIndicator({
        key: "indicator",
        health: server.health ?? undefined,
        auth: server.state === "auth",
        connecting: server.state === "starting",
      }),
      ui.text(server.name, {
        key: "name",
        size: 11,
        weight: "medium",
        color: "text-weak",
        truncate: true,
        grow: 1,
        shrink: true,
        minW: 0,
        help: server.name,
      }),
      server.label ? ui.badge({ key: "label", text: server.label, variant: "subtle", help: server.label }) : null,
      server.isLocal && !server.label ? ui.badge({ key: "local", text: "local", variant: "subtle" }) : null,
      active ? ui.badge({ key: "active", text: "active", variant: "accent" }) : null,
    ])
    return ui.col({ key: `server-${server.key}`, w: "full", gap: 2, px: 8, py: 3 }, [header, ...body])
  }

  function buildSidebar(view: View, servers: ServerView[], activeKey: string): UiNode {
    const entries = servers.length > 0 ? collectMainBots(servers) : []
    const busyCount = entries.filter((entry) => entry.bot.busy).length
    const rail = entries.slice(0, SIDEBAR_MAIN_BOTS)
    const overflow = entries.length - rail.length
    const nodes: (UiNode | null)[] = []
    nodes.push(
      ui.row({ key: "head", w: "full", align: "center", gap: 4, px: 8, pt: 8, pb: 2, wrap: true, minW: 0 }, [
        ui.image(
          { key: "brand-logo", src: "icons/mascot-logo.svg", w: 13, h: 13, fit: "contain", label: "Ovin", shrink: false },
          ui.icon("mascot", { key: "icon", size: 13, color: "accent", shrink: false }),
        ),
        ui.text("Bots", {
          key: "title",
          size: 11,
          weight: "semibold",
          color: "text-weak",
          grow: 1,
          shrink: true,
          minW: 0,
          truncate: true,
        }),
        entries.length > 0
          ? ui.badge({
              key: "count",
              text: String(entries.length),
              variant: "subtle",
              help: `${entries.length} bot${entries.length === 1 ? "" : "s"} across your servers`,
            })
          : null,
        busyCount > 0
          ? ui.box({
              key: "busy",
              w: 6,
              h: 6,
              radius: 3,
              fill: "accent",
              shrink: false,
              help: `${busyCount} bot${busyCount === 1 ? "" : "s"} busy`,
            })
          : null,
        ui.button({
          key: "more",
          text: "See more",
          variant: "ghost-muted",
          size: "small",
          shrink: true,
          minW: 0,
          help: entries.length > 0 ? `See all ${entries.length} bots across your servers` : "See all bots across your servers",
          onPress: view.Handler(() => openBotsInterface()),
        }),
        ui.iconButton({
          key: "vault",
          icon: "lock",
          size: "small",
          variant: "ghost-muted",
          label: "Vault",
          help: "Manage encrypted credentials for your bots",
          onPress: view.Handler(() => openVaultPanel()),
        }),
        ui.iconButton({
          key: "new",
          icon: "plus",
          size: "small",
          variant: "ghost-muted",
          label: "New bot",
          help: "New bot",
          onPress: view.Handler(() => openNewBotDialog(defaultServerKey(servers))),
        }),
        ui.iconButton({
          key: "refresh",
          icon: "refresh",
          size: "small",
          variant: "ghost-muted",
          label: "Refresh bots",
          help: "Refresh bots",
          onPress: view.Handler(() => refreshReadyServers()),
        }),
      ]),
    )
    if (servers.length === 0) {
      nodes.push(ui.text("No servers connected", { key: "no-servers", size: 11, color: "text-muted", px: 8, py: 4, wrap: true }))
      return ui.col({ key: "opencode-bot-sidebar", w: "full", minW: 0, gap: 4, pb: 4 }, nodes)
    }
    if (rail.length > 0) {
      nodes.push(
        ui.row(
          { key: "bot-rail", w: "full", gap: 2, px: 6, align: "start", wrap: false, scrollX: true, pb: 1 },
          rail.map((entry) => buildSidebarBotTile(view, entry.server, entry.bot)),
        ),
      )
      if (overflow > 0) {
        nodes.push(
          ui.text(`+${overflow} more`, {
            key: "more-hint",
            size: 10,
            color: "text-muted",
            px: 8,
            help: `See all ${entries.length} bots across your servers`,
          }),
        )
      }
      for (const notice of buildSidebarNotices(view, servers)) nodes.push(notice)
      return ui.col({ key: "opencode-bot-sidebar", w: "full", minW: 0, gap: 4, pb: 6 }, nodes)
    }
    for (const server of servers) nodes.push(buildSidebarServer(view, server, activeKey))
    return ui.col({ key: "opencode-bot-sidebar", w: "full", minW: 0, gap: 4, pb: 6 }, nodes)
  }

  function renderSidebar(view: View, props: SidebarSlotProps): UiNode | null {
    noteSlotProps(props)
    const servers = snapshotServers()
    const activeKey = props.server || currentServerKey(servers)
    const version = `sidebar|${changed.Version()}|${activeKey}|${props.directory ?? ""}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.sidebar", version, () => buildSidebar(view, servers, activeKey))
  }

  // Reports ------------------------------------------------------------------------------------

  function reportStateKey(reportId: string, path: string): string {
    return `r:${reportId}:${path}`
  }

  function setStateValue<K, V>(map: Map<K, V>, key: K, value: V): void {
    if (!map.has(key) && map.size >= STATE_MAP_CAP) {
      const oldest = map.keys().next()
      if (!oldest.done) map.delete(oldest.value)
    }
    map.set(key, value)
  }

  function routeSessionId(): string {
    try {
      const route = App.Route()
      if (route && typeof route.sessionId === "string") return route.sessionId
    } catch {}
    return ""
  }

  function readStoredReports(): StoredReport[] {
    try {
      const value = reportsStore.Get()
      if (!Array.isArray(value)) return []
      const reports: StoredReport[] = []
      for (const entry of value) {
        if (isStoredReport(entry)) reports.push(entry)
      }
      return reports
    } catch {
      return []
    }
  }

  function writeStoredReports(reports: StoredReport[]): void {
    try {
      reportsStore.Set(reports)
    } catch {}
  }

  function selectReport(sessionId: string, id: string): void {
    const key = sessionId || ""
    if (!id) {
      selectedReports.delete(key)
      return
    }
    setStateValue(selectedReports, key, id)
  }

  /** Upsert a parsed report (deduped by session + code hash), cap the store at 40 newest, select it. */
  function storeReport(sessionId: string, code: string, report: ReportDoc): StoredReport {
    const now = Date.now()
    const id = reportDocumentId(sessionId, code)
    const list = readStoredReports()
    const existing = list.find((item) => item.id === id)
    const entry: StoredReport = existing
      ? {
          id,
          sessionId: existing.sessionId || sessionId,
          title: report.title,
          report,
          createdAt: existing.createdAt || now,
          updatedAt: now,
        }
      : { id, sessionId, title: report.title, report, createdAt: now, updatedAt: now }
    const next = [entry, ...list.filter((item) => item.id !== id)]
    next.sort((a, b) => b.updatedAt - a.updatedAt)
    writeStoredReports(next.slice(0, REPORT_MAX_STORED))
    selectReport(entry.sessionId, id)
    bump()
    return entry
  }

  function openReportsPanel(): void {
    let isSession = false
    try {
      isSession = App.Route().kind === "session"
    } catch {
      isSession = false
    }
    if (!isSession) {
      try {
        Toast.Error("Could not open Reports", "Open a chat session first to view its reports.")
      } catch {}
      return
    }
    try {
      Layout.OpenPanel(PANEL_REPORTS)
    } catch (error) {
      try {
        Toast.Error("Could not open Reports", describeError(error))
      } catch {}
    }
  }

  function openReportInPanel(sessionId: string | undefined, code: string): void {
    try {
      const report = parseReport(code)
      if (!report) return
      const sid = sessionId || routeSessionId()
      storeReport(sid, code, report)
      openReportsPanel()
    } catch {}
  }

  function compareReportCells(a: ReportCell, b: ReportCell): number {
    if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0
    if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" })
  }

  function sortReportRows(
    rows: Array<Record<string, ReportCell>>,
    key: string,
    dir: "asc" | "desc",
  ): Array<Record<string, ReportCell>> {
    const factor = dir === "desc" ? -1 : 1
    return rows.slice().sort((left, right) => {
      const a = left[key]
      const b = right[key]
      const aMissing = a === undefined || a === ""
      const bMissing = b === undefined || b === ""
      if (aMissing && bMissing) return 0
      if (aMissing) return 1
      if (bMissing) return -1
      return compareReportCells(a as ReportCell, b as ReportCell) * factor
    })
  }

  function metricToneColor(tone: ReportTone): SemanticToken {
    switch (tone) {
      case "positive":
        return "status-success"
      case "warning":
        return "status-warning"
      case "danger":
        return "status-danger"
      default:
        return "text-strong"
    }
  }

  function reportColumnAlign(align: ReportAlign | undefined): "start" | "center" | "end" | undefined {
    if (align === "left") return "start"
    if (align === "right") return "end"
    if (align === "center") return "center"
    return undefined
  }

  function calloutStyle(tone: ReportCalloutTone): {
    fill: SemanticToken
    border: SemanticToken
    icon: IconName
    color: SemanticToken
  } {
    switch (tone) {
      case "success":
        return { fill: "status-success-bg", border: "status-success", icon: "circle-check", color: "status-success" }
      case "warning":
        return { fill: "status-warning-bg", border: "status-warning", icon: "warning", color: "status-warning" }
      case "danger":
        return { fill: "status-danger-bg", border: "status-danger", icon: "circle-x", color: "status-danger" }
      default:
        return { fill: "status-info-bg", border: "status-info", icon: "info", color: "status-info" }
    }
  }

  function formatReportNumber(value: number): string {
    if (!Number.isFinite(value)) return "—"
    if (Number.isInteger(value)) return String(value)
    return String(Math.round(value * 100) / 100)
  }

  function reportSection(key: string, title: string | undefined, body: UiNode[]): UiNode {
    const children: (UiNode | null)[] = []
    if (title) {
      children.push(
        ui.text(title, {
          key: "title",
          size: 12,
          weight: "semibold",
          color: "text-strong",
          wrap: true,
          help: title,
        }),
      )
    }
    for (const node of body) children.push(node)
    return ui.col({ key, w: "full", minW: 0, gap: 6 }, children)
  }

  function logReportError(scope: string, error: unknown): void {
    try {
      console.error(`opencode-bot report render (${scope}):`, error)
    } catch {}
  }

  /** Visible diagnostic card used when report rendering throws instead of silently dropping the card. */
  function reportErrorCard(error: unknown): UiNode {
    return ui.col(
      {
        key: "report-error",
        w: "full",
        minW: 0,
        gap: 4,
        pad: 10,
        radius: 8,
        fill: "status-danger-bg",
        border: "status-danger",
        borderWidth: 1,
      },
      [
        ui.text("Report render failed", { key: "title", size: 12, weight: "semibold", color: "status-danger" }),
        ui.text(describeError(error), {
          key: "message",
          size: 11,
          color: "text-weak",
          wrap: true,
          selectable: true,
        }),
      ],
    )
  }

  function renderReportMetrics(component: ReportMetricsComponent, reportId: string, path: string): UiNode {
    const key = reportStateKey(reportId, path)
    const tiles = component.items.map((item, index) => {
      const valueText = typeof item.value === "number" ? String(item.value) : item.value
      return ui.col(
        {
          key: `tile-${index}`,
          gap: 2,
          pad: 8,
          radius: 8,
          fill: "bg-weak",
          border: "border-base",
          borderWidth: 1,
          minW: 96,
          grow: 1,
          shrink: true,
        },
        [
          ui.text(item.label, {
            key: "label",
            size: 11,
            color: "text-weak",
            truncate: true,
            shrink: true,
            minW: 0,
            help: item.label,
          }),
          ui.text(valueText, {
            key: "value",
            size: 16,
            weight: "semibold",
            color: metricToneColor(item.tone),
            truncate: true,
            shrink: true,
            minW: 0,
            help: valueText,
          }),
          item.detail
            ? ui.text(item.detail, { key: "detail", size: 11, color: "text-muted", wrap: true, shrink: true, minW: 0 })
            : null,
        ],
      )
    })
    return reportSection(key, component.title, [
      ui.row({ key: "tiles", w: "full", minW: 0, gap: 6, wrap: true, align: "stretch" }, tiles),
    ])
  }

  /**
   * Native chart built from basic UiNodes (host `ui.chart` is intentionally not
   * used for now, for compatibility): one horizontal bar per label (up to 12
   * rows, evenly sampled for longer series), scaled to the value range.
   */
  function renderReportChartFallback(component: ReportChartComponent, key: string): UiNode {
    const values = component.series[0]?.values ?? []
    const labels = component.labels ?? []
    const total = values.length
    if (total === 0) {
      return ui.col({ key, w: "full", minW: 0, gap: 4 }, [
        ui.text("No chart data.", { key: "empty", size: 11, color: "text-muted", wrap: true }),
      ])
    }
    const maxRows = 12
    const indices: number[] = []
    if (total <= maxRows) {
      for (let index = 0; index < total; index += 1) indices.push(index)
    } else {
      const step = (total - 1) / (maxRows - 1)
      for (let row = 0; row < maxRows; row += 1) {
        const index = Math.round(row * step)
        if (indices[indices.length - 1] !== index) indices.push(index)
      }
    }
    let lo = 0
    let hi = 1
    if (component.range && component.range.length >= 2) {
      lo = component.range[0]
      hi = component.range[1]
    } else {
      let min = 0
      let max = 0
      for (const value of values) {
        if (!Number.isFinite(value)) continue
        if (value < min) min = value
        if (value > max) max = value
      }
      lo = min
      hi = max
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      lo = 0
      hi = 1
    }
    const rows: (UiNode | null)[] = []
    for (const index of indices) {
      const value = values[index]
      const label = labels[index] && labels[index].trim() ? labels[index] : `#${index + 1}`
      const fraction = typeof value === "number" && Number.isFinite(value) ? (value - lo) / (hi - lo) : 0
      const pct = Math.max(2, Math.min(100, Math.round(fraction * 100)))
      const valueText = typeof value === "number" ? formatReportNumber(value) : "—"
      rows.push(
        ui.row({ key: `row-${index}`, w: "full", align: "center", gap: 6, minW: 0 }, [
          ui.text(label, {
            key: "label",
            w: 84,
            minW: 32,
            size: 11,
            color: "text-weak",
            truncate: true,
            help: label,
            shrink: true,
          }),
          ui.box(
            {
              key: "track",
              grow: 1,
              shrink: true,
              minW: 24,
              h: 10,
              radius: 3,
              fill: "bg-weak",
              border: "border-base",
              borderWidth: 1,
            },
            [
              ui.box({
                key: "bar",
                w: `${pct}%`,
                h: "full",
                radius: 3,
                fill: typeof value === "number" && value < 0 ? "status-danger" : "accent",
              }),
            ],
          ),
          ui.text(valueText, {
            key: "value",
            w: 56,
            minW: 0,
            size: 11,
            color: "text-base",
            textAlign: "end",
            truncate: true,
            tabular: true,
            shrink: true,
            help: valueText,
          }),
        ]),
      )
    }
    if (total > indices.length) {
      rows.push(
        ui.text(`Showing ${indices.length} of ${total} points.`, {
          key: "sampled",
          size: 11,
          color: "text-muted",
          wrap: true,
        }),
      )
    }
    if (component.series.length > 1) {
      const name = component.series[0].name || "Series 1"
      rows.push(
        ui.text(`First series only · ${name}`, { key: "series-hint", size: 11, color: "text-muted", wrap: true }),
      )
    }
    return ui.col({ key, w: "full", minW: 0, gap: 4 }, rows)
  }

  function renderReportChart(component: ReportChartComponent, reportId: string, path: string): UiNode {
    const key = reportStateKey(reportId, path)
    const children: (UiNode | null)[] = []
    if (component.title) {
      children.push(
        ui.text(component.title, {
          key: "title",
          size: 12,
          weight: "semibold",
          color: "text-strong",
          wrap: true,
          help: component.title,
        }),
      )
    }
    children.push(renderReportChartFallback(component, `${key}/bars`))
    return ui.col({ key, w: "full", minW: 0, gap: 4 }, children)
  }

  function renderReportTable(view: View, component: ReportTableComponent, reportId: string, path: string): UiNode {
    const key = reportStateKey(reportId, path)
    const stored = tableSorts.get(key)
    const sorted = stored && component.columns.some((column) => column.key === stored.key) ? stored : undefined
    const sortKey = sorted ? sorted.key : undefined
    const sortDir = sorted ? sorted.dir : undefined
    // Host `ui.table` keys rows by `rowKey` (default "id"); report rows are free-form, so attach
    // a synthetic stable key to fresh row copies (never mutating the stored report). Keep the
    // field out of the visible columns and pick a non-colliding name if a column already uses it.
    let rowKeyField = "__rowKey"
    while (component.columns.some((column) => column.key === rowKeyField)) rowKeyField = `${rowKeyField}_`
    const keyedRows: Array<Record<string, ReportCell>> = component.rows.map((row, index) => ({
      ...row,
      [rowKeyField]: String(index),
    }))
    const rows = sortKey && sortDir ? sortReportRows(keyedRows, sortKey, sortDir) : keyedRows
    const columns: UiTableColumn[] = component.columns.map((column) => {
      const mapped: UiTableColumn = { key: column.key, title: column.label, sortable: true }
      const align = reportColumnAlign(column.align)
      if (align) mapped.align = align
      if (column.mono === true) mapped.mono = true
      return mapped
    })
    const tableProps: UiTableProps = {
      key: "table",
      w: "full",
      minW: 0,
      shrink: true,
      columns,
      rows,
      rowKey: rowKeyField,
      compact: component.compact === true,
      stickyHeader: true,
      onSort: view.Handler((event) => {
        const nextKey = typeof event.key === "string" ? event.key : ""
        if (!nextKey || !component.columns.some((column) => column.key === nextKey)) return
        let nextDir: "asc" | "desc" = "asc"
        if (event.dir === "desc" || event.dir === "asc") nextDir = event.dir
        else if (sortKey === nextKey && sortDir === "asc") nextDir = "desc"
        setStateValue(tableSorts, key, { key: nextKey, dir: nextDir })
        bump()
      }),
    }
    if (sortKey) tableProps.sortKey = sortKey
    if (sortDir) tableProps.sortDir = sortDir
    return reportSection(key, component.title, [ui.table(tableProps)])
  }

  function renderReportProgress(component: ReportProgressComponent, reportId: string, path: string): UiNode {
    const key = reportStateKey(reportId, path)
    const items = component.items.map((item, index) =>
      ui.col({ key: `item-${index}`, w: "full", minW: 0, gap: 3 }, [
        ui.row({ key: "head", w: "full", align: "center", gap: 6, minW: 0 }, [
          ui.text(item.label, {
            key: "label",
            size: 12,
            color: "text-base",
            grow: 1,
            shrink: true,
            minW: 0,
            truncate: true,
            help: item.label,
          }),
          ui.text(`${Math.round(item.value * 100)}%`, {
            key: "pct",
            size: 11,
            color: "text-weak",
            shrink: false,
            tabular: true,
          }),
        ]),
        ui.progressBar({ key: "bar", w: "full", value: item.value * 100, max: 100, height: 6 }),
        item.detail
          ? ui.text(item.detail, { key: "detail", size: 11, color: "text-muted", wrap: true, shrink: true, minW: 0 })
          : null,
      ]),
    )
    return reportSection(key, component.title, [
      ui.col({ key: "items", w: "full", minW: 0, gap: 8 }, items),
    ])
  }

  function renderReportCallout(component: ReportCalloutComponent, reportId: string, path: string): UiNode {
    const key = reportStateKey(reportId, path)
    const style = calloutStyle(component.tone)
    const head: (UiNode | null)[] = [ui.icon(style.icon, { key: "icon", size: 14, color: style.color, shrink: false })]
    if (component.title) {
      head.push(
        ui.text(component.title, {
          key: "title",
          size: 12,
          weight: "semibold",
          color: "text-strong",
          wrap: true,
          shrink: true,
          minW: 0,
          help: component.title,
        }),
      )
    }
    return ui.box(
      {
        key,
        w: "full",
        minW: 0,
        gap: 6,
        pad: 10,
        radius: 8,
        fill: style.fill,
        border: style.border,
        borderWidth: 1,
      },
      [
        ui.row({ key: "head", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, head),
        ui.markdown({ key: "text", w: "full", minW: 0, shrink: true, source: component.text, size: "small" }),
      ],
    )
  }

  function renderReportTabs(
    view: View,
    component: ReportTabsComponent,
    reportId: string,
    path: string,
    depth: number,
  ): UiNode {
    const key = reportStateKey(reportId, path)
    const stored = activeTabs.get(key)
    const activeId =
      stored && component.tabs.some((tab) => tab.id === stored)
        ? stored
        : component.tabs.length > 0
          ? component.tabs[0].id
          : ""
    const active = component.tabs.find((tab) => tab.id === activeId) || component.tabs[0]
    const children: (UiNode | null)[] = [
      ui.tabs({
        key: "tabs",
        w: "full",
        minW: 0,
        shrink: true,
        items: component.tabs.map((tab) => ({ id: tab.id, label: tab.label })),
        value: activeId,
        size: "small",
        onChange: view.Handler((event) => {
          const value = typeof event.value === "string" ? event.value : ""
          if (!value || !component.tabs.some((tab) => tab.id === value)) return
          setStateValue(activeTabs, key, value)
          bump()
        }),
      }),
    ]
    if (active) {
      const body = renderReportComponents(view, active.components, reportId, `${path}/t${active.id}`, depth)
      if (body.length > 0) {
        children.push(ui.col({ key: `tab-${active.id}`, w: "full", minW: 0, gap: 8 }, body))
      } else {
        children.push(
          ui.text("Nothing in this tab.", {
            key: `tab-empty-${active.id}`,
            size: 11,
            color: "text-muted",
            wrap: true,
          }),
        )
      }
    }
    return ui.col({ key, w: "full", minW: 0, gap: 6 }, children)
  }

  function renderReportDetails(
    view: View,
    component: ReportDetailsComponent,
    reportId: string,
    path: string,
    depth: number,
  ): UiNode | null {
    if (depth >= REPORT_MAX_DETAILS_DEPTH) return null
    const key = reportStateKey(reportId, path)
    const stored = detailsOpen.get(key)
    const open = typeof stored === "boolean" ? stored : component.open === true
    const body = renderReportComponents(view, component.components, reportId, `${path}/d`, depth + 1)
    return ui.collapsible(
      {
        key,
        w: "full",
        minW: 0,
        shrink: true,
        title: component.label,
        open,
        size: "small",
        onToggle: view.Handler((event) => {
          const next = typeof event.open === "boolean" ? event.open : !open
          setStateValue(detailsOpen, key, next)
          bump()
        }),
      },
      body.length > 0 ? [ui.col({ key: "body", w: "full", minW: 0, gap: 8, pt: 4 }, body)] : [],
    )
  }

  function renderReportComponent(
    view: View,
    component: ReportComponent,
    reportId: string,
    path: string,
    depth: number,
  ): UiNode | null {
    switch (component.type) {
      case "metrics":
        return renderReportMetrics(component, reportId, path)
      case "chart":
        return renderReportChart(component, reportId, path)
      case "table":
        return renderReportTable(view, component, reportId, path)
      case "progress":
        return renderReportProgress(component, reportId, path)
      case "callout":
        return renderReportCallout(component, reportId, path)
      case "tabs":
        return renderReportTabs(view, component, reportId, path, depth)
      case "details":
        return renderReportDetails(view, component, reportId, path, depth)
      default:
        return null
    }
  }

  function renderReportComponents(
    view: View,
    components: ReportComponent[],
    reportId: string,
    basePath: string,
    depth: number,
  ): UiNode[] {
    const nodes: UiNode[] = []
    for (let index = 0; index < components.length; index += 1) {
      try {
        const node = renderReportComponent(view, components[index], reportId, `${basePath}/${index}`, depth)
        if (node) nodes.push(node)
      } catch (error) {
        logReportError("component", error)
        const type =
          components[index] && typeof components[index].type === "string" ? components[index].type : "component"
        nodes.push(
          ui.text(`Could not render ${type}: ${describeError(error)}`, {
            key: `${basePath}/${index}/error`,
            size: 11,
            color: "status-danger",
            wrap: true,
          }),
        )
      }
    }
    return nodes
  }

  function buildReportChatCard(
    view: View,
    report: ReportDoc,
    code: string,
    sessionId: string,
    id: string,
  ): UiNode {
    const preview = report.components.slice(0, CHAT_PREVIEW_COMPONENTS)
    const remaining = report.components.length - preview.length
    const body: (UiNode | null)[] = [
      ui.row({ key: "head", w: "full", align: "center", gap: 8, wrap: true, minW: 0 }, [
        ui.icon("window-analytics", { key: "icon", size: 16, color: "accent", shrink: false }),
        ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
          ui.text(report.title, {
            key: "title",
            size: 13,
            weight: "semibold",
            color: "text-strong",
            truncate: true,
            shrink: true,
            minW: 0,
            help: report.title,
          }),
          report.subtitle
            ? ui.text(report.subtitle, {
                key: "subtitle",
                size: 11,
                color: "text-weak",
                truncate: true,
                shrink: true,
                minW: 0,
                help: report.subtitle,
              })
            : null,
        ]),
        ui.button({
          key: "open",
          text: "Open in panel",
          icon: "window-analytics",
          variant: "ghost-muted",
          size: "small",
          shrink: true,
          minW: 0,
          onPress: view.Handler(() => {
            openReportInPanel(sessionId, code)
          }),
        }),
      ]),
    ]
    if (report.summary) {
      body.push(
        ui.markdown({ key: "summary", w: "full", minW: 0, shrink: true, source: report.summary, size: "small" }),
      )
    }
    body.push(
      ui.col({ key: "components", w: "full", minW: 0, gap: 10 }, renderReportComponents(view, preview, id, "c", 0)),
    )
    if (remaining > 0) {
      body.push(
        ui.row({ key: "more", w: "full", align: "center", gap: 8, wrap: true, minW: 0 }, [
          ui.text(`+${remaining} more section${remaining === 1 ? "" : "s"}`, {
            key: "hint",
            size: 11,
            color: "text-muted",
            grow: 1,
            shrink: true,
            minW: 0,
            truncate: true,
          }),
          ui.button({
            key: "see-full",
            text: "See full report",
            icon: "arrow-right",
            variant: "neutral",
            size: "small",
            shrink: true,
            minW: 0,
            onPress: view.Handler(() => {
              openReportInPanel(sessionId, code)
            }),
          }),
        ]),
      )
    }
    return ui.col(
      {
        key: `report-card-${id}`,
        w: "full",
        minW: 0,
        gap: 8,
        pad: 12,
        radius: 10,
        fill: "surface-1",
        border: "border-base",
        borderWidth: 1,
      },
      body,
    )
  }

  function renderReportBlock(view: View, props: CodeBlockProps): UiNode | null {
    try {
      if (typeof props.code !== "string") return null
      const report = parseReport(props.code)
      if (!report) return null
      const sessionId = typeof props.sessionId === "string" && props.sessionId ? props.sessionId : routeSessionId()
      const id = reportDocumentId(sessionId, props.code)
      return buildReportChatCard(view, report, props.code, sessionId, id)
    } catch (error) {
      logReportError("block", error)
      return reportErrorCard(error)
    }
  }

  function reportPanelVersion(sessionId: string, width: number): string {
    const selected = selectedReports.get(sessionId) ?? ""
    return [
      "report-panel",
      String(changed.Version()),
      String(reportsStore.Version()),
      sessionId,
      selected,
      String(width),
    ].join("|")
  }

  function buildReportsPanel(view: View, sessionId: string): UiNode {
    const all = readStoredReports()
    const visible = (sessionId ? all.filter((item) => item.sessionId === sessionId) : all)
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const header = ui.row({ key: "head", w: "full", align: "center", gap: 8, px: 14, pt: 12, pb: 8, wrap: true, minW: 0 }, [
      ui.box(
        {
          key: "brand",
          w: 32,
          h: 32,
          radius: 16,
          fill: "bg-weak",
          border: "border-base",
          borderWidth: 1,
          center: true,
          align: "center",
          justify: "center",
          shrink: false,
        },
        [ui.icon("window-analytics", { key: "glyph", size: 17, color: "text-strong" })],
      ),
      ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
        ui.text("Reports", { key: "title", size: 15, weight: "semibold", color: "text-strong", shrink: true, minW: 0 }),
        ui.text(`Full reports from your bots${visible.length > 0 ? ` · ${visible.length}` : ""}`, {
          key: "sub",
          size: 11,
          color: "text-weak",
          truncate: true,
          shrink: true,
          minW: 0,
        }),
      ]),
    ])
    const body: (UiNode | null)[] = []
    if (visible.length === 0) {
      body.push(
        ui.col({ key: "empty", w: "full", minW: 0, grow: 1, align: "center", justify: "center", gap: 6, pad: 24 }, [
          ui.icon("window-analytics", { key: "icon", size: 22, color: "icon-weaker" }),
          ui.text("No reports yet.", { key: "title", size: 13, weight: "semibold", color: "text-strong" }),
          ui.text("When a bot posts an `ovin-report` block in chat, open it here to see the full report.", {
            key: "text",
            size: 12,
            color: "text-weak",
            wrap: true,
            textAlign: "center",
          }),
        ]),
      )
    } else {
      const selectedId = selectedReports.get(sessionId) ?? ""
      const selected = visible.find((item) => item.id === selectedId) || visible[0]
      if (visible.length > 1) {
        body.push(
          ui.tabs({
            key: "picker",
            w: "full",
            minW: 0,
            shrink: true,
            items: visible.map((item) => ({ id: item.id, label: truncateReportLabel(item.title, 28) })),
            value: selected.id,
            size: "small",
            onChange: view.Handler((event) => {
              const value = typeof event.value === "string" ? event.value : ""
              if (!value || !visible.some((item) => item.id === value)) return
              selectReport(sessionId, value)
              bump()
            }),
          }),
        )
      }
      const report = selected.report
      const reportHead: (UiNode | null)[] = [
        ui.text(report.title, {
          key: "title",
          size: 17,
          weight: "semibold",
          color: "text-strong",
          wrap: true,
          shrink: true,
          minW: 0,
          help: report.title,
        }),
      ]
      if (report.subtitle) {
        reportHead.push(
          ui.text(report.subtitle, {
            key: "subtitle",
            size: 12,
            color: "text-weak",
            wrap: true,
            shrink: true,
            minW: 0,
            help: report.subtitle,
          }),
        )
      }
      if (report.summary) {
        reportHead.push(
          ui.markdown({ key: "summary", w: "full", minW: 0, shrink: true, source: report.summary, size: "small" }),
        )
      }
      body.push(
        ui.col({ key: "report", w: "full", minW: 0, gap: 10 }, [
          ui.col({ key: "report-head", w: "full", minW: 0, gap: 2 }, reportHead),
          ui.col(
            { key: "report-components", w: "full", minW: 0, gap: 12 },
            renderReportComponents(view, report.components, selected.id, "c", 0),
          ),
        ]),
      )
    }
    return ui.col({ key: "opencode-bot-reports-panel", w: "full", h: "full", minW: 0, fill: "bg-base", gap: 0 }, [
      header,
      ui.col(
        { key: "body", w: "full", minW: 0, grow: 1, shrink: true, minH: 0, gap: 12, px: 14, pt: 4, pb: 14, scrollY: true },
        body,
      ),
    ])
  }

  function renderReportsPanel(view: View, props: PanelProps): UiNode | null {
    try {
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
      const width = typeof props.width === "number" ? props.width : 0
      const memoKey = `opencode-bot.reports.${sessionId || "all"}`
      return view.Memo(memoKey, reportPanelVersion(sessionId, width), () => buildReportsPanel(view, sessionId))
    } catch {
      return null
    }
  }

  // New bot dialog -----------------------------------------------------------------------------

  function buildNewBotDialog(view: View, ready: ServerView[]): UiNode {
    const current = form
    const serverValue = ready.some((server) => server.key === current.server) ? current.server : ""
    const serverOptions = ready.map((server) => ({
      value: server.key,
      label: `${server.name} · ${server.isLocal ? "local" : server.label || "remote"}`,
    }))
    const canSubmit = ready.length > 0 && serverValue.length > 0 && !current.submitting

    const fields: (UiNode | null)[] = []
    if (ready.length === 0) {
      fields.push(
        ui.text("No ready servers. Connect a server in Settings › Servers before creating a bot.", {
          key: "no-servers",
          size: 12,
          color: "text-weak",
          wrap: true,
          shrink: true,
          minW: 0,
        }),
      )
    }
    fields.push(
      ui.col({ key: "field-server", w: "full", minW: 0, gap: 4 }, [
        ui.text("Server", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.select({
          key: "select",
          w: "full",
          shrink: true,
          minW: 0,
          label: "Server",
          value: serverValue || undefined,
          placeholder: ready.length === 0 ? "No ready servers" : "Select a server",
          options: serverOptions,
          disabled: current.submitting || ready.length === 0,
          onChange: view.Handler((event) => {
            if (form.submitting) return
            const value = typeof event.value === "string" ? event.value : ""
            form.server = value
            form.modelPick = ""
            form.error = ""
            form.nameInvalid = false
            changed.Fire()
            fetchModels(value)
          }),
        }),
      ]),
    )
    fields.push(
      ui.col({ key: "field-name", w: "full", minW: 0, gap: 4 }, [
        ui.text("Name", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: nameEditor,
          placeholder: "e.g. Ovin",
          disabled: current.submitting,
          invalid: current.nameInvalid,
          onSubmit: view.Handler(() => {
            void submitNewBot()
          }),
        }),
      ]),
    )
    fields.push(
      buildBotIconPicker(view, current.iconPick, current.submitting, (value) => {
        if (form.submitting) return
        form.iconPick = value
        if (form.error) form.error = ""
        bump()
      }),
    )
    const modelOptions: ModelOption[] = [{ value: DEFAULT_MODEL_VALUE, label: "Default model" }]
    for (const option of current.models) modelOptions.push(option)
    const modelPlaceholder = current.modelsLoading
      ? "Loading models…"
      : serverValue
        ? "Select a model"
        : "Select a server first"
    const modelNodes: (UiNode | null)[] = [
      ui.text("Model (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
      ui.select({
        key: "model-select",
        w: "full",
        shrink: true,
        minW: 0,
        label: "Model",
        value: current.modelPick || DEFAULT_MODEL_VALUE,
        placeholder: modelPlaceholder,
        options: modelOptions,
        disabled: current.submitting || current.modelsLoading || !serverValue,
        onChange: view.Handler((event) => {
          if (form.submitting) return
          const value = typeof event.value === "string" ? event.value : ""
          form.modelPick = value === DEFAULT_MODEL_VALUE ? "" : value
          if (form.error) form.error = ""
          changed.Fire()
        }),
      }),
    ]
    if (current.modelsLoading) {
      modelNodes.push(
        ui.row({ key: "models-loading", w: "full", align: "center", gap: 5, wrap: true, minW: 0 }, [
          ui.loader({ key: "loader", size: 11 }),
          ui.text("Loading models from server…", {
            key: "text",
            size: 11,
            color: "text-muted",
            shrink: true,
            minW: 0,
            wrap: true,
          }),
        ]),
      )
    } else if (current.modelsError) {
      modelNodes.push(
        ui.text(current.modelsError, {
          key: "models-error",
          size: 11,
          color: "text-muted",
          wrap: true,
          shrink: true,
          minW: 0,
        }),
      )
    }
    modelNodes.push(
      ui.text("Default leaves the bot on its default model.", {
        key: "hint",
        size: 11,
        color: "text-muted",
        wrap: true,
        shrink: true,
        minW: 0,
      }),
    )
    fields.push(ui.col({ key: "field-model", w: "full", minW: 0, gap: 4 }, modelNodes))
    fields.push(
      ui.col({ key: "field-system", w: "full", minW: 0, gap: 4 }, [
        ui.text("Persona / system prompt (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: systemEditor,
          placeholder: "Describe how this bot should behave",
          multiline: true,
          minH: 76,
          disabled: current.submitting,
        }),
      ]),
    )
    if (current.error) {
      fields.push(
        ui.text(current.error, {
          key: "error",
          size: 12,
          color: "status-danger",
          wrap: true,
          shrink: true,
          minW: 0,
          role: "alert",
        }),
      )
    }

    return ui.col({ key: "opencode-bot-new-dialog", w: "full", minW: 0, gap: 0, fill: "bg-base" }, [
      ui.dialogHeader({
        key: "header",
        title: "New bot",
        description: "Create an opencode-bot on one of your connected servers.",
      }),
      ui.col({ key: "form", w: "full", minW: 0, gap: 12, px: 16, pt: 4, pb: 8 }, fields),
      ui.row({ key: "footer", w: "full", minW: 0, px: 16, py: 12, justify: "end", align: "center", gap: 8, wrap: true, shrink: false }, [
        ui.button({
          key: "cancel",
          text: "Cancel",
          variant: "neutral",
          shrink: true,
          minW: 0,
          disabled: current.submitting,
          onPress: view.Handler(() => closeNewBotDialog()),
        }),
        ui.button({
          key: "create",
          text: "Create bot",
          icon: "plus",
          variant: "primary",
          shrink: true,
          minW: 0,
          loading: current.submitting,
          disabled: !canSubmit,
          onPress: view.Handler(() => {
            void submitNewBot()
          }),
        }),
      ]),
    ])
  }

  function renderNewBotDialog(view: View): UiNode | null {
    const servers = snapshotServers()
    const ready = servers.filter((server) => server.state === "ready")
    const version = [
      "new-bot",
      String(changed.Version()),
      String(form.attempt),
      String(form.submitting ? 1 : 0),
      String(form.submitAttempt),
      form.server,
      form.error,
      form.nameInvalid ? "1" : "0",
      String(nameEditor.Version()),
      String(systemEditor.Version()),
      form.iconPick,
      form.modelPick,
      form.modelsFor,
      form.modelsLoading ? "1" : "0",
      form.modelsError,
      String(form.modelsAttempt),
      form.models.map((option) => option.value).join(","),
      serverSignature(servers),
    ].join("|")
    return view.Memo("opencode-bot.new", version, () => buildNewBotDialog(view, ready))
  }

  // Edit bot dialog ----------------------------------------------------------------------------

  function buildEditBotDialog(view: View, servers: ServerView[]): UiNode {
    const current = edit
    const server = servers.find((item) => item.key === current.server)
    const serverName = server ? server.name : "Unknown server"
    const colorText = editorText(editColorEditor).trim()
    const colorValid = colorText.length > 0 && BOT_COLOR_RE.test(colorText)
    const canSubmit = current.botId.length > 0 && server !== undefined && !current.submitting

    const fields: (UiNode | null)[] = []
    if (!server) {
      fields.push(
        ui.text("The server for this bot is no longer available. Close this dialog and try again.", {
          key: "no-server",
          size: 12,
          color: "status-danger",
          wrap: true,
          shrink: true,
          minW: 0,
        }),
      )
    }
    fields.push(
      ui.col({ key: "field-server", w: "full", minW: 0, gap: 4 }, [
        ui.text("Server", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.row({ key: "server-row", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          server
            ? ui.badge({
                key: "server",
                text: serverName,
                variant: "subtle",
                icon: server.isLocal ? "monitor" : "server",
                help: serverName,
                shrink: true,
                minW: 0,
              })
            : ui.text(serverName, {
                key: "server",
                size: 12,
                color: "text-weak",
                wrap: true,
                shrink: true,
                minW: 0,
              }),
          server && server.label
            ? ui.badge({ key: "server-label", text: server.label, variant: "neutral", help: server.label, shrink: true, minW: 0 })
            : null,
          ui.text("The bot's server cannot be changed.", {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          }),
        ]),
      ]),
    )
    fields.push(
      ui.col({ key: "field-name", w: "full", minW: 0, gap: 4 }, [
        ui.text("Name", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: editNameEditor,
          placeholder: "e.g. Ovin",
          disabled: current.submitting,
          invalid: current.nameInvalid,
          onSubmit: view.Handler(() => {
            void submitEditBot()
          }),
        }),
      ]),
    )
    fields.push(
      buildBotIconPicker(view, current.iconPick, current.submitting, (value) => {
        if (edit.submitting) return
        edit.iconPick = value
        if (edit.error) edit.error = ""
        bump()
      }),
    )
    fields.push(
      ui.col({ key: "field-color", w: "full", minW: 0, gap: 4 }, [
        ui.text("Color (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.row({ key: "color-row", w: "full", align: "center", gap: 6, minW: 0 }, [
          ui.box({
            key: "preview",
            w: 26,
            h: 26,
            radius: 6,
            fill: colorValid ? (colorText as HexColor) : "bg-weak",
            border: current.colorInvalid ? "status-danger" : "border-base",
            borderWidth: 1,
            shrink: false,
            help: colorValid ? colorText : "Automatic color",
          }),
          ui.field({
            key: "input",
            grow: 1,
            shrink: true,
            minW: 0,
            editor: editColorEditor,
            placeholder: "#7c9cff",
            mono: true,
            disabled: current.submitting,
            invalid: current.colorInvalid,
            clearable: colorText.length > 0,
            onSubmit: view.Handler(() => {
              void submitEditBot()
            }),
          }),
        ]),
        current.colorInvalid
          ? ui.text("Enter a hex color like #7c9cff, or leave it blank.", {
              key: "color-error",
              size: 11,
              color: "status-danger",
              wrap: true,
              shrink: true,
              minW: 0,
            })
          : ui.text("Leave blank for automatic color.", {
              key: "hint",
              size: 11,
              color: "text-muted",
              wrap: true,
              shrink: true,
              minW: 0,
            }),
        ui.row(
          { key: "swatches", w: "full", align: "center", gap: 4, wrap: true, minW: 0 },
          BOT_COLOR_SWATCHES.map((swatch) =>
            ui.box({
              key: `sw-${swatch}`,
              w: 18,
              h: 18,
              radius: 9,
              fill: swatch as HexColor,
              border: colorText.toLowerCase() === swatch ? "text-strong" : "border-base",
              borderWidth: colorText.toLowerCase() === swatch ? 2 : 1,
              shrink: false,
              cursor: "pointer",
              focusable: true,
              role: "button",
              label: `Use color ${swatch}`,
              help: swatch,
              onPress: view.Handler(() => setEditColor(swatch)),
            }),
          ),
        ),
      ]),
    )
    const modelOptions: ModelOption[] = [{ value: DEFAULT_MODEL_VALUE, label: "Default model" }]
    if (
      current.modelPick &&
      current.modelPick !== DEFAULT_MODEL_VALUE &&
      !current.models.some((option) => option.value === current.modelPick)
    ) {
      modelOptions.push({ value: current.modelPick, label: current.modelPick })
    }
    for (const option of current.models) modelOptions.push(option)
    const modelNodes: (UiNode | null)[] = [
      ui.text("Model (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
      ui.select({
        key: "model-select",
        w: "full",
        shrink: true,
        minW: 0,
        label: "Model",
        value: current.modelPick || DEFAULT_MODEL_VALUE,
        placeholder: current.modelsLoading ? "Loading models…" : "Select a model",
        options: modelOptions,
        disabled: current.submitting || current.modelsLoading,
        onChange: view.Handler((event) => {
          if (edit.submitting) return
          const value = typeof event.value === "string" ? event.value : ""
          edit.modelPick = value === DEFAULT_MODEL_VALUE ? "" : value
          if (edit.error) edit.error = ""
          changed.Fire()
        }),
      }),
    ]
    if (current.modelsLoading) {
      modelNodes.push(
        ui.row({ key: "models-loading", w: "full", align: "center", gap: 5, wrap: true, minW: 0 }, [
          ui.loader({ key: "loader", size: 11 }),
          ui.text("Loading models from server…", {
            key: "text",
            size: 11,
            color: "text-muted",
            shrink: true,
            minW: 0,
            wrap: true,
          }),
        ]),
      )
    } else if (current.modelsError) {
      modelNodes.push(
        ui.text(current.modelsError, {
          key: "models-error",
          size: 11,
          color: "text-muted",
          wrap: true,
          shrink: true,
          minW: 0,
        }),
      )
    }
    modelNodes.push(
      ui.text("Default model clears the bot's model and uses the server default.", {
        key: "hint",
        size: 11,
        color: "text-muted",
        wrap: true,
        shrink: true,
        minW: 0,
      }),
    )
    fields.push(ui.col({ key: "field-model", w: "full", minW: 0, gap: 4 }, modelNodes))
    fields.push(
      ui.col({ key: "field-system", w: "full", minW: 0, gap: 4 }, [
        ui.text("Persona / system prompt (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: editSystemEditor,
          placeholder: "Describe how this bot should behave",
          multiline: true,
          minH: 76,
          disabled: current.submitting,
        }),
      ]),
    )
    if (current.error) {
      fields.push(
        ui.text(current.error, {
          key: "error",
          size: 12,
          color: "status-danger",
          wrap: true,
          shrink: true,
          minW: 0,
          role: "alert",
        }),
      )
    }

    return ui.col({ key: "opencode-bot-edit-dialog", w: "full", minW: 0, gap: 0, fill: "bg-base" }, [
      ui.dialogHeader({
        key: "header",
        title: "Edit bot",
        description: `Editing ${current.botName || "this bot"} on ${serverName}.`,
      }),
      ui.col({ key: "form", w: "full", minW: 0, gap: 12, px: 16, pt: 4, pb: 8 }, fields),
      ui.row({ key: "footer", w: "full", minW: 0, px: 16, py: 12, justify: "end", align: "center", gap: 8, wrap: true, shrink: false }, [
        ui.button({
          key: "cancel",
          text: "Cancel",
          variant: "neutral",
          shrink: true,
          minW: 0,
          disabled: current.submitting,
          onPress: view.Handler(() => closeEditBotDialog()),
        }),
        ui.button({
          key: "save",
          text: "Save changes",
          icon: "circle-check",
          variant: "primary",
          shrink: true,
          minW: 0,
          loading: current.submitting,
          disabled: !canSubmit,
          onPress: view.Handler(() => {
            void submitEditBot()
          }),
        }),
      ]),
    ])
  }

  function renderEditBotDialog(view: View): UiNode | null {
    const servers = snapshotServers()
    const version = [
      "edit-bot",
      String(changed.Version()),
      String(edit.attempt),
      edit.server,
      edit.botId,
      edit.botName,
      String(edit.submitting ? 1 : 0),
      String(edit.submitAttempt),
      edit.error,
      edit.nameInvalid ? "1" : "0",
      edit.colorInvalid ? "1" : "0",
      String(editNameEditor.Version()),
      String(editSystemEditor.Version()),
      String(editColorEditor.Version()),
      edit.iconPick,
      edit.modelPick,
      edit.modelsFor,
      edit.modelsLoading ? "1" : "0",
      edit.modelsError,
      String(edit.modelsAttempt),
      edit.models.map((option) => option.value).join(","),
      serverSignature(servers),
    ].join("|")
    return view.Memo("opencode-bot.edit", version, () => buildEditBotDialog(view, servers))
  }

  // Vault --------------------------------------------------------------------------------------

  function vaultSecretsAvailable(): boolean {
    if (!Secrets) return false
    try {
      return Secrets.Available() === true
    } catch {
      return false
    }
  }

  function vaultHttpAvailable(): boolean {
    return !!Http && typeof Http.FetchAsync === "function"
  }

  function vaultKeyringError(): string {
    return "OS keyring is unavailable. The vault is disabled (fail-closed)."
  }

  function vaultSecretKey(credentialId: string): string {
    return `vault-${credentialId}`
  }

  function setVaultEditorText(editor: Editor, text: string): void {
    try {
      editor.SetText(text)
    } catch {}
  }

  function clearVaultSecretEditor(): void {
    setVaultEditorText(vaultSecretEditor, "")
  }

  function clearVaultNewCredentialEditors(): void {
    setVaultEditorText(vaultLabelEditor, "")
    setVaultEditorText(vaultOriginsEditor, "")
    setVaultEditorText(vaultUserEditor, "")
    setVaultEditorText(vaultHeaderEditor, "")
    clearVaultSecretEditor()
  }

  function readVaultState(): VaultState {
    try {
      return normalizeStoredVaultState(vaultStore.Get())
    } catch {
      return { credentials: [], audit: [] }
    }
  }

  function writeVaultState(next: VaultState): boolean {
    try {
      const clean = normalizeStoredVaultState({
        credentials: (next.credentials || []).slice(0, VAULT_MAX_CREDENTIALS),
        audit: (next.audit || []).slice(0, VAULT_AUDIT_MAX),
      })
      vaultStore.Set(clean)
      return true
    } catch {
      return false
    }
  }

  function appendVaultAudit(entry: VaultAuditEntry): boolean {
    try {
      const state = readVaultState()
      return writeVaultState({
        credentials: state.credentials,
        audit: [entry, ...state.audit].slice(0, VAULT_AUDIT_MAX),
      })
    } catch {
      return false
    }
  }

  function recordVaultErrorAudit(fields: {
    credentialId?: string
    label?: string
    host?: string
    path?: string
    purpose?: string
    botId?: string
    method?: string
    status?: number
    sessionId?: string
    requestId?: string
    error?: string
  }): void {
    const entry: VaultAuditEntry = { at: Date.now(), action: "error" }
    if (fields.credentialId) entry.credentialId = fields.credentialId.slice(0, 96)
    if (fields.label) entry.label = fields.label.slice(0, VAULT_MAX_LABEL)
    if (fields.host) entry.host = fields.host.slice(0, 253)
    if (fields.path) entry.path = fields.path.slice(0, VAULT_MAX_PATH)
    if (fields.purpose) entry.purpose = fields.purpose.slice(0, VAULT_MAX_AUDIT_PURPOSE)
    if (fields.botId) entry.botId = fields.botId.slice(0, VAULT_MAX_BOT_ID)
    if (fields.method) entry.method = fields.method.slice(0, 16)
    if (typeof fields.status === "number" && Number.isFinite(fields.status)) {
      entry.status = Math.max(0, Math.floor(fields.status))
    }
    if (fields.sessionId) entry.sessionId = fields.sessionId.slice(0, 200)
    if (fields.requestId) entry.requestId = fields.requestId.slice(0, 160)
    if (fields.error) entry.error = fields.error.slice(0, VAULT_MAX_AUDIT_ERROR)
    appendVaultAudit(entry)
  }

  function recordVaultCredentialUse(credentialId: string, entry: VaultAuditEntry): void {
    try {
      const state = readVaultState()
      const credentials = state.credentials.map((item) =>
        item.id === credentialId ? { ...item, lastUsedAt: entry.at } : item,
      )
      writeVaultState({ credentials, audit: [entry, ...state.audit].slice(0, VAULT_AUDIT_MAX) })
    } catch {}
  }

  function vaultPendingAuditMeta(pending: VaultPending): {
    host: string
    path: string
    purpose: string
    botId?: string
  } {
    const parsed = parseVaultUrl(pending.url)
    const meta: { host: string; path: string; purpose: string; botId?: string } = {
      host: parsed ? parsed.hostname : "",
      path: parsed ? parsed.pathname.slice(0, VAULT_MAX_PATH) : "",
      purpose: typeof pending.purpose === "string" ? pending.purpose.slice(0, VAULT_MAX_AUDIT_PURPOSE) : "",
    }
    if (typeof pending.botId === "string" && pending.botId) {
      meta.botId = pending.botId.slice(0, VAULT_MAX_BOT_ID)
    }
    return meta
  }

  function readVaultPending(): VaultPending[] {
    try {
      const raw = vaultPending.Get()
      if (!Array.isArray(raw)) return []
      const result: VaultPending[] = []
      for (const item of raw) {
        if (result.length >= VAULT_MAX_PENDING) break
        const pending = normalizeStoredVaultPending(item)
        if (!pending) continue
        if (result.some((existing) => existing.requestId === pending.requestId)) continue
        result.push(pending)
      }
      return result
    } catch {
      return []
    }
  }

  function writeVaultPending(list: VaultPending[]): void {
    try {
      vaultPending.Set(list.slice(0, VAULT_MAX_PENDING))
    } catch {}
  }

  function dismissVaultRequestToast(requestId: string): void {
    const handle = vaultRequestToasts.get(requestId)
    if (!handle) return
    vaultRequestToasts.delete(requestId)
    try {
      handle.Dismiss()
    } catch {}
  }

  function dismissAllVaultRequestToasts(): void {
    for (const requestId of Array.from(vaultRequestToasts.keys())) {
      dismissVaultRequestToast(requestId)
    }
  }

  function dismissStaleVaultRequestToasts(): void {
    if (vaultRequestToasts.size === 0) return
    const live = new Set<string>()
    for (const item of readVaultPending()) live.add(item.requestId)
    for (const requestId of Array.from(vaultRequestToasts.keys())) {
      if (!live.has(requestId)) dismissVaultRequestToast(requestId)
    }
  }

  function showVaultRequestToast(pending: VaultPending): void {
    const requestId = pending.requestId
    const description = pending.purpose || "A bot is asking to use a credential"
    dismissVaultRequestToast(requestId)
    let handle: ToastHandle | null = null
    try {
      if (typeof Toast.Show === "function") {
        handle = Toast.Show({
          title: "Vault request",
          description,
          icon: "lock",
          persistent: true,
          actions: [
            {
              label: "Review",
              run: () => {
                openVaultRequestDialog(requestId)
              },
            },
          ],
        })
      }
    } catch {
      handle = null
    }
    if (!handle) {
      try {
        handle = Toast.Info("Vault request", description)
      } catch {
        handle = null
      }
    }
    if (handle) vaultRequestToasts.set(requestId, handle)
  }

  function pruneExpiredVaultPending(now: number = Date.now()): VaultPending[] {
    const list = readVaultPending()
    const live: VaultPending[] = []
    for (const item of list) {
      if (item.expiresAt > now) live.push(item)
      else dismissVaultRequestToast(item.requestId)
    }
    if (live.length !== list.length) writeVaultPending(live)
    return live
  }

  function removeVaultPending(requestId: string): void {
    dismissVaultRequestToast(requestId)
    const list = readVaultPending()
    const next = list.filter((item) => item.requestId !== requestId)
    if (next.length !== list.length) writeVaultPending(next)
  }

  function vaultTick(): void {
    if (disposed) return
    const list = readVaultPending()
    if (list.length === 0) return
    pruneExpiredVaultPending(Date.now())
    bump()
  }

  function vaultRequestDialogOpen(): boolean {
    try {
      return Dialog.IsOpen(VAULT_REQUEST_DIALOG) === true
    } catch {
      return false
    }
  }

  function onVaultRequestEvent(event: ServerEvent): void {
    if (disposed || !event) return
    const pending = extractVaultRequestEvent(event)
    if (!pending) return
    const now = Date.now()
    const live = pruneExpiredVaultPending(now)
    if (pending.expiresAt <= now) return
    if (live.some((item) => item.requestId === pending.requestId)) return
    if (live.length >= VAULT_MAX_PENDING) return
    writeVaultPending([...live, pending])
    bump()
    showVaultRequestToast(pending)
    let anyOpen = true
    try {
      anyOpen = Dialog.AnyOpen() === true
    } catch {
      anyOpen = true
    }
    if (!anyOpen && !vaultRequestDialogOpen()) openVaultRequestDialog(pending.requestId)
  }

  // Vault form state ---------------------------------------------------------------------------

  function resetVaultCredentialForm(): void {
    vaultCredentialForm = {
      attempt: vaultCredentialForm.attempt + 1,
      mode: "create",
      credentialId: "",
      kind: "bearer",
      submitting: false,
      error: "",
      labelInvalid: false,
      originsInvalid: false,
      userInvalid: false,
      headerInvalid: false,
      secretInvalid: false,
    }
    clearVaultNewCredentialEditors()
  }

  function resetVaultRequestForm(): void {
    vaultRequestForm = {
      attempt: vaultRequestForm.attempt + 1,
      requestId: "",
      choice: "",
      kind: "bearer",
      submitting: false,
      action: "",
      error: "",
      labelInvalid: false,
      originsInvalid: false,
      userInvalid: false,
      headerInvalid: false,
      secretInvalid: false,
    }
    clearVaultNewCredentialEditors()
  }

  function prefillNewVaultCredentialEditors(pending: VaultPending): void {
    const parsed = parseVaultUrl(pending.url)
    const host = parsed ? parsed.hostname : ""
    const origin = parsed ? parsed.origin : ""
    const hint = typeof pending.credential === "string" ? pending.credential.trim() : ""
    setVaultEditorText(vaultLabelEditor, hint ? hint.slice(0, VAULT_MAX_LABEL) : host)
    setVaultEditorText(vaultOriginsEditor, origin)
    setVaultEditorText(vaultUserEditor, "")
    setVaultEditorText(vaultHeaderEditor, "")
    clearVaultSecretEditor()
    vaultRequestForm.kind = "bearer"
  }

  function defaultVaultChoice(pending: VaultPending, credentials: VaultCredential[]): string {
    const parsed = parseVaultUrl(pending.url)
    const origin = parsed ? parsed.origin : ""
    if (!origin) return VAULT_NEW_CREDENTIAL
    const matching = credentials.filter((item) => isVaultOriginAllowed(item, origin))
    const hint = typeof pending.credential === "string" ? pending.credential.trim().toLowerCase() : ""
    if (hint) {
      const hinted = matching.find(
        (item) => item.id.toLowerCase() === hint || item.label.toLowerCase() === hint,
      )
      if (hinted) return hinted.id
    }
    return matching.length > 0 ? matching[0].id : VAULT_NEW_CREDENTIAL
  }

  function newVaultCredentialId(existing: VaultCredential[]): string {
    for (let tries = 0; tries < 32; tries += 1) {
      vaultIdSeq += 1
      const random = Math.floor(Math.random() * 0x1000000).toString(36)
      const id = `v_${Date.now().toString(36)}_${vaultIdSeq.toString(36)}_${random}`
      if (!isVaultCredentialId(id)) continue
      if (existing.some((item) => item.id === id)) continue
      return id
    }
    return `v_${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffffffff).toString(36)}`
  }

  function readVaultCredentialDraft(kind: VaultCredentialKind): {
    draft: VaultCredentialDraft
    labelInvalid: boolean
    originsInvalid: boolean
    userInvalid: boolean
    headerInvalid: boolean
    error: string
  } {
    const label = editorText(vaultLabelEditor).trim()
    let error = ""
    let labelInvalid = false
    if (!label) {
      labelInvalid = true
      error = "Enter a label for this credential."
    } else if (label.length > VAULT_MAX_LABEL) {
      labelInvalid = true
      error = `Label must be ${VAULT_MAX_LABEL} characters or fewer.`
    }
    const originResult = parseVaultOriginsInput(editorText(vaultOriginsEditor))
    const originsInvalid = originResult.error.length > 0
    if (!error && originsInvalid) error = originResult.error
    let username: string | undefined
    let userInvalid = false
    if (kind === "basic") {
      username = editorText(vaultUserEditor).trim()
      if (!username) {
        userInvalid = true
        if (!error) error = "Enter a username for Basic auth."
      } else if (username.length > VAULT_MAX_USERNAME) {
        userInvalid = true
        if (!error) error = `Username must be ${VAULT_MAX_USERNAME} characters or fewer.`
      }
    }
    let headerName: string | undefined
    let headerInvalid = false
    if (kind === "header") {
      const rawHeader = editorText(vaultHeaderEditor)
      const normalized = normalizeVaultHeaderName(rawHeader)
      if (!normalized) {
        headerInvalid = true
        if (!error) {
          error = rawHeader.trim()
            ? "Use a valid header name that is not forbidden (Authorization, Cookie, Host and similar are not allowed)."
            : "Enter a header name for the custom header."
        }
      } else {
        headerName = normalized
      }
    }
    const draft: VaultCredentialDraft = { label, kind, origins: originResult.origins }
    if (kind === "basic" && username !== undefined) draft.username = username
    if (kind === "header" && headerName !== undefined) draft.headerName = headerName
    return { draft, labelInvalid, originsInvalid, userInvalid, headerInvalid, error }
  }

  function readVaultSecretRequired(): { secret: string; invalid: boolean; error: string } {
    const secret = editorText(vaultSecretEditor)
    if (!secret || secret.trim().length === 0) {
      return { secret: "", invalid: true, error: "Enter the credential secret." }
    }
    if (utf8ByteLength(secret) > VAULT_SECRET_MAX_BYTES) {
      return {
        secret: "",
        invalid: true,
        error: `The secret must be ${VAULT_SECRET_MAX_BYTES} UTF-8 bytes or fewer.`,
      }
    }
    return { secret, invalid: false, error: "" }
  }

  function readVaultSecretOptional(): { secret: string | null; invalid: boolean; error: string } {
    const secret = editorText(vaultSecretEditor)
    if (secret.length === 0) return { secret: null, invalid: false, error: "" }
    if (secret.trim().length === 0) {
      return {
        secret: "",
        invalid: true,
        error: "Enter a secret or leave the field blank to keep the current one.",
      }
    }
    if (utf8ByteLength(secret) > VAULT_SECRET_MAX_BYTES) {
      return {
        secret: "",
        invalid: true,
        error: `The secret must be ${VAULT_SECRET_MAX_BYTES} UTF-8 bytes or fewer.`,
      }
    }
    return { secret, invalid: false, error: "" }
  }

  async function saveVaultCredential(
    mode: "create" | "edit",
    credentialId: string,
    draft: VaultCredentialDraft,
    secret: string | null,
  ): Promise<VaultSaveResult> {
    if (!Secrets || !vaultSecretsAvailable()) return { ok: false, error: vaultKeyringError() }
    const secretService = Secrets
    if (secret !== null) {
      if (typeof secret !== "string" || secret.length === 0) {
        return { ok: false, error: "Enter the credential secret." }
      }
      if (utf8ByteLength(secret) > VAULT_SECRET_MAX_BYTES) {
        return { ok: false, error: `The secret must be ${VAULT_SECRET_MAX_BYTES} UTF-8 bytes or fewer.` }
      }
    } else if (mode === "create") {
      return { ok: false, error: "Enter the credential secret." }
    }
    const label = typeof draft.label === "string" ? draft.label.trim() : ""
    if (!label || label.length > VAULT_MAX_LABEL) return { ok: false, error: "Enter a valid credential label." }
    const origins: string[] = []
    for (const origin of draft.origins || []) {
      const normalized = normalizeVaultOrigin(origin)
      if (normalized && origins.indexOf(normalized) < 0) origins.push(normalized)
      if (origins.length >= VAULT_MAX_ORIGINS) break
    }
    if (origins.length === 0) return { ok: false, error: "Enter at least one allowed origin." }
    const kind = draft.kind
    if (kind !== "bearer" && kind !== "basic" && kind !== "header") {
      return { ok: false, error: "Choose the credential kind." }
    }
    const username = typeof draft.username === "string" ? draft.username.trim() : ""
    if (kind === "basic" && (!username || username.length > VAULT_MAX_USERNAME)) {
      return { ok: false, error: "Enter a username for Basic auth." }
    }
    const headerName = kind === "header" ? normalizeVaultHeaderName(draft.headerName) : null
    if (kind === "header" && !headerName) {
      return { ok: false, error: "Enter a valid header name." }
    }
    const state = readVaultState()
    const existing = mode === "edit" ? state.credentials.find((item) => item.id === credentialId) : undefined
    if (mode === "edit" && !existing) return { ok: false, error: "This credential no longer exists." }
    const now = Date.now()
    let id = existing ? existing.id : mode === "edit" ? credentialId : ""
    if (!id || !isVaultCredentialId(id)) {
      if (mode === "edit") return { ok: false, error: "Invalid credential id." }
      id = newVaultCredentialId(state.credentials)
    }
    if (mode === "create" && state.credentials.some((item) => item.id === id)) {
      id = newVaultCredentialId(state.credentials)
    }
    if (!isVaultCredentialId(id)) return { ok: false, error: "Invalid credential id." }
    const key = vaultSecretKey(id)
    let previousSecret: string | null = null
    let setNewSecret = false
    if (secret !== null) {
      if (mode === "edit") {
        try {
          const old = await secretService.GetAsync(key)
          if (typeof old === "string") previousSecret = old
        } catch {
          previousSecret = null
        }
      }
      let stored = false
      try {
        stored = (await secretService.SetAsync(key, secret)) === true
      } catch {
        stored = false
      }
      if (!stored) {
        recordVaultErrorAudit({
          credentialId: existing ? existing.id : undefined,
          label,
          error: "Could not store the secret in the OS keyring.",
        })
        return { ok: false, error: "Could not store the secret in the OS keyring. The vault is fail-closed." }
      }
      setNewSecret = true
    }
    const latestState = readVaultState()
    const latestExisting =
      mode === "edit" ? latestState.credentials.find((item) => item.id === id) : undefined
    if (mode === "edit" && !latestExisting) {
      if (setNewSecret) {
        try {
          await secretService.DeleteAsync(key)
        } catch {}
      }
      return { ok: false, error: "This credential no longer exists." }
    }
    if (mode === "create" && latestState.credentials.some((item) => item.id === id)) {
      if (setNewSecret) {
        try {
          await secretService.DeleteAsync(key)
        } catch {}
      }
      return { ok: false, error: "Could not allocate a credential id. Try again." }
    }
    const credential: VaultCredential = {
      id,
      label,
      kind,
      origins,
      createdAt: latestExisting ? latestExisting.createdAt : existing ? existing.createdAt : now,
      updatedAt: now,
    }
    if (kind === "basic") credential.username = username
    if (kind === "header" && headerName) credential.headerName = headerName
    if (latestExisting && typeof latestExisting.lastUsedAt === "number") {
      credential.lastUsedAt = latestExisting.lastUsedAt
    } else if (existing && typeof existing.lastUsedAt === "number") {
      credential.lastUsedAt = existing.lastUsedAt
    }
    const auditEntry: VaultAuditEntry = {
      at: now,
      action: mode === "create" ? "create" : "update",
      credentialId: id,
      label,
      ok: true,
    }
    const credentials =
      mode === "create"
        ? [credential, ...latestState.credentials].slice(0, VAULT_MAX_CREDENTIALS)
        : latestState.credentials.map((item) => (item.id === id ? credential : item))
    const audit = [auditEntry, ...latestState.audit].slice(0, VAULT_AUDIT_MAX)
    const saved = writeVaultState({ credentials, audit })
    if (!saved) {
      if (setNewSecret) {
        if (mode === "edit" && typeof previousSecret === "string" && previousSecret.length > 0) {
          try {
            const restored = await secretService.SetAsync(key, previousSecret)
            if (restored !== true) {
              try {
                await secretService.DeleteAsync(key)
              } catch {}
            }
          } catch {}
        } else {
          try {
            await secretService.DeleteAsync(key)
          } catch {}
        }
      }
      return { ok: false, error: "Could not save the vault metadata. The credential was not saved." }
    }
    bump()
    return { ok: true, credential }
  }

  // Vault credential actions -------------------------------------------------------------------

  function setVaultCredentialKind(value: string): void {
    if (vaultCredentialForm.submitting) return
    const kind: VaultCredentialKind = value === "basic" || value === "header" ? value : "bearer"
    vaultCredentialForm.kind = kind
    vaultCredentialForm.error = ""
    vaultCredentialForm.userInvalid = false
    vaultCredentialForm.headerInvalid = false
    bump()
  }

  function openVaultCredentialDialog(credentialId?: string): void {
    if (disposed) return
    resetVaultCredentialForm()
    if (credentialId) {
      const credential = readVaultState().credentials.find((item) => item.id === credentialId)
      if (!credential) {
        try {
          Toast.Error("Credential not found", "It may have already been deleted.")
        } catch {}
        bump()
        return
      }
      vaultCredentialForm.mode = "edit"
      vaultCredentialForm.credentialId = credential.id
      vaultCredentialForm.kind = credential.kind
      setVaultEditorText(vaultLabelEditor, credential.label)
      setVaultEditorText(vaultOriginsEditor, credential.origins.join(", "))
      if (credential.kind === "basic") setVaultEditorText(vaultUserEditor, credential.username || "")
      if (credential.kind === "header") setVaultEditorText(vaultHeaderEditor, credential.headerName || "")
      clearVaultSecretEditor()
    } else {
      vaultCredentialForm.mode = "create"
      vaultCredentialForm.credentialId = ""
      vaultCredentialForm.kind = "bearer"
    }
    bump()
    vaultDialogOpening = true
    try {
      Dialog.Open(VAULT_CREDENTIAL_DIALOG, {
        mode: vaultCredentialForm.mode,
        credentialId: vaultCredentialForm.credentialId,
      })
    } catch (error) {
      resetVaultCredentialForm()
      bump()
      try {
        Toast.Error("Could not open vault credential", describeError(error))
      } catch {}
    } finally {
      vaultDialogOpening = false
    }
  }

  function closeVaultCredentialDialog(): void {
    closeOpenDialog()
    resetVaultCredentialForm()
    bump()
  }

  async function submitVaultCredential(): Promise<void> {
    if (vaultCredentialForm.submitting || disposed) return
    const form = vaultCredentialForm
    const attempt = form.attempt
    if (!vaultSecretsAvailable() || !Secrets) {
      vaultCredentialForm.error = vaultKeyringError()
      bump()
      try {
        Toast.Error("OS keyring unavailable", vaultKeyringError())
      } catch {}
      return
    }
    const editing = form.mode === "edit"
    if (editing) {
      const existing = readVaultState().credentials.find((item) => item.id === form.credentialId)
      if (!existing) {
        vaultCredentialForm.error = "This credential no longer exists."
        bump()
        return
      }
    }
    const draftResult = readVaultCredentialDraft(form.kind)
    const secretResult = editing ? readVaultSecretOptional() : readVaultSecretRequired()
    vaultCredentialForm.labelInvalid = draftResult.labelInvalid
    vaultCredentialForm.originsInvalid = draftResult.originsInvalid
    vaultCredentialForm.userInvalid = draftResult.userInvalid
    vaultCredentialForm.headerInvalid = draftResult.headerInvalid
    vaultCredentialForm.secretInvalid = secretResult.invalid
    const error = draftResult.error || secretResult.error
    if (error) {
      vaultCredentialForm.error = error
      bump()
      return
    }
    vaultCredentialForm.submitting = true
    vaultCredentialForm.error = ""
    bump()
    let result: VaultSaveResult
    try {
      result = await saveVaultCredential(form.mode, form.credentialId, draftResult.draft, secretResult.secret)
    } catch (caught) {
      result = {
        ok: false,
        error: redactVaultText(
          describeError(caught),
          typeof secretResult.secret === "string" ? secretResult.secret : "",
          null,
        ),
      }
    }
    if (disposed) return
    if (vaultCredentialForm.attempt !== attempt) return
    if (!result.ok) {
      vaultCredentialForm.submitting = false
      vaultCredentialForm.error = result.error
      clearVaultSecretEditor()
      bump()
      try {
        Toast.Error(editing ? "Could not update credential" : "Could not save credential", result.error)
      } catch {}
      return
    }
    const savedLabel = result.credential.label
    clearVaultSecretEditor()
    resetVaultCredentialForm()
    bump()
    closeOpenDialog()
    try {
      Toast.Success(
        editing ? "Credential updated" : "Credential saved",
        `${savedLabel} is encrypted in your OS keyring.`,
      )
    } catch {}
    bump()
  }

  async function deleteVaultCredential(credentialId: string): Promise<void> {
    if (disposed || vaultDeleting[credentialId] === true) return
    const credential = readVaultState().credentials.find((item) => item.id === credentialId)
    if (!credential) {
      try {
        Toast.Error("Credential not found", "It may have already been deleted.")
      } catch {}
      bump()
      return
    }
    let confirmed = false
    try {
      confirmed = await Dialog.ConfirmAsync({
        title: `Delete credential "${credential.label}"?`,
        body: "This removes the credential from the OS keyring. Bots will no longer be able to use it.",
        confirmLabel: "Delete credential",
        destructive: true,
      })
    } catch (error) {
      try {
        Toast.Error("Could not delete credential", describeError(error))
      } catch {}
      return
    }
    if (!confirmed || disposed) return
    if (!vaultSecretsAvailable() || !Secrets) {
      const message = vaultKeyringError()
      appendVaultAudit({
        at: Date.now(),
        action: "error",
        credentialId: credential.id,
        label: credential.label,
        ok: false,
        error: message,
      })
      try {
        Toast.Error("Could not delete credential", message)
      } catch {}
      bump()
      return
    }
    const secretService = Secrets
    vaultDeleting[credentialId] = true
    bump()
    try {
      const current = readVaultState().credentials.find((item) => item.id === credentialId)
      if (!current) {
        try {
          Toast.Error("Credential not found", "It may have already been deleted.")
        } catch {}
        return
      }
      try {
        const deleted = (await secretService.DeleteAsync(vaultSecretKey(credentialId))) === true
        if (!deleted) {
          // DeleteAsync returns false when the secret is already absent; tolerate that,
          // but fail closed if a value still exists or the keyring cannot be read.
          const leftover = await secretService.GetAsync(vaultSecretKey(credentialId))
          if (typeof leftover === "string" && leftover.length > 0) {
            throw new Error("secret still present")
          }
        }
      } catch {
        const message = "Could not remove the secret from the OS keyring."
        recordVaultErrorAudit({ credentialId: current.id, label: current.label, error: message })
        try {
          Toast.Error("Could not delete credential", message)
        } catch {}
        bump()
        return
      }
      const state = readVaultState()
      const credentials = state.credentials.filter((item) => item.id !== credentialId)
      const entry: VaultAuditEntry = {
        at: Date.now(),
        action: "delete",
        credentialId: current.id,
        label: current.label,
        ok: true,
      }
      const saved = writeVaultState({ credentials, audit: [entry, ...state.audit].slice(0, VAULT_AUDIT_MAX) })
      if (!saved) {
        try {
          Toast.Error("Could not delete credential", "The vault metadata could not be saved.")
        } catch {}
        bump()
        return
      }
      bump()
      try {
        Toast.Success("Credential deleted", `${current.label} was removed from the vault.`)
      } catch {}
    } finally {
      delete vaultDeleting[credentialId]
      bump()
    }
  }

  // Vault request actions ----------------------------------------------------------------------

  function setVaultRequestChoice(value: string): void {
    if (vaultRequestForm.submitting) return
    const pending = readVaultPending().find((item) => item.requestId === vaultRequestForm.requestId)
    if (!pending) return
    const parsed = parseVaultUrl(pending.url)
    const origin = parsed ? parsed.origin : ""
    const credentials = readVaultState().credentials
    const valid =
      value === VAULT_NEW_CREDENTIAL ||
      credentials.some((item) => item.id === value && isVaultOriginAllowed(item, origin))
    if (!valid) return
    vaultRequestForm.choice = value
    vaultRequestForm.error = ""
    vaultRequestForm.labelInvalid = false
    vaultRequestForm.originsInvalid = false
    vaultRequestForm.userInvalid = false
    vaultRequestForm.headerInvalid = false
    vaultRequestForm.secretInvalid = false
    if (value === VAULT_NEW_CREDENTIAL) {
      prefillNewVaultCredentialEditors(pending)
    } else {
      clearVaultNewCredentialEditors()
    }
    bump()
  }

  function setVaultRequestKind(value: string): void {
    if (vaultRequestForm.submitting) return
    const kind: VaultCredentialKind = value === "basic" || value === "header" ? value : "bearer"
    vaultRequestForm.kind = kind
    vaultRequestForm.error = ""
    vaultRequestForm.userInvalid = false
    vaultRequestForm.headerInvalid = false
    bump()
  }

  function openVaultRequestDialog(requestId: string): void {
    if (disposed) return
    const id = typeof requestId === "string" ? requestId.trim() : ""
    if (!id) return
    resetVaultRequestForm()
    vaultRequestForm.requestId = id
    const pending = readVaultPending().find((item) => item.requestId === id)
    if (pending) {
      const credentials = readVaultState().credentials
      vaultRequestForm.choice = defaultVaultChoice(pending, credentials)
      if (vaultRequestForm.choice === VAULT_NEW_CREDENTIAL) prefillNewVaultCredentialEditors(pending)
    }
    bump()
    vaultDialogOpening = true
    try {
      Dialog.Open(VAULT_REQUEST_DIALOG, { requestId: id })
    } catch (error) {
      resetVaultRequestForm()
      bump()
      try {
        Toast.Error("Could not open vault request", describeError(error))
      } catch {}
    } finally {
      vaultDialogOpening = false
    }
  }

  function closeVaultRequestDialog(): void {
    const requestId = vaultRequestForm.requestId
    closeOpenDialog()
    resetVaultRequestForm()
    if (requestId && !readVaultPending().some((item) => item.requestId === requestId)) {
      dismissVaultRequestToast(requestId)
    }
    bump()
  }

  async function completeVaultRequestRemote(
    pending: VaultPending,
    input: Record<string, unknown>,
  ): Promise<RpcResult<{ accepted?: boolean }>> {
    try {
      if (!pending.serverId) return { ok: false, kind: "error", message: "The server for this request is unknown." }
      if (pending.directory) {
        return await callRpc<{ accepted?: boolean }>(
          pending.serverId,
          "completeVaultRequest",
          input,
          pending.directory,
        )
      }
      return await rpcForServer<{ accepted?: boolean }>(pending.serverId, "completeVaultRequest", input)
    } catch (error) {
      return { ok: false, kind: "error", message: describeError(error) }
    }
  }

  async function executeVaultRequest(
    pending: VaultPending,
    credential: VaultCredential,
    secret: string,
  ): Promise<VaultExecutionResult> {
    const fail = (message: string): VaultExecutionResult => ({
      ok: false,
      status: 0,
      bodyText: "",
      error: message,
    })
    if (!Http || typeof Http.FetchAsync !== "function") {
      return fail("HTTP networking is unavailable. Requests cannot be sent.")
    }
    const http = Http
    if (typeof secret !== "string" || secret.length === 0) {
      return fail("The credential secret is unavailable.")
    }
    const parsed = parseVaultUrl(pending.url)
    if (!parsed) return fail("The request URL is not an allowed HTTP(S) URL.")
    const origin = parsed.origin
    if (!isVaultOriginAllowed(credential, origin)) {
      return fail(`The credential is not allowed for ${origin}.`)
    }
    const method = normalizeVaultMethod(pending.method)
    if (!method) return fail("The request method is not allowed.")
    const cleanHeaders = sanitizeVaultRequestHeaders(pending.headers)
    if (cleanHeaders === null) return fail("The request headers are not valid.")
    const headers: Record<string, string> = {}
    for (const name of Object.keys(cleanHeaders)) headers[name] = cleanHeaders[name]
    let basicAuth: BasicAuth | undefined
    if (credential.kind === "bearer") {
      deleteVaultHeaderCaseInsensitive(headers, "authorization")
      headers["Authorization"] = `Bearer ${secret}`
    } else if (credential.kind === "basic") {
      deleteVaultHeaderCaseInsensitive(headers, "authorization")
      const user = typeof credential.username === "string" ? credential.username : ""
      if (!user) return fail("The credential has no username.")
      basicAuth = { user, password: secret }
    } else if (credential.kind === "header") {
      const headerName = normalizeVaultHeaderName(credential.headerName)
      if (!headerName) return fail("The credential header name is not allowed.")
      deleteVaultHeaderCaseInsensitive(headers, headerName.toLowerCase())
      headers[headerName] = secret
    } else {
      return fail("The credential kind is not supported.")
    }
    const request: HttpRequest = {
      url: pending.url,
      method,
      headers,
      timeout: VAULT_REQUEST_TIMEOUT_S,
      responseType: "text",
    }
    if (typeof pending.body === "string" && pending.body.length > 0 && method !== "GET" && method !== "HEAD") {
      request.body = pending.body
    }
    if (basicAuth) request.basicAuth = basicAuth
    let response: HttpResponse<string> | null = null
    let failed = false
    let failure: unknown = null
    try {
      response = await http.FetchAsync<string>(request)
    } catch (error) {
      failed = true
      failure = error
    }
    if (failed) {
      return {
        ok: true,
        status: 0,
        bodyText: "",
        error: redactVaultText(describeError(failure), secret, credential).slice(0, 1000),
      }
    }
    const statusValue =
      response && typeof response.status === "number" && Number.isFinite(response.status) ? response.status : 0
    const status = Math.max(0, Math.floor(statusValue))
    const rawText = response && typeof response.text === "string" ? response.text : ""
    const rawError = response && typeof response.error === "string" ? response.error : ""
    const bodyText = redactVaultText(rawText, secret, credential).slice(0, VAULT_MAX_RESPONSE_TEXT)
    const errorText = rawError ? redactVaultText(rawError, secret, credential).slice(0, 1000) : ""
    return { ok: true, status, bodyText, error: errorText }
  }

  async function approveVaultRequest(): Promise<void> {
    if (vaultRequestForm.submitting || disposed) return
    const attempt = vaultRequestForm.attempt
    const requestId = vaultRequestForm.requestId
    const pending = readVaultPending().find((item) => item.requestId === requestId)
    if (!pending) {
      vaultRequestForm.error = "This vault request has expired or is no longer available."
      bump()
      return
    }
    const parsed = parseVaultUrl(pending.url)
    const origin = parsed ? parsed.origin : ""
    const host = parsed ? parsed.hostname : ""
    if (!parsed || !origin || !host) {
      vaultRequestForm.error = "The request URL is not allowed."
      bump()
      return
    }
    const auditMeta = vaultPendingAuditMeta(pending)
    const now = Date.now()
    if (now > pending.expiresAt) {
      vaultRequestForm.error = "This vault request has expired and cannot be approved."
      bump()
      try {
        Toast.Error("Vault request expired", "This request has expired and cannot be approved.")
      } catch {}
      return
    }
    if (!vaultSecretsAvailable() || !Secrets) {
      const message = vaultKeyringError()
      vaultRequestForm.error = message
      bump()
      recordVaultErrorAudit({
        ...auditMeta,
        method: pending.method,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
        error: message,
      })
      return
    }
    if (!vaultHttpAvailable() || !Http) {
      const message = "HTTP networking is unavailable. Requests cannot be sent."
      vaultRequestForm.error = message
      bump()
      recordVaultErrorAudit({
        ...auditMeta,
        method: pending.method,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
        error: message,
      })
      return
    }
    const credentials = readVaultState().credentials
    const originCredentials = credentials.filter((item) => isVaultOriginAllowed(item, origin))
    let choice = vaultRequestForm.choice
    if (choice !== VAULT_NEW_CREDENTIAL && !originCredentials.some((item) => item.id === choice)) {
      choice = defaultVaultChoice(pending, credentials)
    }
    let selectedCredential: VaultCredential | null = null
    let newDraft: VaultCredentialDraft | null = null
    let newSecret: string | null = null
    if (choice === VAULT_NEW_CREDENTIAL) {
      const draftResult = readVaultCredentialDraft(vaultRequestForm.kind)
      const secretResult = readVaultSecretRequired()
      let originsInvalid = draftResult.originsInvalid
      let error = draftResult.error
      if (!originsInvalid && draftResult.draft.origins.indexOf(origin) < 0) {
        originsInvalid = true
        if (!error) error = `Allowed origins must include ${origin}.`
      }
      vaultRequestForm.labelInvalid = draftResult.labelInvalid
      vaultRequestForm.originsInvalid = originsInvalid
      vaultRequestForm.userInvalid = draftResult.userInvalid
      vaultRequestForm.headerInvalid = draftResult.headerInvalid
      vaultRequestForm.secretInvalid = secretResult.invalid
      const firstError = error || secretResult.error
      if (firstError) {
        vaultRequestForm.choice = VAULT_NEW_CREDENTIAL
        vaultRequestForm.error = firstError
        bump()
        return
      }
      newDraft = draftResult.draft
      newSecret = secretResult.secret
    } else {
      const match = originCredentials.find((item) => item.id === choice)
      if (!match) {
        vaultRequestForm.error = "Select a credential that is allowed for this origin."
        bump()
        return
      }
      selectedCredential = match
    }
    vaultRequestForm.choice = choice
    vaultRequestForm.submitting = true
    vaultRequestForm.action = "approve"
    vaultRequestForm.error = ""
    bump()
    let secret = ""
    let activeCredential: VaultCredential | null = selectedCredential
    try {
      if (newDraft) {
        const saved = await saveVaultCredential("create", "", newDraft, newSecret)
        if (disposed) return
        if (vaultRequestForm.attempt !== attempt) return
        if (!saved.ok) {
          vaultRequestForm.submitting = false
          vaultRequestForm.action = ""
          vaultRequestForm.error = saved.error
          clearVaultSecretEditor()
          bump()
          try {
            Toast.Error("Could not save credential", saved.error)
          } catch {}
          return
        }
        activeCredential = saved.credential
        clearVaultSecretEditor()
        if (!isVaultOriginAllowed(activeCredential, origin)) {
          const message = `The credential is not allowed for ${origin}.`
          vaultRequestForm.submitting = false
          vaultRequestForm.action = ""
          vaultRequestForm.error = message
          bump()
          recordVaultErrorAudit({
            ...auditMeta,
            credentialId: activeCredential.id,
            label: activeCredential.label,
            method: pending.method,
            sessionId: pending.sessionID,
            requestId: pending.requestId,
            error: message,
          })
          try {
            Toast.Error("Could not use credential", message)
          } catch {}
          return
        }
      }
      if (!activeCredential) {
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = "Select a credential."
        bump()
        return
      }
      const freshCredential = readVaultState().credentials.find((item) => item.id === activeCredential!.id)
      if (!freshCredential) {
        const message = "The credential is no longer available."
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: activeCredential.id,
          label: activeCredential.label,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not use credential", message)
        } catch {}
        return
      }
      if (!isVaultOriginAllowed(freshCredential, origin)) {
        const message = `The credential is not allowed for ${origin}.`
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: freshCredential.id,
          label: freshCredential.label,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not use credential", message)
        } catch {}
        return
      }
      activeCredential = freshCredential
      const secretService = Secrets
      if (!secretService || !vaultSecretsAvailable()) {
        const message = vaultKeyringError()
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: activeCredential.id,
          label: activeCredential.label,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not use credential", message)
        } catch {}
        return
      }
      let read: string | null = null
      try {
        read = await secretService.GetAsync(vaultSecretKey(activeCredential.id))
      } catch {
        read = null
      }
      if (disposed) return
      if (vaultRequestForm.attempt !== attempt) return
      if (typeof read !== "string" || read.length === 0) {
        const message = "The credential secret could not be read from the OS keyring."
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: activeCredential.id,
          label: activeCredential.label,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not use credential", message)
        } catch {}
        return
      }
      secret = read
      const execution = await executeVaultRequest(pending, activeCredential, secret)
      if (disposed) return
      if (!execution.ok) {
        const message = redactVaultText(execution.error, secret, activeCredential)
        if (vaultRequestForm.attempt === attempt) {
          vaultRequestForm.submitting = false
          vaultRequestForm.action = ""
          vaultRequestForm.error = message
          bump()
        }
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: activeCredential.id,
          label: activeCredential.label,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not send vault request", message)
        } catch {}
        return
      }
      const status = Math.max(0, Math.floor(Number.isFinite(execution.status) ? execution.status : 0))
      const bodyText = execution.bodyText
      const errorText = execution.error
      const completion: Record<string, unknown> = {
        requestId: pending.requestId,
        approved: true,
        status,
        bodyText,
      }
      if (errorText) completion.error = errorText
      const useEntry: VaultAuditEntry = {
        at: Date.now(),
        action: "use",
        ...auditMeta,
        credentialId: activeCredential.id,
        label: activeCredential.label,
        method: pending.method,
        status,
        ok: status >= 200 && status < 300 && !errorText,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
      }
      if (errorText) useEntry.error = errorText.slice(0, VAULT_MAX_AUDIT_ERROR)
      recordVaultCredentialUse(activeCredential.id, useEntry)
      const rpc = await completeVaultRequestRemote(pending, completion)
      if (disposed) return
      if (!rpc.ok || !isRecord(rpc.data) || rpc.data.accepted !== true) {
        const rawMessage = rpc.ok
          ? "The server did not accept the response."
          : rpc.message || "Could not reach the server."
        const message = redactVaultText(rawMessage, secret, activeCredential)
        if (vaultRequestForm.attempt === attempt) {
          vaultRequestForm.submitting = false
          vaultRequestForm.action = ""
          vaultRequestForm.error = message
          bump()
        }
        recordVaultErrorAudit({
          ...auditMeta,
          credentialId: activeCredential.id,
          label: activeCredential.label,
          method: pending.method,
          status,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: message,
        })
        try {
          Toast.Error("Could not complete vault request", message)
        } catch {}
        return
      }
      removeVaultPending(pending.requestId)
      if (vaultRequestForm.attempt === attempt) {
        clearVaultSecretEditor()
        resetVaultRequestForm()
        bump()
        closeOpenDialog()
        try {
          if (status >= 200 && status < 300 && !errorText) {
            Toast.Success("Request sent", `${pending.method} ${host} returned HTTP ${status}.`)
          } else {
            Toast.Info(
              "Request completed",
              `${pending.method} ${host} returned HTTP ${status}${errorText ? " with an error." : "."}`,
            )
          }
        } catch {}
      } else {
        clearVaultSecretEditor()
      }
      bump()
    } catch (caught) {
      if (disposed) return
      const message = redactVaultText(describeError(caught), secret, activeCredential)
      if (vaultRequestForm.attempt === attempt) {
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
      }
      recordVaultErrorAudit({
        ...auditMeta,
        credentialId: activeCredential ? activeCredential.id : undefined,
        label: activeCredential ? activeCredential.label : undefined,
        method: pending.method,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
        error: message,
      })
      try {
        Toast.Error("Vault request failed", message)
      } catch {}
    }
  }

  async function denyVaultRequest(): Promise<void> {
    if (vaultRequestForm.submitting || disposed) return
    const attempt = vaultRequestForm.attempt
    const pending = readVaultPending().find((item) => item.requestId === vaultRequestForm.requestId)
    if (!pending) {
      vaultRequestForm.error = "This vault request has expired or is no longer available."
      bump()
      return
    }
    const parsed = parseVaultUrl(pending.url)
    const host = parsed ? parsed.hostname : ""
    const auditMeta = vaultPendingAuditMeta(pending)
    const now = Date.now()
    if (now > pending.expiresAt) {
      const message = "This vault request has expired."
      appendVaultAudit({
        at: now,
        action: "deny",
        ...auditMeta,
        method: pending.method,
        ok: false,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
        error: message,
      })
      removeVaultPending(pending.requestId)
      if (vaultRequestForm.attempt === attempt) {
        vaultRequestForm.error = message
        clearVaultSecretEditor()
        resetVaultRequestForm()
        bump()
        closeOpenDialog()
      }
      bump()
      try {
        Toast.Error("Vault request expired", "The request expired and was dismissed.")
      } catch {}
      return
    }
    vaultRequestForm.submitting = true
    vaultRequestForm.action = "deny"
    vaultRequestForm.error = ""
    bump()
    try {
      const rpc = await completeVaultRequestRemote(pending, {
        requestId: pending.requestId,
        approved: false,
        error: "Denied by user",
      })
      if (disposed) return
      const accepted = rpc.ok && isRecord(rpc.data) && rpc.data.accepted === true
      if (!accepted) {
        const rawMessage = rpc.ok
          ? "The server did not accept the response."
          : rpc.message || "Could not reach the server."
        if (vaultRequestForm.attempt === attempt) {
          vaultRequestForm.submitting = false
          vaultRequestForm.action = ""
          vaultRequestForm.error = rawMessage
          bump()
        }
        recordVaultErrorAudit({
          ...auditMeta,
          method: pending.method,
          sessionId: pending.sessionID,
          requestId: pending.requestId,
          error: rawMessage,
        })
        try {
          Toast.Error("Could not deny vault request", rawMessage)
        } catch {}
        return
      }
      removeVaultPending(pending.requestId)
      appendVaultAudit({
        at: Date.now(),
        action: "deny",
        ...auditMeta,
        method: pending.method,
        ok: true,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
      })
      if (vaultRequestForm.attempt === attempt) {
        clearVaultSecretEditor()
        resetVaultRequestForm()
        bump()
        closeOpenDialog()
        try {
          Toast.Info("Vault request denied", "The bot was told the request was denied.")
        } catch {}
      }
      bump()
    } catch (caught) {
      if (disposed) return
      const message = describeError(caught)
      if (vaultRequestForm.attempt === attempt) {
        vaultRequestForm.submitting = false
        vaultRequestForm.action = ""
        vaultRequestForm.error = message
        bump()
        try {
          Toast.Error("Could not deny vault request", message)
        } catch {}
      }
      recordVaultErrorAudit({
        ...auditMeta,
        method: pending.method,
        sessionId: pending.sessionID,
        requestId: pending.requestId,
        error: message,
      })
    }
  }

  // Vault UI -----------------------------------------------------------------------------------

  function vaultKindOptions(): UiSelectOption[] {
    return [
      { value: "bearer", label: "Bearer token" },
      { value: "basic", label: "Username & password (Basic auth)" },
      { value: "header", label: "Custom header" },
    ]
  }

  function vaultWarningBox(
    key: string,
    title: string,
    text: string,
    tone: "warning" | "danger" = "warning",
  ): UiNode {
    const danger = tone === "danger"
    return ui.col(
      {
        key,
        w: "full",
        minW: 0,
        gap: 2,
        pad: 8,
        radius: 8,
        fill: danger ? "status-danger-bg" : "status-warning-bg",
        border: danger ? "status-danger" : "status-warning",
        borderWidth: 1,
      },
      [
        ui.text(title, {
          key: "title",
          size: 12,
          weight: "semibold",
          color: danger ? "status-danger" : "status-warning",
          wrap: true,
        }),
        text
          ? ui.text(text, { key: "text", size: 11, color: "text-weak", wrap: true, shrink: true, minW: 0 })
          : null,
      ],
    )
  }

  function buildVaultPendingRow(view: View, pending: VaultPending, now: number): UiNode {
    const parsed = parseVaultUrl(pending.url)
    const host = parsed ? parsed.hostname : "unknown host"
    const path = parsed ? parsed.path.split("?")[0] : ""
    const expired = now > pending.expiresAt
    const target = `${host}${path && path !== "/" ? path : ""}`
    return ui.col(
      {
        key: `vault-pending-${pending.requestId}`,
        w: "full",
        minW: 0,
        gap: 6,
        pad: 10,
        radius: 8,
        fill: "bg-weak",
        border: expired ? "status-danger" : "border-base",
        borderWidth: 1,
      },
      [
        ui.row({ key: "top", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          ui.icon("clock", {
            key: "icon",
            size: 13,
            color: expired ? "status-danger" : "status-warning",
            shrink: false,
          }),
          ui.text(pending.purpose, {
            key: "purpose",
            size: 12,
            weight: "semibold",
            color: "text-strong",
            grow: 1,
            shrink: true,
            minW: 0,
            truncate: true,
            help: pending.purpose,
          }),
          ui.badge({ key: "method", text: pending.method, variant: "accent", shrink: true, minW: 0 }),
        ]),
        ui.text(target, {
          key: "target",
          w: "full",
          minW: 0,
          size: 11,
          color: "text-weak",
          mono: true,
          truncate: true,
          help: pending.url,
        }),
        ui.row({ key: "bottom", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          ui.text(`Session ${shortVaultSession(pending.sessionID)}`, {
            key: "session",
            size: 11,
            color: "text-muted",
            truncate: true,
            shrink: true,
            minW: 0,
            help: pending.sessionID,
          }),
          pending.botId
            ? ui.text(`Bot ${pending.botId}`, {
                key: "bot",
                size: 11,
                color: "text-muted",
                truncate: true,
                shrink: true,
                minW: 0,
                help: pending.botId,
              })
            : null,
          ui.badge({
            key: "time",
            text: expired ? "Expired" : formatVaultTimeLeft(pending.expiresAt, now),
            variant: expired ? "danger" : "subtle",
            shrink: true,
            minW: 0,
          }),
          ui.button({
            key: "review",
            text: "Review",
            icon: "lock",
            variant: expired ? "neutral" : "primary",
            size: "small",
            shrink: true,
            minW: 0,
            onPress: view.Handler(() => openVaultRequestDialog(pending.requestId)),
          }),
        ]),
      ],
    )
  }

  function buildVaultPendingSection(view: View, pending: VaultPending[]): UiNode {
    const now = Date.now()
    const sorted = pending.slice().sort((a, b) => a.expiresAt - b.expiresAt)
    return ui.col({ key: "pending-section", w: "full", minW: 0, gap: 6 }, [
      ui.row({ key: "head", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
        ui.icon("clock", { key: "icon", size: 13, color: "status-warning", shrink: false }),
        ui.text("Pending requests", {
          key: "title",
          size: 12,
          weight: "semibold",
          color: "text-strong",
          grow: 1,
          shrink: true,
          minW: 0,
        }),
        ui.badge({ key: "count", text: String(sorted.length), variant: "warning", shrink: true, minW: 0 }),
      ]),
      ...sorted.map((item) => buildVaultPendingRow(view, item, now)),
    ])
  }

  function buildVaultCredentialRow(view: View, credential: VaultCredential): UiNode {
    const deleting = vaultDeleting[credential.id] === true
    const shownOrigins = credential.origins.slice(0, 6)
    const extraOrigins = credential.origins.length - shownOrigins.length
    const originNodes: (UiNode | null)[] = shownOrigins.map((origin) =>
      ui.badge({
        key: `origin-${origin}`,
        text: origin,
        variant: "subtle",
        help: origin,
        shrink: true,
        minW: 0,
        maxW: 260,
      }),
    )
    if (extraOrigins > 0) {
      originNodes.push(
        ui.badge({
          key: "origins-more",
          text: `+${extraOrigins}`,
          variant: "subtle",
          help: credential.origins.slice(6).join(", "),
          shrink: true,
          minW: 0,
        }),
      )
    }
    const metaNodes: (UiNode | null)[] = []
    if (credential.kind === "basic") {
      metaNodes.push(
        ui.text(`Username: ${credential.username || "—"}`, {
          key: "username",
          size: 11,
          color: "text-muted",
          truncate: true,
          shrink: true,
          minW: 0,
          help: credential.username || "",
        }),
      )
    }
    if (credential.kind === "header") {
      metaNodes.push(
        ui.text(`Header: ${credential.headerName || "—"}`, {
          key: "header",
          size: 11,
          color: "text-muted",
          truncate: true,
          shrink: true,
          minW: 0,
          mono: true,
          help: credential.headerName || "",
        }),
      )
    }
    metaNodes.push(
      ui.text(
        credential.lastUsedAt
          ? `Last used ${formatVaultRelativeTime(credential.lastUsedAt)}`
          : "Never used",
        {
          key: "last-used",
          size: 11,
          color: "text-muted",
          truncate: true,
          shrink: true,
          minW: 0,
        },
      ),
    )
    return ui.col(
      {
        key: `vault-credential-${credential.id}`,
        w: "full",
        minW: 0,
        gap: 6,
        pad: 10,
        radius: 8,
        fill: "bg-weak",
        border: "border-base",
        borderWidth: 1,
      },
      [
        ui.row({ key: "top", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          ui.icon("lock", { key: "icon", size: 13, color: "accent", shrink: false }),
          ui.text(credential.label, {
            key: "label",
            size: 13,
            weight: "semibold",
            color: "text-strong",
            grow: 1,
            shrink: true,
            minW: 0,
            truncate: true,
            help: credential.label,
          }),
          ui.badge({
            key: "kind",
            text: vaultKindLabel(credential.kind),
            variant: "accent",
            shrink: true,
            minW: 0,
          }),
          ui.button({
            key: "edit",
            text: "Edit",
            icon: "edit",
            variant: "ghost-muted",
            size: "small",
            shrink: true,
            minW: 0,
            disabled: deleting,
            onPress: view.Handler(() => openVaultCredentialDialog(credential.id)),
          }),
          ui.button({
            key: "delete",
            text: deleting ? "Deleting…" : "Delete",
            icon: "trash",
            variant: "ghost-muted",
            size: "small",
            shrink: true,
            minW: 0,
            loading: deleting,
            disabled: deleting,
            onPress: view.Handler(() => {
              void deleteVaultCredential(credential.id)
            }),
          }),
        ]),
        ui.row({ key: "origins", w: "full", align: "center", gap: 4, wrap: true, minW: 0 }, [
          ui.text("Origins", { key: "origins-label", size: 11, color: "text-weak", shrink: true, minW: 0 }),
          ...originNodes,
        ]),
        ui.row({ key: "meta", w: "full", align: "center", gap: 8, wrap: true, minW: 0 }, metaNodes),
      ],
    )
  }

  function buildVaultCredentialsSection(view: View, credentials: VaultCredential[]): UiNode {
    const head = ui.row({ key: "head", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
      ui.icon("lock", { key: "icon", size: 13, color: "accent", shrink: false }),
      ui.text("Credentials", {
        key: "title",
        size: 12,
        weight: "semibold",
        color: "text-strong",
        grow: 1,
        shrink: true,
        minW: 0,
      }),
      ui.badge({
        key: "count",
        text: String(credentials.length),
        variant: "subtle",
        shrink: true,
        minW: 0,
      }),
    ])
    if (credentials.length === 0) {
      return ui.col({ key: "credentials-section", w: "full", minW: 0, gap: 6 }, [
        head,
        ui.col(
          {
            key: "empty",
            w: "full",
            minW: 0,
            gap: 6,
            pad: 18,
            radius: 10,
            fill: "bg-weak",
            border: "border-base",
            borderWidth: 1,
            align: "center",
          },
          [
            ui.icon("lock", { key: "icon", size: 22, color: "icon-weaker" }),
            ui.text("No credentials yet.", {
              key: "title",
              size: 13,
              weight: "semibold",
              color: "text-strong",
            }),
            ui.text(
              "Add a credential for an origin your bot needs (for example https://api.example.com). Its secret is encrypted in your OS keyring and never shown again after saving. Bots only receive the sanitized HTTP response after you approve each request — never the secret.",
              {
                key: "text",
                size: 12,
                color: "text-weak",
                wrap: true,
                textAlign: "center",
              },
            ),
          ],
        ),
      ])
    }
    return ui.col({ key: "credentials-section", w: "full", minW: 0, gap: 6 }, [
      head,
      ...credentials.map((credential) => buildVaultCredentialRow(view, credential)),
    ])
  }

  function buildVaultPanel(view: View, props?: PanelProps, inDialog = false): UiNode {
    const keyringAvailable = vaultSecretsAvailable()
    const state = readVaultState()
    const pending = readVaultPending()
    const subtitle = `Encrypted credentials for your bots${state.credentials.length > 0 ? ` · ${state.credentials.length}` : ""}`
    const newCredentialButton = ui.button({
      key: "new",
      text: "New credential",
      icon: "plus",
      variant: "primary",
      size: "small",
      shrink: true,
      minW: 0,
      disabled: !keyringAvailable,
      help: keyringAvailable
        ? "Add a credential to the vault"
        : "OS keyring unavailable — vault disabled (fail-closed)",
      onPress: view.Handler(() => openVaultCredentialDialog()),
    })
    const keyringStatus = keyringAvailable
      ? ui.row({ key: "keyring", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
          ui.badge({
            key: "status",
            text: "OS keyring available",
            variant: "success",
            icon: "lock",
            shrink: true,
            minW: 0,
            help: "Secrets are encrypted by the OS keyring (Keychain, Credential Manager or Secret Service).",
          }),
          ui.text("Secrets stay in the OS keyring; bots never see them.", {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            grow: 1,
            shrink: true,
            minW: 0,
          }),
        ])
      : vaultWarningBox(
          "keyring-warning",
          "OS keyring unavailable — vault disabled (fail-closed)",
          "Credentials cannot be saved, read or used without the OS keyring. Nothing falls back to plaintext storage.",
          "danger",
        )
    const header = inDialog
      ? ui.col({ key: "head", w: "full", minW: 0, gap: 6, pb: 8 }, [
          ui.dialogHeader({
            key: "dialog-header",
            title: "Vault",
            description: "Manage encrypted credentials for your bots.",
          }),
          ui.col({ key: "head-content", w: "full", minW: 0, gap: 6, px: 16 }, [
            ui.row({ key: "head-row", w: "full", align: "center", gap: 8, wrap: true, minW: 0, justify: "end" }, [
              newCredentialButton,
            ]),
            keyringStatus,
          ]),
        ])
      : ui.col(
          { key: "head", w: "full", minW: 0, gap: 6, px: 14, pt: 12, pb: 8 },
          [
            ui.row({ key: "head-row", w: "full", align: "center", gap: 8, wrap: true, minW: 0 }, [
              ui.box(
                {
                  key: "brand",
                  w: 32,
                  h: 32,
                  radius: 16,
                  fill: "bg-weak",
                  border: "border-base",
                  borderWidth: 1,
                  center: true,
                  align: "center",
                  justify: "center",
                  shrink: false,
                },
                [
                  ui.icon("lock", {
                    key: "glyph",
                    size: 17,
                    color: keyringAvailable ? "accent" : "status-warning",
                  }),
                ],
              ),
              ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
                ui.text("Vault", {
                  key: "title",
                  size: 15,
                  weight: "semibold",
                  color: "text-strong",
                  shrink: true,
                  minW: 0,
                }),
                ui.text(subtitle, {
                  key: "sub",
                  size: 11,
                  color: "text-weak",
                  truncate: true,
                  shrink: true,
                  minW: 0,
                }),
              ]),
              newCredentialButton,
            ]),
            keyringStatus,
          ],
        )
    const body: (UiNode | null)[] = []
    if (pending.length > 0) body.push(buildVaultPendingSection(view, pending))
    body.push(buildVaultCredentialsSection(view, state.credentials))
    return ui.col(
      {
        key: inDialog ? "opencode-bot-vault-dialog" : "opencode-bot-vault-panel",
        w: "full",
        h: "full",
        minW: 0,
        fill: "bg-base",
        gap: 0,
      },
      [
        header,
        ui.col(
          {
            key: "body",
            w: "full",
            minW: 0,
            grow: 1,
            shrink: true,
            minH: 0,
            gap: 12,
            px: inDialog ? 16 : 14,
            pt: 4,
            pb: 14,
            scrollY: true,
          },
          body,
        ),
      ],
    )
  }

  function vaultPanelVersion(width: number | string): string {
    return [
      "vault-panel",
      String(changed.Version()),
      String(vaultStore.Version()),
      String(vaultPending.Version()),
      String(width),
      vaultSecretsAvailable() ? "1" : "0",
    ].join("|")
  }

  function renderVaultPanel(view: View, props: PanelProps): UiNode | null {
    try {
      const width = typeof props.width === "number" ? props.width : 0
      const key = `opencode-bot.vault.${props.sessionId || "all"}`
      return view.Memo(key, vaultPanelVersion(width), () => buildVaultPanel(view, props))
    } catch {
      return null
    }
  }

  function renderVaultDialog(view: View): UiNode | null {
    try {
      return view.Memo("opencode-bot.vault.dialog", vaultPanelVersion("dialog"), () =>
        buildVaultPanel(view, undefined, true),
      )
    } catch {
      return null
    }
  }

  // Vault credential dialog --------------------------------------------------------------------

  function buildVaultCredentialDialog(view: View): UiNode {
    const form = vaultCredentialForm
    const editing = form.mode === "edit"
    const keyringAvailable = vaultSecretsAvailable()
    const fieldDisabled = form.submitting || !keyringAvailable
    const credentials = readVaultState().credentials
    const editingCredential = editing ? credentials.find((item) => item.id === form.credentialId) : undefined
    if (!editingCredential && editing) {
      // Nothing to prefill; the dialog shows a clear missing state below.
    }
    const fields: (UiNode | null)[] = []
    if (editing && !editingCredential) {
      fields.push(
        vaultWarningBox(
          "missing",
          "This credential no longer exists",
          "It may have been deleted in another window. Close this dialog and try again.",
          "danger",
        ),
      )
    }
    if (!keyringAvailable) {
      fields.push(
        vaultWarningBox(
          "keyring-warning",
          "OS keyring unavailable — vault disabled (fail-closed)",
          "Saving is disabled. Credentials never fall back to plaintext storage.",
          "danger",
        ),
      )
    }
    fields.push(
      ui.col({ key: "field-label", w: "full", minW: 0, gap: 4 }, [
        ui.text("Label", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: vaultLabelEditor,
          placeholder: "e.g. GitHub API",
          disabled: fieldDisabled,
          invalid: form.labelInvalid,
          onSubmit: view.Handler(() => {
            void submitVaultCredential()
          }),
        }),
      ]),
    )
    fields.push(
      ui.col({ key: "field-kind", w: "full", minW: 0, gap: 4 }, [
        ui.text("Kind", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.select({
          key: "select",
          w: "full",
          shrink: true,
          minW: 0,
          label: "Kind",
          value: form.kind,
          options: vaultKindOptions(),
          disabled: fieldDisabled,
          onChange: view.Handler((event) => {
            setVaultCredentialKind(typeof event.value === "string" ? event.value : "")
          }),
        }),
      ]),
    )
    fields.push(
      ui.col({ key: "field-origins", w: "full", minW: 0, gap: 4 }, [
        ui.text("Allowed origins (https://host[:port], comma-separated)", {
          key: "label",
          size: 12,
          weight: "medium",
          color: "text-weak",
        }),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: vaultOriginsEditor,
          placeholder: "https://api.example.com, https://login.example.com:8443",
          mono: true,
          disabled: fieldDisabled,
          invalid: form.originsInvalid,
          onSubmit: view.Handler(() => {
            void submitVaultCredential()
          }),
        }),
        ui.text(
          "Exact origins only: http:// or https://, host and optional port. Paths, queries, wildcards and credentials are not allowed.",
          {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          },
        ),
      ]),
    )
    if (form.kind === "basic") {
      fields.push(
        ui.col({ key: "field-user", w: "full", minW: 0, gap: 4 }, [
          ui.text("Username", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
          ui.field({
            key: "input",
            w: "full",
            shrink: true,
            minW: 0,
            editor: vaultUserEditor,
            placeholder: "Username",
            disabled: fieldDisabled,
            invalid: form.userInvalid,
            onSubmit: view.Handler(() => {
              void submitVaultCredential()
            }),
          }),
          ui.text("Sent as HTTP Basic auth: Authorization: Basic base64(username:password). The username is stored as metadata; the password stays in the keyring.", {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          }),
        ]),
      )
    }
    if (form.kind === "header") {
      fields.push(
        ui.col({ key: "field-header", w: "full", minW: 0, gap: 4 }, [
          ui.text("Header name", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
          ui.field({
            key: "input",
            w: "full",
            shrink: true,
            minW: 0,
            editor: vaultHeaderEditor,
            placeholder: "X-API-Key",
            mono: true,
            disabled: fieldDisabled,
            invalid: form.headerInvalid,
            onSubmit: view.Handler(() => {
              void submitVaultCredential()
            }),
          }),
          ui.text("The secret is sent as this header. Authorization, Cookie, Host and similar headers are not allowed.", {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          }),
        ]),
      )
    }
    fields.push(
      ui.col({ key: "field-secret", w: "full", minW: 0, gap: 4 }, [
        ui.text(
          editing
            ? form.kind === "basic"
              ? "Password (leave blank to keep the current password)"
              : "Secret (leave blank to keep the current secret)"
            : form.kind === "basic"
              ? "Password"
              : "Secret",
          {
            key: "label",
            size: 12,
            weight: "medium",
            color: "text-weak",
          },
        ),
        ui.field({
          key: "input",
          w: "full",
          shrink: true,
          minW: 0,
          editor: vaultSecretEditor,
          secure: true,
          placeholder: editing
            ? form.kind === "basic"
              ? "Leave blank to keep the current password"
              : "Leave blank to keep the current secret"
            : form.kind === "basic"
              ? "Paste password"
              : "Paste secret",
          disabled: fieldDisabled,
          invalid: form.secretInvalid,
          onSubmit: view.Handler(() => {
            void submitVaultCredential()
          }),
        }),
        ui.text(
          editing
            ? form.kind === "basic"
              ? "The current password is never displayed. Leave blank to keep it, or type a new password to replace it."
              : "The current secret is never displayed. Leave blank to keep it, or type a new secret to replace it."
            : form.kind === "basic"
              ? "The password is encrypted in your OS keyring (max 2560 UTF-8 bytes). It is never shown again after saving."
              : "Encrypted in your OS keyring (max 2560 UTF-8 bytes). It is never shown again after saving.",
          {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          },
        ),
      ]),
    )
    if (form.error) {
      fields.push(
        ui.text(form.error, {
          key: "error",
          size: 12,
          color: "status-danger",
          wrap: true,
          shrink: true,
          minW: 0,
          role: "alert",
        }),
      )
    }
    const canSave = !form.submitting && keyringAvailable && (!editing || editingCredential !== undefined)
    return ui.col({ key: "opencode-bot-vault-credential-dialog", w: "full", minW: 0, gap: 0, fill: "bg-base" }, [
      ui.dialogHeader({
        key: "header",
        title: "Vault credential",
        description:
          editing && !editingCredential
            ? "This credential no longer exists."
            : editingCredential
              ? `Update ${editingCredential.label}. Leave the secret blank to keep the current one.`
              : "Store a credential encrypted in your OS keyring. Bots never see the secret.",
      }),
      ui.col({ key: "form", w: "full", minW: 0, gap: 12, px: 16, pt: 4, pb: 8 }, fields),
      ui.row(
        {
          key: "footer",
          w: "full",
          minW: 0,
          px: 16,
          py: 12,
          justify: "end",
          align: "center",
          gap: 8,
          wrap: true,
          shrink: false,
        },
        [
          ui.button({
            key: "cancel",
            text: "Cancel",
            variant: "neutral",
            shrink: true,
            minW: 0,
            disabled: form.submitting,
            onPress: view.Handler(() => closeVaultCredentialDialog()),
          }),
          ui.button({
            key: "save",
            text: editing ? "Save changes" : "Save credential",
            icon: "circle-check",
            variant: "primary",
            shrink: true,
            minW: 0,
            loading: form.submitting,
            disabled: !canSave,
            onPress: view.Handler(() => {
              void submitVaultCredential()
            }),
          }),
        ],
      ),
    ])
  }

  function renderVaultCredentialDialog(view: View): UiNode | null {
    try {
      const form = vaultCredentialForm
      const version = [
        "vault-credential-dialog",
        String(changed.Version()),
        String(vaultStore.Version()),
        vaultSecretsAvailable() ? "1" : "0",
        String(form.attempt),
        form.mode,
        form.credentialId,
        form.kind,
        form.submitting ? "1" : "0",
        form.error,
        form.labelInvalid ? "1" : "0",
        form.originsInvalid ? "1" : "0",
        form.userInvalid ? "1" : "0",
        form.headerInvalid ? "1" : "0",
        form.secretInvalid ? "1" : "0",
        String(vaultLabelEditor.Version()),
        String(vaultOriginsEditor.Version()),
        String(vaultUserEditor.Version()),
        String(vaultHeaderEditor.Version()),
      ].join("|")
      return view.Memo("opencode-bot.vault.credential.dialog", version, () => buildVaultCredentialDialog(view))
    } catch {
      return null
    }
  }

  // Vault request dialog -----------------------------------------------------------------------

  function buildVaultRequestDialog(view: View): UiNode {
    const form = vaultRequestForm
    const pending = readVaultPending().find((item) => item.requestId === form.requestId)
    const header = ui.dialogHeader({
      key: "header",
      title: "Vault request",
      description: pending
        ? "A bot is asking to use a credential for an HTTP request. Review it before approving."
        : "This vault request is no longer available.",
    })
    if (!pending) {
      return ui.col(
        { key: "opencode-bot-vault-request-dialog", w: "full", minW: 0, gap: 0, fill: "bg-base" },
        [
          header,
          ui.col({ key: "body", w: "full", minW: 0, gap: 10, px: 16, pt: 4, pb: 8 }, [
            vaultWarningBox(
              "missing",
              "Request expired or unavailable",
              "This vault request is no longer available. It may have expired or already been handled.",
            ),
            form.error
              ? ui.text(form.error, {
                  key: "error",
                  size: 12,
                  color: "status-danger",
                  wrap: true,
                  shrink: true,
                  minW: 0,
                  role: "alert",
                })
              : null,
          ]),
          ui.row(
            {
              key: "footer",
              w: "full",
              minW: 0,
              px: 16,
              py: 12,
              justify: "end",
              align: "center",
              gap: 8,
              wrap: true,
              shrink: false,
            },
            [
              ui.button({
                key: "dismiss",
                text: "Dismiss",
                variant: "neutral",
                shrink: true,
                minW: 0,
                onPress: view.Handler(() => closeVaultRequestDialog()),
              }),
            ],
          ),
        ],
      )
    }
    const parsed = parseVaultUrl(pending.url)
    const host = parsed ? parsed.hostname : ""
    const origin = parsed ? parsed.origin : ""
    const now = Date.now()
    const expired = now > pending.expiresAt
    const keyringAvailable = vaultSecretsAvailable()
    const httpAvailable = vaultHttpAvailable()
    const credentials = readVaultState().credentials
    const originCredentials = origin
      ? credentials.filter((item) => isVaultOriginAllowed(item, origin))
      : []
    const options: UiSelectOption[] = originCredentials.map((item) => ({
      value: item.id,
      label: `${item.label} · ${vaultKindLabel(item.kind)} · ${item.origins.join(", ")}`,
    }))
    options.push({
      value: VAULT_NEW_CREDENTIAL,
      label: `New credential for ${origin || "this origin"}…`,
    })
    let effectiveChoice = form.choice
    if (
      effectiveChoice !== VAULT_NEW_CREDENTIAL &&
      !originCredentials.some((item) => item.id === effectiveChoice)
    ) {
      effectiveChoice = defaultVaultChoice(pending, credentials)
    }
    const selectedCredential =
      effectiveChoice === VAULT_NEW_CREDENTIAL
        ? null
        : originCredentials.find((item) => item.id === effectiveChoice) || null
    const showNew = effectiveChoice === VAULT_NEW_CREDENTIAL
    const sanitizedHeaders = sanitizeVaultRequestHeaders(pending.headers) || {}
    const headerPreviewText = Object.keys(sanitizedHeaders)
      .map((name) => `${name}: ${sanitizedHeaders[name]}`)
      .join("\n")
    const headerPreview = boundedVaultPreview(headerPreviewText)
    const bodyPreview = boundedVaultPreview(typeof pending.body === "string" ? pending.body : "")
    const details: (UiNode | null)[] = [
      ui.text(pending.purpose, {
        key: "purpose",
        w: "full",
        minW: 0,
        size: 13,
        weight: "semibold",
        color: "text-strong",
        wrap: true,
        help: pending.purpose,
      }),
      ui.row({ key: "request-line", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
        ui.badge({ key: "method", text: pending.method, variant: "accent", shrink: true, minW: 0 }),
        ui.text(pending.url, {
          key: "url",
          size: 11,
          color: "text-base",
          mono: true,
          wrap: true,
          selectable: true,
          grow: 1,
          shrink: true,
          minW: 0,
          help: pending.url,
        }),
      ]),
      ui.row({ key: "meta", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
        ui.badge({
          key: "host",
          text: host || "unknown host",
          variant: "subtle",
          icon: "lock",
          shrink: true,
          minW: 0,
          help: origin ? `Target origin: ${origin}` : "Target origin",
        }),
        ui.text(`Session ${shortVaultSession(pending.sessionID)}`, {
          key: "session",
          size: 11,
          color: "text-weak",
          truncate: true,
          shrink: true,
          minW: 0,
          help: pending.sessionID,
        }),
        pending.botId
          ? ui.text(`Bot ${pending.botId}`, {
              key: "bot",
              size: 11,
              color: "text-weak",
              truncate: true,
              shrink: true,
              minW: 0,
              help: pending.botId,
            })
          : null,
        ui.badge({
          key: "time",
          text: expired ? "Expired" : formatVaultTimeLeft(pending.expiresAt, now),
          variant: expired ? "danger" : "subtle",
          shrink: true,
          minW: 0,
        }),
      ]),
    ]
    if (pending.credential) {
      details.push(
        ui.text(`Credential hint: ${pending.credential}`, {
          key: "hint",
          w: "full",
          minW: 0,
          size: 11,
          color: "text-weak",
          wrap: true,
          help: pending.credential,
        }),
      )
    }
    if (headerPreview) {
      details.push(
        ui.col({ key: "headers-preview", w: "full", minW: 0, gap: 2 }, [
          ui.text("Extra headers", { key: "label", size: 11, weight: "medium", color: "text-weak" }),
          ui.text(headerPreview, {
            key: "value",
            w: "full",
            minW: 0,
            size: 11,
            color: "text-base",
            mono: true,
            wrap: true,
            selectable: true,
          }),
        ]),
      )
    } else {
      details.push(
        ui.col({ key: "headers-preview", w: "full", minW: 0, gap: 2 }, [
          ui.text("Extra headers", { key: "label", size: 11, weight: "medium", color: "text-weak" }),
          ui.text("No extra headers", { key: "empty", size: 11, color: "text-muted" }),
        ]),
      )
    }
    if (bodyPreview) {
      details.push(
        ui.col({ key: "body-preview", w: "full", minW: 0, gap: 2 }, [
          ui.text("Body", { key: "label", size: 11, weight: "medium", color: "text-weak" }),
          ui.text(bodyPreview, {
            key: "value",
            w: "full",
            minW: 0,
            size: 11,
            color: "text-base",
            mono: true,
            wrap: true,
            selectable: true,
          }),
        ]),
      )
    } else {
      details.push(
        ui.col({ key: "body-preview", w: "full", minW: 0, gap: 2 }, [
          ui.text("Body", { key: "label", size: 11, weight: "medium", color: "text-weak" }),
          ui.text("No body", { key: "empty", size: 11, color: "text-muted" }),
        ]),
      )
    }
    const fields: (UiNode | null)[] = []
    if (expired) {
      fields.push(
        vaultWarningBox(
          "expired",
          "This request has expired",
          "It can no longer be approved. Dismiss it to remove it from the vault list.",
          "danger",
        ),
      )
    }
    if (!keyringAvailable) {
      fields.push(
        vaultWarningBox(
          "keyring-warning",
          "OS keyring unavailable — vault disabled (fail-closed)",
          "Credentials cannot be read or saved, so this request cannot be approved.",
          "danger",
        ),
      )
    }
    if (!httpAvailable) {
      fields.push(
        vaultWarningBox(
          "http-warning",
          "HTTP networking is unavailable",
          "Requests cannot be sent without the Desktop network capability.",
          "danger",
        ),
      )
    }
    const disabled = form.submitting || expired || !keyringAvailable || !httpAvailable
    const credentialFields: (UiNode | null)[] = [
      ui.col({ key: "field-credential", w: "full", minW: 0, gap: 4 }, [
        ui.text("Credential", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.select({
          key: "select",
          w: "full",
          shrink: true,
          minW: 0,
          label: "Credential",
          value: effectiveChoice,
          placeholder: "Select a credential",
          options,
          disabled,
          onChange: view.Handler((event) => {
            setVaultRequestChoice(typeof event.value === "string" ? event.value : "")
          }),
        }),
        ui.text(
          originCredentials.length > 0
            ? `Only credentials allowed for ${origin || host} are listed.`
            : `No saved credential is allowed for ${origin || host}. Create one below.`,
          {
            key: "hint",
            size: 11,
            color: "text-muted",
            wrap: true,
            shrink: true,
            minW: 0,
          },
        ),
      ]),
    ]
    if (selectedCredential) {
      credentialFields.push(
        ui.col(
          {
            key: "credential-summary",
            w: "full",
            minW: 0,
            gap: 4,
            pad: 8,
            radius: 8,
            fill: "bg-weak",
            border: "border-base",
            borderWidth: 1,
          },
          [
            ui.row({ key: "top", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, [
              ui.badge({
                key: "kind",
                text: vaultKindLabel(selectedCredential.kind),
                variant: "accent",
                shrink: true,
                minW: 0,
              }),
              ui.text(selectedCredential.label, {
                key: "label",
                size: 12,
                weight: "semibold",
                color: "text-strong",
                grow: 1,
                shrink: true,
                minW: 0,
                truncate: true,
                help: selectedCredential.label,
              }),
            ]),
            ui.text(`Allowed origins: ${selectedCredential.origins.join(", ")}`, {
              key: "origins",
              size: 11,
              color: "text-weak",
              wrap: true,
              help: selectedCredential.origins.join(", "),
            }),
            selectedCredential.kind === "basic"
              ? ui.text(`Username: ${selectedCredential.username || "—"}`, {
                  key: "username",
                  size: 11,
                  color: "text-muted",
                  wrap: true,
                })
              : null,
            selectedCredential.kind === "header"
              ? ui.text(`Header: ${selectedCredential.headerName || "—"}`, {
                  key: "header-name",
                  size: 11,
                  color: "text-muted",
                  wrap: true,
                })
              : null,
            ui.text("The secret stays in the OS keyring and is only read after you approve.", {
              key: "secret-note",
              size: 11,
              color: "text-muted",
              wrap: true,
            }),
          ],
        ),
      )
    }
    if (showNew) {
      credentialFields.push(
        vaultWarningBox(
          "new-credential-note",
          "New credential",
          `This credential will be saved to the OS keyring before the request is sent. Its allowed origins must include ${origin || host}.`,
        ),
      )
      credentialFields.push(
        ui.col({ key: "field-label", w: "full", minW: 0, gap: 4 }, [
          ui.text("Label", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
          ui.field({
            key: "input",
            w: "full",
            shrink: true,
            minW: 0,
            editor: vaultLabelEditor,
            placeholder: "e.g. GitHub API",
            disabled,
            invalid: form.labelInvalid,
          }),
        ]),
      )
      credentialFields.push(
        ui.col({ key: "field-kind", w: "full", minW: 0, gap: 4 }, [
          ui.text("Kind", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
          ui.select({
            key: "select",
            w: "full",
            shrink: true,
            minW: 0,
            label: "Kind",
            value: form.kind,
            options: vaultKindOptions(),
            disabled,
            onChange: view.Handler((event) => {
              setVaultRequestKind(typeof event.value === "string" ? event.value : "")
            }),
          }),
        ]),
      )
      credentialFields.push(
        ui.col({ key: "field-origins", w: "full", minW: 0, gap: 4 }, [
          ui.text("Allowed origins (https://host[:port], comma-separated)", {
            key: "label",
            size: 12,
            weight: "medium",
            color: "text-weak",
          }),
          ui.field({
            key: "input",
            w: "full",
            shrink: true,
            minW: 0,
            editor: vaultOriginsEditor,
            placeholder: origin || "https://api.example.com",
            mono: true,
            disabled,
            invalid: form.originsInvalid,
          }),
          ui.text(
            `Must include ${origin || "the request origin"}. Exact origins only: http:// or https://, host and optional port; no paths, queries, wildcards or credentials.`,
            {
              key: "hint",
              size: 11,
              color: "text-muted",
              wrap: true,
              shrink: true,
              minW: 0,
            },
          ),
        ]),
      )
      if (form.kind === "basic") {
        credentialFields.push(
          ui.col({ key: "field-user", w: "full", minW: 0, gap: 4 }, [
            ui.text("Username", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
            ui.field({
              key: "input",
              w: "full",
              shrink: true,
              minW: 0,
              editor: vaultUserEditor,
              placeholder: "Username",
              disabled,
              invalid: form.userInvalid,
            }),
            ui.text("Sent as HTTP Basic auth: Authorization: Basic base64(username:password). The username is stored as metadata; the password stays in the keyring.", {
              key: "hint",
              size: 11,
              color: "text-muted",
              wrap: true,
              shrink: true,
              minW: 0,
            }),
          ]),
        )
      }
      if (form.kind === "header") {
        credentialFields.push(
          ui.col({ key: "field-header", w: "full", minW: 0, gap: 4 }, [
            ui.text("Header name", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
            ui.field({
              key: "input",
              w: "full",
              shrink: true,
              minW: 0,
              editor: vaultHeaderEditor,
              placeholder: "X-API-Key",
              mono: true,
              disabled,
              invalid: form.headerInvalid,
            }),
            ui.text("The secret is sent as this header. Authorization, Cookie, Host and similar headers are not allowed.", {
              key: "hint",
              size: 11,
              color: "text-muted",
              wrap: true,
              shrink: true,
              minW: 0,
            }),
          ]),
        )
      }
      credentialFields.push(
        ui.col({ key: "field-secret", w: "full", minW: 0, gap: 4 }, [
          ui.text(form.kind === "basic" ? "Password" : "Secret", {
            key: "label",
            size: 12,
            weight: "medium",
            color: "text-weak",
          }),
          ui.field({
            key: "input",
            w: "full",
            shrink: true,
            minW: 0,
            editor: vaultSecretEditor,
            secure: true,
            placeholder: form.kind === "basic" ? "Paste password" : "Paste secret",
            disabled,
            invalid: form.secretInvalid,
          }),
          ui.text(
            form.kind === "basic"
              ? "The password is encrypted in your OS keyring (max 2560 UTF-8 bytes). It is never shown again after saving."
              : "Encrypted in your OS keyring (max 2560 UTF-8 bytes). It is never shown again after saving.",
            {
              key: "hint",
              size: 11,
              color: "text-muted",
              wrap: true,
              shrink: true,
              minW: 0,
            },
          ),
        ]),
      )
    }
    const canApprove =
      !form.submitting && !expired && keyringAvailable && httpAvailable && effectiveChoice.length > 0
    const busyApprove = form.submitting && form.action === "approve"
    const busyDeny = form.submitting && form.action === "deny"
    return ui.col(
      { key: "opencode-bot-vault-request-dialog", w: "full", minW: 0, gap: 0, fill: "bg-base" },
      [
        header,
        ui.col({ key: "body", w: "full", minW: 0, gap: 10, px: 16, pt: 4, pb: 8 }, [
          ui.col(
            {
              key: "details",
              w: "full",
              minW: 0,
              gap: 6,
              pad: 10,
              radius: 8,
              fill: "bg-weak",
              border: "border-base",
              borderWidth: 1,
            },
            details,
          ),
          ...fields,
          ui.col({ key: "credential-choice", w: "full", minW: 0, gap: 8 }, credentialFields),
          form.error
            ? ui.text(form.error, {
                key: "error",
                size: 12,
                color: "status-danger",
                wrap: true,
                shrink: true,
                minW: 0,
                role: "alert",
              })
            : null,
        ]),
        ui.row(
          {
            key: "footer",
            w: "full",
            minW: 0,
            px: 16,
            py: 12,
            justify: "end",
            align: "center",
            gap: 8,
            wrap: true,
            shrink: false,
          },
          [
            ui.button({
              key: "deny",
              text: expired ? "Dismiss" : "Deny",
              variant: "neutral",
              shrink: true,
              minW: 0,
              loading: busyDeny,
              disabled: form.submitting,
              onPress: view.Handler(() => {
                void denyVaultRequest()
              }),
            }),
            ui.button({
              key: "approve",
              text: "Approve & send",
              icon: "circle-check",
              variant: "primary",
              shrink: true,
              minW: 0,
              loading: busyApprove,
              disabled: !canApprove,
              onPress: view.Handler(() => {
                void approveVaultRequest()
              }),
            }),
          ],
        ),
      ],
    )
  }

  function renderVaultRequestDialog(view: View): UiNode | null {
    try {
      const form = vaultRequestForm
      const version = [
        "vault-request-dialog",
        String(changed.Version()),
        String(vaultPending.Version()),
        String(vaultStore.Version()),
        vaultSecretsAvailable() ? "1" : "0",
        vaultHttpAvailable() ? "1" : "0",
        String(form.attempt),
        form.requestId,
        form.choice,
        form.kind,
        form.submitting ? "1" : "0",
        form.action,
        form.error,
        form.labelInvalid ? "1" : "0",
        form.originsInvalid ? "1" : "0",
        form.userInvalid ? "1" : "0",
        form.headerInvalid ? "1" : "0",
        form.secretInvalid ? "1" : "0",
        String(vaultLabelEditor.Version()),
        String(vaultOriginsEditor.Version()),
        String(vaultUserEditor.Version()),
        String(vaultHeaderEditor.Version()),
      ].join("|")
      return view.Memo("opencode-bot.vault.request.dialog", version, () => buildVaultRequestDialog(view))
    } catch {
      return null
    }
  }

  // Vault composer slot ------------------------------------------------------------------------

  function vaultPendingMatchesComposer(pending: VaultPending, props: ComposerBeforeSlotProps): boolean {
    const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
    if (!sessionId || pending.sessionID !== sessionId) return false
    const server = typeof props.server === "string" ? props.server : ""
    if (server && pending.serverId !== server) return false
    return true
  }

  function buildVaultRequestSlot(view: View, matches: VaultPending[]): UiNode {
    const now = Date.now()
    const first = matches[0]
    const parsed = parseVaultUrl(first.url)
    const host = parsed ? parsed.hostname : ""
    const expired = now > first.expiresAt
    const extra = matches.length - 1
    const hints: (UiNode | null)[] = []
    if (expired) {
      hints.push(ui.text("Expired", { key: "expired", size: 11, color: "status-danger", shrink: true, minW: 0 }))
    } else {
      hints.push(
        ui.text(formatVaultTimeLeft(first.expiresAt, now), {
          key: "time",
          size: 11,
          color: "text-muted",
          shrink: true,
          minW: 0,
        }),
      )
    }
    if (extra > 0) {
      hints.push(
        ui.text(`+${extra} more request${extra === 1 ? "" : "s"}`, {
          key: "more",
          size: 11,
          color: "text-weak",
          shrink: true,
          minW: 0,
        }),
      )
    }
    return ui.row(
      {
        key: "opencode-bot-vault-request-slot",
        w: "full",
        minW: 0,
        align: "center",
        gap: 8,
        pad: 8,
        radius: 8,
        fill: "bg-weak",
        border: expired ? "status-danger" : "accent",
        borderWidth: 1,
        wrap: true,
      },
      [
        ui.box(
          {
            key: "badge",
            w: 28,
            h: 28,
            radius: 14,
            fill: "bg-base",
            border: "border-base",
            borderWidth: 1,
            center: true,
            align: "center",
            justify: "center",
            shrink: false,
          },
          [ui.icon("lock", { key: "glyph", size: 14, color: expired ? "status-danger" : "accent" })],
        ),
        ui.col({ key: "titles", gap: 2, grow: 1, shrink: true, minW: 120 }, [
          ui.row({ key: "title-row", w: "full", align: "center", gap: 5, wrap: true, minW: 0 }, [
            ui.text("Vault request", { key: "title", size: 12, weight: "semibold", color: "text-strong", shrink: true, minW: 0 }),
            ui.badge({ key: "method", text: first.method, variant: "subtle", shrink: true, minW: 0 }),
            ui.text(host || "unknown host", {
              key: "host",
              size: 11,
              color: "text-weak",
              truncate: true,
              shrink: true,
              minW: 0,
              help: first.url,
              mono: true,
            }),
          ]),
          ui.text(first.purpose, {
            key: "purpose",
            size: 11,
            color: "text-weak",
            truncate: true,
            shrink: true,
            minW: 0,
            help: first.purpose,
          }),
          ui.row({ key: "hints", w: "full", align: "center", gap: 6, wrap: true, minW: 0 }, hints),
        ]),
        ui.button({
          key: "review",
          text: "Review",
          icon: "lock",
          variant: expired ? "neutral" : "primary",
          size: "small",
          shrink: true,
          minW: 0,
          help: "Review this vault request",
          onPress: view.Handler(() => openVaultRequestDialog(first.requestId)),
        }),
      ],
    )
  }

  function renderVaultRequestSlot(view: View, props: ComposerBeforeSlotProps): UiNode | null {
    try {
      const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
      const server = typeof props.server === "string" ? props.server : ""
      const directory = typeof props.directory === "string" ? props.directory : ""
      const version = [
        "vault-slot",
        String(changed.Version()),
        String(vaultPending.Version()),
        sessionId,
        server,
        directory,
        props.draft ? "1" : "0",
      ].join("|")
      const key = `opencode-bot.vault-slot.${sessionId || "none"}`
      return view.Memo(key, version, () => {
        if (!sessionId) return null
        const matches = readVaultPending().filter((item) => vaultPendingMatchesComposer(item, props))
        if (matches.length === 0) return null
        matches.sort((a, b) => a.receivedAt - b.receivedAt)
        return buildVaultRequestSlot(view, matches)
      })
    } catch {
      return null
    }
  }

  // Vault global request banner -----------------------------------------------------------------

  function buildVaultBanner(view: View, live: VaultPending[], now: number): UiNode {
    const first = live[0]
    const parsed = parseVaultUrl(first.url)
    const host = parsed ? parsed.hostname : "unknown host"
    const pathname = parsed ? parsed.pathname : ""
    const target = `${host}${pathname && pathname !== "/" ? pathname : ""}`
    const extra = live.length - 1
    return ui.row(
      {
        key: "opencode-bot-vault-banner",
        w: "full",
        minW: 0,
        align: "center",
        gap: 8,
        px: 12,
        py: 8,
        radius: 8,
        fill: "bg-weak",
        border: "accent",
        borderWidth: 1,
        wrap: true,
      },
      [
        ui.box(
          {
            key: "badge",
            w: 24,
            h: 24,
            radius: 12,
            fill: "bg-base",
            border: "border-base",
            borderWidth: 1,
            center: true,
            align: "center",
            justify: "center",
            shrink: false,
          },
          [ui.icon("lock", { key: "glyph", size: 13, color: "accent" })],
        ),
        ui.text("Vault request", {
          key: "title",
          size: 12,
          weight: "semibold",
          color: "text-strong",
          shrink: true,
          minW: 0,
        }),
        ui.badge({ key: "method", text: first.method, variant: "accent", shrink: true, minW: 0 }),
        ui.text(target, {
          key: "target",
          size: 11,
          color: "text-weak",
          mono: true,
          truncate: true,
          shrink: true,
          minW: 0,
          maxW: 260,
          help: first.url,
        }),
        ui.text(first.purpose, {
          key: "purpose",
          size: 11,
          color: "text-weak",
          truncate: true,
          grow: 1,
          shrink: true,
          minW: 0,
          help: first.purpose,
        }),
        ui.badge({
          key: "time",
          text: formatVaultTimeLeft(first.expiresAt, now),
          variant: "subtle",
          shrink: true,
          minW: 0,
        }),
        extra > 0
          ? ui.badge({
              key: "more",
              text: `+${extra} more`,
              variant: "subtle",
              shrink: true,
              minW: 0,
              help: `${extra} more vault request${extra === 1 ? "" : "s"} pending`,
            })
          : null,
        ui.button({
          key: "review",
          text: "Review",
          icon: "lock",
          variant: "primary",
          size: "small",
          shrink: true,
          minW: 0,
          help: "Review this vault request",
          onPress: view.Handler(() => openVaultRequestDialog(first.requestId)),
        }),
      ],
    )
  }

  function renderVaultBanner(view: View, props: WindowEdgeSlotProps): UiNode | null {
    try {
      const width = typeof props.width === "number" ? Math.round(props.width) : 0
      const version = [
        "vault-banner",
        String(changed.Version()),
        String(vaultPending.Version()),
        String(width),
        vaultRequestDialogOpen() ? "1" : "0",
      ].join("|")
      return view.Memo("opencode-bot.vault.banner", version, () => {
        if (vaultRequestDialogOpen()) return null
        const now = Date.now()
        const live = readVaultPending()
          .filter((item) => item.expiresAt > now)
          .sort((a, b) => a.receivedAt - b.receivedAt || a.expiresAt - b.expiresAt)
        if (live.length === 0) return null
        return buildVaultBanner(view, live, now)
      })
    } catch {
      return null
    }
  }

  function openVaultPanel(): void {
    let opened = false
    try {
      if (App.Route().kind === "session") {
        Layout.OpenPanel(VAULT_PANEL)
        opened = true
      }
    } catch {
      opened = false
    }
    if (opened) {
      closeOpenDialog()
      return
    }
    try {
      Dialog.Open(VAULT_DIALOG)
    } catch (error) {
      try {
        Toast.Error("Could not open Vault", describeError(error))
      } catch {}
    }
  }

  // Cleanup ------------------------------------------------------------------------------------

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (pollTimer !== null) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    if (eventTimer !== null) {
      clearTimeout(eventTimer)
      eventTimer = null
    }
    if (vaultTickTimer !== null) {
      clearInterval(vaultTickTimer)
      vaultTickTimer = null
    }
    dismissAllVaultRequestToasts()
    clearVaultSecretEditor()
    for (const off of disposers) {
      try {
        off()
      } catch {}
    }
    disposers.length = 0
  }

  // Wiring -------------------------------------------------------------------------------------

  track(
    nameEditor.Changed.Connect(() => {
      if (form.nameInvalid && editorText(nameEditor).trim().length > 0) form.nameInvalid = false
      if (form.error) form.error = ""
      bump()
    }),
  )
  track(
    systemEditor.Changed.Connect(() => {
      if (form.error) form.error = ""
      bump()
    }),
  )
  track(
    editNameEditor.Changed.Connect(() => {
      if (edit.nameInvalid && editorText(editNameEditor).trim().length > 0) edit.nameInvalid = false
      if (edit.error) edit.error = ""
      bump()
    }),
  )
  track(
    editSystemEditor.Changed.Connect(() => {
      if (edit.error) edit.error = ""
      bump()
    }),
  )
  track(
    editColorEditor.Changed.Connect(() => {
      const text = editorText(editColorEditor).trim()
      if (edit.colorInvalid && (text.length === 0 || BOT_COLOR_RE.test(text))) edit.colorInvalid = false
      if (edit.error) edit.error = ""
      bump()
    }),
  )
  track(
    searchEditor.Changed.Connect(() => {
      bump()
    }),
  )
  track(
    vaultLabelEditor.Changed.Connect(() => {
      if (vaultCredentialForm.labelInvalid) vaultCredentialForm.labelInvalid = false
      if (vaultRequestForm.labelInvalid) vaultRequestForm.labelInvalid = false
      if (vaultCredentialForm.error) vaultCredentialForm.error = ""
      if (vaultRequestForm.error) vaultRequestForm.error = ""
      bump()
    }),
  )
  track(
    vaultOriginsEditor.Changed.Connect(() => {
      if (vaultCredentialForm.originsInvalid) vaultCredentialForm.originsInvalid = false
      if (vaultRequestForm.originsInvalid) vaultRequestForm.originsInvalid = false
      if (vaultCredentialForm.error) vaultCredentialForm.error = ""
      if (vaultRequestForm.error) vaultRequestForm.error = ""
      bump()
    }),
  )
  track(
    vaultUserEditor.Changed.Connect(() => {
      if (vaultCredentialForm.userInvalid) vaultCredentialForm.userInvalid = false
      if (vaultRequestForm.userInvalid) vaultRequestForm.userInvalid = false
      if (vaultCredentialForm.error) vaultCredentialForm.error = ""
      if (vaultRequestForm.error) vaultRequestForm.error = ""
      bump()
    }),
  )
  track(
    vaultHeaderEditor.Changed.Connect(() => {
      if (vaultCredentialForm.headerInvalid) vaultCredentialForm.headerInvalid = false
      if (vaultRequestForm.headerInvalid) vaultRequestForm.headerInvalid = false
      if (vaultCredentialForm.error) vaultCredentialForm.error = ""
      if (vaultRequestForm.error) vaultRequestForm.error = ""
      bump()
    }),
  )
  track(
    vaultSecretEditor.Changed.Connect(() => {
      if (vaultCredentialForm.secretInvalid) vaultCredentialForm.secretInvalid = false
      if (vaultRequestForm.secretInvalid) vaultRequestForm.secretInvalid = false
      if (vaultCredentialForm.error) vaultCredentialForm.error = ""
      if (vaultRequestForm.error) vaultRequestForm.error = ""
      bump()
    }),
  )

  track(Servers.Changed.Connect(() => onServersChanged()))
  try {
    if (Models && Models.Changed) {
      track(
        Models.Changed.Connect(() => {
          if (disposed) return
          const current = currentServerKey(snapshotServers())
          if (!current) return
          if (form.server === current) fetchModels(current)
          if (edit.server === current) fetchEditModels(current)
        }),
      )
    }
  } catch {}
  try {
    track(reportsStore.Changed.Connect(() => bump()))
  } catch {}
  try {
    track(vaultStore.Changed.Connect(() => bump()))
  } catch {}
  try {
    track(
      vaultPending.Changed.Connect(() => {
        dismissStaleVaultRequestToasts()
        bump()
      }),
    )
  } catch {}
  track(
    Server.Connected.Connect((connected) => {
      if (connected) refreshReadyServers()
    }),
  )
  track(
    Server.OnEvent("session.", { allServers: true }).Connect((event) => {
      onSessionEvent(event)
    }),
  )
  // Subscribe with overlapping prefixes and the exact event type: hosts may match prefixes by
  // startsWith or exactly, and `onVaultRequestEvent` dedupes by requestId before side effects.
  track(
    Server.OnEvent("rpc.bot.", { allServers: true }).Connect((event) => {
      onVaultRequestEvent(event)
    }),
  )
  track(
    Server.OnEvent("rpc.", { allServers: true }).Connect((event) => {
      onVaultRequestEvent(event)
    }),
  )
  track(
    Server.OnEvent("rpc.bot.vaultRequest", { allServers: true }).Connect((event) => {
      onVaultRequestEvent(event)
    }),
  )
  track(
    ctx.FocusChanged.Connect((focused) => {
      if (focused) refreshReadyServers()
    }),
  )
  track(
    App.VisibilityChanged.Connect((visible) => {
      windowVisible = visible !== false
      if (windowVisible) refreshReadyServers()
    }),
  )
  track(ctx.Disposing.Connect(() => dispose()))

  // Contributions are registered once during setup ---------------------------------------------

  ctx.AddSlot({
    id: "opencode-bot.sidebar",
    at: "sidebar.section",
    order: 60,
    render: (view, props) => renderSidebar(view, props),
  })

  ctx.AddSlot({
    id: "opencode-bot.home",
    at: "home.main",
    order: 40,
    render: (view, props) => renderHome(view, props),
  })

  ctx.AddSlot({
    id: VAULT_SLOT_REQUEST,
    at: "composer.before",
    order: 20,
    render: (view, props) => renderVaultRequestSlot(view, props),
  })

  ctx.AddSlot({
    id: VAULT_SLOT_BANNER,
    at: "window.bottom",
    order: 20,
    render: (view, props) => renderVaultBanner(view, props),
  })

  ctx.AddPanel({
    id: PANEL_BOTS,
    title: "Bots",
    description: "Your bots across every connected server",
    icon: "mascot",
    width: 520,
    render: (view, props) => renderBotsPanel(view, props),
  })

  ctx.AddPanel({
    id: PANEL_REPORTS,
    title: "Reports",
    description: "Full reports from your bots",
    icon: "window-analytics",
    width: 560,
    render: (view, props) => renderReportsPanel(view, props),
  })

  ctx.AddPanel({
    id: VAULT_PANEL,
    title: "Vault",
    description: "Encrypted credentials for your bots",
    icon: "lock",
    width: 520,
    render: (view, props) => renderVaultPanel(view, props),
  })

  ctx.AddCodeBlock({
    id: "ovin-report",
    languages: ["ovin-report"],
    render: (view, props) => renderReportBlock(view, props),
  })

  ctx.AddCodeBlockAction({
    id: "open-report",
    languages: ["ovin-report"],
    icon: "window-analytics",
    title: "Open report in panel",
    order: 1,
    run: (props) => {
      try {
        const report = parseReport(props.code)
        if (!report) return
        const sid = typeof props.sessionId === "string" && props.sessionId ? props.sessionId : routeSessionId()
        storeReport(sid, props.code, report)
        openReportsPanel()
      } catch {}
    },
  })

  ctx.AddTitlebarItem({
    id: "opencode-bot.open",
    alwaysInTitlebar: true,
    show: () => ({ label: "Bots", title: "Bots", icon: "mascot" }),
    run: () => {
      openBotsInterface()
    },
  })

  ctx.AddCommand({
    id: "dashboard",
    title: "Bots: Open dashboard",
    description: "Open the Bots dashboard across connected servers",
    group: "Bots",
    slash: { name: "bots" },
    run: () => {
      openBotsInterface()
    },
  })

  ctx.AddCommand({
    id: "reports",
    title: "Bots: Open reports",
    description: "View full reports from your bots",
    group: "Bots",
    requiresSession: true,
    run: () => {
      openReportsPanel()
    },
  })

  ctx.AddCommand({
    id: "vault",
    title: "Bots: Open vault",
    description: "Manage encrypted credentials for your bots",
    group: "Bots",
    run: () => {
      openVaultPanel()
    },
  })

  ctx.AddDialog({
    id: DIALOG_DASHBOARD,
    title: "Bots",
    size: "large",
    layer: "standard",
    render: (view) => renderDashboardDialog(view),
  })

  ctx.AddDialog({
    id: DIALOG_NEW_BOT,
    title: "New bot",
    size: "normal",
    layer: "standard",
    render: (view) => renderNewBotDialog(view),
    onDismiss: () => {
      resetNewBotForm()
      bump()
    },
  })

  ctx.AddDialog({
    id: DIALOG_EDIT_BOT,
    title: "Edit bot",
    size: "normal",
    layer: "standard",
    render: (view) => renderEditBotDialog(view),
    onDismiss: () => {
      resetEditBotForm()
      bump()
    },
  })

  ctx.AddDialog({
    id: VAULT_DIALOG,
    title: "Vault",
    size: "large",
    layer: "standard",
    render: (view) => renderVaultDialog(view),
  })

  ctx.AddDialog({
    id: VAULT_CREDENTIAL_DIALOG,
    title: "Vault credential",
    size: "normal",
    layer: "standard",
    render: (view) => renderVaultCredentialDialog(view),
    onDismiss: () => {
      if (vaultDialogOpening) return
      resetVaultCredentialForm()
      bump()
    },
  })

  ctx.AddDialog({
    id: VAULT_REQUEST_DIALOG,
    title: "Vault request",
    size: "normal",
    layer: "standard",
    render: (view) => renderVaultRequestDialog(view),
    onDismiss: () => {
      if (vaultDialogOpening) return
      resetVaultRequestForm()
      bump()
    },
  })

  // Initial load + polling ---------------------------------------------------------------------

  const initialServers = snapshotServers()
  lastServerSignature = serverSignature(initialServers)
  syncRuntimes(initialServers)
  pollTimer = setInterval(() => pollOnce(), POLL_INTERVAL_MS)
  vaultTickTimer = setInterval(() => vaultTick(), 1000)

  return dispose
})
