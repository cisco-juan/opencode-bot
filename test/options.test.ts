import { test } from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_BOT_OPTIONS, parseOptions } from "../src/bot/options.ts";

test("parseOptions falls back to defaults for non-object input", () => {
  for (const raw of [undefined, null, "x", 42, [], true]) {
    assert.deepEqual(parseOptions(raw), DEFAULT_BOT_OPTIONS);
  }
  assert.equal(DEFAULT_BOT_OPTIONS.name, "Ovin");
  assert.equal(DEFAULT_BOT_OPTIONS.compactAtPercent, 0.65);
  assert.equal(DEFAULT_BOT_OPTIONS.compactAtMessages, 80);
});

test("parseOptions accepts and trims valid values", () => {
  const parsed = parseOptions({
    name: "  Muse  ",
    model: "  opencode-go/deepseek-v4.1-flash#fast ",
    notify: false,
    timeoutMs: 60_000,
    tickMs: 5_000,
    maxTasks: 25,
    compactAtPercent: 0.8,
    compactAtMessages: 40,
  });
  assert.deepEqual(parsed, {
    name: "Muse",
    model: "opencode-go/deepseek-v4.1-flash#fast",
    notify: false,
    timeoutMs: 60_000,
    tickMs: 5_000,
    maxTasks: 25,
    compactAtPercent: 0.8,
    compactAtMessages: 40,
    memoryDigestBytes: 3000,
    memoryCapture: true,
    memoryMaxObservations: 300,
  });
});

test("parseOptions ignores invalid values", () => {
  const parsed = parseOptions({
    name: "   ",
    model: "   ",
    notify: "no",
    timeoutMs: -1,
    tickMs: 0,
    maxTasks: Number.NaN,
  });
  assert.deepEqual(parsed, { ...DEFAULT_BOT_OPTIONS, model: null });

  const wrongTypes = parseOptions({
    name: 123,
    model: 456,
    notify: 0,
    timeoutMs: "1000",
    tickMs: null,
    maxTasks: Number.POSITIVE_INFINITY,
  });
  assert.deepEqual(wrongTypes, DEFAULT_BOT_OPTIONS);
});

test("parseOptions floors fractional positive numbers", () => {
  const parsed = parseOptions({ timeoutMs: 1_500.9, tickMs: 10.2, maxTasks: 3.9 });
  assert.equal(parsed.timeoutMs, 1_500);
  assert.equal(parsed.tickMs, 10);
  assert.equal(parsed.maxTasks, 3);
});

test("parseOptions keeps an explicit null model", () => {
  assert.equal(parseOptions({ model: null }).model, null);
  assert.equal(parseOptions({ model: "opencode-go/x" }).model, "opencode-go/x");
});

test("parseOptions validates compaction thresholds including zero (disabled)", () => {
  const disabled = parseOptions({ compactAtPercent: 0, compactAtMessages: 0 });
  assert.equal(disabled.compactAtPercent, 0);
  assert.equal(disabled.compactAtMessages, 0);

  const bounds = parseOptions({ compactAtPercent: 1, compactAtMessages: 1 });
  assert.equal(bounds.compactAtPercent, 1);
  assert.equal(bounds.compactAtMessages, 1);

  const ignored = parseOptions({
    compactAtPercent: 1.5,
    compactAtMessages: -3,
  });
  assert.equal(ignored.compactAtPercent, 0.65);
  assert.equal(ignored.compactAtMessages, 80);

  const wrongTypes = parseOptions({
    compactAtPercent: "0.5",
    compactAtMessages: 12.9,
  });
  assert.equal(wrongTypes.compactAtPercent, 0.65);
  assert.equal(wrongTypes.compactAtMessages, 12);

  const negative = parseOptions({ compactAtPercent: -0.1 });
  assert.equal(negative.compactAtPercent, 0.65);
});

test("parseOptions adds v0.3 memory options with defaults and clamps", () => {
  assert.equal(DEFAULT_BOT_OPTIONS.memoryDigestBytes, 3_000);
  assert.equal(DEFAULT_BOT_OPTIONS.memoryCapture, true);
  assert.equal(DEFAULT_BOT_OPTIONS.memoryMaxObservations, 300);

  const parsed = parseOptions({
    memoryDigestBytes: 5_000,
    memoryCapture: false,
    memoryMaxObservations: 1_000,
  });
  assert.equal(parsed.memoryDigestBytes, 5_000);
  assert.equal(parsed.memoryCapture, false);
  assert.equal(parsed.memoryMaxObservations, 1_000);

  // Clamp to bounds (500..8000, 10..5000) and floor fractions.
  const low = parseOptions({ memoryDigestBytes: 10, memoryMaxObservations: 1 });
  assert.equal(low.memoryDigestBytes, 500);
  assert.equal(low.memoryMaxObservations, 10);
  const high = parseOptions({ memoryDigestBytes: 99_999, memoryMaxObservations: 99_999 });
  assert.equal(high.memoryDigestBytes, 8_000);
  assert.equal(high.memoryMaxObservations, 5_000);
  assert.equal(parseOptions({ memoryDigestBytes: 1_234.9 }).memoryDigestBytes, 1_234);

  // Wrong types fall back to defaults.
  const wrong = parseOptions({
    memoryDigestBytes: "3000",
    memoryCapture: "false",
    memoryMaxObservations: null,
  });
  assert.equal(wrong.memoryDigestBytes, 3_000);
  assert.equal(wrong.memoryCapture, true);
  assert.equal(wrong.memoryMaxObservations, 300);
});
