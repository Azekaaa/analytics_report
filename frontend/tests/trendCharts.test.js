// Tests for RenewalTrendChart.js and RevenueTrendChart.js — T14.
//
// Neither mountXxxChart is exercised here (no jsdom — see
// /DEVIATIONS.md). These test the DOM-free series-building and HTML
// string rendering, which is where T14's acceptance criteria actually
// live ("correct number of data points with correct values", "empty
// data renders a placeholder", "revenue unavailable renders the
// explicit placeholder").

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRenewalTrendSeries,
  renderRenewalTrendChartHtml,
} from "../src/components/RenewalTrendChart.js";
import {
  buildRevenueTrendSeries,
  renderRevenueTrendChartHtml,
} from "../src/components/RevenueTrendChart.js";

const SAMPLE_TRENDS = {
  renewal_rate_by_month: [
    { month: "2024-01", renewal_rate: 0.5, renewed_count: 1, total_count: 2 },
    { month: "2024-02", renewal_rate: 1.0, renewed_count: 1, total_count: 1 },
  ],
  revenue_available: true,
  revenue_by_month: [
    { month: "2024-01", revenue: 1000 },
    { month: "2024-02", revenue: 1500 },
  ],
};

// --- RenewalTrendChart ---------------------------------------------------

test("RenewalTrendChart: sample data produces the correct number of points with correct values", () => {
  const series = buildRenewalTrendSeries(SAMPLE_TRENDS);

  assert.equal(series.length, 2);
  assert.deepEqual(series, [
    { label: "2024-01", value: 0.5 },
    { label: "2024-02", value: 1.0 },
  ]);
});

test("RenewalTrendChart: sample data renders an actual chart, not a placeholder", () => {
  const html = renderRenewalTrendChartHtml(SAMPLE_TRENDS);

  assert.ok(html.includes("<svg"));
  assert.ok(!html.includes("chart-placeholder"));
});

test("RenewalTrendChart: empty trend data renders a placeholder, not a broken chart", () => {
  const html = renderRenewalTrendChartHtml({ renewal_rate_by_month: [] });

  assert.ok(html.includes("chart-placeholder"));
  assert.ok(!html.includes("<svg"));
});

test("RenewalTrendChart: missing/malformed trends renders a placeholder without throwing", () => {
  const html = renderRenewalTrendChartHtml(null);
  assert.ok(html.includes("chart-placeholder"));
});

// --- RevenueTrendChart ----------------------------------------------------

test("RevenueTrendChart: sample data produces the correct number of points with correct values", () => {
  const series = buildRevenueTrendSeries(SAMPLE_TRENDS);

  assert.equal(series.length, 2);
  assert.deepEqual(series, [
    { label: "2024-01", value: 1000 },
    { label: "2024-02", value: 1500 },
  ]);
});

test("RevenueTrendChart: sample data renders an actual chart, not a placeholder", () => {
  const html = renderRevenueTrendChartHtml(SAMPLE_TRENDS);

  assert.ok(html.includes("<svg"));
  assert.ok(!html.includes("chart-placeholder"));
});

test("RevenueTrendChart: empty revenue data (but available) renders a placeholder, not a broken chart", () => {
  const html = renderRevenueTrendChartHtml({ revenue_available: true, revenue_by_month: [] });

  assert.ok(html.includes("chart-placeholder"));
  assert.ok(!html.includes("<svg"));
});

test("RevenueTrendChart: revenue_available false renders the explicit unavailable placeholder", () => {
  const html = renderRevenueTrendChartHtml({ revenue_available: false, revenue_by_month: null });

  assert.ok(html.includes("revenue-unavailable"));
  assert.ok(html.includes("Revenue data not available"));
  assert.ok(!html.includes("<svg"));
});

test("RevenueTrendChart: missing trends entirely also renders the unavailable placeholder, not a crash", () => {
  const html = renderRevenueTrendChartHtml(null);

  assert.ok(html.includes("Revenue data not available"));
});
