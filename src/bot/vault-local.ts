/**
 * Local credential vault for CLI/TUI (and Desktop) runs without the Desktop
 * executor. Only non-secret credential metadata (label, auth kind, origins,
 * secret source reference) is stored in plugin KV; secret values are resolved
 * at request time from an environment variable, an owner-only file, or (Linux)
 * the OS keyring via `secret-tool`.
 *
 * Every use is approved per request through the OpenCode permission API
 * (`bot.vault.use`, forced to `ask` by the plugin's evaluate hook) and the
 * model only receives the sanitized HTTP result (`ok`, `status`, `body` or
 * `error`). Secrets are never stored, logged, audited or returned.
 */

import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import type { KV } from "./store.ts";
import { truncate } from "./text.ts";
import {
  VAULT_FORBIDDEN_HEADERS,
  VAULT_MAX_RESPONSE_BODY_LENGTH,
  VAULT_MAX_TOOL_ERROR_LENGTH,
  formatVaultFailure,
  validateVaultUseInput,
} from "./vault.ts";
import type { ValidationResult, VaultMethod, VaultUseInput } from "./vault.ts";

export const LOCAL_VAULT_KEY = "opencode-bot/vault/local";
export const LOCAL_VAULT_AUDIT_KEY = "opencode-bot/vault/audit";

export const LOCAL_VAULT_MAX_CREDENTIALS = 50;
export const LOCAL_VAULT_MAX_LABEL_LENGTH = 100;
export const LOCAL_VAULT_MAX_USERNAME_LENGTH = 200;
export const LOCAL_VAULT_MAX_HEADER_NAME_LENGTH = 64;
export const LOCAL_VAULT_MAX_ORIGINS = 20;
export const LOCAL_VAULT_MAX_ORIGIN_LENGTH = 320;
export const LOCAL_VAULT_MAX_FILE_PATH_LENGTH = 1_000;
export const LOCAL_VAULT_SECRET_MAX_BYTES = 2_560;
export const LOCAL_VAULT_SECRET_FILE_MAX_BYTES = 4_096;
export const LOCAL_VAULT_KEYRING_TIMEOUT_MS = 5_000;
export const LOCAL_VAULT_HTTP_TIMEOUT_MS = 30_000;
export const LOCAL_VAULT_MAX_AUDIT_ENTRIES = 100;
export const LOCAL_VAULT_PREVIEW_MAX_HEADERS = 10;
export const LOCAL_VAULT_PREVIEW_HEADER_VALUE_MAX = 200;
export const LOCAL_VAULT_PREVIEW_BODY_MAX = 500;
export const LOCAL_VAULT_PERMISSION_MESSAGE_MAX = 4_000;
export const LOCAL_VAULT_RESPONSE_READ_CAP =
  VAULT_MAX_RESPONSE_BODY_LENGTH + 8_192;

const LOCAL_VAULT_KEYRING_SERVICE = "opencode-bot";
const LOCAL_VAULT_CREDENTIAL_ID_PATTERN = /^lv_[A-Za-z0-9_-]{1,80}$/;
const LOCAL_VAULT_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const LOCAL_VAULT_KEYRING_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const LOCAL_VAULT_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const LOCAL_VAULT_HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const LOCAL_VAULT_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/;
const LOCAL_VAULT_FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

export type LocalVaultCredentialKind = "bearer" | "basic" | "header";

export type LocalVaultSecretSource =
  | { type: "env"; name: string }
  | { type: "file"; path: string }
  | { type: "keyring"; name: string };

export type LocalVaultCredential = {
  id: string;
  label: string;
  kind: LocalVaultCredentialKind;
  username?: string;
  headerName?: string;
  origins: string[];
  source: LocalVaultSecretSource;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
};

/** Non-secret credential metadata passed to approval; never includes `source`. */
export type LocalVaultCredentialMetadata = {
  id: string;
  label: string;
  kind: LocalVaultCredentialKind;
  username?: string;
  headerName?: string;
  origins: string[];
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
};

export type LocalVaultCredentialFields = {
  label: string;
  kind: LocalVaultCredentialKind;
  username?: string;
  headerName?: string;
  origins: string[];
  source: LocalVaultSecretSource;
};

export type LocalVaultAuditAction = "create" | "update" | "delete" | "use" | "deny" | "error";

export type LocalVaultAuditEntry = {
  at: number;
  action: LocalVaultAuditAction;
  credentialId?: string;
  label?: string;
  origin?: string;
  method?: string;
  purpose?: string;
  requestId?: string;
  sessionID?: string;
  status?: number;
  ok?: boolean;
  error?: string;
};

export type LocalVaultPreviews = {
  headers?: Record<string, string>;
  body?: string;
};

export type LocalVaultToolSource = {
  type: "tool";
  messageID: string;
  id: string;
};

export type LocalVaultApproveInput = {
  sessionID: string;
  botId?: string;
  requestId: string;
  request: VaultUseInput;
  credential: LocalVaultCredentialMetadata;
  previews: LocalVaultPreviews;
  source?: LocalVaultToolSource;
};

export type LocalVaultApprove = (input: LocalVaultApproveInput) => Promise<void>;

export type LocalVaultUseContext = {
  sessionID?: string;
  botId?: string;
  signal?: AbortSignal;
  source?: LocalVaultToolSource;
};

export type LocalVaultUseOutcome = { handled: false } | { handled: true; content: string };

export type LocalVaultAddResult =
  | { ok: true; created: boolean; credential: LocalVaultCredential; warning?: string }
  | { ok: false; error: string };

export type LocalVaultRemoveResult = {
  removed: boolean;
  credential?: LocalVaultCredential;
};

export type LocalVaultCommandOptions = {
  timeoutMs?: number;
};

export type LocalVaultCommandRunner = (
  command: string,
  args: string[],
  options?: LocalVaultCommandOptions,
) => Promise<{ stdout: string }>;

export type LocalVaultSecretOptions = {
  env?: Record<string, string | undefined>;
  runCommand?: LocalVaultCommandRunner;
  platform?: NodeJS.Platform;
  getuid?: () => number | undefined;
  homeDir?: string;
  keyringTimeoutMs?: number;
};

export type LocalVaultSecretResult =
  | { ok: true; secret: string }
  | { ok: false; error: string };

export type LocalVaultOptions = {
  storage: KV;
  approve?: LocalVaultApprove;
  now?: () => number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  runCommand?: LocalVaultCommandRunner;
  platform?: NodeJS.Platform;
  getuid?: () => number | undefined;
  homeDir?: string;
  idGenerator?: () => string;
  timeoutMs?: number;
  keyringTimeoutMs?: number;
};

export type LocalVaultSelection =
  | { kind: "fallback"; origin: string }
  | { kind: "selected"; credential: LocalVaultCredential; origin: string }
  | { kind: "error"; error: string; origin: string; credential?: LocalVaultCredential };

export type LocalVaultExecutionResult =
  | { ok: true; status: number; body: string }
  | { ok: false; error: string };

const INPUT_KEYS = new Set(["label", "kind", "username", "headerName", "origins", "source"]);
const SOURCE_KEYS = new Set(["type", "name", "path"]);

function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value };
}

function fail<T = never>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unexpected error";
}

function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function defaultNow(): number {
  return Date.now();
}

function defaultGetuid(): number | undefined {
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

function stripOneTrailingNewline(value: string): string {
  return value.replace(/\r?\n$/, "");
}

function validateSecretText(value: string, subject: string): string | null {
  if (value.length === 0 || value.trim().length === 0) {
    return `${subject} is empty or whitespace only.`;
  }
  if (utf8Bytes(value) > LOCAL_VAULT_SECRET_MAX_BYTES) {
    return `${subject} must be ${LOCAL_VAULT_SECRET_MAX_BYTES} UTF-8 bytes or fewer.`;
  }
  if (LOCAL_VAULT_CONTROL_PATTERN.test(value)) {
    return `${subject} must not contain control characters.`;
  }
  return null;
}

function formatTimeout(ms: number): string {
  if (ms >= 1000 && ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

// ----- origins -------------------------------------------------------------

/** Normalize a strict exact origin (`scheme://host[:port]`) or return null. */
export function normalizeLocalVaultOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length === 0 || text.length > LOCAL_VAULT_MAX_ORIGIN_LENGTH) return null;
  if (LOCAL_VAULT_CONTROL_PATTERN.test(text) || text.includes("\\")) return null;
  const scheme = /^(https?):\/\//i.exec(text);
  if (!scheme) return null;
  const rest = text.slice(scheme[0].length);
  if (rest.length === 0 || /[/?#@[\]\s]/.test(rest)) return null;
  const colon = rest.indexOf(":");
  let hostPart = rest;
  let portPart = "";
  if (colon >= 0) {
    if (rest.indexOf(":", colon + 1) >= 0) return null;
    hostPart = rest.slice(0, colon);
    portPart = rest.slice(colon + 1);
    if (!/^\d{1,5}$/.test(portPart)) return null;
    const portNumber = Number(portPart);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
    portPart = String(portNumber);
  }
  const hostname = hostPart.toLowerCase();
  if (hostname.length === 0 || hostname.length > 253) return null;
  if (hostname.endsWith(".")) return null;
  if (!LOCAL_VAULT_HOSTNAME_PATTERN.test(hostname)) return null;
  const protocol = scheme[1].toLowerCase() === "https" ? "https:" : "http:";
  const defaultPort = protocol === "https:" ? 443 : 80;
  const port = portPart.length > 0 && Number(portPart) !== defaultPort ? `:${Number(portPart)}` : "";
  return `${protocol}//${hostname}${port}`;
}

/** Normalize an exact origin. */
export function validateLocalVaultOrigins(
  raw: unknown,
): ValidationResult<string[]> {
  if (!Array.isArray(raw)) return fail("origins must be an array.");
  if (raw.length === 0) return fail("at least one allowed origin is required.");
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") return fail("origins must contain strings.");
    const normalized = normalizeLocalVaultOrigin(entry);
    if (!normalized) {
      if (invalid.length < 3) {
        const preview = entry.trim().length > 50 ? `${entry.trim().slice(0, 49)}…` : entry.trim();
        invalid.push(`"${preview}"`);
      }
      continue;
    }
    if (!origins.includes(normalized)) origins.push(normalized);
  }
  if (invalid.length > 0) {
    return fail(
      `origins must be exact origins only (http:// or https:// with optional port; no paths, queries, wildcards or credentials): ${invalid.join(", ")}.`,
    );
  }
  if (origins.length === 0) return fail("at least one allowed origin is required.");
  if (origins.length > LOCAL_VAULT_MAX_ORIGINS) {
    return fail(`origins may contain at most ${LOCAL_VAULT_MAX_ORIGINS} entries.`);
  }
  return ok(origins);
}

function normalizeStoredOrigins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const origins: string[] = [];
  for (const entry of raw) {
    if (origins.length >= LOCAL_VAULT_MAX_ORIGINS) break;
    const normalized = normalizeLocalVaultOrigin(entry);
    if (!normalized || origins.includes(normalized)) continue;
    origins.push(normalized);
  }
  return origins;
}

/** Compute the normalized origin of a validated http(s) URL. */
export function localVaultOriginForUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username.length > 0 || parsed.password.length > 0) return null;
    return normalizeLocalVaultOrigin(parsed.origin);
  } catch {
    return null;
  }
}

// ----- credential metadata --------------------------------------------------

function validateHeaderName(raw: unknown): ValidationResult<string> {
  if (raw === undefined || raw === null) {
    return fail("headerName is required for header credentials.");
  }
  if (typeof raw !== "string") return fail("headerName must be a string.");
  const name = raw.trim();
  if (name.length === 0) return fail("headerName is required for header credentials.");
  if (name.length > LOCAL_VAULT_MAX_HEADER_NAME_LENGTH) {
    return fail(`headerName must be ${LOCAL_VAULT_MAX_HEADER_NAME_LENGTH} characters or fewer.`);
  }
  if (!LOCAL_VAULT_HEADER_NAME_PATTERN.test(name)) {
    return fail("headerName must be a valid HTTP header name.");
  }
  const lower = name.toLowerCase();
  if (VAULT_FORBIDDEN_HEADERS.has(lower) || LOCAL_VAULT_FORBIDDEN_OBJECT_KEYS.has(lower)) {
    return fail(`headerName "${name}" is not allowed; the vault sets authentication headers itself.`);
  }
  return ok(name);
}

/** Validate and normalize a non-secret secret source reference. */
export function validateLocalVaultSource(raw: unknown): ValidationResult<LocalVaultSecretSource> {
  if (!isRecord(raw)) return fail("source must be an object.");
  for (const key of Object.keys(raw)) {
    if (!SOURCE_KEYS.has(key)) return fail(`source has unknown property "${key}".`);
  }
  const type = raw.type;
  if (type === "env") {
    if (typeof raw.name !== "string") return fail("source.name is required for env sources.");
    const name = raw.name.trim();
    if (!LOCAL_VAULT_ENV_NAME_PATTERN.test(name)) {
      return fail("source env name must be a valid environment variable name ([A-Za-z_][A-Za-z0-9_]{0,127}).");
    }
    return ok({ type: "env", name });
  }
  if (type === "file") {
    if (typeof raw.path !== "string") return fail("source.path is required for file sources.");
    const filePath = raw.path.trim();
    if (filePath.length === 0) return fail("source file path is required.");
    if (filePath.length > LOCAL_VAULT_MAX_FILE_PATH_LENGTH) {
      return fail(`source file path must be ${LOCAL_VAULT_MAX_FILE_PATH_LENGTH} characters or fewer.`);
    }
    if (LOCAL_VAULT_CONTROL_PATTERN.test(filePath)) {
      return fail("source file path must not contain control characters.");
    }
    return ok({ type: "file", path: filePath });
  }
  if (type === "keyring") {
    if (typeof raw.name !== "string") return fail("source.name is required for keyring sources.");
    const name = raw.name.trim();
    if (!LOCAL_VAULT_KEYRING_NAME_PATTERN.test(name)) {
      return fail("source keyring name must match [A-Za-z0-9._-]{1,64}.");
    }
    return ok({ type: "keyring", name });
  }
  return fail('source.type must be "env", "file" or "keyring".');
}

/**
 * Strictly validate input for adding/updating a local vault credential.
 * Returns normalized non-secret metadata fields.
 */
export function validateLocalVaultCredentialInput(
  raw: unknown,
): ValidationResult<LocalVaultCredentialFields> {
  if (!isRecord(raw)) return fail("credential must be an object.");
  for (const key of Object.keys(raw)) {
    if (!INPUT_KEYS.has(key)) return fail(`credential has unknown property "${key}".`);
  }
  if (typeof raw.label !== "string") return fail("label is required.");
  const label = raw.label.trim();
  if (label.length === 0) return fail("label is required.");
  if (label.length > LOCAL_VAULT_MAX_LABEL_LENGTH) {
    return fail(`label must be ${LOCAL_VAULT_MAX_LABEL_LENGTH} characters or fewer.`);
  }
  if (LOCAL_VAULT_CONTROL_PATTERN.test(label)) return fail("label must not contain control characters.");

  const kind = raw.kind;
  if (kind !== "bearer" && kind !== "basic" && kind !== "header") {
    return fail("kind must be bearer, basic or header.");
  }

  let username: string | undefined;
  if (kind === "basic") {
    if (typeof raw.username !== "string") return fail("username is required for basic credentials.");
    username = raw.username.trim();
    if (username.length === 0) return fail("username is required for basic credentials.");
    if (username.length > LOCAL_VAULT_MAX_USERNAME_LENGTH) {
      return fail(`username must be ${LOCAL_VAULT_MAX_USERNAME_LENGTH} characters or fewer.`);
    }
    if (LOCAL_VAULT_CONTROL_PATTERN.test(username)) {
      return fail("username must not contain control characters.");
    }
  } else if (raw.username !== undefined) {
    return fail("username is only allowed for basic credentials.");
  }

  let headerName: string | undefined;
  if (kind === "header") {
    const validated = validateHeaderName(raw.headerName);
    if (!validated.ok) return fail(validated.error);
    headerName = validated.value;
  } else if (raw.headerName !== undefined) {
    return fail("headerName is only allowed for header credentials.");
  }

  const originsResult = validateLocalVaultOrigins(raw.origins);
  if (!originsResult.ok) return fail(originsResult.error);

  const sourceResult = validateLocalVaultSource(raw.source);
  if (!sourceResult.ok) return fail(sourceResult.error);

  const fields: LocalVaultCredentialFields = {
    label,
    kind,
    origins: originsResult.value,
    source: sourceResult.value,
  };
  if (username !== undefined) fields.username = username;
  if (headerName !== undefined) fields.headerName = headerName;
  return ok(fields);
}

/** Defensively normalize one stored credential; returns null when unusable. */
export function normalizeLocalVaultCredential(raw: unknown): LocalVaultCredential | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || !LOCAL_VAULT_CREDENTIAL_ID_PATTERN.test(raw.id)) return null;
  if (raw.kind !== "bearer" && raw.kind !== "basic" && raw.kind !== "header") return null;
  const origins = normalizeStoredOrigins(raw.origins);
  if (origins.length === 0) return null;
  const sourceResult = validateLocalVaultSource(raw.source);
  if (!sourceResult.ok) return null;
  const candidate: Record<string, unknown> = {
    label: raw.label,
    kind: raw.kind,
    origins,
    source: sourceResult.value,
  };
  if (raw.kind === "basic") candidate.username = raw.username;
  if (raw.kind === "header") candidate.headerName = raw.headerName;
  const validated = validateLocalVaultCredentialInput(candidate);
  if (!validated.ok) return null;
  const createdAt = isFiniteNumber(raw.createdAt) && raw.createdAt >= 0 ? raw.createdAt : 0;
  const updatedAt =
    isFiniteNumber(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : createdAt;
  const credential: LocalVaultCredential = {
    id: raw.id,
    ...validated.value,
    createdAt,
    updatedAt,
  };
  if (isFiniteNumber(raw.lastUsedAt) && raw.lastUsedAt >= 0) {
    credential.lastUsedAt = raw.lastUsedAt;
  }
  return credential;
}

/** Normalize stored credential metadata (bounded, unique id/label). */
export function normalizeLocalVaultCredentials(raw: unknown): LocalVaultCredential[] {
  if (!Array.isArray(raw)) return [];
  const credentials: LocalVaultCredential[] = [];
  const seenIds = new Set<string>();
  const seenLabels = new Set<string>();
  for (const entry of raw) {
    if (credentials.length >= LOCAL_VAULT_MAX_CREDENTIALS) break;
    const credential = normalizeLocalVaultCredential(entry);
    if (!credential) continue;
    const labelKey = credential.label.toLowerCase();
    if (seenIds.has(credential.id) || seenLabels.has(labelKey)) continue;
    seenIds.add(credential.id);
    seenLabels.add(labelKey);
    credentials.push(credential);
  }
  return credentials;
}

export function credentialMetadata(
  credential: LocalVaultCredential,
): LocalVaultCredentialMetadata {
  const metadata: LocalVaultCredentialMetadata = {
    id: credential.id,
    label: credential.label,
    kind: credential.kind,
    origins: [...credential.origins],
    createdAt: credential.createdAt,
    updatedAt: credential.updatedAt,
  };
  if (credential.username !== undefined) metadata.username = credential.username;
  if (credential.headerName !== undefined) metadata.headerName = credential.headerName;
  if (credential.lastUsedAt !== undefined) metadata.lastUsedAt = credential.lastUsedAt;
  return metadata;
}

// ----- secret resolution ----------------------------------------------------

function defaultRunCommand(
  command: string,
  args: string[],
  options?: LocalVaultCommandOptions,
): Promise<{ stdout: string }> {
  const timeoutMs =
    options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : LOCAL_VAULT_KEYRING_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (error) {
          const wrapped = new Error("Command failed") as Error & { code?: unknown };
          const code = (error as { code?: unknown }).code;
          if (typeof code === "string" || typeof code === "number") wrapped.code = code;
          reject(wrapped);
          return;
        }
        resolve({ stdout: typeof stdout === "string" ? stdout : String(stdout ?? "") });
      },
    );
  });
}

function expandHomePath(rawPath: string, home: string): string {
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/")) return path.join(home, rawPath.slice(2));
  return rawPath;
}

/**
 * Resolve a secret at request time from env, an owner-only file, or the Linux
 * keyring (`secret-tool`). Fails closed; errors never include secret contents.
 */
export async function readLocalVaultSecret(
  source: unknown,
  options: LocalVaultSecretOptions = {},
): Promise<LocalVaultSecretResult> {
  const validated = validateLocalVaultSource(source);
  if (!validated.ok) return { ok: false, error: validated.error };
  const descriptor = validated.value;
  const platform = options.platform ?? process.platform;

  if (descriptor.type === "env") {
    const env = options.env ?? process.env;
    const raw = Object.prototype.hasOwnProperty.call(env, descriptor.name)
      ? env[descriptor.name]
      : undefined;
    if (typeof raw !== "string") {
      return {
        ok: false,
        error: `Local vault secret env variable "${descriptor.name}" is not set.`,
      };
    }
    const problem = validateSecretText(raw, `Local vault secret env variable "${descriptor.name}"`);
    if (problem) return { ok: false, error: problem };
    return { ok: true, secret: raw };
  }

  if (descriptor.type === "file") {
    const home = options.homeDir ?? homedir();
    const expanded = expandHomePath(descriptor.path, home);
    let stats;
    try {
      stats = await lstat(expanded);
    } catch (error) {
      const code = isRecord(error) ? error.code : undefined;
      if (code === "ENOENT") {
        return { ok: false, error: `Local vault secret file not found: ${descriptor.path}.` };
      }
      return { ok: false, error: `Local vault secret file could not be read: ${descriptor.path}.` };
    }
    if (stats.isSymbolicLink()) {
      return {
        ok: false,
        error: `Local vault secret file must be a regular file, not a symlink: ${descriptor.path}.`,
      };
    }
    if (!stats.isFile()) {
      return { ok: false, error: `Local vault secret file must be a regular file: ${descriptor.path}.` };
    }
    if (platform !== "win32") {
      const uid = (options.getuid ?? defaultGetuid)();
      if (typeof uid === "number" && stats.uid !== uid) {
        return {
          ok: false,
          error: `Local vault secret file must be owned by the current user: ${descriptor.path}.`,
        };
      }
      if ((stats.mode & 0o077) !== 0) {
        return {
          ok: false,
          error: `Local vault secret file permissions are too open (require 0600 or 0400): ${descriptor.path}.`,
        };
      }
    }
    if (stats.size > LOCAL_VAULT_SECRET_FILE_MAX_BYTES) {
      return {
        ok: false,
        error: `Local vault secret file must be ${LOCAL_VAULT_SECRET_FILE_MAX_BYTES} bytes or smaller: ${descriptor.path}.`,
      };
    }
    let buffer: Buffer;
    try {
      buffer = await readFile(expanded);
    } catch {
      return { ok: false, error: `Local vault secret file could not be read: ${descriptor.path}.` };
    }
    if (buffer.length > LOCAL_VAULT_SECRET_FILE_MAX_BYTES) {
      return {
        ok: false,
        error: `Local vault secret file must be ${LOCAL_VAULT_SECRET_FILE_MAX_BYTES} bytes or smaller: ${descriptor.path}.`,
      };
    }
    let decoded: string;
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      return { ok: false, error: `Local vault secret file is not valid UTF-8: ${descriptor.path}.` };
    }
    const secret = stripOneTrailingNewline(decoded);
    const problem = validateSecretText(secret, "Local vault secret");
    if (problem) return { ok: false, error: problem };
    return { ok: true, secret };
  }

  // keyring
  if (platform !== "linux") {
    return {
      ok: false,
      error: `OS keyring secrets (keyring:${descriptor.name}) are only supported on Linux via secret-tool; use an env:<VAR> or file:<path> source on this platform.`,
    };
  }
  const runner = options.runCommand ?? defaultRunCommand;
  const timeoutMs =
    options.keyringTimeoutMs !== undefined &&
    Number.isFinite(options.keyringTimeoutMs) &&
    options.keyringTimeoutMs > 0
      ? Math.floor(options.keyringTimeoutMs)
      : LOCAL_VAULT_KEYRING_TIMEOUT_MS;
  let result: { stdout: string };
  try {
    result = await runner(
      "secret-tool",
      ["lookup", "service", LOCAL_VAULT_KEYRING_SERVICE, "username", descriptor.name],
      { timeoutMs },
    );
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined;
    if (code === "ENOENT") {
      return {
        ok: false,
        error: `Could not read keyring secret "${descriptor.name}": secret-tool is not installed or not in PATH.`,
      };
    }
    return {
      ok: false,
      error: `Could not read keyring secret "${descriptor.name}" using secret-tool.`,
    };
  }
  const raw = result && typeof result.stdout === "string" ? result.stdout : "";
  const secret = stripOneTrailingNewline(raw);
  const problem = validateSecretText(secret, `Local vault keyring secret "${descriptor.name}"`);
  if (problem) return { ok: false, error: problem };
  return { ok: true, secret };
}

// ----- redaction / previews -------------------------------------------------

export function localVaultSecretTokens(
  secret: string,
  credential: Pick<LocalVaultCredential, "kind" | "username">,
): string[] {
  const tokens: string[] = [];
  const add = (value: string | undefined): void => {
    if (typeof value !== "string" || value.length === 0) return;
    if (!tokens.includes(value)) tokens.push(value);
  };
  if (secret.length > 0) {
    add(secret);
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) add(escaped);
    add(`Bearer ${secret}`);
    add(`bearer ${secret}`);
    if (credential.kind === "basic") {
      const user = credential.username ?? "";
      const encoded = Buffer.from(`${user}:${secret}`, "utf8").toString("base64");
      add(encoded);
      add(`Basic ${encoded}`);
      add(`basic ${encoded}`);
      add(`BASIC ${encoded}`);
    }
  }
  tokens.sort((a, b) => b.length - a.length);
  return tokens;
}

/** Replace any occurrence of the secret (and derived auth tokens) with `[redacted]`. */
export function redactLocalVaultText(
  text: string,
  secret: string,
  credential: Pick<LocalVaultCredential, "kind" | "username">,
): string {
  if (typeof text !== "string" || text.length === 0) return "";
  if (typeof secret !== "string" || secret.length === 0) return text;
  let output = text;
  for (const token of localVaultSecretTokens(secret, credential)) {
    if (token.length === 0) continue;
    output = output.split(token).join("[redacted]");
  }
  return output;
}

function buildPreviews(
  request: VaultUseInput,
  secret: string,
  credential: LocalVaultCredential,
): LocalVaultPreviews {
  const previews: LocalVaultPreviews = {};
  if (request.headers) {
    const entries = Object.entries(request.headers).slice(0, LOCAL_VAULT_PREVIEW_MAX_HEADERS);
    if (entries.length > 0) {
      const headers: Record<string, string> = {};
      for (const [name, value] of entries) {
        if (LOCAL_VAULT_FORBIDDEN_OBJECT_KEYS.has(name)) continue;
        const redacted = redactLocalVaultText(value, secret, credential);
        headers[name] = truncate(redacted, LOCAL_VAULT_PREVIEW_HEADER_VALUE_MAX);
      }
      previews.headers = headers;
    }
  }
  if (request.body !== undefined) {
    const redacted = redactLocalVaultText(request.body, secret, credential);
    previews.body = truncate(redacted, LOCAL_VAULT_PREVIEW_BODY_MAX);
  }
  return previews;
}

export type LocalVaultPermissionMetadata = {
  requestId: string;
  method: VaultMethod;
  url: string;
  purpose: string;
  credential: string;
  credentialKind: LocalVaultCredentialKind;
  origins: string[];
  headersPreview?: Record<string, string>;
  bodyPreview?: string;
};

/**
 * Build the non-secret metadata attached to the OpenCode permission request.
 * Never includes secrets or the secret source reference.
 */
export function buildLocalVaultPermissionMetadata(
  input: LocalVaultApproveInput,
): LocalVaultPermissionMetadata {
  const metadata: LocalVaultPermissionMetadata = {
    requestId: input.requestId,
    method: input.request.method,
    url: input.request.url,
    purpose: input.request.purpose,
    credential: input.credential.label,
    credentialKind: input.credential.kind,
    origins: [...input.credential.origins],
  };
  if (input.previews.headers !== undefined) metadata.headersPreview = input.previews.headers;
  if (input.previews.body !== undefined) metadata.bodyPreview = input.previews.body;
  return metadata;
}

/** Human-readable bounded summary of a `bot.vault.use` permission request. */
export function formatVaultPermissionMessage(metadata: unknown): string {
  const record = isRecord(metadata) ? metadata : {};
  const method = typeof record.method === "string" && record.method.length > 0 ? record.method : "HTTP";
  const url =
    typeof record.url === "string" && record.url.length > 0
      ? truncate(record.url, 500)
      : "(URL unavailable)";
  const purpose =
    typeof record.purpose === "string" && record.purpose.length > 0
      ? truncate(record.purpose, 300)
      : "(no purpose given)";
  const credentialLabel =
    typeof record.credential === "string" && record.credential.length > 0
      ? truncate(record.credential, LOCAL_VAULT_MAX_LABEL_LENGTH)
      : "(unknown local credential)";
  const credentialKind =
    typeof record.credentialKind === "string" && record.credentialKind.length > 0
      ? record.credentialKind
      : "credential";
  const origins = Array.isArray(record.origins)
    ? record.origins.filter((entry): entry is string => typeof entry === "string")
    : [];
  const originsText = origins.length > 0 ? truncate(origins.join(", "), 240) : "(none)";
  const lines = [
    `Local vault request: ${method} ${url}`,
    `Purpose: ${purpose}`,
    `Credential: ${credentialLabel} (${credentialKind}, local vault)`,
    `Allowed origins: ${originsText}`,
  ];
  if (isRecord(record.headersPreview)) {
    let previewText: string;
    try {
      previewText = JSON.stringify(record.headersPreview);
    } catch {
      previewText = "(unavailable)";
    }
    lines.push(`Headers preview: ${truncate(previewText, 500)}`);
  }
  if (typeof record.bodyPreview === "string" && record.bodyPreview.length > 0) {
    lines.push(`Body preview: ${truncate(record.bodyPreview, 400)}`);
  }
  lines.push("The credential secret is never shown to the model.");
  lines.push("This approval applies to this request only; nothing is saved.");
  return truncate(lines.join("\n"), LOCAL_VAULT_PERMISSION_MESSAGE_MAX);
}

// ----- selection ------------------------------------------------------------

function findLocalVaultCredential(
  credentials: readonly LocalVaultCredential[],
  ref: string,
): LocalVaultCredential | undefined {
  const trimmed = ref.trim();
  if (trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  const byId = credentials.find((credential) => credential.id.toLowerCase() === lower);
  if (byId) return byId;
  return credentials.find((credential) => credential.label.toLowerCase() === lower);
}

/** Select the local credential for a validated request, or fall back to Desktop. */
export function selectLocalVaultCredential(
  credentials: readonly LocalVaultCredential[],
  request: VaultUseInput,
  origin?: string,
): LocalVaultSelection {
  const requestOrigin = origin ?? localVaultOriginForUrl(request.url);
  if (!requestOrigin) {
    return { kind: "error", error: "Request URL origin could not be determined.", origin: "" };
  }
  if (credentials.length === 0) return { kind: "fallback", origin: requestOrigin };
  const hint = typeof request.credential === "string" ? request.credential.trim() : "";
  if (hint.length > 0) {
    const found = findLocalVaultCredential(credentials, hint);
    if (!found) return { kind: "fallback", origin: requestOrigin };
    if (!found.origins.includes(requestOrigin)) {
      return {
        kind: "error",
        error: `Local vault credential "${found.label}" is not allowed for origin ${requestOrigin}.`,
        origin: requestOrigin,
        credential: found,
      };
    }
    return { kind: "selected", credential: found, origin: requestOrigin };
  }
  const allowed = credentials.filter((credential) =>
    credential.origins.includes(requestOrigin),
  );
  if (allowed.length === 0) return { kind: "fallback", origin: requestOrigin };
  if (allowed.length === 1) {
    return { kind: "selected", credential: allowed[0], origin: requestOrigin };
  }
  return {
    kind: "error",
    error: `Multiple local vault credentials are allowed for origin ${requestOrigin}: ${allowed
      .map((credential) => credential.label)
      .join(", ")}. Pass the credential hint (label or id) to choose one.`,
    origin: requestOrigin,
  };
}

// ----- HTTP execution -------------------------------------------------------

function deleteHeaderCaseInsensitive(headers: Record<string, string>, lowerName: string): void {
  for (const name of Object.keys(headers)) {
    if (name.toLowerCase() === lowerName) delete headers[name];
  }
}

function createCombinedSignal(
  caller: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; timedOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onCallerAbort = (): void => {
    try {
      controller.abort();
    } catch {
      // abort is best effort
    }
  };
  if (caller) {
    if (caller.aborted) controller.abort();
    else caller.addEventListener("abort", onCallerAbort, { once: true });
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        // abort is best effort
      }
    }, timeoutMs);
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (caller) caller.removeEventListener("abort", onCallerAbort);
    },
  };
}

function fetchWithAbort(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
      return;
    }
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("aborted"));
    };
    const cleanup = (): void => {
      signal.removeEventListener("abort", onAbort);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let pending: Promise<Response>;
    try {
      pending = Promise.resolve(fetchImpl(url, init));
    } catch (error) {
      settled = true;
      cleanup();
      reject(error);
      return;
    }
    pending.then(
      (response) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(response);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

function describeNetworkError(error: unknown): string {
  let code: unknown;
  if (isRecord(error)) {
    if (typeof error.code === "string" || typeof error.code === "number") code = error.code;
    const cause = error.cause;
    if (code === undefined && isRecord(cause)) {
      if (typeof cause.code === "string" || typeof cause.code === "number") code = cause.code;
    }
  }
  if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) {
    return `HTTP request failed (${code}).`;
  }
  return "HTTP request failed.";
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    const body = response.body as { cancel?: () => Promise<void> } | null | undefined;
    if (body && typeof body.cancel === "function") await body.cancel();
  } catch {
    // Cancelling the unused body is best effort.
  }
}

async function readResponseTextCapped(response: Response, maxChars: number): Promise<string> {
  const body = response.body;
  if (!body || typeof body.getReader !== "function") return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  try {
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) {
        done = true;
        break;
      }
      if (chunk.value) {
        text += decoder.decode(chunk.value, { stream: true });
        if (text.length > maxChars) {
          text = text.slice(0, maxChars);
          try {
            await reader.cancel();
          } catch {
            // Cancelling after the cap is best effort.
          }
          done = true;
          break;
        }
      }
    }
    if (done) {
      const tail = decoder.decode();
      if (tail.length > 0) {
        text += tail;
        if (text.length > maxChars) text = text.slice(0, maxChars);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Releasing the lock is best effort.
    }
  }
  return text;
}

function buildAuthHeaders(
  request: VaultUseInput,
  credential: LocalVaultCredential,
  secret: string,
): ValidationResult<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (request.headers) {
    for (const [name, value] of Object.entries(request.headers)) {
      if (LOCAL_VAULT_FORBIDDEN_OBJECT_KEYS.has(name)) continue;
      headers[name] = value;
    }
  }
  if (credential.kind === "bearer") {
    deleteHeaderCaseInsensitive(headers, "authorization");
    headers["Authorization"] = `Bearer ${secret}`;
    return ok(headers);
  }
  if (credential.kind === "basic") {
    const username = typeof credential.username === "string" ? credential.username : "";
    if (username.length === 0) {
      return fail("Local vault basic credential is missing its username.");
    }
    const encoded = Buffer.from(`${username}:${secret}`, "utf8").toString("base64");
    deleteHeaderCaseInsensitive(headers, "authorization");
    headers["Authorization"] = `Basic ${encoded}`;
    return ok(headers);
  }
  if (credential.kind === "header") {
    const validatedHeader = validateHeaderName(credential.headerName);
    if (!validatedHeader.ok) return fail(validatedHeader.error);
    deleteHeaderCaseInsensitive(headers, validatedHeader.value.toLowerCase());
    headers[validatedHeader.value] = secret;
    return ok(headers);
  }
  return fail("Local vault credential kind is not supported.");
}

/**
 * Execute an authenticated HTTP(S) request with a local vault credential.
 * Redirects are refused (never followed), responses are redacted/truncated,
 * and the outcome contains only `ok/status/body` or `ok/error`.
 */
export async function executeLocalVaultRequest(options: {
  request: VaultUseInput;
  credential: LocalVaultCredential;
  secret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<LocalVaultExecutionResult> {
  const { request, credential, secret } = options;
  const failResult = (message: string): LocalVaultExecutionResult => ({
    ok: false,
    error: truncate(redactLocalVaultText(message, secret, credential), VAULT_MAX_TOOL_ERROR_LENGTH),
  });
  if (typeof secret !== "string" || secret.length === 0) {
    return failResult("Local vault credential secret is unavailable.");
  }
  const origin = localVaultOriginForUrl(request.url);
  if (!origin) return failResult("Request URL is not a valid HTTP(S) URL.");
  if (!credential.origins.includes(origin)) {
    return failResult("Local vault credential is not allowed for the request origin.");
  }
  if (options.signal?.aborted) return failResult("Vault request aborted.");

  const headersResult = buildAuthHeaders(request, credential, secret);
  if (!headersResult.ok) return failResult(headersResult.error);
  const headers = headersResult.value;

  const fetchImpl =
    options.fetchImpl ??
    (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  if (!fetchImpl) return failResult("HTTP networking is unavailable.");

  const timeoutMs =
    options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : LOCAL_VAULT_HTTP_TIMEOUT_MS;
  const combined = createCombinedSignal(options.signal, timeoutMs);
  try {
    const init: RequestInit = {
      method: request.method,
      headers,
      redirect: "manual",
    };
    if (request.method !== "GET" && request.method !== "HEAD" && request.body !== undefined) {
      init.body = request.body;
    }
    let response: Response;
    try {
      response = await fetchWithAbort(fetchImpl, request.url, init, combined.signal);
    } catch (error) {
      if (combined.timedOut()) {
        return failResult(`Local vault request timed out after ${formatTimeout(timeoutMs)}.`);
      }
      if (options.signal?.aborted) return failResult("Vault request aborted.");
      return failResult(describeNetworkError(error));
    }
    {
      const rawStatus =
        typeof response.status === "number" && Number.isFinite(response.status)
          ? response.status
          : 0;
      const status = Math.max(0, Math.trunc(rawStatus));
      if (status >= 300 && status <= 399) {
        await cancelResponseBody(response);
        return failResult(
          `HTTP redirect (${status}) is not allowed; the local vault does not follow redirects.`,
        );
      }
      let rawBody = "";
      try {
        rawBody = await readResponseTextCapped(response, LOCAL_VAULT_RESPONSE_READ_CAP);
      } catch {
        if (combined.timedOut()) {
          return failResult(`Local vault request timed out after ${formatTimeout(timeoutMs)}.`);
        }
        if (options.signal?.aborted) return failResult("Vault request aborted.");
        return failResult("Could not read the HTTP response body.");
      }
      const redacted = redactLocalVaultText(rawBody, secret, credential);
      const body = truncate(redacted, VAULT_MAX_RESPONSE_BODY_LENGTH);
      return { ok: true, status, body };
    }
  } catch {
    return failResult("Local vault request failed.");
  } finally {
    combined.cleanup();
  }
}

// ----- formatting -----------------------------------------------------------

export function formatLocalVaultSource(source: LocalVaultSecretSource): string {
  if (source.type === "env") return `env:${source.name}`;
  if (source.type === "file") return `file:${source.path}`;
  return `keyring:${source.name}`;
}

function formatLocalVaultTime(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "never";
  try {
    return new Date(ms).toISOString();
  } catch {
    return "unknown";
  }
}

function formatLocalVaultAuth(credential: LocalVaultCredential): string {
  if (credential.kind === "basic") return `basic:${credential.username ?? ""}`;
  if (credential.kind === "header") return `header:${credential.headerName ?? ""}`;
  return "bearer";
}

/** Plain-text local vault credential list for `/bot vault` replies. */
export function formatLocalVaultCredentialList(
  credentials: readonly LocalVaultCredential[],
): string {
  if (credentials.length === 0) {
    return [
      "Local vault is empty.",
      "Add a credential with: /bot vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name>",
    ].join("\n");
  }
  const lines = [`Local vault credentials (${credentials.length}):`];
  for (const credential of credentials) {
    lines.push(
      `- ${credential.id} ${credential.label} [${formatLocalVaultAuth(credential)}] origins: ${credential.origins.join(", ")} source: ${formatLocalVaultSource(credential.source)} last used: ${formatLocalVaultTime(credential.lastUsedAt)}`,
    );
  }
  return lines.join("\n");
}

/** Plain-text local vault credential detail for `/bot vault show` replies. */
export function formatLocalVaultCredentialDetail(credential: LocalVaultCredential): string {
  const lines = [
    `Local vault credential ${credential.id}`,
    `Label: ${credential.label}`,
    `Auth: ${formatLocalVaultAuth(credential)}`,
    `Origins: ${credential.origins.join(", ")}`,
    `Source: ${formatLocalVaultSource(credential.source)}`,
    `Created: ${formatLocalVaultTime(credential.createdAt)}`,
    `Updated: ${formatLocalVaultTime(credential.updatedAt)}`,
    `Last used: ${formatLocalVaultTime(credential.lastUsedAt)}`,
  ];
  return lines.join("\n");
}

export const LOCAL_VAULT_USAGE_TEXT = [
  "Local vault commands:",
  "  vault / vault list — list local vault credentials (metadata only)",
  "  vault add <label> <bearer|basic:<user>|header:<Name>> <origins> <env:VAR|file:path|keyring:name> — add or update a credential",
  "  vault show <id|label> — show credential metadata",
  "  vault remove <id|label> — remove credential metadata (alias: rm, delete)",
  "  vault help — show this help",
  "",
  "Origins are comma-separated exact origins (scheme://host[:port], no paths).",
  "Secrets are never passed on the command line: env stores a variable name, file points to an owner-only (0600) file, and keyring (Linux secret-tool) stores an OS keyring entry.",
  "Example: /bot vault add ExampleAPI bearer https://api.example.com env:EXAMPLE_TOKEN",
].join("\n");

function sourceProvisionHint(source: LocalVaultSecretSource): string {
  if (source.type === "env") {
    return `set environment variable ${source.name} in the OpenCode server environment`;
  }
  if (source.type === "file") {
    return `write the secret to ${source.path} with owner-only permissions (0600)`;
  }
  return `store it with: opencode-bot-vault-secret ${source.name} --mode keyring`;
}

function normalizeAuditEntry(raw: unknown): LocalVaultAuditEntry | null {
  if (!isRecord(raw)) return null;
  const actions: LocalVaultAuditAction[] = ["create", "update", "delete", "use", "deny", "error"];
  const action = actions.find((entry) => entry === raw.action);
  if (!action) return null;
  if (!isFiniteNumber(raw.at)) return null;
  const entry: LocalVaultAuditEntry = { at: raw.at, action };
  if (typeof raw.credentialId === "string" && raw.credentialId.length > 0) {
    entry.credentialId = raw.credentialId.slice(0, LOCAL_VAULT_MAX_LABEL_LENGTH);
  }
  if (typeof raw.label === "string" && raw.label.length > 0) {
    entry.label = raw.label.slice(0, LOCAL_VAULT_MAX_LABEL_LENGTH);
  }
  if (typeof raw.origin === "string" && raw.origin.length > 0) entry.origin = raw.origin.slice(0, LOCAL_VAULT_MAX_ORIGIN_LENGTH);
  if (typeof raw.method === "string" && raw.method.length > 0) entry.method = raw.method.slice(0, 16);
  if (typeof raw.purpose === "string" && raw.purpose.length > 0) entry.purpose = raw.purpose.slice(0, 300);
  if (typeof raw.requestId === "string" && raw.requestId.length > 0) entry.requestId = raw.requestId.slice(0, 128);
  if (typeof raw.sessionID === "string" && raw.sessionID.length > 0) entry.sessionID = raw.sessionID.slice(0, 128);
  if (isFiniteNumber(raw.status)) entry.status = Math.max(0, Math.trunc(raw.status));
  if (typeof raw.ok === "boolean") entry.ok = raw.ok;
  if (typeof raw.error === "string" && raw.error.length > 0) entry.error = raw.error.slice(0, 300);
  return entry;
}

function normalizeAuditEntries(raw: unknown): LocalVaultAuditEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: LocalVaultAuditEntry[] = [];
  for (const item of raw) {
    const normalized = normalizeAuditEntry(item);
    if (normalized) entries.push(normalized);
  }
  return entries.slice(-LOCAL_VAULT_MAX_AUDIT_ENTRIES);
}

let credentialSequence = 0;
let requestSequence = 0;

function defaultCredentialId(): string {
  credentialSequence += 1;
  const random = Math.random().toString(36).slice(2, 8);
  return `lv_${Date.now().toString(36)}${credentialSequence.toString(36)}${random}`;
}

function defaultRequestId(): string {
  requestSequence += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `lvreq_${requestSequence.toString(36)}${random}`;
}

// ----- LocalVault service ----------------------------------------------------

export class LocalVault {
  private readonly storage: KV;
  private readonly approve?: LocalVaultApprove;
  private readonly now: () => number;
  private readonly env?: Record<string, string | undefined>;
  private readonly fetchImpl?: typeof fetch;
  private readonly runCommand?: LocalVaultCommandRunner;
  private readonly platform?: NodeJS.Platform;
  private readonly getuid?: () => number | undefined;
  private readonly homeDir?: string;
  private readonly idGenerator: () => string;
  private readonly timeoutMs: number;
  private readonly keyringTimeoutMs?: number;

  constructor(options: LocalVaultOptions) {
    this.storage = options.storage;
    this.approve = options.approve;
    this.now = options.now ?? defaultNow;
    this.env = options.env;
    this.fetchImpl = options.fetchImpl;
    this.runCommand = options.runCommand;
    this.platform = options.platform;
    this.getuid = options.getuid;
    this.homeDir = options.homeDir;
    this.idGenerator = options.idGenerator ?? defaultCredentialId;
    const timeout =
      options.timeoutMs !== undefined &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : LOCAL_VAULT_HTTP_TIMEOUT_MS;
    this.timeoutMs = timeout;
    this.keyringTimeoutMs = options.keyringTimeoutMs;
  }

  private secretOptions(): LocalVaultSecretOptions {
    return {
      ...(this.env !== undefined ? { env: this.env } : {}),
      ...(this.runCommand !== undefined ? { runCommand: this.runCommand } : {}),
      ...(this.platform !== undefined ? { platform: this.platform } : {}),
      ...(this.getuid !== undefined ? { getuid: this.getuid } : {}),
      ...(this.homeDir !== undefined ? { homeDir: this.homeDir } : {}),
      ...(this.keyringTimeoutMs !== undefined ? { keyringTimeoutMs: this.keyringTimeoutMs } : {}),
    };
  }

  private async readCredentials(): Promise<LocalVaultCredential[]> {
    return normalizeLocalVaultCredentials(await this.storage.get(LOCAL_VAULT_KEY));
  }

  private async writeCredentials(credentials: readonly LocalVaultCredential[]): Promise<void> {
    await this.storage.set(LOCAL_VAULT_KEY, credentials);
  }

  private async appendAudit(entry: LocalVaultAuditEntry): Promise<void> {
    try {
      const existing = normalizeAuditEntries(await this.storage.get(LOCAL_VAULT_AUDIT_KEY));
      const normalized = normalizeAuditEntry(entry);
      if (!normalized) return;
      const next = [...existing, normalized].slice(-LOCAL_VAULT_MAX_AUDIT_ENTRIES);
      await this.storage.set(LOCAL_VAULT_AUDIT_KEY, next);
    } catch {
      // Audit is best effort and must never break vault operations.
    }
  }

  private async markLastUsed(id: string, at: number): Promise<void> {
    try {
      const credentials = await this.readCredentials();
      const index = credentials.findIndex((credential) => credential.id === id);
      if (index === -1) return;
      const updated: LocalVaultCredential = { ...credentials[index], lastUsedAt: at };
      credentials[index] = updated;
      await this.writeCredentials(credentials);
    } catch {
      // lastUsedAt is best effort.
    }
  }

  async listCredentials(): Promise<LocalVaultCredential[]> {
    return await this.readCredentials();
  }

  async showCredential(ref: unknown): Promise<LocalVaultCredential | null> {
    if (typeof ref !== "string" || ref.trim().length === 0) return null;
    const credentials = await this.readCredentials();
    return findLocalVaultCredential(credentials, ref) ?? null;
  }

  async addCredential(input: unknown): Promise<LocalVaultAddResult> {
    const validated = validateLocalVaultCredentialInput(input);
    if (!validated.ok) return { ok: false, error: validated.error };
    const fields = validated.value;
    let credentials: LocalVaultCredential[];
    try {
      credentials = await this.readCredentials();
    } catch (error) {
      return { ok: false, error: `Could not read the local vault: ${errorMessage(error)}` };
    }
    const existingIndex = credentials.findIndex(
      (credential) => credential.label.toLowerCase() === fields.label.toLowerCase(),
    );
    const now = this.now();
    let credential: LocalVaultCredential;
    let created: boolean;
    if (existingIndex >= 0) {
      const existing = credentials[existingIndex];
      credential = {
        ...existing,
        ...fields,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      if (existing.lastUsedAt !== undefined) credential.lastUsedAt = existing.lastUsedAt;
      credentials[existingIndex] = credential;
      created = false;
    } else {
      if (credentials.length >= LOCAL_VAULT_MAX_CREDENTIALS) {
        return {
          ok: false,
          error: `Local vault supports at most ${LOCAL_VAULT_MAX_CREDENTIALS} credentials.`,
        };
      }
      let id = "";
      let attempts = 0;
      do {
        id = String(this.idGenerator() ?? "").trim();
        attempts += 1;
      } while (
        (!LOCAL_VAULT_CREDENTIAL_ID_PATTERN.test(id) ||
          credentials.some((entry) => entry.id === id)) &&
        attempts < 5
      );
      if (
        !LOCAL_VAULT_CREDENTIAL_ID_PATTERN.test(id) ||
        credentials.some((entry) => entry.id === id)
      ) {
        return { ok: false, error: "Could not generate a unique local vault credential id." };
      }
      credential = { id, ...fields, createdAt: now, updatedAt: now };
      credentials.push(credential);
      created = true;
    }
    try {
      await this.writeCredentials(credentials);
    } catch (error) {
      return { ok: false, error: `Could not save the local vault: ${errorMessage(error)}` };
    }
    await this.appendAudit({
      at: now,
      action: created ? "create" : "update",
      credentialId: credential.id,
      label: credential.label,
    });
    let warning: string | undefined;
    const secretCheck = await readLocalVaultSecret(credential.source, this.secretOptions());
    if (!secretCheck.ok) {
      warning = `Warning: secret source is not ready yet (${secretCheck.error}) ${sourceProvisionHint(credential.source)}.`;
    }
    return {
      ok: true,
      created,
      credential,
      ...(warning !== undefined ? { warning } : {}),
    };
  }

  async removeCredential(ref: unknown): Promise<LocalVaultRemoveResult> {
    if (typeof ref !== "string" || ref.trim().length === 0) return { removed: false };
    const credentials = await this.readCredentials();
    const target = findLocalVaultCredential(credentials, ref);
    if (!target) return { removed: false };
    const next = credentials.filter((credential) => credential.id !== target.id);
    await this.writeCredentials(next);
    await this.appendAudit({
      at: this.now(),
      action: "delete",
      credentialId: target.id,
      label: target.label,
    });
    return { removed: true, credential: target };
  }

  async use(input: unknown, context: LocalVaultUseContext = {}): Promise<LocalVaultUseOutcome> {
    const validated = validateVaultUseInput(input);
    if (!validated.ok) return { handled: true, content: formatVaultFailure(validated.error) };
    const request = validated.value;
    const origin = localVaultOriginForUrl(request.url);
    if (!origin) {
      return {
        handled: true,
        content: formatVaultFailure("Request URL origin could not be determined."),
      };
    }
    let credentials: LocalVaultCredential[];
    try {
      credentials = await this.readCredentials();
    } catch (error) {
      return {
        handled: true,
        content: formatVaultFailure(`Could not read the local vault: ${errorMessage(error)}`),
      };
    }
    const selection = selectLocalVaultCredential(credentials, request, origin);
    if (selection.kind === "fallback") return { handled: false };
    if (selection.kind === "error") {
      await this.appendAudit({
        at: this.now(),
        action: "error",
        ...(selection.credential !== undefined
          ? { credentialId: selection.credential.id, label: selection.credential.label }
          : {}),
        origin,
        method: request.method,
        purpose: truncate(request.purpose, 300),
        ok: false,
        error: truncate(selection.error, 300),
      });
      return { handled: true, content: formatVaultFailure(selection.error) };
    }

    const credential = selection.credential;
    const sessionID = typeof context.sessionID === "string" ? context.sessionID.trim() : "";
    const auditBase = {
      at: this.now(),
      credentialId: credential.id,
      label: credential.label,
      origin,
      method: request.method,
      purpose: truncate(request.purpose, 300),
      ...(sessionID.length > 0 ? { sessionID } : {}),
    };
    if (sessionID.length === 0) {
      await this.appendAudit({
        ...auditBase,
        action: "error",
        ok: false,
        error: "sessionID is required.",
      });
      return { handled: true, content: formatVaultFailure("sessionID is required.") };
    }
    if (typeof this.approve !== "function") {
      const message =
        "Local vault approval is unavailable in this OpenCode runtime (permission API missing). Use OpenCode Desktop with the Bots plugin enabled or update OpenCode.";
      await this.appendAudit({ ...auditBase, action: "error", ok: false, error: message });
      return { handled: true, content: formatVaultFailure(message) };
    }
    if (context.signal?.aborted) {
      const message = "Vault request aborted.";
      await this.appendAudit({ ...auditBase, action: "error", ok: false, error: message });
      return { handled: true, content: formatVaultFailure(message) };
    }

    let secret: string;
    try {
      const secretResult = await readLocalVaultSecret(credential.source, this.secretOptions());
      if (!secretResult.ok) {
        const message = truncate(
          `Could not resolve local vault secret for "${credential.label}": ${secretResult.error}`,
          VAULT_MAX_TOOL_ERROR_LENGTH,
        );
        await this.appendAudit({ ...auditBase, action: "error", ok: false, error: message.slice(0, 300) });
        return { handled: true, content: formatVaultFailure(message) };
      }
      secret = secretResult.secret;
    } catch (error) {
      const message = `Could not resolve local vault secret for "${credential.label}".`;
      await this.appendAudit({ ...auditBase, action: "error", ok: false, error: message });
      return { handled: true, content: formatVaultFailure(message) };
    }

    const previews = buildPreviews(request, secret, credential);
    const requestId = truncate(defaultRequestId(), 128);
    const approval: LocalVaultApproveInput = {
      sessionID,
      ...(typeof context.botId === "string" && context.botId.trim().length > 0
        ? { botId: context.botId.trim() }
        : {}),
      requestId,
      request,
      credential: credentialMetadata(credential),
      previews,
      ...(context.source !== undefined ? { source: context.source } : {}),
    };
    try {
      await this.approve(approval);
    } catch (error) {
      const rawMessage =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "";
      const redacted = redactLocalVaultText(rawMessage.trim(), secret, credential).trim();
      const message = truncate(
        redacted.length > 0 ? redacted : "Request was denied.",
        VAULT_MAX_TOOL_ERROR_LENGTH,
      );
      await this.appendAudit({
        ...auditBase,
        action: "deny",
        requestId,
        ok: false,
        error: message.slice(0, 300),
      });
      return { handled: true, content: JSON.stringify({ ok: false, error: message }) };
    }

    let execution: LocalVaultExecutionResult;
    try {
      execution = await executeLocalVaultRequest({
        request,
        credential,
        secret,
        ...(this.fetchImpl !== undefined ? { fetchImpl: this.fetchImpl } : {}),
        timeoutMs: this.timeoutMs,
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
      });
    } catch (error) {
      const message = truncate(
        redactLocalVaultText(errorMessage(error), secret, credential),
        VAULT_MAX_TOOL_ERROR_LENGTH,
      );
      execution = { ok: false, error: message };
    }

    if (execution.ok) {
      await this.markLastUsed(credential.id, this.now());
      await this.appendAudit({
        ...auditBase,
        action: "use",
        requestId,
        status: execution.status,
        ok: true,
      });
      return {
        handled: true,
        content: JSON.stringify({
          ok: true,
          status: execution.status,
          body: execution.body,
        }),
      };
    }
    const errorText = truncate(
      redactLocalVaultText(execution.error, secret, credential) || "Vault request failed.",
      VAULT_MAX_TOOL_ERROR_LENGTH,
    );
    await this.appendAudit({
      ...auditBase,
      action: "error",
      requestId,
      ok: false,
      error: errorText.slice(0, 300),
    });
    return { handled: true, content: JSON.stringify({ ok: false, error: errorText }) };
  }
}
