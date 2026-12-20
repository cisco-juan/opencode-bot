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

const DIALOG_DASHBOARD = "opencode-bot.dashboard"
const DIALOG_NEW_BOT = "opencode-bot.new"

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

function serverTag(server: ServerView): string {
  return server.label || (server.isLocal ? "local" : server.name)
}

function botDotColor(bot: BotInfo): Color {
  if (bot.color && /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(bot.color)) return bot.color as HexColor
  if (bot.busy) return "accent"
  return "text-weak"
}

function botSubtitle(bot: BotInfo): string {
  const parts: string[] = [bot.model || "default model"]
  if (bot.counts.running > 0) parts.push(`${bot.counts.running} running`)
  if (bot.counts.queued > 0) parts.push(`${bot.counts.queued} queued`)
  if (bot.counts.scheduled > 0) parts.push(`${bot.counts.scheduled} scheduled`)
  return parts.join(" · ")
}

function botMeta(bot: BotInfo): string {
  const parts: string[] = [`Model: ${bot.model || "default model"}`]
  const pct = contextPercent(bot.context)
  if (pct !== null) parts.push(`Context: ${Math.round(pct)}%`)
  return parts.join(" · ")
}

function botMetaHelp(bot: BotInfo): string {
  const context = bot.context
  if (!context) return bot.model || "default model"
  const lines = [`Model: ${bot.model || "default model"}`]
  lines.push(`Messages: ${context.messages}`)
  lines.push(`Tokens: ${Math.round(context.tokens)} / ${Math.round(context.window)}`)
  lines.push(`Context: ${Math.round(contextPercent(context) ?? 0)}%`)
  return lines.join("\n")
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

function extractModels(json: unknown): ModelOption[] {
  if (!json) return []
  let raw: unknown[] = []
  if (Array.isArray(json)) raw = json
  else if (isRecord(json)) {
    if (Array.isArray(json.data)) raw = json.data
    else if (Array.isArray(json.models)) raw = json.models
  }
  const seen: Record<string, boolean> = {}
  const options: ModelOption[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (item.enabled === false) continue
    if (typeof item.status === "string" && item.status === "deprecated") continue
    const provider =
      typeof item.providerID === "string" && item.providerID
        ? item.providerID
        : typeof item.providerId === "string"
          ? item.providerId
          : ""
    const id =
      typeof item.modelID === "string" && item.modelID
        ? item.modelID
        : typeof item.id === "string" && item.id
          ? item.id
          : ""
    if (!provider || !id) continue
    const value = `${provider}/${id}`
    if (seen[value]) continue
    seen[value] = true
    const name = typeof item.name === "string" ? item.name : ""
    options.push({ value, label: name && name !== id ? `${name} — ${value}` : value })
    if (options.length >= MAX_MODEL_OPTIONS) break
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

// Window half ------------------------------------------------------------------------------------

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Tabs = ctx.GetService("Tabs")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const App = ctx.GetService("App")

  const changed = ctx.CreateSignal()
  const nameEditor = ctx.CreateEditor("")
  const modelEditor = ctx.CreateEditor("")
  const systemEditor = ctx.CreateEditor("")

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
    modelPick: "",
    models: [],
    modelsFor: "",
    modelsLoading: false,
    modelsError: "",
    modelsAttempt: 0,
  }

  const disposers: Array<() => void> = []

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

  function openDashboard(): void {
    closeOpenDialog()
    refreshReadyServers()
    try {
      Dialog.Open(DIALOG_DASHBOARD)
    } catch (error) {
      try {
        Toast.Error("Could not open Bots", describeError(error))
      } catch {}
    }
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
      modelEditor.SetText("")
    } catch {}
    try {
      systemEditor.SetText("")
    } catch {}
  }

  function fetchModels(serverKey: string): void {
    form.modelsAttempt += 1
    const attempt = form.modelsAttempt
    form.modelsFor = serverKey
    form.models = []
    form.modelsError = ""
    form.modelsLoading = serverKey.length > 0
    if (!serverKey) {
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
          if (options.length === 0) failure = "No models reported by this server. Enter a model reference manually."
        }
      } catch {
        if (disposed || form.modelsAttempt !== attempt) return
        failure = "Could not load models from this server."
      }
      if (disposed || form.modelsAttempt !== attempt) return
      form.models = options
      form.modelsLoading = false
      form.modelsError = failure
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
    const model = editorText(modelEditor).trim()
    if (model) input.model = model
    const system = editorText(systemEditor).trim()
    if (system) input.system = system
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

  // Shared node builders -----------------------------------------------------------------------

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
    const counts = bot.counts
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
        w: "full",
        gap: 6,
        pad: 10,
        radius: 8,
        fill: "bg-weak",
        border: "border-base",
        borderWidth: 1,
      },
      [
        ui.row({ key: "top", w: "full", align: "center", gap: 6 }, [
          ui.box({ key: "dot", w: 8, h: 8, radius: 4, fill: botDotColor(bot) }),
          ui.text(bot.name, { key: "name", size: 13, weight: "semibold", color: "text-strong", truncate: true, shrink: true }),
          bot.busy ? ui.pill({ key: "busy", text: "busy", tone: "accent" }) : null,
          bot.active
            ? ui.badge({ key: "active", text: "active", variant: "accent", help: "The active bot on this server" })
            : null,
          ui.spacer({ key: "spacer" }),
          ui.badge({
            key: "server",
            text: server.name,
            variant: "subtle",
            icon: server.isLocal ? "monitor" : "server",
          }),
          server.label ? ui.badge({ key: "server-label", text: server.label, variant: "neutral" }) : null,
        ]),
        ui.text(botMeta(bot), { key: "meta", size: 11, color: "text-weak", truncate: true, help: botMetaHelp(bot) }),
        ui.row({ key: "stats", w: "full", align: "center", gap: 4, wrap: true }, stats),
        ui.row({ key: "actions", w: "full", align: "center", gap: 6, pt: 2 }, [
          ui.button({
            key: "open",
            text: "Open chat",
            icon: "comment",
            variant: "primary",
            size: "small",
            loading: opening,
            disabled: deleting,
            onPress: view.Handler(() => {
              void openBotChat(server, bot)
            }),
          }),
          ui.spacer({ key: "spacer" }),
          ui.button({
            key: "delete",
            text: "Delete",
            icon: "trash",
            variant: "ghost-muted",
            size: "small",
            loading: deleting,
            disabled: opening,
            onPress: view.Handler(() => {
              void deleteBot(server, bot)
            }),
          }),
        ]),
      ],
    )
  }

  function renderServerSection(view: View, server: ServerView, activeKey: string): UiNode {
    const active = server.current || server.key === activeKey
    const rt = server.state === "ready" ? runtimes[server.key] : undefined
    const body: (UiNode | null)[] = []
    if (server.state !== "ready") {
      body.push(ui.text(serverStateLabel(server.state), { key: "state", size: 12, color: "text-weak", wrap: true }))
    } else if (!rt) {
      body.push(
        ui.row({ key: "loading", align: "center", gap: 6 }, [
          ui.loader({ key: "loader", size: 12 }),
          ui.text("Loading bots…", { key: "text", size: 12, color: "text-weak" }),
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
          ui.row({ key: "loading", align: "center", gap: 6 }, [
            ui.loader({ key: "loader", size: 12 }),
            ui.text("Loading bots…", { key: "text", size: 12, color: "text-weak" }),
          ]),
        )
      }
    } else {
      if (rt.phase === "error") {
        body.push(ui.text(rt.error || "Could not refresh bots.", { key: "error", size: 12, color: "status-danger", wrap: true }))
      }
      for (const bot of rt.bots) body.push(buildBotCard(view, server, bot))
    }
    const canCreate = server.state === "ready" && (!rt || rt.phase !== "unavailable")
    const header = ui.row({ key: "head", w: "full", align: "center", gap: 6, wrap: false }, [
      ui.serverIndicator({
        key: "indicator",
        health: server.health ?? undefined,
        auth: server.state === "auth",
        connecting: server.state === "starting",
      }),
      ui.text(server.name, { key: "name", size: 13, weight: "semibold", color: "text-strong", truncate: true, shrink: true }),
      server.label ? ui.badge({ key: "label", text: server.label, variant: "neutral" }) : null,
      ui.badge({
        key: "scope",
        text: server.isLocal ? "local" : "remote",
        variant: "subtle",
        icon: server.isLocal ? "monitor" : "server",
      }),
      active ? ui.badge({ key: "active", text: "active", variant: "accent" }) : null,
      ui.spacer({ key: "spacer" }),
      canCreate
        ? actionButton(view, "new", "New bot", "plus", "ghost-muted", () => openNewBotDialog(server.key))
        : null,
    ])
    return ui.col(
      {
        key: `server-${server.key}`,
        w: "full",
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

  function buildDashboard(view: View, inDialog: boolean, servers: ServerView[], activeKey: string): UiNode {
    const readyCount = servers.filter((server) => server.state === "ready").length
    const actions = ui.row({ key: "actions", align: "center", gap: 6 }, [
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
    const body: (UiNode | null)[] = []
    if (servers.length === 0) {
      body.push(
        ui.col({ key: "no-servers", w: "full", pad: 16, align: "center" }, [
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
      for (const server of servers) body.push(renderServerSection(view, server, activeKey))
    }
    if (inDialog) {
      return ui.col({ key: "opencode-bot-dashboard-dialog", w: "full", h: "full", fill: "bg-base" }, [
        ui.dialogHeader({
          key: "header",
          title: "Bots",
          description: "Every opencode-bot across your connected servers, grouped by where it runs.",
        }),
        ui.row({ key: "toolbar", w: "full", align: "center", gap: 8, px: 16, pb: 6 }, [
          ui.text(`${servers.length} server${servers.length === 1 ? "" : "s"}`, {
            key: "count",
            size: 11,
            color: "text-weak",
            grow: 1,
          }),
          actions,
        ]),
        ui.col(
          { key: "body", w: "full", grow: 1, shrink: true, minH: 0, gap: 12, px: 16, pt: 4, pb: 14, scrollY: true },
          body,
        ),
      ])
    }
    return ui.col({ key: "opencode-bot-home", w: "full", gap: 10, pb: 8 }, [
      ui.row({ key: "home-head", w: "full", align: "center", gap: 8, pt: 4 }, [
        ui.col({ key: "titles", gap: 1, grow: 1, shrink: true, minW: 0 }, [
          ui.text("Bots", { key: "title", size: 14, weight: "semibold", color: "text-strong" }),
          ui.text("Your bots across every connected server.", { key: "sub", size: 11, color: "text-weak", truncate: true }),
        ]),
        actions,
      ]),
      ...body,
    ])
  }

  function renderDashboardDialog(view: View): UiNode | null {
    const servers = snapshotServers()
    const activeKey = currentServerKey(servers)
    const version = `dialog|${changed.Version()}|${activeKey}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.dashboard", version, () => buildDashboard(view, true, servers, activeKey))
  }

  function renderHome(view: View, props: HomeSlotProps): UiNode | null {
    noteSlotProps(props)
    const servers = snapshotServers()
    const activeKey = props.server || currentServerKey(servers)
    const version = `home|${changed.Version()}|${activeKey}|${props.directory ?? ""}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.home", version, () => buildDashboard(view, false, servers, activeKey))
  }

  // Sidebar section ----------------------------------------------------------------------------

  function buildSidebarBot(view: View, server: ServerView, bot: BotInfo): UiNode {
    const pending = pendingActions[`open:${server.key}:${bot.id}`] === true
    return ui.row(
      {
        key: `bot-${server.key}-${bot.id}`,
        w: "full",
        align: "center",
        gap: 6,
        px: 6,
        py: 4,
        radius: 6,
        hover: "surface-hover",
        cursor: "pointer",
        focusable: true,
        role: "button",
        label: `${bot.name} on ${server.name}. Open chat.`,
        help: `Open ${bot.name} chat on ${server.name}`,
        onPress: view.Handler(() => {
          void openBotChat(server, bot)
        }),
      },
      [
        ui.box({ key: "dot", w: 7, h: 7, radius: 4, fill: botDotColor(bot) }),
        ui.col({ key: "body", grow: 1, shrink: true, minW: 0, gap: 1 }, [
          ui.row({ key: "line", align: "center", gap: 4, minW: 0 }, [
            ui.text(bot.name, { key: "name", size: 12, weight: "medium", color: "text-base", truncate: true, shrink: true }),
            bot.busy ? ui.pill({ key: "busy", text: "busy", tone: "accent" }) : null,
            bot.active
              ? ui.badge({ key: "active", text: "active", variant: "accent", help: "The active bot on this server" })
              : null,
            pending ? ui.loader({ key: "loader", size: 10 }) : null,
          ]),
          ui.text(botSubtitle(bot), { key: "sub", size: 10, color: "text-weak", truncate: true }),
        ]),
        ui.badge({ key: "server", text: serverTag(server), variant: "subtle" }),
      ],
    )
  }

  function buildSidebarServer(view: View, server: ServerView, activeKey: string): UiNode {
    const active = server.current || server.key === activeKey
    const rt = server.state === "ready" ? runtimes[server.key] : undefined
    const body: (UiNode | null)[] = []
    if (server.state !== "ready") {
      body.push(ui.text(serverStateLabel(server.state), { key: "state", size: 11, color: "text-muted", truncate: true }))
    } else if (!rt) {
      body.push(
        ui.row({ key: "loading", align: "center", gap: 5, px: 4 }, [
          ui.loader({ key: "loader", size: 11 }),
          ui.text("Loading bots…", { key: "text", size: 11, color: "text-muted" }),
        ]),
      )
    } else if (rt.phase === "unavailable") {
      body.push(
        ui.text("opencode-bot not available", {
          key: "unavailable",
          size: 11,
          color: "text-muted",
          px: 4,
          truncate: true,
          help: "opencode-bot not available on this server",
        }),
      )
    } else if (rt.bots.length === 0) {
      if (rt.phase === "error") {
        body.push(
          ui.text(rt.error || "Could not load bots", {
            key: "error",
            size: 11,
            color: "status-danger",
            px: 4,
            truncate: true,
            help: rt.error,
          }),
        )
      } else if (rt.phase === "ready") {
        body.push(
          ui.row({ key: "empty", w: "full", align: "center", gap: 4, px: 4 }, [
            ui.text("No bots yet", { key: "text", size: 11, color: "text-muted", grow: 1 }),
            ui.button({
              key: "new",
              text: "New bot",
              variant: "ghost-muted",
              size: "small",
              onPress: view.Handler(() => openNewBotDialog(server.key)),
            }),
          ]),
        )
      } else {
        body.push(
          ui.row({ key: "loading", align: "center", gap: 5, px: 4 }, [
            ui.loader({ key: "loader", size: 11 }),
            ui.text("Loading bots…", { key: "text", size: 11, color: "text-muted" }),
          ]),
        )
      }
    } else {
      if (rt.phase === "error") {
        body.push(
          ui.text(rt.error || "Could not refresh bots", {
            key: "error",
            size: 11,
            color: "status-danger",
            px: 4,
            truncate: true,
            help: rt.error,
          }),
        )
      }
      for (const bot of rt.bots) body.push(buildSidebarBot(view, server, bot))
    }
    const header = ui.row({ key: "head", w: "full", align: "center", gap: 5 }, [
      ui.serverIndicator({
        key: "indicator",
        health: server.health ?? undefined,
        auth: server.state === "auth",
        connecting: server.state === "starting",
      }),
      ui.text(server.name, { key: "name", size: 11, weight: "medium", color: "text-weak", truncate: true, grow: 1, shrink: true }),
      server.label ? ui.badge({ key: "label", text: server.label, variant: "subtle" }) : null,
      server.isLocal && !server.label ? ui.badge({ key: "local", text: "local", variant: "subtle" }) : null,
      active ? ui.badge({ key: "active", text: "active", variant: "accent" }) : null,
    ])
    return ui.col({ key: `server-${server.key}`, w: "full", gap: 2, px: 8, py: 3 }, [header, ...body])
  }

  function buildSidebar(view: View, servers: ServerView[], activeKey: string): UiNode {
    const nodes: (UiNode | null)[] = []
    nodes.push(
      ui.row({ key: "head", w: "full", align: "center", gap: 4, px: 8, pt: 8, pb: 2 }, [
        ui.text("Bots", { key: "title", size: 11, weight: "semibold", color: "text-weak", grow: 1 }),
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
      return ui.col({ key: "opencode-bot-sidebar", w: "full", gap: 4, pb: 4 }, nodes)
    }
    for (const server of servers) nodes.push(buildSidebarServer(view, server, activeKey))
    return ui.col({ key: "opencode-bot-sidebar", w: "full", gap: 4, pb: 6 }, nodes)
  }

  function renderSidebar(view: View, props: SidebarSlotProps): UiNode | null {
    noteSlotProps(props)
    const servers = snapshotServers()
    const activeKey = props.server || currentServerKey(servers)
    const version = `sidebar|${changed.Version()}|${activeKey}|${props.directory ?? ""}|${serverSignature(servers)}`
    return view.Memo("opencode-bot.sidebar", version, () => buildSidebar(view, servers, activeKey))
  }

  // New bot dialog -----------------------------------------------------------------------------

  function buildNewBotDialog(view: View, ready: ServerView[]): UiNode {
    const current = form
    const serverValue = ready.some((server) => server.key === current.server) ? current.server : ""
    const modelText = editorText(modelEditor)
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
        }),
      )
    }
    fields.push(
      ui.col({ key: "field-server", w: "full", gap: 4 }, [
        ui.text("Server", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.select({
          key: "select",
          w: "full",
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
      ui.col({ key: "field-name", w: "full", gap: 4 }, [
        ui.text("Name", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          editor: nameEditor,
          placeholder: "e.g. Muse",
          disabled: current.submitting,
          invalid: current.nameInvalid,
          onSubmit: view.Handler(() => {
            void submitNewBot()
          }),
        }),
      ]),
    )
    const modelNodes: (UiNode | null)[] = [
      ui.text("Model (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
      ui.field({
        key: "input",
        w: "full",
        editor: modelEditor,
        placeholder: "provider/model (blank uses the bot's default)",
        mono: true,
        disabled: current.submitting,
        clearable: modelText.length > 0,
        onSubmit: view.Handler(() => {
          void submitNewBot()
        }),
      }),
    ]
    if (current.modelsLoading) {
      modelNodes.push(
        ui.row({ key: "models-loading", align: "center", gap: 5 }, [
          ui.loader({ key: "loader", size: 11 }),
          ui.text("Loading models from server…", { key: "text", size: 11, color: "text-muted" }),
        ]),
      )
    } else if (current.models.length > 0) {
      modelNodes.push(
        ui.select({
          key: "select",
          w: "full",
          label: "Pick a model",
          value: current.modelPick || undefined,
          placeholder: "Pick a model from this server",
          options: current.models,
          disabled: current.submitting,
          onChange: view.Handler((event) => {
            const value = typeof event.value === "string" ? event.value : ""
            form.modelPick = value
            if (value) {
              try {
                modelEditor.SetText(value)
              } catch {}
            }
            changed.Fire()
          }),
        }),
      )
    } else if (current.modelsError) {
      modelNodes.push(ui.text(current.modelsError, { key: "models-error", size: 11, color: "text-muted", wrap: true }))
    }
    modelNodes.push(
      ui.text("Leave blank to use the bot's default model.", { key: "hint", size: 11, color: "text-muted" }),
    )
    fields.push(ui.col({ key: "field-model", w: "full", gap: 4 }, modelNodes))
    fields.push(
      ui.col({ key: "field-system", w: "full", gap: 4 }, [
        ui.text("Persona / system prompt (optional)", { key: "label", size: 12, weight: "medium", color: "text-weak" }),
        ui.field({
          key: "input",
          w: "full",
          editor: systemEditor,
          placeholder: "Describe how this bot should behave",
          multiline: true,
          minH: 76,
          disabled: current.submitting,
        }),
      ]),
    )
    if (current.error) {
      fields.push(ui.text(current.error, { key: "error", size: 12, color: "status-danger", wrap: true, role: "alert" }))
    }

    return ui.col({ key: "opencode-bot-new-dialog", w: "full", gap: 0, fill: "bg-base" }, [
      ui.dialogHeader({
        key: "header",
        title: "New bot",
        description: "Create an opencode-bot on one of your connected servers.",
      }),
      ui.col({ key: "form", w: "full", gap: 12, px: 16, pt: 4, pb: 8 }, fields),
      ui.row({ key: "footer", w: "full", px: 16, py: 12, justify: "end", align: "center", gap: 8 }, [
        ui.button({
          key: "cancel",
          text: "Cancel",
          variant: "neutral",
          disabled: current.submitting,
          onPress: view.Handler(() => closeNewBotDialog()),
        }),
        ui.button({
          key: "create",
          text: "Create bot",
          icon: "plus",
          variant: "primary",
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
      String(modelEditor.Version()),
      String(systemEditor.Version()),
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
    modelEditor.Changed.Connect(() => {
      const text = editorText(modelEditor).trim()
      if (form.modelPick && text !== form.modelPick) form.modelPick = ""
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

  track(Servers.Changed.Connect(() => onServersChanged()))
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

  ctx.AddTitlebarItem({
    id: "opencode-bot.open",
    alwaysInTitlebar: true,
    show: () => ({ label: "Bots", title: "Bots", icon: "brain" }),
    run: () => {
      openDashboard()
    },
  })

  ctx.AddCommand({
    id: "dashboard",
    title: "Bots: Open dashboard",
    description: "Open the Bots dashboard across connected servers",
    group: "Bots",
    slash: { name: "bots" },
    run: () => {
      openDashboard()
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

  // Initial load + polling ---------------------------------------------------------------------

  const initialServers = snapshotServers()
  lastServerSignature = serverSignature(initialServers)
  syncRuntimes(initialServers)
  pollTimer = setInterval(() => pollOnce(), POLL_INTERVAL_MS)

  return dispose
})
