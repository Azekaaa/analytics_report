// Tests for frontend/src/utils/html.js — SECURITY FIX regression tests
// (code review follow-up).

import test from "node:test";
import assert from "node:assert/strict";
import { escapeHtml } from "../src/utils/html.js";

test("escapeHtml escapes all five dangerous characters", () => {
  assert.equal(escapeHtml("&"), "&amp;");
  assert.equal(escapeHtml("<"), "&lt;");
  assert.equal(escapeHtml(">"), "&gt;");
  assert.equal(escapeHtml('"'), "&quot;");
  assert.equal(escapeHtml("'"), "&#39;");
});

test("escapeHtml neutralizes a script-tag payload", () => {
  const result = escapeHtml("<script>alert(1)</script>");
  assert.ok(!result.includes("<script>"));
  assert.equal(result, "&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("escapeHtml neutralizes an img-onerror payload", () => {
  const result = escapeHtml('<img src=x onerror="alert(document.cookie)">');
  assert.ok(!result.includes("<img"));
  assert.ok(!result.includes('"alert'));
});

test("escapeHtml leaves plain alphanumeric text unchanged", () => {
  assert.equal(escapeHtml("Mgr1"), "Mgr1");
  assert.equal(escapeHtml("Иванов Иван"), "Иванов Иван");
});

test("escapeHtml returns an empty string for null/undefined", () => {
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
});

test("escapeHtml coerces non-string values to their string form first", () => {
  assert.equal(escapeHtml(42), "42");
  assert.equal(escapeHtml(0), "0");
});
