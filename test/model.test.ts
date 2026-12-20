import { test } from "node:test";
import assert from "node:assert/strict";

import { formatModelRef, formatModelValidationError, parseModelRef, sameModel } from "../src/bot/model.ts";

test("parseModelRef parses provider/model", () => {
  assert.deepEqual(parseModelRef("opencode-go/deepseek-v4.1-flash"), {
    providerID: "opencode-go",
    modelID: "deepseek-v4.1-flash",
  });
});

test("parseModelRef parses provider/model#variant", () => {
  assert.deepEqual(parseModelRef("opencode-go/gpt-6-luna#high"), {
    providerID: "opencode-go",
    modelID: "gpt-6-luna",
    variant: "high",
  });
});

test("parseModelRef trims the outer string and splits at the first slash", () => {
  assert.deepEqual(parseModelRef("  opencode-go/model  "), {
    providerID: "opencode-go",
    modelID: "model",
  });
  assert.deepEqual(parseModelRef("openrouter/anthropic/claude#fast"), {
    providerID: "openrouter",
    modelID: "anthropic/claude",
    variant: "fast",
  });
});

test("parseModelRef rejects malformed references", () => {
  for (const input of [
    "",
    "   ",
    "no-slash",
    "/model",
    "provider/",
    "provider/#variant",
    "provider/model#",
    "provider/model#a#b",
    "provider /model",
    "provider/ model",
    "provider/model with space",
    "#variant/model",
    "provider#x/model",
  ]) {
    assert.equal(parseModelRef(input), null, `expected null for ${JSON.stringify(input)}`);
  }
});

test("formatModelRef round-trips parsed references", () => {
  for (const ref of [
    "opencode-go/deepseek-v4.1-flash",
    "opencode-go/gpt-6-luna#high",
    "openrouter/anthropic/claude#fast",
  ]) {
    const parsed = parseModelRef(ref);
    assert.ok(parsed, `expected ${ref} to parse`);
    assert.equal(formatModelRef(parsed), ref);
  }
});

test("formatModelRef ignores an empty variant", () => {
  assert.equal(formatModelRef({ providerID: "p", modelID: "m", variant: "" }), "p/m");
});

test("formatModelValidationError mentions the ref and available models", () => {
  const message = formatModelValidationError("bad/model", ["a/one", "b/two", "c/three", "d/four", "e/five", "f/six"]);
  assert.match(message, /Unknown model "bad\/model"/);
  assert.match(message, /a\/one/);
  assert.match(message, /e\/five/);
  assert.doesNotMatch(message, /f\/six/);
  assert.match(message, /6 total/);
});

test("formatModelValidationError handles an empty catalog", () => {
  const message = formatModelValidationError("bad/model", []);
  assert.match(message, /Unknown model "bad\/model"/);
  assert.match(message, /No models/);
});

test("sameModel compares provider/model and treats a missing variant as #default", () => {
  assert.equal(sameModel("opencode-go/model-a", "opencode-go/model-a"), true);
  assert.equal(sameModel(" opencode-go/model-a ", "opencode-go/model-a"), true);
  assert.equal(sameModel("opencode-go/model-a", "opencode-go/model-a#default"), true);
  assert.equal(sameModel("opencode-go/model-b#fast", "opencode-go/model-b#fast"), true);
  assert.equal(sameModel("opencode-go/model-b#fast", "opencode-go/model-b#slow"), false);
  assert.equal(sameModel("opencode-go/model-b#fast", "opencode-go/model-b"), false);
  assert.equal(sameModel("opencode-go/model-a", "opencode-go/model-b"), false);
  assert.equal(sameModel("opencode-go/model-a", "other/model-a"), false);
  assert.equal(sameModel(null, null), true);
  assert.equal(sameModel(undefined, undefined), true);
  assert.equal(sameModel(null, "opencode-go/model-a"), false);
  assert.equal(sameModel("", "opencode-go/model-a"), false);
  assert.equal(sameModel("", null), true);
  assert.equal(sameModel("not a ref", "not a ref"), true);
  assert.equal(sameModel("not a ref", "opencode-go/model-a"), false);
});
