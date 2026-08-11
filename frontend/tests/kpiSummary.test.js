// Tests for frontend/src/components/KpiSummary.js — T13.
//
// mountKpiSummary itself touches real DOM (no jsdom available — see
// /DEVIATIONS.md). These tests exercise the DOM-free view-model and
// formatting/rendering functions it's built from.

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildKpiViewModel,
  formatNumber,
  formatPercent,
  formatRevenueDelta,
  renderKpiSummaryHtml,
} from "../src/components/KpiSummary.js";

// --- formatPercent / formatNumber ---------------------------------------

test("formatPercent renders a fraction as a one-decimal percentage", () => {
  assert.equal(formatPercent(0.5), "50.0%");
  assert.equal(formatPercent(1 / 3), "33.3%");
});

test("formatPercent renders an em dash for null/undefined (no computable rate)", () => {
  assert.equal(formatPercent(null), "\u2014");
  assert.equal(formatPercent(undefined), "\u2014");
});

test("formatNumber renders thousands separators with no currency symbol", () => {
  assert.equal(formatNumber(1234), "1,234");
  assert.equal(formatNumber(0), "0");
});

test("formatRevenueDelta returns null when either side is missing", () => {
  assert.equal(formatRevenueDelta(null, 100), null);
  assert.equal(formatRevenueDelta(100, undefined), null);
});

test("formatRevenueDelta reports the direction and magnitude of change", () => {
  assert.deepEqual(formatRevenueDelta(1500, 1000), { direction: "up", amountText: "500" });
  assert.deepEqual(formatRevenueDelta(800, 1000), { direction: "down", amountText: "200" });
  assert.deepEqual(formatRevenueDelta(1000, 1000), { direction: "unchanged", amountText: "0" });
});

// --- buildKpiViewModel / renderKpiSummaryHtml: representative payload --

test("a representative payload renders all KPI values with correct formatting", () => {
  const kpis = {
    renewal_rate: 0.6667,
    revenue_available: true,
    revenue_this_month: 15000,
    revenue_prior_month: 12000,
    status_counts: {
      renewed: 4,
      due_this_month: 2,
      overdue_1mo: 1,
      overdue_2mo: 1,
      dormant: 0,
      cancelled: 1,
    },
  };

  const viewModel = buildKpiViewModel(kpis);
  const html = renderKpiSummaryHtml(viewModel);

  assert.equal(viewModel.renewalRateText, "66.7%");
  assert.ok(html.includes("66.7%"));
  assert.ok(html.includes("15,000"));
  assert.ok(html.includes("12,000"));
  assert.ok(html.includes("up 3,000"));
  assert.ok(html.includes("Renewed"));
  assert.ok(html.includes(">4<") || html.includes(": 4"));
});

// --- revenue_available: false -----------------------------------------

test("revenue_available: false renders the explicit unavailable note, not a misleading zero", () => {
  const kpis = {
    renewal_rate: 0.5,
    revenue_available: false,
    revenue_this_month: null,
    revenue_prior_month: null,
    status_counts: { renewed: 1, due_this_month: 1, overdue_1mo: 0, overdue_2mo: 0, dormant: 0, cancelled: 0 },
  };

  const viewModel = buildKpiViewModel(kpis);
  const html = renderKpiSummaryHtml(viewModel);

  assert.equal(viewModel.revenueAvailable, false);
  assert.equal(viewModel.revenueThisMonthText, null);
  assert.ok(html.includes("Revenue data not available"));
  assert.ok(!html.includes("$0"));
  assert.ok(!/This month:\s*0/.test(html));
});

// --- zero/empty payload --------------------------------------------------

test("a zero-data payload (all zero counts, no computable rate) renders without crashing", () => {
  const kpis = {
    renewal_rate: null,
    revenue_available: true,
    revenue_this_month: 0,
    revenue_prior_month: 0,
    status_counts: { renewed: 0, due_this_month: 0, overdue_1mo: 0, overdue_2mo: 0, dormant: 0, cancelled: 0 },
  };

  const viewModel = buildKpiViewModel(kpis);
  const html = renderKpiSummaryHtml(viewModel);

  assert.equal(viewModel.renewalRateText, "\u2014");
  assert.ok(html.includes("\u2014"));
  assert.ok(html.length > 0);
});

test("a completely missing kpis payload (no upload yet) renders a safe empty state", () => {
  const viewModel = buildKpiViewModel(undefined);
  const html = renderKpiSummaryHtml(viewModel);

  assert.equal(viewModel.isEmpty, true);
  assert.equal(viewModel.renewalRateText, "\u2014");
  assert.equal(viewModel.statusCounts.every((entry) => entry.count === 0), true);
  assert.ok(html.length > 0); // did not throw, produced *something*
});
