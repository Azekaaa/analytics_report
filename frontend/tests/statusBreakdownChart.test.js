// Tests for frontend/src/components/StatusBreakdownChart.js — T15.

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStatusBreakdownSegments,
  renderStatusBreakdownHtml,
} from "../src/components/StatusBreakdownChart.js";

test("a sample payload produces correct segment counts and percentages", () => {
  const kpis = {
    status_counts: {
      renewed: 4,
      due_this_month: 2,
      overdue_1mo: 2,
      overdue_2mo: 1,
      dormant: 0,
      cancelled: 1,
    },
  };

  const segments = buildStatusBreakdownSegments(kpis);
  const total = 10;

  const renewed = segments.find((s) => s.status === "renewed");
  assert.equal(renewed.count, 4);
  assert.equal(renewed.percent, (4 / total) * 100);

  const cancelled = segments.find((s) => s.status === "cancelled");
  assert.equal(cancelled.count, 1);
  assert.equal(cancelled.color, "#9ca3af"); // greyed, per SPEC.md's "shown separately/greyed"

  assert.equal(
    segments.reduce((sum, s) => sum + s.count, 0),
    total
  );
});

test("renderStatusBreakdownHtml renders a bar segment per non-zero status", () => {
  const kpis = {
    status_counts: { renewed: 4, due_this_month: 2, overdue_1mo: 0, overdue_2mo: 1, dormant: 0, cancelled: 1 },
  };

  const html = renderStatusBreakdownHtml(kpis);

  assert.equal((html.match(/status-segment/g) || []).length, 4); // renewed, due_this_month, overdue_2mo, cancelled
  assert.ok(html.includes("Renewed: 4"));
  assert.ok(html.includes("Cancelled: 1"));
});

test("all-zero counts render a placeholder, not a broken/empty bar", () => {
  const kpis = {
    status_counts: { renewed: 0, due_this_month: 0, overdue_1mo: 0, overdue_2mo: 0, dormant: 0, cancelled: 0 },
  };

  const html = renderStatusBreakdownHtml(kpis);

  assert.ok(html.includes("chart-placeholder"));
  assert.ok(!html.includes("status-segment"));
});

test("missing kpis entirely renders a placeholder without throwing", () => {
  const html = renderStatusBreakdownHtml(null);
  assert.ok(html.includes("chart-placeholder"));
});
