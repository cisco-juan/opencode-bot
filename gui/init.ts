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

  const changed = ctx.CreateSignal()
  const nameEditor = ctx.CreateEditor("")
  const systemEditor = ctx.CreateEditor("")
  const editNameEditor = ctx.CreateEditor("")
  const editSystemEditor = ctx.CreateEditor("")
  const editColorEditor = ctx.CreateEditor("")
  const searchEditor = ctx.CreateEditor("")

  let disposed = false
  let windowVisible = true
  let pollTimer: number | null = null
  let eventTimer: number | null = null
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

  // Initial load + polling ---------------------------------------------------------------------

  const initialServers = snapshotServers()
  lastServerSignature = serverSignature(initialServers)
  syncRuntimes(initialServers)
  pollTimer = setInterval(() => pollOnce(), POLL_INTERVAL_MS)

  return dispose
})
