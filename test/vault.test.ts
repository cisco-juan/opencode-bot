import { test } from "node:test";
import assert from "node:assert/strict";

import {
  VAULT_APPROVAL_TIMEOUT_MS,
  VAULT_FORBIDDEN_HEADERS,
  VAULT_MAX_BODY_LENGTH,
  VAULT_MAX_COMPLETION_BODY_LENGTH,
  VAULT_MAX_COMPLETION_ERROR_LENGTH,
  VAULT_MAX_CREDENTIAL_HINT_LENGTH,
  VAULT_MAX_HEADER_VALUE_LENGTH,
  VAULT_MAX_HEADERS,
  VAULT_MAX_PURPOSE_LENGTH,
  VAULT_MAX_REQUEST_ID_LENGTH,
  VAULT_MAX_RESPONSE_BODY_LENGTH,
  VAULT_MAX_TOOL_ERROR_LENGTH,
  VAULT_MAX_URL_LENGTH,
  VAULT_METHODS,
  VaultBroker,
  formatVaultFailure,
  formatVaultOutcome,
  normalizeVaultCompletionInput,
  validateVaultUseInput,
  vaultToolResult,
} from "../src/bot/vault.ts";
import type { VaultOutcome, VaultRequestPayload } from "../src/bot/vault.ts";
import { waitFor } from "./helpers.ts";

function errorOf(input: unknown): string {
  const result = validateVaultUseInput(input);
  assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(input)}`);
  return (result as { ok: false; error: string }).error;
}

test("validateVaultUseInput accepts and sanitizes valid input", () => {
  assert.deepEqual(
    validateVaultUseInput({
      url: " https://api.example.com/v1/items?x=1 ",
      method: "post",
      headers: { "Content-Type": "application/json", "X-Trace": "abc" },
      body: '{"name":"widget"}',
      purpose: " Create an item ",
      credential: " Example API ",
    }),
    {
      ok: true,
      value: {
        url: "https://api.example.com/v1/items?x=1",
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Trace": "abc" },
        body: '{"name":"widget"}',
        purpose: "Create an item",
        credential: "Example API",
      },
    },
  );

  // Defaults: method GET, empty optional fields omitted.
  assert.deepEqual(validateVaultUseInput({ url: " http://localhost:8080/health ", purpose: " Check status " }), {
    ok: true,
    value: { url: "http://localhost:8080/health", method: "GET", purpose: "Check status" },
  });
  assert.deepEqual(
    validateVaultUseInput({
      url: "https://example.com",
      method: "patch",
      purpose: "Update",
      headers: {},
      body: "",
      credential: "   ",
    }),
    {
      ok: true,
      value: { url: "https://example.com", method: "PATCH", purpose: "Update" },
    },
  );

  // '@' outside the authority is allowed.
  assert.deepEqual(
    validateVaultUseInput({ url: "https://example.com/path?email=a@b.com", purpose: "Query" }),
    { ok: true, value: { url: "https://example.com/path?email=a@b.com", method: "GET", purpose: "Query" } },
  );

  // Normal accepted forms: localhost, IPv4, domain labels, optional ports,
  // paths/queries/fragments and mixed-case hostnames.
  for (const url of [
    "http://localhost",
    "http://localhost:3000/",
    "https://127.0.0.1:8080/health?verbose=1",
    "https://sub-domain.example.co.uk:8443/a/b?q=1#frag",
    "https://API.Example.COM/v1",
    "https://example.com?x=1",
    "http://example.com#frag",
    "http://example.com:1/",
    "https://example.com:65535/",
  ]) {
    const result = validateVaultUseInput({ url, purpose: "Accepted URL" });
    assert.equal(result.ok, true, `expected ${url} to be accepted: ${JSON.stringify(result)}`);
  }

  // Boundary sizes are accepted.
  const longUrl = `https://example.com/${"a".repeat(VAULT_MAX_URL_LENGTH - "https://example.com/".length)}`;
  assert.equal(longUrl.length, VAULT_MAX_URL_LENGTH);
  const maxHeaders: Record<string, string> = {};
  for (let index = 0; index < VAULT_MAX_HEADERS; index += 1) {
    maxHeaders[`X-Header-${index}`] = "v";
  }
  assert.equal(
    validateVaultUseInput({
      url: longUrl,
      purpose: "p".repeat(VAULT_MAX_PURPOSE_LENGTH),
      headers: { ...maxHeaders, "X-Overflow": "v" },
      body: "b".repeat(VAULT_MAX_BODY_LENGTH),
      credential: "c".repeat(VAULT_MAX_CREDENTIAL_HINT_LENGTH),
    }).ok,
    false,
    "21 headers must be rejected",
  );
  assert.equal(
    validateVaultUseInput({
      url: longUrl,
      purpose: "p".repeat(VAULT_MAX_PURPOSE_LENGTH),
      headers: maxHeaders,
      body: "b".repeat(VAULT_MAX_BODY_LENGTH),
      credential: "c".repeat(VAULT_MAX_CREDENTIAL_HINT_LENGTH),
    }).ok,
    true,
  );
  assert.equal(
    validateVaultUseInput({
      url: "https://example.com",
      purpose: "x",
      headers: { "X-Long": "v".repeat(VAULT_MAX_HEADER_VALUE_LENGTH) },
    }).ok,
    true,
  );
});

test("validateVaultUseInput rejects invalid objects, URLs, methods and fields", () => {
  assert.equal(errorOf(null), "input must be an object.");
  assert.equal(errorOf([]), "input must be an object.");
  assert.equal(errorOf("nope"), "input must be an object.");
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", secret: "hunter2" }), 'unknown property "secret".');

  // URL validation.
  assert.equal(errorOf({ purpose: "x" }), "url is required.");
  assert.equal(errorOf({ url: null, purpose: "x" }), "url must be a string.");
  assert.equal(errorOf({ url: 123, purpose: "x" }), "url must be a string.");
  assert.equal(errorOf({ url: "   ", purpose: "x" }), "url is required.");
  assert.equal(errorOf({ url: "ftp://example.com/file", purpose: "x" }), "url must use http or https.");
  assert.equal(errorOf({ url: "file:///etc/passwd", purpose: "x" }), "url must use http or https.");
  assert.equal(errorOf({ url: "javascript:alert(1)", purpose: "x" }), "url must use http or https.");
  assert.equal(errorOf({ url: "not a url", purpose: "x" }), "url must be a valid http or https URL.");
  assert.equal(
    errorOf({ url: `https://example.com/${"a".repeat(VAULT_MAX_URL_LENGTH)}`, purpose: "x" }),
    `url must be ${VAULT_MAX_URL_LENGTH} characters or fewer.`,
  );
  assert.equal(errorOf({ url: "https://example.com/\n", purpose: "x" }), "url must not contain control characters.");
  assert.equal(
    errorOf({ url: "https://user:pass@example.com/", purpose: "x" }),
    "url must not contain embedded credentials (user:pass@).",
  );
  assert.equal(
    errorOf({ url: "https://user@example.com/", purpose: "x" }),
    "url must not contain embedded credentials (user:pass@).",
  );
  assert.equal(
    errorOf({ url: "https://:pass@example.com/", purpose: "x" }),
    "url must not contain embedded credentials (user:pass@).",
  );
  assert.equal(
    errorOf({ url: "https://@example.com/", purpose: "x" }),
    "url must not contain embedded credentials (user:pass@).",
  );

  // Strict http(s)://hostname[:port][/path][?query] form (matching the GUI).
  assert.equal(errorOf({ url: "http:example.com", purpose: "x" }), "url must start with http:// or https://.");
  assert.equal(errorOf({ url: "http:/example.com", purpose: "x" }), "url must start with http:// or https://.");
  assert.equal(errorOf({ url: "http:///example.com", purpose: "x" }), "url must include a host.");
  assert.equal(errorOf({ url: "https://example.com.", purpose: "x" }), "url host must not end with a dot.");
  assert.equal(errorOf({ url: "https://example.com./path", purpose: "x" }), "url host must not end with a dot.");
  assert.equal(
    errorOf({ url: "http://[::1]:8080/", purpose: "x" }),
    "url must use a hostname, IPv4 address or localhost, not an IPv6 literal.",
  );
  assert.equal(
    errorOf({ url: "http://[2001:db8::1]/", purpose: "x" }),
    "url must use a hostname, IPv4 address or localhost, not an IPv6 literal.",
  );
  assert.equal(errorOf({ url: "http://example.com\\path", purpose: "x" }), "url must not contain backslashes.");
  assert.equal(errorOf({ url: "http://example.com\\@evil.test/", purpose: "x" }), "url must not contain backslashes.");
  assert.equal(errorOf({ url: "https://exa_mple.com/", purpose: "x" }), "url host must be localhost, an IPv4 address or a valid domain name.");
  assert.equal(errorOf({ url: "https://*.example.com/", purpose: "x" }), "url host must be localhost, an IPv4 address or a valid domain name.");
  assert.equal(errorOf({ url: "https://-bad.example.com/", purpose: "x" }), "url host must be localhost, an IPv4 address or a valid domain name.");
  assert.equal(errorOf({ url: "https://example..com/", purpose: "x" }), "url host must be localhost, an IPv4 address or a valid domain name.");
  for (const badPort of [
    "http://example.com:0/",
    "http://example.com:65536/",
    "http://example.com:99999/",
    "http://example.com:abc/",
    "http://example.com:/",
    "http://example.com:80:90/",
  ]) {
    assert.match(errorOf({ url: badPort, purpose: "x" }), /port|invalid port/);
  }

  // Method validation.
  for (const method of VAULT_METHODS) {
    assert.equal(validateVaultUseInput({ url: "https://example.com", purpose: "x", method }).ok, true);
  }
  for (const method of ["TRACE", "CONNECT", "OPTIONS", "", "GET POST"]) {
    assert.match(errorOf({ url: "https://example.com", purpose: "x", method }), /^method must be one of/);
  }
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", method: 1 }), "method must be a string.");
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", method: null }), "method must be a string.");

  // Purpose validation.
  assert.equal(errorOf({ url: "https://example.com" }), "purpose is required.");
  assert.equal(errorOf({ url: "https://example.com", purpose: null }), "purpose must be a string.");
  assert.equal(errorOf({ url: "https://example.com", purpose: 1 }), "purpose must be a string.");
  assert.equal(errorOf({ url: "https://example.com", purpose: "   " }), "purpose is required.");
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "p".repeat(VAULT_MAX_PURPOSE_LENGTH + 1) }),
    `purpose must be ${VAULT_MAX_PURPOSE_LENGTH} characters or fewer.`,
  );

  // Credential hint validation.
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", credential: 1 }), "credential must be a string.");
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", credential: "c".repeat(VAULT_MAX_CREDENTIAL_HINT_LENGTH + 1) }),
    `credential must be ${VAULT_MAX_CREDENTIAL_HINT_LENGTH} characters or fewer.`,
  );

  // Body validation.
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", body: 1 }), "body must be a string.");
  assert.equal(errorOf({ url: "https://example.com", purpose: "x", body: null }), "body must be a string.");
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", body: "b".repeat(VAULT_MAX_BODY_LENGTH + 1) }),
    `body must be ${VAULT_MAX_BODY_LENGTH} characters or fewer.`,
  );
});

test("validateVaultUseInput sanitizes headers and rejects forbidden or malformed headers", () => {
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: "nope" }),
    "headers must be an object with string values.",
  );
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: [] }),
    "headers must be an object with string values.",
  );
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: null }),
    "headers must be an object with string values.",
  );

  for (const name of ["", "Bad Header", "x:y", "x\ny", "X Header"]) {
    assert.match(
      errorOf({ url: "https://example.com", purpose: "x", headers: { [name]: "v" } }),
      /header name [\s\S]* is not valid/,
    );
  }
  for (const name of VAULT_FORBIDDEN_HEADERS) {
    for (const variant of [name, name.toUpperCase(), `${name[0]!.toUpperCase()}${name.slice(1)}`]) {
      assert.match(
        errorOf({ url: "https://example.com", purpose: "x", headers: { [variant]: "secret" } }),
        /is not allowed/,
        `forbidden header ${variant} must be rejected`,
      );
    }
  }
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: { "X-Test": 1 } }),
    'header "X-Test" value must be a string.',
  );
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: { "X-Test": "a\nb" } }),
    'header "X-Test" value must not contain CR/LF characters.',
  );
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: { "X-Test": "a\rb" } }),
    'header "X-Test" value must not contain CR/LF characters.',
  );
  assert.equal(
    errorOf({
      url: "https://example.com",
      purpose: "x",
      headers: { "X-Test": "v".repeat(VAULT_MAX_HEADER_VALUE_LENGTH + 1) },
    }),
    `header "X-Test" value must be ${VAULT_MAX_HEADER_VALUE_LENGTH} characters or fewer.`,
  );

  const tooMany: Record<string, string> = {};
  for (let index = 0; index <= VAULT_MAX_HEADERS; index += 1) tooMany[`X-H-${index}`] = "v";
  assert.equal(
    errorOf({ url: "https://example.com", purpose: "x", headers: tooMany }),
    `headers may contain at most ${VAULT_MAX_HEADERS} entries.`,
  );

  // Non-forbidden headers are preserved verbatim.
  assert.deepEqual(
    validateVaultUseInput({
      url: "https://example.com",
      purpose: "x",
      headers: { "X-Custom": "Value with spaces", Accept: "application/json" },
    }),
    {
      ok: true,
      value: {
        url: "https://example.com",
        method: "GET",
        purpose: "x",
        headers: { "X-Custom": "Value with spaces", Accept: "application/json" },
      },
    },
  );
});

test("VaultBroker emits the exact sanitized vaultRequest payload and resolves on complete", async () => {
  assert.equal(VAULT_APPROVAL_TIMEOUT_MS, 180_000);
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 5000,
    now: () => 1_000_000,
    idGenerator: () => "vreq_test1",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const pending = broker.request(
    {
      url: "https://api.example.com/v1/items",
      method: "POST",
      headers: { "X-Test": "1" },
      body: "hello",
      purpose: "Call the API",
      credential: "API token",
    },
    { sessionID: "ses_1", directory: "/project", botId: "b_1" },
  );
  await waitFor(() => emitted.length === 1, "vaultRequest emit");
  assert.deepEqual(emitted[0], {
    requestId: "vreq_test1",
    directory: "/project",
    sessionID: "ses_1",
    botId: "b_1",
    method: "POST",
    url: "https://api.example.com/v1/items",
    headers: { "X-Test": "1" },
    body: "hello",
    purpose: "Call the API",
    credential: "API token",
    expiresAt: 1_005_000,
  });
  assert.deepEqual(broker.complete({ requestId: "vreq_test1", approved: true, status: 200, bodyText: "ok" }), {
    accepted: true,
  });
  assert.deepEqual(await pending, { approved: true, status: 200, bodyText: "ok" });
  assert.deepEqual(
    broker.complete({ requestId: "vreq_test1", approved: true, status: 200, bodyText: "again" }),
    { accepted: false },
  );
  broker.close();
});

test("VaultBroker omits empty optional fields and defaults GET", async () => {
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 1000,
    now: () => 500,
    idGenerator: () => "vreq_min",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const pending = broker.request(
    { url: "http://localhost:8080/health", purpose: "Health check" },
    { sessionID: "ses_2", directory: "   ", botId: "  " },
  );
  await waitFor(() => emitted.length === 1, "vaultRequest emit");
  assert.deepEqual(emitted[0], {
    requestId: "vreq_min",
    sessionID: "ses_2",
    method: "GET",
    url: "http://localhost:8080/health",
    purpose: "Health check",
    expiresAt: 1500,
  });
  assert.deepEqual(Object.keys(emitted[0]).sort(), ["expiresAt", "method", "purpose", "requestId", "sessionID", "url"]);
  assert.deepEqual(broker.complete({ requestId: "vreq_min", approved: false, error: "No" }), { accepted: true });
  assert.deepEqual(await pending, { approved: false, error: "No" });
  broker.close();
});

test("VaultBroker rejects invalid input without emitting", async () => {
  let emits = 0;
  const broker = new VaultBroker({
    emit: () => {
      emits += 1;
    },
  });
  await assert.rejects(() => broker.request({ url: "ftp://x", purpose: "x" }, { sessionID: "s" }), /http or https/);
  await assert.rejects(
    () =>
      broker.request(
        { url: "https://example.com", purpose: "x", headers: { Authorization: "Bearer x" } },
        { sessionID: "s" },
      ),
    /not allowed/,
  );
  await assert.rejects(
    () => broker.request({ url: "https://example.com", purpose: "x" }, { sessionID: "  " }),
    /sessionID is required/,
  );
  assert.equal(emits, 0);
  broker.close();
});

test("VaultBroker complete normalizes outcomes and rejects unknown requests", async () => {
  const emitted: VaultRequestPayload[] = [];
  let sequence = 0;
  const broker = new VaultBroker({
    timeoutMs: 1000,
    now: () => 10,
    idGenerator: () => `vreq_${++sequence}`,
    emit: (payload) => {
      emitted.push(payload);
    },
  });

  // Approved with an executor error: status/body are normalized, error is trimmed.
  const first = broker.request({ url: "https://example.com/a", purpose: "A" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 1, "emit 1");
  assert.deepEqual(broker.complete({ requestId: "vreq_1", approved: true, error: "  upstream failed  " }), {
    accepted: true,
  });
  assert.deepEqual(await first, { approved: true, status: 0, bodyText: "", error: "upstream failed" });

  // Denied without an error gets a default message.
  const second = broker.request({ url: "https://example.com/b", purpose: "B" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 2, "emit 2");
  assert.deepEqual(broker.complete({ requestId: "vreq_2", approved: false }), { accepted: true });
  assert.deepEqual(await second, { approved: false, error: "Request was denied." });

  // Approved with negative status and missing bodyText is normalized.
  const third = broker.request({ url: "https://example.com/c", purpose: "C" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 3, "emit 3");
  assert.deepEqual(broker.complete({ requestId: "vreq_3", approved: true, status: -5, bodyText: 5 as never }), {
    accepted: true,
  });
  assert.deepEqual(await third, { approved: true, status: 0, bodyText: "" });

  // Unknown, empty and malformed completions are rejected.
  assert.deepEqual(broker.complete({ requestId: "vreq_nope", approved: true }), { accepted: false });
  assert.deepEqual(broker.complete({ requestId: "", approved: true }), { accepted: false });
  assert.deepEqual(broker.complete(null as never), { accepted: false });
  broker.close();
});

test("normalizeVaultCompletionInput trims/caps fields and rejects invalid request ids", () => {
  assert.equal(normalizeVaultCompletionInput(null), null);
  assert.equal(normalizeVaultCompletionInput([]), null);
  assert.equal(normalizeVaultCompletionInput({ approved: true }), null);
  assert.equal(normalizeVaultCompletionInput({ requestId: 123, approved: true }), null);
  assert.equal(normalizeVaultCompletionInput({ requestId: "   ", approved: true }), null);

  const normalized = normalizeVaultCompletionInput({
    requestId: `  ${"r".repeat(200)}  `,
    approved: true,
    status: 200.9,
    bodyText: "b".repeat(VAULT_MAX_COMPLETION_BODY_LENGTH + 100),
    error: `  ${"e".repeat(VAULT_MAX_COMPLETION_ERROR_LENGTH + 100)}  `,
  });
  assert.ok(normalized);
  assert.equal(normalized!.requestId.length, VAULT_MAX_REQUEST_ID_LENGTH);
  assert.equal(normalized!.approved, true);
  assert.equal(normalized!.status, 200);
  assert.equal(normalized!.bodyText!.length, VAULT_MAX_COMPLETION_BODY_LENGTH);
  assert.equal(normalized!.error!.length, VAULT_MAX_COMPLETION_ERROR_LENGTH);
  assert.ok(normalized!.error!.endsWith("…"));

  const invalidStatus = normalizeVaultCompletionInput({
    requestId: " vreq_ok ",
    approved: false,
    status: -1,
    error: "denied",
  });
  assert.deepEqual(invalidStatus, { requestId: "vreq_ok", approved: false, error: "denied" });
});

test("VaultBroker caps oversized completion payloads and handles long request ids", async () => {
  const emitted: VaultRequestPayload[] = [];
  let sequence = 0;
  const broker = new VaultBroker({
    timeoutMs: 5000,
    now: () => 10,
    idGenerator: () => `vreq_cap_${++sequence}`,
    emit: (payload) => {
      emitted.push(payload);
    },
  });

  // Oversized bodyText is capped in the outcome and result.
  const first = broker.request({ url: "https://example.com/a", purpose: "A" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 1, "emit 1");
  assert.deepEqual(
    broker.complete({
      requestId: "  vreq_cap_1  ",
      approved: true,
      status: 200,
      bodyText: "b".repeat(VAULT_MAX_COMPLETION_BODY_LENGTH + 5000),
    }),
    { accepted: true },
  );
  const firstOutcome = await first;
  assert.equal(firstOutcome.approved, true);
  if (firstOutcome.approved) {
    assert.equal(firstOutcome.bodyText.length, VAULT_MAX_COMPLETION_BODY_LENGTH);
    assert.ok(firstOutcome.bodyText.endsWith("…"));
  }
  const firstResult = vaultToolResult(firstOutcome);
  assert.equal(firstResult.ok, true);
  if (firstResult.ok) assert.ok(firstResult.body.length <= VAULT_MAX_RESPONSE_BODY_LENGTH);

  // Oversized error is capped to 2,000 in the outcome and 1,000 in the model result.
  const second = broker.request({ url: "https://example.com/b", purpose: "B" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 2, "emit 2");
  assert.deepEqual(
    broker.complete({
      requestId: "vreq_cap_2",
      approved: true,
      status: 500,
      error: "e".repeat(VAULT_MAX_COMPLETION_ERROR_LENGTH + 5000),
    }),
    { accepted: true },
  );
  const secondOutcome = await second;
  assert.equal(secondOutcome.approved, true);
  if (secondOutcome.approved) {
    assert.equal(secondOutcome.error!.length, VAULT_MAX_COMPLETION_ERROR_LENGTH);
    assert.ok(secondOutcome.error!.endsWith("…"));
  }
  const secondResult = vaultToolResult(secondOutcome);
  assert.equal(secondResult.ok, false);
  if (!secondResult.ok) {
    assert.equal(secondResult.error.length, VAULT_MAX_TOOL_ERROR_LENGTH);
    assert.ok(secondResult.error.endsWith("…"));
  }

  // Denied error is capped too.
  const third = broker.request({ url: "https://example.com/c", purpose: "C" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 3, "emit 3");
  assert.deepEqual(
    broker.complete({
      requestId: "vreq_cap_3",
      approved: false,
      error: "d".repeat(VAULT_MAX_COMPLETION_ERROR_LENGTH + 5000),
    }),
    { accepted: true },
  );
  const thirdOutcome = await third;
  assert.equal(thirdOutcome.approved, false);
  if (!thirdOutcome.approved) {
    assert.equal(thirdOutcome.error.length, VAULT_MAX_COMPLETION_ERROR_LENGTH);
  }
  const thirdResult = vaultToolResult(thirdOutcome);
  assert.equal(thirdResult.ok, false);
  if (!thirdResult.ok) assert.equal(thirdResult.error.length, VAULT_MAX_TOOL_ERROR_LENGTH);

  // Invalid / oversized non-matching request ids are rejected.
  assert.deepEqual(broker.complete({ requestId: "   ", approved: true }), { accepted: false });
  assert.deepEqual(broker.complete({ requestId: "r".repeat(200), approved: true }), { accepted: false });
  assert.deepEqual(broker.complete({ requestId: 123 as never, approved: true }), { accepted: false });
  broker.close();

  // A long generated request id is capped at 128 and still matches a capped completion id.
  const longId = `vreq_${"x".repeat(300)}`;
  const longBroker = new VaultBroker({
    timeoutMs: 5000,
    idGenerator: () => longId,
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const longPending = longBroker.request({ url: "https://example.com/d", purpose: "D" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 4, "emit 4");
  const emittedId = emitted[3].requestId;
  assert.equal(emittedId.length, VAULT_MAX_REQUEST_ID_LENGTH);
  assert.equal(emittedId, longId.slice(0, VAULT_MAX_REQUEST_ID_LENGTH));
  assert.deepEqual(
    longBroker.complete({ requestId: `${longId}extra`, approved: true, status: 200, bodyText: "ok" }),
    { accepted: true },
  );
  assert.deepEqual(await longPending, { approved: true, status: 200, bodyText: "ok" });
  longBroker.close();
});

test("VaultBroker treats a completion after expiresAt as expired", async () => {
  let now = 1000;
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 500,
    now: () => now,
    idGenerator: () => "vreq_exp",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const pending = broker.request({ url: "https://example.com", purpose: "Expire" }, { sessionID: "s" });
  pending.catch(() => {});
  await waitFor(() => emitted.length === 1, "emit");
  assert.equal(emitted[0].expiresAt, 1500);
  now = 1500;
  assert.deepEqual(broker.complete({ requestId: "vreq_exp", approved: true, status: 200, bodyText: "late" }), {
    accepted: false,
  });
  await assert.rejects(pending, /timed out/);
  assert.deepEqual(broker.complete({ requestId: "vreq_exp", approved: true }), { accepted: false });
  broker.close();
});

test("VaultBroker timeout rejects and removes the pending request", async () => {
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 15,
    idGenerator: () => "vreq_timeout",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const pending = broker.request({ url: "https://example.com", purpose: "Timeout" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 1, "emit");
  await assert.rejects(pending, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /timed out after 15ms/);
    assert.match(error.message, /\/bot vault add/);
    assert.match(error.message, /OpenCode Desktop/);
    return true;
  });
  assert.deepEqual(broker.complete({ requestId: "vreq_timeout", approved: true }), { accepted: false });
  broker.close();
});

test("VaultBroker abort signal rejects and removes pending; pre-aborted emits nothing", async () => {
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 5000,
    idGenerator: () => "vreq_abort",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const controller = new AbortController();
  const pending = broker.request(
    { url: "https://example.com", purpose: "Abort" },
    { sessionID: "s", signal: controller.signal },
  );
  await waitFor(() => emitted.length === 1, "emit");
  controller.abort();
  await assert.rejects(pending, /aborted/);
  assert.deepEqual(broker.complete({ requestId: "vreq_abort", approved: true }), { accepted: false });

  const pre = new AbortController();
  pre.abort();
  await assert.rejects(
    () =>
      broker.request(
        { url: "https://example.com", purpose: "Pre-aborted" },
        { sessionID: "s", signal: pre.signal },
      ),
    /aborted/,
  );
  assert.equal(emitted.length, 1);
  broker.close();
});

test("VaultBroker close rejects pending requests and refuses new ones", async () => {
  const emitted: VaultRequestPayload[] = [];
  const broker = new VaultBroker({
    timeoutMs: 5000,
    idGenerator: () => "vreq_close",
    emit: (payload) => {
      emitted.push(payload);
    },
  });
  const pending = broker.request({ url: "https://example.com", purpose: "Close" }, { sessionID: "s" });
  await waitFor(() => emitted.length === 1, "emit");
  broker.close();
  await assert.rejects(pending, /plugin is shutting down/);
  assert.deepEqual(broker.complete({ requestId: "vreq_close", approved: true }), { accepted: false });
  await assert.rejects(
    () => broker.request({ url: "https://example.com", purpose: "After close" }, { sessionID: "s" }),
    /shutting down/,
  );
  broker.close();
});

test("VaultBroker rejects and cleans up when emit fails", async () => {
  const broker = new VaultBroker({
    timeoutMs: 5000,
    idGenerator: () => "vreq_fail",
    emit: async () => {
      throw new Error("RPC unavailable");
    },
  });
  await assert.rejects(
    () => broker.request({ url: "https://example.com", purpose: "Fail" }, { sessionID: "s" }),
    /RPC unavailable/,
  );
  assert.deepEqual(broker.complete({ requestId: "vreq_fail", approved: true }), { accepted: false });
  broker.close();
});

test("vault result formatting returns sanitized JSON with truncated body", () => {
  const okOutcome: VaultOutcome = { approved: true, status: 200, bodyText: "hello" };
  assert.deepEqual(vaultToolResult(okOutcome), { ok: true, status: 200, body: "hello" });
  assert.equal(formatVaultOutcome(okOutcome), '{"ok":true,"status":200,"body":"hello"}');

  const longBody = "a".repeat(VAULT_MAX_RESPONSE_BODY_LENGTH + 5000);
  const truncated = vaultToolResult({ approved: true, status: 200, bodyText: longBody });
  assert.equal(truncated.ok, true);
  if (truncated.ok) {
    assert.equal(truncated.body.length, VAULT_MAX_RESPONSE_BODY_LENGTH);
    assert.ok(truncated.body.startsWith("a".repeat(100)));
    assert.ok(truncated.body.endsWith("…"));
  }

  // Only sanitized fields cross to the model (no headers, credential, URL or requestId).
  assert.deepEqual(Object.keys(vaultToolResult(okOutcome)).sort(), ["body", "ok", "status"]);
  assert.deepEqual(
    vaultToolResult({ approved: true, status: 500, bodyText: "ignored", error: "upstream failed" }),
    { ok: false, error: "upstream failed" },
  );
  assert.deepEqual(vaultToolResult({ approved: false, error: "  denied  " }), { ok: false, error: "denied" });
  assert.deepEqual(vaultToolResult({ approved: false, error: "   " }), {
    ok: false,
    error: "Request was denied.",
  });
  assert.deepEqual(Object.keys(vaultToolResult({ approved: false, error: "denied" })).sort(), ["error", "ok"]);

  // Model-facing errors are truncated to 1,000 chars (approved error and denial).
  const longError = "e".repeat(VAULT_MAX_TOOL_ERROR_LENGTH + 2000);
  const approvedErrorResult = vaultToolResult({ approved: true, status: 500, bodyText: "x", error: longError });
  assert.equal(approvedErrorResult.ok, false);
  if (!approvedErrorResult.ok) {
    assert.equal(approvedErrorResult.error.length, VAULT_MAX_TOOL_ERROR_LENGTH);
    assert.ok(approvedErrorResult.error.endsWith("…"));
  }
  const deniedErrorResult = vaultToolResult({ approved: false, error: longError });
  assert.equal(deniedErrorResult.ok, false);
  if (!deniedErrorResult.ok) {
    assert.equal(deniedErrorResult.error.length, VAULT_MAX_TOOL_ERROR_LENGTH);
  }
  const failure = JSON.parse(formatVaultFailure(new Error(longError))) as { ok: boolean; error: string };
  assert.equal(failure.ok, false);
  assert.equal(failure.error.length, VAULT_MAX_TOOL_ERROR_LENGTH);

  assert.equal(formatVaultFailure(new Error("boom")), '{"ok":false,"error":"boom"}');
  assert.equal(formatVaultFailure("bad"), '{"ok":false,"error":"bad"}');
  assert.equal(formatVaultFailure({}), '{"ok":false,"error":"Unexpected error"}');
  const text = formatVaultOutcome({ approved: true, status: 200, bodyText: "ok" });
  assert.doesNotMatch(text, /headers|credential|requestId|authorization/i);
});
