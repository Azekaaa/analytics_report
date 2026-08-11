// Tests for frontend/src/components/DimensionBreakdownChart.js — T15.
//
// Directly covers the ticket's acceptance criterion: "DimensionBreakdownChart
// produces correct output for all three dimension values from the same
// component code" — every test below calls the exact same functions,
// varying only the `dimension` argument.

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDimensionBreakdownSeries,
  renderDimensionBreakdownHtml,
} from "../src/components/DimensionBreakdownChart.js";

const SAMPLE_BREAKDOWNS = {
  by_manager: {
    Mgr1: { renewal_rate: 0.5, renewed_count: 1, total_count: 2 },
    Mgr2: { renewal_rate: 1.0, renewed_count: 1, total_count: 1 },
  },
  by_coach: {
    CoachA: { renewal_rate: 0.25, renewed_count: 1, total_count: 4 },
  },
  by_discipline: {
    Yoga: { renewal_rate: 0.75, renewed_count: 3, total_count: 4 },
    null: { renewal_rate: 0.0, renewed_count: 0, total_count: 1 }, // blank discipline in the source file
  },
};

for (const dimension of ["manager", "coach", "discipline"]) {
  test(`buildDimensionBreakdownSeries produces the correct series for dimension="${dimension}"`, () => {
    const series = buildDimensionBreakdownSeries(SAMPLE_BREAKDOWNS, dimension);
    assert.ok(series.length > 0);
    for (const entry of series) {
      assert.ok("label" in entry && "rate" in entry && "renewedCount" in entry && "totalCount" in entry);
    }
  });

  test(`renderDimensionBreakdownHtml renders a real chart (not a placeholder) for dimension="${dimension}"`, () => {
    const html = renderDimensionBreakdownHtml(SAMPLE_BREAKDOWNS, dimension);
    assert.ok(html.includes(`dimension-breakdown-${dimension}`));
    assert.ok(!html.includes("chart-placeholder"));
  });
}

test("manager dimension: two managers, sorted by renewal rate descending", () => {
  const series = buildDimensionBreakdownSeries(SAMPLE_BREAKDOWNS, "manager");

  assert.equal(series.length, 2);
  assert.equal(series[0].label, "Mgr2"); // rate 1.0
  assert.equal(series[1].label, "Mgr1"); // rate 0.5
});

test("coach dimension: single coach with correct values", () => {
  const series = buildDimensionBreakdownSeries(SAMPLE_BREAKDOWNS, "coach");

  assert.deepEqual(series, [{ label: "CoachA", rate: 0.25, renewedCount: 1, totalCount: 4 }]);
});

test("discipline dimension: a blank/null discipline is relabeled, not shown as literal 'null'", () => {
  const series = buildDimensionBreakdownSeries(SAMPLE_BREAKDOWNS, "discipline");

  const unspecified = series.find((entry) => entry.totalCount === 1);
  assert.equal(unspecified.label, "(unspecified)");

  const html = renderDimensionBreakdownHtml(SAMPLE_BREAKDOWNS, "discipline");
  assert.ok(html.includes("(unspecified)"));
  assert.ok(!html.includes(">null<"));
});

test("an empty/missing group for a dimension renders a placeholder, not a broken chart", () => {
  const html = renderDimensionBreakdownHtml({ by_manager: {} }, "manager");
  assert.ok(html.includes("chart-placeholder"));
});

test("missing breakdowns entirely renders a placeholder without throwing, for any dimension", () => {
  for (const dimension of ["manager", "coach", "discipline"]) {
    const html = renderDimensionBreakdownHtml(null, dimension);
    assert.ok(html.includes("chart-placeholder"));
  }
});

test("an unknown dimension name is handled gracefully, not a crash", () => {
  const series = buildDimensionBreakdownSeries(SAMPLE_BREAKDOWNS, "not_a_real_dimension");
  assert.deepEqual(series, []);
});

// --- SECURITY REGRESSION: stored XSS via uploaded file content -----------
//
// A manager/coach/discipline name comes straight from the uploaded
// .xlsx file (SPEC.md §7: shared, no-auth link viewed by multiple
// staff). It must be escaped before it reaches the innerHTML-rendered
// bar label.

test("a malicious manager name is rendered as inert text, not an executable tag", () => {
  const maliciousBreakdowns = {
    by_manager: {
      '<img src=x onerror="alert(document.cookie)">': { renewal_rate: 0.5, renewed_count: 1, total_count: 2 },
    },
    by_coach: {},
    by_discipline: {},
  };

  const html = renderDimensionBreakdownHtml(maliciousBreakdowns, "manager");

  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes('onerror="alert'));
  assert.ok(html.includes("&lt;img"));
});

test("buildDimensionBreakdownSeries itself returns the raw (unescaped) label — escaping happens only at render time", () => {
  const maliciousBreakdowns = {
    by_manager: { "<b>x</b>": { renewal_rate: 1, renewed_count: 1, total_count: 1 } },
    by_coach: {},
    by_discipline: {},
  };

  const series = buildDimensionBreakdownSeries(maliciousBreakdowns, "manager");

  assert.equal(series[0].label, "<b>x</b>"); // raw data layer, not HTML-escaped
});
