import { test } from "node:test";
import assert from "node:assert/strict";

import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { MemoryKV } from "./helpers.ts";
import {
  LOCAL_VAULT_AUDIT_KEY,
  LOCAL_VAULT_KEY,
  LOCAL_VAULT_MAX_AUDIT_ENTRIES,
  LOCAL_VAULT_MAX_CREDENTIALS,
  LOCAL_VAULT_PREVIEW_BODY_MAX,
  LOCAL_VAULT_PERMISSION_MESSAGE_MAX,
  LocalVault,
  buildLocalVaultPermissionMetadata,
  credentialMetadata,
  executeLocalVaultRequest,
  formatLocalVaultCredentialDetail,
  formatLocalVaultCredentialList,
  formatLocalVaultSource,
  formatVaultPermissionMessage,
  localVaultOriginForUrl,
  localVaultSecretTokens,
  normalizeLocalVaultCredential,
  normalizeLocalVaultCredentials,
  normalizeLocalVaultOrigin,
  readLocalVaultSecret,
  redactLocalVaultText,
  selectLocalVaultCredential,
  validateLocalVaultCredentialInput,
  validateLocalVaultOrigins,
  validateLocalVaultSource,
} from "../src/bot/vault-local.ts";
import type { LocalVaultApproveInput, LocalVaultCredential } from "../src/bot/vault-local.ts";
import { VAULT_MAX_RESPONSE_BODY_LENGTH, VAULT_MAX_TOOL_ERROR_LENGTH, validateVaultUseInput } from "../src/bot/vault.ts";
import type { VaultUseInput } from "../src/bot/vault.ts";

function validRequest(input: Record<string, unknown>): VaultUseInput {
  const result = validateVaultUseInput(input);
  if (!result.ok) throw new Error(`test input invalid: ${result.error}`);
  return result.value;
}

function makeCredential(overrides: Partial<LocalVaultCredential> = {}): LocalVaultCredential {
  const credential: LocalVaultCredential = {
    id: "lv_test",
    label: "Example API",
    kind: "bearer",
    origins: ["https://api.example.com"],
    source: { type: "env", name: "EXAMPLE_TOKEN" },
    createdAt: 1,
    updatedAt: 1,
  };
  return { ...credential, ...overrides };
}

function credentialInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    label: "Example API",
    kind: "bearer",
    origins: ["https://api.example.com"],
    source: { type: "env", name: "EXAMPLE_TOKEN" },
    ...overrides,
  };
}

function parseJson(content: string): Record<string, unknown> {
  const value = JSON.parse(content) as unknown;
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function mockFetch(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response,
): { fetchImpl: typeof fetch; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return await handler(url, requestInit);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// ----- origins -------------------------------------------------------------

test("local vault origin normalization and validation mirror the strict GUI grammar", () => {
  assert.equal(normalizeLocalVaultOrigin("HTTPS://API.Example.COM:443"), "https://api.example.com");
  assert.equal(normalizeLocalVaultOrigin("http://LOCALHOST:80"), "http://localhost");
  assert.equal(normalizeLocalVaultOrigin("  https://example.com:8443  "), "https://example.com:8443");
  assert.equal(normalizeLocalVaultOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.equal(normalizeLocalVaultOrigin("https://example.com:80"), "https://example.com:80");
  assert.equal(normalizeLocalVaultOrigin("http://example.com:443"), "http://example.com:443");
  assert.equal(normalizeLocalVaultOrigin("http://example.com"), "http://example.com");

  for (const bad of [
    "",
    "   ",
    "example.com",
    "ftp://example.com",
    "file:///etc/passwd",
    "https://example.com/",
    "https://example.com/path",
    "https://example.com?x=1",
    "https://example.com#frag",
    "https://*.example.com",
    "https://user@example.com",
    "https://user:pass@example.com",
    "https://example.com.",
    "https://example.com.:443",
    "http://[::1]:8080",
    "http://example.com:0",
    "http://example.com:65536",
    "http://example.com:99999",
    "http://example.com:abc",
    "http://example.com:",
    "http://example.com:80:90",
    "http://exa_mple.com",
    "http://example.com\\path",
    "http://exam\nple.com",
    `https://example.com/${"a".repeat(400)}`,
  ]) {
    assert.equal(normalizeLocalVaultOrigin(bad), null, `expected origin rejected: ${JSON.stringify(bad)}`);
  }

  assert.deepEqual(
    validateLocalVaultOrigins(["https://API.example.com:443", "https://api.example.com", "http://localhost:80"]),
    { ok: true, value: ["https://api.example.com", "http://localhost"] },
  );
  for (const bad of [undefined, "https://example.com", [], ["https://ok.example.com", "https://bad.example.com/path"]]) {
    assert.equal(validateLocalVaultOrigins(bad).ok, false, `expected origins rejected: ${JSON.stringify(bad)}`);
  }
  const many = Array.from({ length: 20 }, (_, index) => `https://h${index}.example.com`);
  assert.equal(validateLocalVaultOrigins(many).ok, true);
  const tooMany = Array.from({ length: 21 }, (_, index) => `https://h${index}.example.com`);
  assert.match(
    (validateLocalVaultOrigins(tooMany) as { ok: false; error: string }).error,
    /at most 20/,
  );
  assert.equal(localVaultOriginForUrl("https://API.Example.COM:443/x?y=1"), "https://api.example.com");
  assert.equal(localVaultOriginForUrl("http://localhost:3000/a"), "http://localhost:3000");
  assert.equal(localVaultOriginForUrl("ftp://example.com"), null);
});

// ----- credential metadata ------------------------------------------------

test("local vault credential validation normalizes metadata and rejects malformed input", () => {
  const valid = validateLocalVaultCredentialInput(
    credentialInput({
      label: "  Example API  ",
      origins: ["HTTPS://API.EXAMPLE.COM:443"],
      source: { type: "env", name: "  EXAMPLE_TOKEN  " },
    }),
  );
  assert.deepEqual(valid, {
    ok: true,
    value: {
      label: "Example API",
      kind: "bearer",
      origins: ["https://api.example.com"],
      source: { type: "env", name: "EXAMPLE_TOKEN" },
    },
  });

  assert.deepEqual(
    validateLocalVaultCredentialInput(
      credentialInput({ kind: "basic", username: " alice ", label: "Basic cred" }),
    ),
    {
      ok: true,
      value: {
        label: "Basic cred",
        kind: "basic",
        username: "alice",
        origins: ["https://api.example.com"],
        source: { type: "env", name: "EXAMPLE_TOKEN" },
      },
    },
  );
  assert.deepEqual(
    validateLocalVaultCredentialInput(
      credentialInput({
        kind: "header",
        headerName: "X-API-Key",
        label: "Header cred",
        origins: ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
        source: { type: "file", path: " ~/secrets/token " },
      }),
    ),
    {
      ok: true,
      value: {
        label: "Header cred",
        kind: "header",
        headerName: "X-API-Key",
        origins: ["http://127.0.0.1:8080"],
        source: { type: "file", path: "~/secrets/token" },
      },
    },
  );
  assert.deepEqual(
    validateLocalVaultCredentialInput(
      credentialInput({
        label: "Keyring cred",
        source: { type: "keyring", name: "api-key_1" },
      }),
    ),
    {
      ok: true,
      value: {
        label: "Keyring cred",
        kind: "bearer",
        origins: ["https://api.example.com"],
        source: { type: "keyring", name: "api-key_1" },
      },
    },
  );

  const reject = (input: unknown, pattern: RegExp): void => {
    const result = validateLocalVaultCredentialInput(input);
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(input)}`);
    if (!result.ok) assert.match(result.error, pattern);
  };
  reject(null, /credential must be an object/);
  reject({ ...credentialInput(), extra: true }, /unknown property "extra"/);
  reject(credentialInput({ label: "   " }), /label is required/);
  reject(credentialInput({ label: 1 }), /label is required/);
  reject(credentialInput({ label: "x".repeat(101) }), /label must be 100/);
  reject(credentialInput({ label: "bad\nlabel" }), /control characters/);
  reject(credentialInput({ kind: "oauth" }), /kind must be bearer, basic or header/);
  reject(credentialInput({ username: "alice" }), /username is only allowed for basic/);
  reject(credentialInput({ kind: "basic" }), /username is required for basic/);
  reject(credentialInput({ kind: "basic", username: "   " }), /username is required for basic/);
  reject(credentialInput({ kind: "basic", username: "x".repeat(201) }), /username must be 200/);
  reject(credentialInput({ headerName: "X-API-Key" }), /headerName is only allowed for header/);
  reject(credentialInput({ kind: "header" }), /headerName is required for header/);
  reject(credentialInput({ kind: "header", headerName: "Bad Header" }), /valid HTTP header name/);
  reject(credentialInput({ kind: "header", headerName: "x".repeat(65) }), /headerName must be 64/);
  for (const forbidden of ["Authorization", "COOKIE", "Host", "Content-Length", "__proto__", "constructor"]) {
    reject(credentialInput({ kind: "header", headerName: forbidden }), /not allowed/);
  }
  reject(credentialInput({ origins: [] }), /at least one allowed origin/);
  reject(credentialInput({ origins: ["https://api.example.com/path"] }), /exact origins only/);

  reject(credentialInput({ source: { type: "env", name: "1BAD" } }), /environment variable name/);
  reject(credentialInput({ source: { type: "env", name: "BAD-NAME" } }), /environment variable name/);
  reject(credentialInput({ source: { type: "env", name: "" } }), /environment variable name/);
  reject(credentialInput({ source: { type: "file", path: "   " } }), /file path is required/);
  reject(credentialInput({ source: { type: "file", path: "x".repeat(1001) } }), /file path must be 1000/);
  reject(credentialInput({ source: { type: "file", path: "bad\npath" } }), /control characters/);
  reject(credentialInput({ source: { type: "keyring", name: "bad/name" } }), /\[A-Za-z0-9\._-\]/);
  reject(credentialInput({ source: { type: "keyring", name: "" } }), /\[A-Za-z0-9\._-\]/);
  reject(credentialInput({ source: { type: "keyring", name: "x".repeat(65) } }), /\[A-Za-z0-9\._-\]/);
  reject(credentialInput({ source: { type: "vault", name: "x" } }), /source\.type must be/);
  reject(credentialInput({ source: { type: "env", name: "OK", extra: 1 } }), /unknown property "extra"/);

  // Stored normalization is defensive and bounded.
  const stored = normalizeLocalVaultCredential({
    id: "lv_abc123",
    label: "Stored",
    kind: "bearer",
    origins: ["https://api.example.com", "bad", "https://API.example.com"],
    source: { type: "env", name: "TOKEN" },
    createdAt: 10,
    updatedAt: 20,
    lastUsedAt: 30,
  });
  assert.ok(stored);
  assert.deepEqual(stored!.origins, ["https://api.example.com"]);
  assert.equal(stored!.lastUsedAt, 30);
  assert.equal(normalizeLocalVaultCredential({ ...stored, id: "bad" }), null);
  assert.equal(normalizeLocalVaultCredential({ ...stored, origins: [] }), null);
  assert.equal(normalizeLocalVaultCredential({ ...stored, source: { type: "env", name: "bad-name" } }), null);
  const metadata = credentialMetadata(stored!);
  assert.equal("source" in metadata, false);
  assert.deepEqual(metadata.origins, ["https://api.example.com"]);

  const entries = Array.from({ length: 60 }, (_, index) => ({
    id: `lv_${index}`,
    label: index % 2 === 0 ? `Label ${index}` : `label ${index}`,
    kind: "bearer",
    origins: ["https://api.example.com"],
    source: { type: "env", name: "TOKEN" },
    createdAt: 1,
    updatedAt: 1,
  }));
  const normalized = normalizeLocalVaultCredentials([
    ...entries,
    { ...entries[0], label: "duplicate id" },
    { invalid: true },
  ]);
  assert.equal(normalized.length, LOCAL_VAULT_MAX_CREDENTIALS);
  assert.equal(new Set(normalized.map((entry) => entry.label.toLowerCase())).size, normalized.length);

  assert.equal(formatLocalVaultSource({ type: "env", name: "TOKEN" }), "env:TOKEN");
  assert.equal(formatLocalVaultSource({ type: "file", path: "/tmp/tok" }), "file:/tmp/tok");
  assert.equal(formatLocalVaultSource({ type: "keyring", name: "tok" }), "keyring:tok");
  assert.equal(validateLocalVaultSource({ type: "keyring", name: "ok" }).ok, true);
});

// ----- metadata store / commands ------------------------------------------

test("LocalVault adds, lists, upserts, shows, removes and audits metadata without secrets", async () => {
  const kv = new MemoryKV();
  let now = 1000;
  let idSeq = 0;
  const vault = new LocalVault({
    storage: kv,
    now: () => now,
    env: { TOKEN: "super-secret-value" },
    idGenerator: () => `lv_test_${++idSeq}`,
  });

  const added = await vault.addCredential(
    credentialInput({ source: { type: "env", name: "TOKEN" } }),
  );
  assert.equal(added.ok, true);
  if (!added.ok) return;
  assert.equal(added.created, true);
  assert.equal(added.warning, undefined);
  assert.equal(added.credential.id, "lv_test_1");
  assert.equal(added.credential.createdAt, 1000);
  assert.equal(added.credential.updatedAt, 1000);
  assert.deepEqual(added.credential.origins, ["https://api.example.com"]);

  // The stored KV contains metadata only, never the secret value.
  const storedJson = JSON.stringify([...kv.data.entries()]);
  assert.ok(!storedJson.includes("super-secret-value"));
  const storedCredentials = (await kv.get(LOCAL_VAULT_KEY)) as Array<Record<string, unknown>>;
  assert.equal(storedCredentials.length, 1);
  assert.deepEqual(storedCredentials[0].source, { type: "env", name: "TOKEN" });

  const listed = await vault.listCredentials();
  assert.equal(listed.length, 1);
  const listText = formatLocalVaultCredentialList(listed);
  assert.match(listText, /Local vault credentials \(1\):/);
  assert.match(listText, /lv_test_1 Example API \[bearer\]/);
  assert.match(listText, /origins: https:\/\/api\.example\.com/);
  assert.match(listText, /source: env:TOKEN/);
  assert.match(listText, /last used: never/);
  assert.ok(!listText.includes("super-secret-value"));

  const detail = formatLocalVaultCredentialDetail(listed[0]);
  assert.match(detail, /Local vault credential lv_test_1/);
  assert.match(detail, /Auth: bearer/);
  assert.match(detail, /Source: env:TOKEN/);
  assert.ok(!detail.includes("super-secret-value"));

  assert.equal((await vault.showCredential("lv_test_1"))?.label, "Example API");
  assert.equal((await vault.showCredential(" example api "))?.id, "lv_test_1");
  assert.equal(await vault.showCredential("missing"), null);
  assert.equal(await vault.showCredential(""), null);

  // Upsert by label (case-insensitive) keeps id/createdAt and updates fields.
  now = 2000;
  const updated = await vault.addCredential(
    credentialInput({
      label: "EXAMPLE api",
      kind: "basic",
      username: "alice",
      origins: ["https://other.example.com"],
      source: { type: "env", name: "TOKEN" },
    }),
  );
  assert.equal(updated.ok, true);
  if (!updated.ok) return;
  assert.equal(updated.created, false);
  assert.equal(updated.credential.id, "lv_test_1");
  assert.equal(updated.credential.createdAt, 1000);
  assert.equal(updated.credential.updatedAt, 2000);
  assert.equal(updated.credential.kind, "basic");
  assert.equal(updated.credential.username, "alice");
  assert.equal((await vault.listCredentials()).length, 1);

  // Missing env source still saves metadata with a clear non-secret warning.
  const warned = await vault.addCredential(
    credentialInput({ label: "Missing secret", kind: "header", headerName: "X-API-Key", source: { type: "env", name: "MISSING_TOKEN" } }),
  );
  assert.equal(warned.ok, true);
  if (!warned.ok) return;
  assert.equal(warned.created, true);
  assert.match(warned.warning ?? "", /^Warning: secret source is not ready yet/);
  assert.match(warned.warning ?? "", /set environment variable MISSING_TOKEN/);
  assert.ok(!(warned.warning ?? "").includes("super-secret-value"));

  // Invalid input is rejected without writing.
  const beforeInvalid = JSON.stringify(await kv.get(LOCAL_VAULT_KEY));
  const invalid = await vault.addCredential(credentialInput({ kind: "bogus" }));
  assert.equal(invalid.ok, false);
  assert.equal(JSON.stringify(await kv.get(LOCAL_VAULT_KEY)), beforeInvalid);

  // Remove by label and by id.
  const removed = await vault.removeCredential("EXAMPLE API");
  assert.equal(removed.removed, true);
  assert.equal(removed.credential?.id, "lv_test_1");
  assert.equal((await vault.removeCredential("lv_test_1")).removed, false);
  assert.equal((await vault.removeCredential("   ")).removed, false);
  assert.equal((await vault.listCredentials()).length, 1);

  // Audit entries are bounded, non-secret and contain no query/body/headers.
  const audit = (await kv.get(LOCAL_VAULT_AUDIT_KEY)) as Array<Record<string, unknown>>;
  assert.ok(audit.length >= 4);
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ["create", "update", "create", "delete"],
  );
  assert.ok(!JSON.stringify(audit).includes("super-secret-value"));
  for (const entry of audit) {
    assert.equal(entry.body, undefined);
    assert.equal(entry.headers, undefined);
    assert.equal(entry.url, undefined);
  }

  // Empty list help text.
  const emptyVault = new LocalVault({ storage: new MemoryKV(), env: {} });
  assert.match(formatLocalVaultCredentialList(await emptyVault.listCredentials()), /Local vault is empty/);
});

test("LocalVault caps credentials at 50 and bounds audit entries", async () => {
  const kv = new MemoryKV();
  let idSeq = 0;
  let now = 1;
  const vault = new LocalVault({
    storage: kv,
    now: () => now++,
    env: { TOKEN: "secret-token" },
    idGenerator: () => `lv_cap_${++idSeq}`,
  });
  for (let index = 0; index < LOCAL_VAULT_MAX_CREDENTIALS; index += 1) {
    const result = await vault.addCredential(credentialInput({ label: `Cred ${index}` }));
    assert.equal(result.ok, true);
  }
  const overflow = await vault.addCredential(credentialInput({ label: "Overflow" }));
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.match(overflow.error, /at most 50/);
  assert.equal((await vault.listCredentials()).length, LOCAL_VAULT_MAX_CREDENTIALS);

  // Updating an existing credential at the cap still works.
  const updateAtCap = await vault.addCredential(
    credentialInput({ label: "cred 0", origins: ["https://updated.example.com"] }),
  );
  assert.equal(updateAtCap.ok, true);
  if (updateAtCap.ok) {
    assert.equal(updateAtCap.created, false);
    assert.deepEqual(updateAtCap.credential.origins, ["https://updated.example.com"]);
  }

  // Keep upserting to grow past the audit cap.
  for (let index = 0; index < LOCAL_VAULT_MAX_AUDIT_ENTRIES + 20; index += 1) {
    const result = await vault.addCredential(credentialInput({ label: "cred 0" }));
    assert.equal(result.ok, true);
  }
  const audit = (await kv.get(LOCAL_VAULT_AUDIT_KEY)) as unknown[];
  assert.equal(audit.length, LOCAL_VAULT_MAX_AUDIT_ENTRIES);
  assert.ok(!JSON.stringify(audit).includes("secret-token"));
});

// ----- secret resolution ---------------------------------------------------

test("env secret resolution fails closed without leaking secret values", async () => {
  assert.deepEqual(await readLocalVaultSecret({ type: "env", name: "TOKEN" }, { env: { TOKEN: "value" } }), {
    ok: true,
    secret: "value",
  });
  for (const [env, pattern] of [
    [{}, /is not set/],
    [{ TOKEN: "" }, /empty or whitespace/],
    [{ TOKEN: "   \t" }, /empty or whitespace/],
    [{ TOKEN: "a".repeat(2561) }, /2560 UTF-8 bytes/],
    [{ TOKEN: "é".repeat(1281) }, /2560 UTF-8 bytes/],
    [{ TOKEN: "line1\nline2" }, /control characters/],
  ] as Array<[Record<string, string>, RegExp]>) {
    const result = await readLocalVaultSecret({ type: "env", name: "TOKEN" }, { env });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
    assert.ok(!JSON.stringify(result).includes("line1\nline2"));
  }
  const multibyte = "é".repeat(1280);
  assert.equal((await readLocalVaultSecret({ type: "env", name: "TOKEN" }, { env: { TOKEN: multibyte } })).ok, true);
  const invalid = await readLocalVaultSecret(null);
  assert.equal(invalid.ok, false);
});

test("file secret resolution enforces regular file, owner, 0600/0400 perms, size, UTF-8 and ~ expansion", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "vault-local-file-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const good = path.join(dir, "token");
  await writeFile(good, "file-secret\n", { mode: 0o600 });
  await chmod(good, 0o600);
  assert.deepEqual(
    await readLocalVaultSecret({ type: "file", path: good }, { platform: "linux" }),
    { ok: true, secret: "file-secret" },
  );

  const crlf = path.join(dir, "crlf");
  await writeFile(crlf, "crlf-secret\r\n", { mode: 0o600 });
  assert.deepEqual(
    await readLocalVaultSecret({ type: "file", path: crlf }, { platform: "linux" }),
    { ok: true, secret: "crlf-secret" },
  );

  const sensitive = "s3cr3t-file-value";
  const open = path.join(dir, "open");
  await writeFile(open, sensitive, { mode: 0o644 });
  await chmod(open, 0o644);
  const openResult = await readLocalVaultSecret({ type: "file", path: open }, { platform: "linux" });
  assert.equal(openResult.ok, false);
  if (!openResult.ok) assert.match(openResult.error, /permissions are too open/);
  assert.ok(!JSON.stringify(openResult).includes(sensitive));

  await chmod(open, 0o400);
  assert.equal((await readLocalVaultSecret({ type: "file", path: open }, { platform: "linux" })).ok, true);

  const ownerMismatch = await readLocalVaultSecret(
    { type: "file", path: good },
    { platform: "linux", getuid: () => 999_999 },
  );
  assert.equal(ownerMismatch.ok, false);
  if (!ownerMismatch.ok) assert.match(ownerMismatch.error, /owned by the current user/);

  const missing = await readLocalVaultSecret({ type: "file", path: path.join(dir, "missing") });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.error, /not found/);

  const directory = await readLocalVaultSecret({ type: "file", path: dir });
  assert.equal(directory.ok, false);
  if (!directory.ok) assert.match(directory.error, /regular file/);

  const link = path.join(dir, "link");
  await symlink(good, link);
  const symlinkResult = await readLocalVaultSecret({ type: "file", path: link });
  assert.equal(symlinkResult.ok, false);
  if (!symlinkResult.ok) assert.match(symlinkResult.error, /symlink|regular file/);

  const empty = path.join(dir, "empty");
  await writeFile(empty, "", { mode: 0o600 });
  const emptyResult = await readLocalVaultSecret({ type: "file", path: empty });
  assert.equal(emptyResult.ok, false);
  if (!emptyResult.ok) assert.match(emptyResult.error, /empty/);

  const whitespace = path.join(dir, "spaces");
  await writeFile(whitespace, "  \n\t\n", { mode: 0o600 });
  const whitespaceResult = await readLocalVaultSecret({ type: "file", path: whitespace });
  assert.equal(whitespaceResult.ok, false);
  if (!whitespaceResult.ok) assert.match(whitespaceResult.error, /empty or whitespace/);

  const huge = path.join(dir, "huge");
  await writeFile(huge, "a".repeat(4_097), { mode: 0o600 });
  const hugeResult = await readLocalVaultSecret({ type: "file", path: huge });
  assert.equal(hugeResult.ok, false);
  if (!hugeResult.ok) assert.match(hugeResult.error, /4096 bytes or smaller/);

  const overSecret = path.join(dir, "over");
  await writeFile(overSecret, "b".repeat(2_561), { mode: 0o600 });
  const overResult = await readLocalVaultSecret({ type: "file", path: overSecret });
  assert.equal(overResult.ok, false);
  if (!overResult.ok) assert.match(overResult.error, /2560 UTF-8 bytes/);

  const invalidUtf8 = path.join(dir, "binary");
  await writeFile(invalidUtf8, Buffer.from([0xff, 0xfe, 0xfd]), { mode: 0o600 });
  const invalidResult = await readLocalVaultSecret({ type: "file", path: invalidUtf8 });
  assert.equal(invalidResult.ok, false);
  if (!invalidResult.ok) assert.match(invalidResult.error, /UTF-8/);

  const nested = path.join(dir, "nested");
  await mkdir(nested, { mode: 0o700 });
  const homeSecret = path.join(nested, "home-token");
  await writeFile(homeSecret, "home-secret", { mode: 0o600 });
  assert.deepEqual(
    await readLocalVaultSecret(
      { type: "file", path: "~/nested/home-token" },
      { homeDir: dir, platform: "linux" },
    ),
    { ok: true, secret: "home-secret" },
  );

  // Windows skips POSIX owner/mode checks.
  assert.equal(
    (await readLocalVaultSecret({ type: "file", path: open }, { platform: "win32" })).ok,
    true,
  );
});

test("keyring secret resolution uses secret-tool lookup with injected runner and fails closed on non-Linux", async () => {
  const calls: Array<{ command: string; args: string[]; options?: { timeoutMs?: number } }> = [];
  const runner = async (command: string, args: string[], options?: { timeoutMs?: number }) => {
    calls.push({ command, args, ...(options !== undefined ? { options } : {}) });
    return { stdout: "keyring-secret\n" };
  };
  const resolved = await readLocalVaultSecret(
    { type: "keyring", name: "my-token" },
    { platform: "linux", runCommand: runner },
  );
  assert.deepEqual(resolved, { ok: true, secret: "keyring-secret" });
  assert.deepEqual(calls[0], {
    command: "secret-tool",
    args: ["lookup", "service", "opencode-bot", "username", "my-token"],
    options: { timeoutMs: 5000 },
  });

  const crlf = await readLocalVaultSecret(
    { type: "keyring", name: "my-token" },
    { platform: "linux", runCommand: async () => ({ stdout: "value\r\n" }) },
  );
  assert.deepEqual(crlf, { ok: true, secret: "value" });

  for (const [stdout, pattern] of [
    ["", /empty or whitespace/],
    ["   \n", /empty or whitespace/],
    ["z".repeat(2_561), /2560 UTF-8 bytes/],
  ] as Array<[string, RegExp]>) {
    const result = await readLocalVaultSecret(
      { type: "keyring", name: "my-token" },
      { platform: "linux", runCommand: async () => ({ stdout }) },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
    assert.ok(!JSON.stringify(result).includes("z".repeat(50)));
  }

  const missingBinary = await readLocalVaultSecret(
    { type: "keyring", name: "my-token" },
    {
      platform: "linux",
      runCommand: async () => {
        const error = new Error("spawn secret-tool ENOENT") as Error & { code?: string };
        error.code = "ENOENT";
        throw error;
      },
    },
  );
  assert.equal(missingBinary.ok, false);
  if (!missingBinary.ok) assert.match(missingBinary.error, /not installed or not in PATH/);

  const failed = await readLocalVaultSecret(
    { type: "keyring", name: "my-token" },
    { platform: "linux", runCommand: async () => Promise.reject(new Error("dbus locked")) },
  );
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.match(failed.error, /secret-tool/);
    assert.ok(!failed.error.includes("dbus locked"));
  }

  let called = false;
  const nonLinux = await readLocalVaultSecret(
    { type: "keyring", name: "my-token" },
    {
      platform: "darwin",
      runCommand: async () => {
        called = true;
        return { stdout: "nope" };
      },
    },
  );
  assert.equal(nonLinux.ok, false);
  assert.equal(called, false);
  if (!nonLinux.ok) assert.match(nonLinux.error, /only supported on Linux.*env:.*file:/);
});

// ----- selection ------------------------------------------------------------

test("local vault selection handles fallback, hints, ambiguous origins and disallowed hints", () => {
  const one = makeCredential({ id: "lv_one", label: "One" });
  const two = makeCredential({
    id: "lv_two",
    label: "Two",
    kind: "basic",
    username: "alice",
    origins: ["https://api.example.com"],
  });
  const other = makeCredential({
    id: "lv_other",
    label: "Other Origin",
    origins: ["https://other.example.com"],
  });
  const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "Read items" });

  assert.equal(selectLocalVaultCredential([], request).kind, "fallback");
  assert.equal(selectLocalVaultCredential([other], request).kind, "fallback");

  const single = selectLocalVaultCredential([one, other], request);
  assert.equal(single.kind, "selected");
  if (single.kind === "selected") assert.equal(single.credential.id, "lv_one");

  const ambiguous = selectLocalVaultCredential([one, two, other], request);
  assert.equal(ambiguous.kind, "error");
  if (ambiguous.kind === "error") {
    assert.match(ambiguous.error, /Multiple local vault credentials/);
    assert.match(ambiguous.error, /One, Two/);
    assert.match(ambiguous.error, /credential hint/);
  }

  const byId = selectLocalVaultCredential(
    [one, two, other],
    validRequest({ url: "https://api.example.com/v1/items", purpose: "x", credential: "LV_TWO" }),
  );
  assert.equal(byId.kind, "selected");
  if (byId.kind === "selected") assert.equal(byId.credential.id, "lv_two");
  const byExactId = selectLocalVaultCredential(
    [one, two, other],
    validRequest({ url: "https://api.example.com/v1/items", purpose: "x", credential: "lv_two" }),
  );
  assert.equal(byExactId.kind, "selected");
  if (byExactId.kind === "selected") assert.equal(byExactId.credential.id, "lv_two");

  const byLabel = selectLocalVaultCredential(
    [one, two, other],
    validRequest({ url: "https://api.example.com/v1/items", purpose: "x", credential: " tWo " }),
  );
  assert.equal(byLabel.kind, "selected");
  if (byLabel.kind === "selected") assert.equal(byLabel.credential.id, "lv_two");

  const unknownHint = selectLocalVaultCredential(
    [one, two],
    validRequest({ url: "https://api.example.com/v1/items", purpose: "x", credential: "Desktop Cred" }),
  );
  assert.equal(unknownHint.kind, "fallback");

  const disallowed = selectLocalVaultCredential(
    [one, two, other],
    validRequest({ url: "https://api.example.com/v1/items", purpose: "x", credential: "Other Origin" }),
  );
  assert.equal(disallowed.kind, "error");
  if (disallowed.kind === "error") {
    assert.match(disallowed.error, /credential "Other Origin" is not allowed for origin https:\/\/api\.example\.com/);
    assert.equal(disallowed.credential?.id, "lv_other");
  }
});

// ----- executor -------------------------------------------------------------

test("executeLocalVaultRequest injects bearer/basic/header auth and enforces exact origins", async () => {
  const secret = "s3cr3t";
  const baseCredential = makeCredential();
  {
    const request = validRequest({
      url: "https://api.example.com/v1/items?x=1",
      method: "GET",
      headers: { "X-Other": "1" },
      body: "ignored-get-body",
      purpose: "Read",
    });
    const { fetchImpl, calls } = mockFetch(() => new Response("ok-body", { status: 200 }));
    const result = await executeLocalVaultRequest({
      request,
      credential: baseCredential,
      secret,
      fetchImpl,
    });
    assert.deepEqual(result, { ok: true, status: 200, body: "ok-body" });
    assert.deepEqual(Object.keys(result).sort(), ["body", "ok", "status"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.example.com/v1/items?x=1");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.redirect, "manual");
    assert.equal(calls[0].init.body, undefined);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${secret}`);
    assert.equal(headers["X-Other"], "1");
  }

  // Basic auth uses UTF-8 base64 of username:secret and only sends body for non-GET/HEAD.
  {
    const credential = makeCredential({
      id: "lv_basic",
      kind: "basic",
      username: "usér name",
    });
    const request = validRequest({
      url: "https://api.example.com/v1/items",
      method: "POST",
      body: '{"name":"widget"}',
      purpose: "Create",
    });
    const { fetchImpl, calls } = mockFetch(() => new Response("created", { status: 201 }));
    const result = await executeLocalVaultRequest({
      request,
      credential,
      secret: "päss",
      fetchImpl,
    });
    assert.equal(result.ok, true);
    const headers = calls[0].init.headers as Record<string, string>;
    const expected = Buffer.from("usér name:päss", "utf8").toString("base64");
    assert.equal(headers.Authorization, `Basic ${expected}`);
    assert.equal(calls[0].init.body, '{"name":"widget"}');
  }
  {
    const credential = makeCredential({ id: "lv_head", kind: "basic", username: "user" });
    const request = validRequest({
      url: "https://api.example.com/v1/items",
      method: "HEAD",
      body: "ignored",
      purpose: "Head",
    });
    const { fetchImpl, calls } = mockFetch(() => new Response(null, { status: 204 }));
    await executeLocalVaultRequest({ request, credential, secret: "x", fetchImpl });
    assert.equal(calls[0].init.body, undefined);
  }

  // Header auth replaces a case-insensitive model duplicate.
  {
    const credential = makeCredential({
      id: "lv_header",
      kind: "header",
      headerName: "X-API-Key",
    });
    const request = validRequest({
      url: "https://api.example.com/v1/items",
      method: "PUT",
      headers: { "x-api-key": "model-value", "X-Other": "1" },
      body: "payload",
      purpose: "Update",
    });
    const { fetchImpl, calls } = mockFetch(() => new Response("updated", { status: 200 }));
    await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    const headers = calls[0].init.headers as Record<string, string>;
    const keyNames = Object.keys(headers).filter((name) => name.toLowerCase() === "x-api-key");
    assert.deepEqual(keyNames, ["X-API-Key"]);
    assert.equal(headers["X-API-Key"], secret);
    assert.equal(headers["X-Other"], "1");
    assert.equal(calls[0].init.body, "payload");
  }

  // Exact origin mismatch is refused before any request.
  {
    const credential = makeCredential({ origins: ["https://other.example.com"] });
    const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "x" });
    const { fetchImpl, calls } = mockFetch(() => new Response("nope"));
    const result = await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /not allowed for the request origin/);
    assert.equal(calls.length, 0);
  }
  {
    const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "x" });
    const result = await executeLocalVaultRequest({
      request,
      credential: baseCredential,
      secret: "",
      fetchImpl: (async () => new Response("nope")) as typeof fetch,
    });
    assert.equal(result.ok, false);
  }
});

test("executeLocalVaultRequest refuses redirects, caps streamed bodies, redacts secrets and maps failures", async () => {
  const credential = makeCredential({ id: "lv_basic", kind: "basic", username: "user" });
  const secret = 'sec"ret\\token';

  // Redirects are refused (manual), never followed, and never leak Location.
  {
    const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "Redirect" });
    const { fetchImpl, calls } = mockFetch(
      () =>
        new Response("moved", {
          status: 302,
          headers: { Location: "https://evil.example/steal" },
        }),
    );
    const result = await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /redirect \(302\) is not allowed/);
      assert.ok(!result.error.includes("evil.example"));
    }
    assert.equal(calls[0].init.redirect, "manual");
  }

  // Large streamed response is capped without draining all chunks.
  {
    const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "Big" });
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 1_000) {
          controller.close();
          return;
        }
        controller.enqueue(new TextEncoder().encode("a".repeat(1_000)));
      },
      cancel() {
        cancelled = true;
      },
    });
    const { fetchImpl } = mockFetch(() => new Response(stream, { status: 200 }));
    const result = await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.body.length, VAULT_MAX_RESPONSE_BODY_LENGTH);
      assert.ok(result.body.endsWith("…"));
    }
    assert.equal(cancelled, true);
    assert.ok(pulls < 60, `expected early cancellation, pulled ${pulls} chunks`);
  }

  // Redaction covers raw secret, JSON-escaped secret, Bearer and Basic tokens.
  {
    const request = validRequest({
      url: "https://api.example.com/v1/items",
      method: "POST",
      body: "{}",
      purpose: "Echo",
    });
    const escaped = JSON.stringify(secret).slice(1, -1);
    const basic = Buffer.from(`user:${secret}`, "utf8").toString("base64");
    const echo = `raw=${secret} escaped=${escaped} bearer=Bearer ${secret} basic=${basic} header=Basic ${basic}`;
    const { fetchImpl } = mockFetch(() => new Response(echo, { status: 200 }));
    const result = await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.ok(!result.body.includes(secret));
      assert.ok(!result.body.includes(escaped));
      assert.ok(!result.body.includes(basic));
      assert.ok(!result.body.includes("Bearer "));
      assert.ok(result.body.includes("[redacted]"));
    }
    for (const token of localVaultSecretTokens(secret, credential)) {
      assert.ok(!JSON.stringify(result).includes(token));
    }
    assert.equal(redactLocalVaultText(`x ${secret} y`, secret, credential), "x [redacted] y");
  }

  // Network errors are generic and do not include URLs/secrets; errno codes are kept.
  {
    const request = validRequest({ url: "https://api.example.com/v1/items?secret=query", purpose: "Fail" });
    const { fetchImpl } = mockFetch(() => Promise.reject(new Error(`boom ${secret} https://api.example.com`)));
    const result = await executeLocalVaultRequest({ request, credential, secret, fetchImpl });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "HTTP request failed.");
      assert.ok(!result.error.includes(secret));
      assert.ok(!result.error.includes("api.example.com"));
    }
    const { fetchImpl: codedFetch } = mockFetch(() =>
      Promise.reject(Object.assign(new Error("connect"), { cause: { code: "ECONNREFUSED" } })),
    );
    const coded = await executeLocalVaultRequest({ request, credential, secret, fetchImpl: codedFetch });
    assert.equal(coded.ok, false);
    if (!coded.ok) assert.equal(coded.error, "HTTP request failed (ECONNREFUSED).");
  }
});

test("executeLocalVaultRequest enforces timeout and caller abort even if fetch ignores signals", async () => {
  const credential = makeCredential();
  const request = validRequest({ url: "https://api.example.com/v1/items", purpose: "Slow" });

  // fetchImpl that rejects on abort.
  {
    const fetchImpl = (async (_url: string, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
          once: true,
        });
      })) as typeof fetch;
    const result = await executeLocalVaultRequest({
      request,
      credential,
      secret: "x",
      fetchImpl,
      timeoutMs: 15,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /timed out after 15ms/);
  }

  // fetchImpl that ignores abort entirely still times out via the race.
  {
    const fetchImpl = (async () => await new Promise<Response>(() => {})) as typeof fetch;
    const started = Date.now();
    const result = await executeLocalVaultRequest({
      request,
      credential,
      secret: "x",
      fetchImpl,
      timeoutMs: 20,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /timed out after 20ms/);
    assert.ok(Date.now() - started < 1_000);
  }

  // Caller abort while fetch is pending.
  {
    const controller = new AbortController();
    const fetchImpl = (async (_url: string, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      })) as typeof fetch;
    const pending = executeLocalVaultRequest({
      request,
      credential,
      secret: "x",
      fetchImpl,
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    const result = await pending;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error, "Vault request aborted.");
  }

  // Pre-aborted caller signal never calls fetch.
  {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    const result = await executeLocalVaultRequest({
      request,
      credential,
      secret: "x",
      fetchImpl: (async () => {
        called = true;
        return new Response("nope");
      }) as typeof fetch,
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    assert.equal(called, false);
    if (!result.ok) assert.equal(result.error, "Vault request aborted.");
  }
});

// ----- LocalVault approval and use flow ------------------------------------

test("LocalVault.use prepares sanitized previews/metadata, approves, executes and redacts", async () => {
  const kv = new MemoryKV();
  const env = { TOKEN: "approval-secret" };
  const approvals: LocalVaultApproveInput[] = [];
  let now = 5_000;
  const { fetchImpl, calls } = mockFetch((_url, init) => {
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer approval-secret");
    return new Response('{"ok":true,"echo":"approval-secret"}', { status: 200 });
  });
  const vault = new LocalVault({
    storage: kv,
    env,
    now: () => now,
    fetchImpl,
    idGenerator: () => "lv_flow_1",
    approve: async (input) => {
      approvals.push(input);
    },
  });
  const added = await vault.addCredential(
    credentialInput({
      label: "Flow API",
      origins: ["https://api.example.com"],
      source: { type: "env", name: "TOKEN" },
    }),
  );
  assert.equal(added.ok, true);
  now = 6_000;

  const result = await vault.use(
    {
      url: "https://api.example.com/v1/items?x=1",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace": "abc" },
      body: '{"name":"widget"}',
      purpose: "Create a widget",
      credential: "Flow API",
    },
    { sessionID: "ses_1", botId: "b_1", source: { type: "tool", messageID: "msg_1", id: "call_1" } },
  );
  assert.equal(result.handled, true);
  if (!result.handled) return;
  assert.deepEqual(parseJson(result.content), {
    ok: true,
    status: 200,
    body: '{"ok":true,"echo":"[redacted]"}',
  });
  assert.ok(!result.content.includes("approval-secret"));
  assert.equal(calls.length, 1);

  assert.equal(approvals.length, 1);
  const approval = approvals[0];
  assert.equal(approval.sessionID, "ses_1");
  assert.equal(approval.botId, "b_1");
  assert.match(approval.requestId, /^lvreq_/);
  assert.equal(approval.request.url, "https://api.example.com/v1/items?x=1");
  assert.equal(approval.request.method, "POST");
  assert.equal("source" in approval.credential, false);
  assert.equal(approval.credential.label, "Flow API");
  assert.equal(approval.credential.kind, "bearer");
  assert.deepEqual(approval.credential.origins, ["https://api.example.com"]);
  assert.deepEqual(approval.previews.headers, {
    "Content-Type": "application/json",
    "X-Trace": "abc",
  });
  assert.equal(approval.previews.body, '{"name":"widget"}');
  assert.deepEqual(approval.source, { type: "tool", messageID: "msg_1", id: "call_1" });
  const approvalJson = JSON.stringify(approval);
  assert.ok(!approvalJson.includes("approval-secret"));
  assert.ok(!approvalJson.includes("env:"));
  assert.ok(!approvalJson.includes("TOKEN"));

  const metadata = buildLocalVaultPermissionMetadata(approval);
  assert.deepEqual(Object.keys(metadata).sort(), [
    "bodyPreview",
    "credential",
    "credentialKind",
    "headersPreview",
    "method",
    "origins",
    "purpose",
    "requestId",
    "url",
  ]);
  assert.equal(metadata.credential, "Flow API");
  assert.equal(metadata.credentialKind, "bearer");
  assert.deepEqual(metadata.origins, ["https://api.example.com"]);
  assert.equal("source" in metadata, false);
  const metadataJson = JSON.stringify(metadata);
  assert.ok(!metadataJson.includes("approval-secret"));
  assert.ok(!metadataJson.includes("env:"));
  assert.ok(!metadataJson.includes("TOKEN"));

  const message = formatVaultPermissionMessage(metadata);
  assert.match(message, /Local vault request: POST https:\/\/api\.example\.com\/v1\/items\?x=1/);
  assert.match(message, /Purpose: Create a widget/);
  assert.match(message, /Credential: Flow API \(bearer, local vault\)/);
  assert.match(message, /Allowed origins: https:\/\/api\.example\.com/);
  assert.match(message, /Headers preview: .*Content-Type/);
  assert.match(message, /Body preview: .*"name":"widget"/);
  assert.match(message, /credential secret is never shown to the model/);
  assert.ok(!message.includes("approval-secret"));
  assert.ok(!message.includes("env:"));
  assert.ok(!message.includes("TOKEN"));
  assert.ok(message.length <= LOCAL_VAULT_PERMISSION_MESSAGE_MAX);
  assert.match(formatVaultPermissionMessage(null), /never shown to the model/);

  // lastUsedAt is updated in metadata and the audit records the use but no secrets/query/body/headers.
  const after = await vault.listCredentials();
  assert.equal(after[0].lastUsedAt, 6_000);
  const audit = (await kv.get(LOCAL_VAULT_AUDIT_KEY)) as Array<Record<string, unknown>>;
  const useEntry = audit.at(-1);
  assert.ok(useEntry);
  assert.equal(useEntry!.action, "use");
  assert.equal(useEntry!.status, 200);
  assert.equal(useEntry!.ok, true);
  assert.equal(useEntry!.origin, "https://api.example.com");
  assert.equal(useEntry!.method, "POST");
  assert.equal(useEntry!.purpose, "Create a widget");
  assert.equal(useEntry!.requestId, approval.requestId);
  assert.equal(useEntry!.sessionID, "ses_1");
  assert.equal(useEntry!.body, undefined);
  assert.equal(useEntry!.headers, undefined);
  assert.equal(useEntry!.url, undefined);
  const auditJson = JSON.stringify(audit);
  assert.ok(!auditJson.includes("approval-secret"));
  assert.ok(!auditJson.includes("x=1"));
  assert.ok(!auditJson.includes('{"name"'));
  assert.ok(!auditJson.includes("Content-Type"));
});

test("LocalVault.use redacts secrets from previews and permission metadata even if echoed in input", async () => {
  const secret = 'p"q\\r';
  const env = { EXAMPLE_TOKEN: secret };
  const approvals: LocalVaultApproveInput[] = [];
  const vault = new LocalVault({
    storage: new MemoryKV(),
    env,
    idGenerator: () => "lv_preview_1",
    fetchImpl: (async () => new Response("ok", { status: 200 })) as typeof fetch,
    approve: async (input) => {
      approvals.push(input);
    },
  });
  await vault.addCredential(credentialInput({ label: "Preview API", origins: ["https://api.example.com"] }));
  const result = await vault.use(
    {
      url: "https://api.example.com/v1/items",
      method: "POST",
      headers: { "X-Note": `pre-${secret}-post`, "X-Long": "x".repeat(500) },
      body: `body has ${secret} inside ${"b".repeat(1_000)}`,
      purpose: "Preview check",
    },
    { sessionID: "ses_1" },
  );
  assert.equal(result.handled, true);
  assert.equal(approvals.length, 1);
  const approval = approvals[0];
  const previewText = JSON.stringify(approval.previews);
  assert.ok(!previewText.includes(secret));
  assert.ok(!previewText.includes(JSON.stringify(secret).slice(1, -1)));
  assert.ok(previewText.includes("[redacted]"));
  assert.ok((approval.previews.body ?? "").length <= LOCAL_VAULT_PREVIEW_BODY_MAX);
  assert.ok((approval.previews.headers?.["X-Long"] ?? "").length <= 200);
  const metadata = buildLocalVaultPermissionMetadata(approval);
  const metadataText = JSON.stringify(metadata);
  assert.ok(!metadataText.includes(secret));
  assert.ok(!metadataText.includes("env:"));
  assert.ok(!metadataText.includes("TOKEN"));
  const message = formatVaultPermissionMessage(metadata);
  assert.ok(!message.includes(secret));
  assert.match(message, /never shown to the model/);
});

test("LocalVault.use handles denial, error caps, missing approval API, fallback and selection errors", async () => {
  const invalidOutcome = await new LocalVault({ storage: new MemoryKV() }).use({ url: "ftp://bad", purpose: "x" });
  assert.equal(invalidOutcome.handled, true);
  if (invalidOutcome.handled) {
    assert.equal(parseJson(invalidOutcome.content).error, "url must use http or https.");
  }

  // Empty local store falls back to the Desktop path.
  const emptyVault = new LocalVault({
    storage: new MemoryKV(),
    env: {},
    approve: async () => {
      throw new Error("must not be called");
    },
    fetchImpl: (async () => {
      throw new Error("must not be called");
    }) as typeof fetch,
  });
  assert.deepEqual(
    await emptyVault.use(
      { url: "https://api.example.com/v1/items", purpose: "Fallback" },
      { sessionID: "ses_1" },
    ),
    { handled: false },
  );

  // Helper to seed one credential and return the vault.
  const setup = async (options: {
    approve?: (input: LocalVaultApproveInput) => Promise<void>;
    fetchImpl?: typeof fetch;
    env?: Record<string, string | undefined>;
    now?: () => number;
  }) => {
    const kv = new MemoryKV();
    let idSeq = 0;
    const vault = new LocalVault({
      storage: kv,
      env: options.env ?? { EXAMPLE_TOKEN: "flow-secret" },
      idGenerator: () => `lv_flow_${++idSeq}`,
      ...(options.approve !== undefined ? { approve: options.approve } : {}),
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    const added = await vault.addCredential(
      credentialInput({ label: "Flow API", origins: ["https://api.example.com"] }),
    );
    assert.equal(added.ok, true);
    return { kv, vault };
  };

  // Denied by approval: fetch is never called, error is returned as JSON, audit records deny.
  {
    let fetchCalled = false;
    const { kv, vault } = await setup({
      approve: async () => {
        throw new Error("User denied the request.");
      },
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response("nope");
      }) as typeof fetch,
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Denied" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      assert.deepEqual(parseJson(outcome.content), { ok: false, error: "User denied the request." });
      assert.ok(!outcome.content.includes("flow-secret"));
    }
    assert.equal(fetchCalled, false);
    const audit = (await kv.get(LOCAL_VAULT_AUDIT_KEY)) as Array<Record<string, unknown>>;
    assert.equal(audit.at(-1)?.action, "deny");
    assert.ok(!JSON.stringify(audit).includes("flow-secret"));
  }

  // Denial feedback is redacted and capped at 1,000 characters.
  {
    const { vault } = await setup({
      approve: async () => {
        throw new Error(`denied with flow-secret ${"x".repeat(2_000)}`);
      },
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Denied long" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, false);
      assert.equal(typeof parsed.error, "string");
      const errorText = String(parsed.error);
      assert.ok(errorText.length <= VAULT_MAX_TOOL_ERROR_LENGTH);
      assert.ok(errorText.endsWith("…"));
      assert.ok(!errorText.includes("flow-secret"));
      assert.ok(errorText.includes("[redacted]"));
    }
  }

  // Empty denial error defaults to "Request was denied.".
  {
    const { vault } = await setup({
      approve: async () => {
        throw "";
      },
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Denied empty" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) assert.deepEqual(parseJson(outcome.content), { ok: false, error: "Request was denied." });
  }

  // Missing permission approval API fails closed with a clear error.
  {
    const { kv } = await setup({});
    let fetchCalled = false;
    const outcome = await new LocalVault({
      storage: kv,
      env: { EXAMPLE_TOKEN: "flow-secret" },
      fetchImpl: (async () => {
        fetchCalled = true;
        return new Response("nope");
      }) as typeof fetch,
    }).use({ url: "https://api.example.com/v1/items", purpose: "No approval" }, { sessionID: "ses_1" });
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, false);
      assert.match(String(parsed.error), /approval is unavailable/);
      assert.match(String(parsed.error), /OpenCode Desktop|update OpenCode/);
    }
    assert.equal(fetchCalled, false);
  }

  // Secret resolution failure happens before approval.
  {
    let approved = false;
    const { vault } = await setup({
      env: {},
      approve: async () => {
        approved = true;
      },
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Missing secret" },
      { sessionID: "ses_1" },
    );
    assert.equal(approved, false);
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, false);
      assert.match(String(parsed.error), /Could not resolve local vault secret/);
      assert.match(String(parsed.error), /EXAMPLE_TOKEN.*is not set/);
      assert.ok(!outcome.content.includes("flow-secret"));
    }
  }

  // Missing sessionID fails before approval.
  {
    let approved = false;
    const { vault } = await setup({
      approve: async () => {
        approved = true;
      },
    });
    const outcome = await vault.use({ url: "https://api.example.com/v1/items", purpose: "No session" });
    assert.equal(approved, false);
    assert.equal(outcome.handled, true);
    if (outcome.handled) assert.deepEqual(parseJson(outcome.content), { ok: false, error: "sessionID is required." });
  }

  // Pre-aborted request returns aborted without approval or fetch.
  {
    let approved = false;
    const controller = new AbortController();
    controller.abort();
    const { vault } = await setup({
      approve: async () => {
        approved = true;
      },
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Aborted" },
      { sessionID: "ses_1", signal: controller.signal },
    );
    assert.equal(approved, false);
    assert.equal(outcome.handled, true);
    if (outcome.handled) assert.deepEqual(parseJson(outcome.content), { ok: false, error: "Vault request aborted." });
  }

  // Hint not present locally falls back to Desktop; hint present but disallowed errors.
  {
    const { vault } = await setup({});
    const fallback = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Desktop hint", credential: "Desktop Only" },
      { sessionID: "ses_1" },
    );
    assert.deepEqual(fallback, { handled: false });
    const disallowed = await vault.use(
      { url: "https://other.example.com/v1/items", purpose: "Bad origin", credential: "Flow API" },
      { sessionID: "ses_1" },
    );
    assert.equal(disallowed.handled, true);
    if (disallowed.handled) {
      const parsed = parseJson(disallowed.content);
      assert.equal(parsed.ok, false);
      assert.match(String(parsed.error), /not allowed for origin https:\/\/other\.example\.com/);
    }
  }

  // Multiple allowed local credentials without a hint produce a handled error listing labels.
  {
    const { vault } = await setup({});
    const second = await vault.addCredential(
      credentialInput({ label: "Second API", origins: ["https://api.example.com"] }),
    );
    assert.equal(second.ok, true);
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Ambiguous" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, false);
      assert.match(String(parsed.error), /Flow API, Second API/);
      assert.match(String(parsed.error), /credential hint/);
    }
  }

  // Network failure after approval returns sanitized error and audits error.
  {
    const { kv, vault } = await setup({
      approve: async () => {},
      fetchImpl: (async () => {
        throw new Error("flow-secret https://api.example.com");
      }) as typeof fetch,
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items?x=1", purpose: "Network fail" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, false);
      assert.equal(parsed.error, "HTTP request failed.");
      assert.ok(!outcome.content.includes("api.example.com"));
    }
    const audit = (await kv.get(LOCAL_VAULT_AUDIT_KEY)) as Array<Record<string, unknown>>;
    const last = audit.at(-1);
    assert.equal(last?.action, "error");
    assert.equal(last?.ok, false);
    assert.ok(!JSON.stringify(audit).includes("flow-secret"));
    assert.ok(!JSON.stringify(audit).includes("x=1"));
  }

  // Batched response body is truncated to 20,000 chars.
  {
    const { vault } = await setup({
      approve: async () => {},
      fetchImpl: (async () => new Response("c".repeat(25_000), { status: 200 })) as typeof fetch,
    });
    const outcome = await vault.use(
      { url: "https://api.example.com/v1/items", purpose: "Large body" },
      { sessionID: "ses_1" },
    );
    assert.equal(outcome.handled, true);
    if (outcome.handled) {
      const parsed = parseJson(outcome.content);
      assert.equal(parsed.ok, true);
      assert.equal(String(parsed.body).length, VAULT_MAX_RESPONSE_BODY_LENGTH);
      assert.ok(String(parsed.body).endsWith("…"));
    }
  }
});
