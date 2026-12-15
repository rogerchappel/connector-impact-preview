import test from "node:test";
import assert from "node:assert/strict";
import { isSecretKey, redactValue } from "../src/redact.js";

test("redacts sensitive key names case-insensitively", () => {
  assert.equal(isSecretKey("access_token"), true);
  assert.equal(isSecretKey("Authorization"), true);
  assert.equal(isSecretKey("displayName"), false);
  assert.deepEqual(redactValue({ api_key: "fixture-secret", nested: { password: 123 } }), {
    api_key: "[REDACTED]", nested: { password: "[REDACTED]" }
  });
});

test("redacts recognized secret values in strings, arrays, and nested structures", () => {
  const result = redactValue({
    message: "using token ghp_abcdefghijklmnopqrstuvwxyz123456",
    items: ["Bearer abc.def", { note: "key=AKIA1234567890ABCDEF" }],
    ordinary: 42
  });
  assert.deepEqual(result, {
    message: "using token [REDACTED]",
    items: ["[REDACTED]", { note: "key=[REDACTED]" }],
    ordinary: 42
  });
});

test("preserves unrelated primitive values", () => {
  assert.deepEqual(redactValue({ enabled: false, count: 0, missing: null }), {
    enabled: false, count: 0, missing: null
  });
});
