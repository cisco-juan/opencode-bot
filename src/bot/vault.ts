/**
 * Secure credential vault broker for the `bot_vault_use` tool (Phase 1:
 * authenticated HTTP/HTTPS requests through the user-approved Desktop
 * executor).
 *
 * The server plugin never sees credentials. It validates and sanitizes the
 * request, emits an RPC `vaultRequest` event to the Desktop GUI, waits for the
 * user to approve the request and enter/select the credential securely in
 * OpenCode Desktop, then returns only the sanitized HTTP result to the model.
 *
 * This module has no dependency on the plugin context so it can be unit
 * tested with injected timeout, clock, id generator and event emitter.
 */

import { truncate } from "./text.ts";

/** Default approval wait limit for a vault request (3 minutes). */
export const VAULT_APPROVAL_TIMEOUT_MS = 180_000;
export const VAULT_MAX_URL_LENGTH = 2_000;
export const VAULT_MAX_BODY_LENGTH = 65_536;
export const VAULT_MAX_RESPONSE_BODY_LENGTH = 20_000;
export const VAULT_MAX_HEADERS = 20;
export const VAULT_MAX_HEADER_VALUE_LENGTH = 1_024;
export const VAULT_MAX_PURPOSE_LENGTH = 300;
export const VAULT_MAX_CREDENTIAL_HINT_LENGTH = 100;
export const VAULT_MAX_REQUEST_ID_LENGTH = 128;
export const VAULT_MAX_COMPLETION_BODY_LENGTH = 20_000;
export const VAULT_MAX_COMPLETION_ERROR_LENGTH = 2_000;
export const VAULT_MAX_TOOL_ERROR_LENGTH = 1_000;

export const VAULT_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
export type VaultMethod = (typeof VAULT_METHODS)[number];

/** Headers the vault/executor owns or that must never be set by the model. */
export const VAULT_FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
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
]);

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const URL_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const HEADER_VALUE_CONTROL_PATTERN = /[\r\n\0]/;
const URL_SCHEME_PATTERN = /^(https?):\/\//i;
const PORT_PATTERN = /^\d{1,5}$/;
// Same hostname grammar as the Desktop GUI: localhost, IPv4 or domain labels
// (lowercase, no wildcards, no trailing dot, no bracketed IPv6 literals).
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

const INPUT_KEYS = new Set(["url", "method", "headers", "body", "purpose", "credential"]);

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value };
}

function fail<T = never>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validated, sanitized `bot_vault_use` input (never contains secrets). */
export type VaultUseInput = {
  url: string;
  method: VaultMethod;
  headers?: Record<string, string>;
  body?: string;
  purpose: string;
  credential?: string;
};

function validateUrl(raw: unknown): ValidationResult<string> {
  if (raw === undefined) return fail("url is required.");
  if (typeof raw !== "string") return fail("url must be a string.");
  if (URL_CONTROL_PATTERN.test(raw)) return fail("url must not contain control characters.");
  const url = raw.trim();
  if (url.length === 0) return fail("url is required.");
  if (url.length > VAULT_MAX_URL_LENGTH) {
    return fail(`url must be ${VAULT_MAX_URL_LENGTH} characters or fewer.`);
  }
  if (url.includes("\\")) return fail("url must not contain backslashes.");
  const scheme = URL_SCHEME_PATTERN.exec(url);
  if (!scheme) {
    if (/^https?:/i.test(url)) return fail("url must start with http:// or https://.");
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return fail("url must use http or https.");
    return fail("url must be a valid http or https URL.");
  }
  const afterScheme = url.slice(scheme[0].length);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.length === 0) return fail("url must include a host.");
  if (authority.includes("@")) {
    return fail("url must not contain embedded credentials (user:pass@).");
  }
  if (authority.startsWith("[") || authority.includes("[") || authority.includes("]")) {
    return fail("url must use a hostname, IPv4 address or localhost, not an IPv6 literal.");
  }
  let hostPart = authority;
  const colon = authority.lastIndexOf(":");
  if (colon !== -1) {
    if (authority.indexOf(":") !== colon) return fail("url has an invalid port.");
    const portText = authority.slice(colon + 1);
    if (!PORT_PATTERN.test(portText)) return fail("url port must be a number between 1 and 65535.");
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail("url port must be a number between 1 and 65535.");
    }
    hostPart = authority.slice(0, colon);
  }
  const hostname = hostPart.toLowerCase();
  if (hostname.length === 0) return fail("url must include a host.");
  if (hostname.endsWith(".")) return fail("url host must not end with a dot.");
  if (!HOSTNAME_PATTERN.test(hostname)) {
    return fail("url host must be localhost, an IPv4 address or a valid domain name.");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail("url must be a valid http or https URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail("url must use http or https.");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return fail("url must not contain embedded credentials (user:pass@).");
  }
  const parsedHost = parsed.hostname.toLowerCase();
  if (parsedHost.length === 0) return fail("url must include a host.");
  if (parsedHost !== hostname) {
    return fail("url host must be localhost, an IPv4 address or a valid domain name.");
  }
  return ok(url);
}

function validateMethod(raw: unknown): ValidationResult<VaultMethod> {
  if (raw === undefined) return ok("GET");
  if (typeof raw !== "string") return fail("method must be a string.");
  const method = raw.trim().toUpperCase();
  if (!(VAULT_METHODS as readonly string[]).includes(method)) {
    return fail(`method must be one of ${VAULT_METHODS.join(", ")}.`);
  }
  return ok(method as VaultMethod);
}

function validatePurpose(raw: unknown): ValidationResult<string> {
  if (raw === undefined) return fail("purpose is required.");
  if (typeof raw !== "string") return fail("purpose must be a string.");
  const purpose = raw.trim();
  if (purpose.length === 0) return fail("purpose is required.");
  if (purpose.length > VAULT_MAX_PURPOSE_LENGTH) {
    return fail(`purpose must be ${VAULT_MAX_PURPOSE_LENGTH} characters or fewer.`);
  }
  return ok(purpose);
}

function validateCredential(raw: unknown): ValidationResult<string | undefined> {
  if (raw === undefined) return ok(undefined);
  if (typeof raw !== "string") return fail("credential must be a string.");
  const credential = raw.trim();
  if (credential.length === 0) return ok(undefined);
  if (credential.length > VAULT_MAX_CREDENTIAL_HINT_LENGTH) {
    return fail(`credential must be ${VAULT_MAX_CREDENTIAL_HINT_LENGTH} characters or fewer.`);
  }
  return ok(credential);
}

function validateHeaders(raw: unknown): ValidationResult<Record<string, string> | undefined> {
  if (raw === undefined) return ok(undefined);
  if (!isRecord(raw)) return fail("headers must be an object with string values.");
  const entries = Object.entries(raw);
  if (entries.length > VAULT_MAX_HEADERS) {
    return fail(`headers may contain at most ${VAULT_MAX_HEADERS} entries.`);
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!HEADER_NAME_PATTERN.test(name)) {
      return fail(`header name "${name}" is not valid.`);
    }
    if (VAULT_FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      return fail(`header "${name}" is not allowed; the vault sets authentication headers itself.`);
    }
    if (typeof value !== "string") return fail(`header "${name}" value must be a string.`);
    if (HEADER_VALUE_CONTROL_PATTERN.test(value)) {
      return fail(`header "${name}" value must not contain CR/LF characters.`);
    }
    if (value.length > VAULT_MAX_HEADER_VALUE_LENGTH) {
      return fail(`header "${name}" value must be ${VAULT_MAX_HEADER_VALUE_LENGTH} characters or fewer.`);
    }
    headers[name] = value;
  }
  return ok(entries.length > 0 ? headers : undefined);
}

function validateBody(raw: unknown): ValidationResult<string | undefined> {
  if (raw === undefined) return ok(undefined);
  if (typeof raw !== "string") return fail("body must be a string.");
  if (raw.length > VAULT_MAX_BODY_LENGTH) {
    return fail(`body must be ${VAULT_MAX_BODY_LENGTH} characters or fewer.`);
  }
  return ok(raw.length > 0 ? raw : undefined);
}

/**
 * Validate and sanitize untrusted `bot_vault_use` tool input. Rejects unknown
 * properties, non-http(s) URLs, embedded URL credentials, forbidden headers,
 * CR/LF header values and oversized fields. Returns only the sanitized input.
 */
export function validateVaultUseInput(input: unknown): ValidationResult<VaultUseInput> {
  if (!isRecord(input)) return fail("input must be an object.");
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.has(key)) return fail(`unknown property "${key}".`);
  }
  const url = validateUrl(input.url);
  if (!url.ok) return fail(url.error);
  const method = validateMethod(input.method);
  if (!method.ok) return fail(method.error);
  const purpose = validatePurpose(input.purpose);
  if (!purpose.ok) return fail(purpose.error);
  const headers = validateHeaders(input.headers);
  if (!headers.ok) return fail(headers.error);
  const body = validateBody(input.body);
  if (!body.ok) return fail(body.error);
  const credential = validateCredential(input.credential);
  if (!credential.ok) return fail(credential.error);

  const value: VaultUseInput = { url: url.value, method: method.value, purpose: purpose.value };
  if (headers.value !== undefined) value.headers = headers.value;
  if (body.value !== undefined) value.body = body.value;
  if (credential.value !== undefined) value.credential = credential.value;
  return ok(value);
}

/** Payload of the `rpc.bot.vaultRequest` event emitted to OpenCode Desktop. */
export type VaultRequestPayload = {
  requestId: string;
  directory?: string;
  sessionID: string;
  botId?: string;
  method: VaultMethod;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  purpose: string;
  credential?: string;
  expiresAt: number;
};

/** Context passed by the server plugin for one `bot_vault_use` call. */
export type VaultRequestContext = {
  sessionID: string;
  signal?: AbortSignal;
  directory?: string;
  botId?: string;
};

/** Input of the `completeVaultRequest` RPC method. */
export type VaultCompletionInput = {
  requestId: string;
  approved: boolean;
  status?: number;
  bodyText?: string;
  error?: string;
};

/** Outcome resolved by `completeVaultRequest` for a pending request. */
export type VaultOutcome =
  | { approved: true; status: number; bodyText: string; error?: string }
  | { approved: false; error: string };

/** Sanitized result returned to the model as JSON text. */
export type VaultToolResult =
  | { ok: true; status: number; body: string }
  | { ok: false; error: string };

export type VaultBrokerOptions = {
  timeoutMs?: number;
  now?: () => number;
  idGenerator?: () => string;
  emit: (payload: VaultRequestPayload) => void | Promise<void>;
};

type PendingEntry = {
  resolve: (outcome: VaultOutcome) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
  expiresAt: number;
};

let requestSequence = 0;

function defaultRequestId(): string {
  requestSequence += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `vreq_${requestSequence.toString(36)}${random}`;
}

function formatTimeout(ms: number): string {
  if (ms >= 1000 && ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

/**
 * Normalize untrusted `completeVaultRequest` input defensively (even when
 * called internally): trim/cap `requestId` ≤128, cap `bodyText` ≤20,000 and
 * `error` ≤2,000, and normalize `status` to a non-negative integer. Returns
 * null for missing/invalid request ids.
 */
export function normalizeVaultCompletionInput(input: unknown): VaultCompletionInput | null {
  if (!isRecord(input) || typeof input.requestId !== "string") return null;
  const requestId = input.requestId.trim().slice(0, VAULT_MAX_REQUEST_ID_LENGTH);
  if (requestId.length === 0) return null;
  const normalized: VaultCompletionInput = { requestId, approved: input.approved === true };
  if (typeof input.status === "number" && Number.isFinite(input.status) && input.status >= 0) {
    normalized.status = Math.floor(input.status);
  }
  if (typeof input.bodyText === "string") {
    normalized.bodyText = truncate(input.bodyText, VAULT_MAX_COMPLETION_BODY_LENGTH);
  }
  if (typeof input.error === "string") {
    normalized.error = truncate(input.error.trim(), VAULT_MAX_COMPLETION_ERROR_LENGTH);
  }
  return normalized;
}

/**
 * Pending-request broker between the server plugin and the Desktop GUI.
 * `request()` validates input, emits `vaultRequest` and waits until
 * `complete()` resolves it, the timeout fires, the tool call aborts or the
 * broker is closed.
 */
export class VaultBroker {
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly idGenerator: () => string;
  private readonly emit: (payload: VaultRequestPayload) => void | Promise<void>;
  private readonly pending = new Map<string, PendingEntry>();
  private closed = false;

  constructor(options: VaultBrokerOptions) {
    const timeout =
      typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : VAULT_APPROVAL_TIMEOUT_MS;
    this.timeoutMs = timeout;
    this.now = options.now ?? (() => Date.now());
    this.idGenerator = options.idGenerator ?? defaultRequestId;
    this.emit = options.emit;
  }

  async request(input: unknown, context: VaultRequestContext): Promise<VaultOutcome> {
    const validated = validateVaultUseInput(input);
    if (!validated.ok) throw new Error(validated.error);
    if (this.closed) throw new Error("Vault is unavailable: plugin is shutting down.");
    const rawContext = context as unknown as Record<string, unknown> | undefined;
    const sessionID = typeof rawContext?.sessionID === "string" ? rawContext.sessionID.trim() : "";
    if (sessionID.length === 0) throw new Error("sessionID is required.");
    const signal = rawContext?.signal as AbortSignal | undefined;
    if (signal?.aborted) throw new Error("Vault request aborted.");
    const directory =
      typeof rawContext?.directory === "string" && rawContext.directory.trim().length > 0
        ? rawContext.directory
        : undefined;
    const botId =
      typeof rawContext?.botId === "string" && rawContext.botId.trim().length > 0
        ? rawContext.botId.trim()
        : undefined;

    const value = validated.value;
    const rawRequestId = this.idGenerator();
    if (typeof rawRequestId !== "string" || rawRequestId.length === 0) {
      throw new Error("Vault request id generation failed.");
    }
    const requestId = rawRequestId.trim().slice(0, VAULT_MAX_REQUEST_ID_LENGTH);
    if (requestId.length === 0) {
      throw new Error("Vault request id generation failed.");
    }
    const expiresAt = this.now() + this.timeoutMs;
    const payload: VaultRequestPayload = {
      requestId,
      ...(directory !== undefined ? { directory } : {}),
      sessionID,
      ...(botId !== undefined ? { botId } : {}),
      method: value.method,
      url: value.url,
      ...(value.headers !== undefined ? { headers: value.headers } : {}),
      ...(value.body !== undefined ? { body: value.body } : {}),
      purpose: value.purpose,
      ...(value.credential !== undefined ? { credential: value.credential } : {}),
      expiresAt,
    };

    const outcome = new Promise<VaultOutcome>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abortListener: (() => void) | undefined;
      const entry: PendingEntry = {
        resolve,
        reject,
        expiresAt,
        cleanup: () => {
          if (timer !== undefined) clearTimeout(timer);
          if (signal && abortListener) signal.removeEventListener("abort", abortListener);
        },
      };
      timer = setTimeout(() => {
        const current = this.pending.get(requestId);
        if (!current) return;
        this.pending.delete(requestId);
        current.cleanup();
        current.reject(
          new Error(
            `Vault request timed out after ${formatTimeout(this.timeoutMs)} waiting for approval in OpenCode Desktop. Enable the Bots plugin in Desktop or configure local credentials with /bot vault add.`,
          ),
        );
      }, this.timeoutMs);
      if (signal) {
        abortListener = () => {
          const current = this.pending.get(requestId);
          if (!current) return;
          this.pending.delete(requestId);
          current.cleanup();
          current.reject(new Error("Vault request aborted."));
        };
        signal.addEventListener("abort", abortListener, { once: true });
      }
      this.pending.set(requestId, entry);
    });
    // Avoid unhandled-rejection warnings while emit() is awaited.
    outcome.catch(() => {});

    try {
      await this.emit(payload);
    } catch (error) {
      const current = this.pending.get(requestId);
      if (current) {
        this.pending.delete(requestId);
        current.cleanup();
        current.reject(
          error instanceof Error && error.message.length > 0
            ? error
            : new Error("Failed to send the vault request to OpenCode Desktop."),
        );
      }
    }
    return await outcome;
  }

  /**
   * Resolve a pending request from the Desktop executor. One-shot: unknown,
   * expired and already completed requests return `{ accepted: false }`.
   */
  complete(input: VaultCompletionInput): { accepted: boolean } {
    const normalized = normalizeVaultCompletionInput(input);
    if (!normalized) return { accepted: false };
    const requestId = normalized.requestId;
    const entry = this.pending.get(requestId);
    if (!entry) return { accepted: false };
    if (this.now() >= entry.expiresAt) {
      this.pending.delete(requestId);
      entry.cleanup();
      entry.reject(
        new Error(
          `Vault request timed out after ${formatTimeout(this.timeoutMs)} waiting for approval in OpenCode Desktop. Enable the Bots plugin in Desktop or configure local credentials with /bot vault add.`,
        ),
      );
      return { accepted: false };
    }
    this.pending.delete(requestId);
    entry.cleanup();
    if (normalized.approved) {
      const status = normalized.status ?? 0;
      const bodyText = normalized.bodyText ?? "";
      const error = normalized.error !== undefined && normalized.error.trim().length > 0
        ? normalized.error.trim()
        : undefined;
      entry.resolve({
        approved: true,
        status,
        bodyText,
        ...(error !== undefined ? { error } : {}),
      });
    } else {
      const error = normalized.error !== undefined && normalized.error.trim().length > 0
        ? normalized.error.trim()
        : "Request was denied.";
      entry.resolve({ approved: false, error });
    }
    return { accepted: true };
  }

  /** Reject every pending request and refuse new ones (plugin unload). */
  close(): void {
    this.closed = true;
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [, entry] of entries) {
      entry.cleanup();
      entry.reject(new Error("Vault request cancelled: plugin is shutting down."));
    }
  }
}

/** Convert a broker outcome into the sanitized tool result object. */
export function vaultToolResult(outcome: VaultOutcome): VaultToolResult {
  if (outcome.approved) {
    const error = typeof outcome.error === "string" ? outcome.error.trim() : "";
    if (error.length > 0) {
      return { ok: false, error: truncate(error, VAULT_MAX_TOOL_ERROR_LENGTH) };
    }
    return {
      ok: true,
      status: outcome.status,
      body: truncate(outcome.bodyText, VAULT_MAX_RESPONSE_BODY_LENGTH),
    };
  }
  const error = typeof outcome.error === "string" && outcome.error.trim().length > 0
    ? outcome.error.trim()
    : "Request was denied.";
  return { ok: false, error: truncate(error, VAULT_MAX_TOOL_ERROR_LENGTH) };
}

/** JSON text returned to the model for a completed request. */
export function formatVaultOutcome(outcome: VaultOutcome): string {
  return JSON.stringify(vaultToolResult(outcome));
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unexpected error";
}

/** JSON text returned to the model when validation, timeout, abort or emit fails. */
export function formatVaultFailure(error: unknown): string {
  return JSON.stringify({
    ok: false,
    error: truncate(errorMessage(error), VAULT_MAX_TOOL_ERROR_LENGTH),
  } satisfies VaultToolResult);
}
