import { test } from "node:test";
import assert from "node:assert/strict";

import { formatDuration, parseDuration } from "../src/bot/duration.ts";

test("parseDuration handles every supported unit", () => {
  assert.equal(parseDuration("1s"), 1_000);
  assert.equal(parseDuration("30m"), 1_800_000);
  assert.equal(parseDuration("2h"), 7_200_000);
  assert.equal(parseDuration("3d"), 259_200_000);
  assert.equal(parseDuration("1w"), 604_800_000);
});

test("parseDuration is case-insensitive and trims input", () => {
  assert.equal(parseDuration("  15M  "), 900_000);
  assert.equal(parseDuration("2H"), 7_200_000);
  assert.equal(parseDuration("1D"), 86_400_000);
  assert.equal(parseDuration("1W"), 604_800_000);
  assert.equal(parseDuration("45S"), 45_000);
});

test("parseDuration supports composite durations", () => {
  assert.equal(parseDuration("1h30m"), 5_400_000);
  assert.equal(parseDuration("1d2h3m4s"), 86_400_000 + 7_200_000 + 180_000 + 4_000);
  assert.equal(parseDuration("1w1d"), 604_800_000 + 86_400_000);
  assert.equal(parseDuration("90m"), 5_400_000);
});

test("parseDuration rejects zero, negative, and malformed values", () => {
  for (const input of [
    "",
    "   ",
    "0s",
    "0m",
    "-5m",
    "1.5h",
    "h",
    "10",
    "10x",
    "1h 30m",
    "1h30",
    "abc",
    "1h-30m",
    "1h30m!",
    "m1",
    "+1h",
  ]) {
    assert.equal(parseDuration(input), null, `expected null for ${JSON.stringify(input)}`);
  }
});

test("parseDuration rejects non-string input defensively", () => {
  assert.equal(parseDuration(undefined as unknown as string), null);
  assert.equal(parseDuration(null as unknown as string), null);
  assert.equal(parseDuration(60 as unknown as string), null);
});

test("formatDuration renders compact durations", () => {
  assert.equal(formatDuration(500), "500ms");
  assert.equal(formatDuration(1_000), "1s");
  assert.equal(formatDuration(90_000), "1m30s");
  assert.equal(formatDuration(1_800_000), "30m");
  assert.equal(formatDuration(5_400_000), "1h30m");
  assert.equal(formatDuration(86_400_000), "1d");
  assert.equal(formatDuration(604_800_000 + 3_600_000), "1w1h");
  assert.equal(formatDuration(0), "0s");
});
