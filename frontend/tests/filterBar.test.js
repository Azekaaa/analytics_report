// Tests for frontend/src/components/FilterBar.js — T19.
//
// mountFilterBar's real DOM/event wiring is untested here (no jsdom —
// see /DEVIATIONS.md). These cover the DOM-free logic: query-param
// construction and the filter-change flow (via dependency injection,
// same pattern as UploadPanel's handleFileSelected).

import test from "node:test";
import assert from "node:assert/strict";
import { applyFilterChange, buildQueryParams, renderFilterBarHtml } from "../src/components/FilterBar.js";

// --- acceptance criterion 1: correct query params on interaction --------

test("buildQueryParams maps UI filter fields to the backend's expected query param names", () => {
  const params = buildQueryParams({
    manager: "Mgr1",
    coach: "CoachA",
    discipline: "Yoga",
    dateFrom: "2024-01-01",
    dateTo: "2024-01-31",
  });

  assert.deepEqual(params, {
    manager: "Mgr1",
    coach: "CoachA",
    discipline: "Yoga",
    date_from: "2024-01-01",
    date_to: "2024-01-31",
  });
});

test("buildQueryParams omits empty/unset fields rather than sending blank params", () => {
  const params = buildQueryParams({ manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" });

  assert.deepEqual(params, { manager: "Mgr1" });
});

test("applyFilterChange calls fetchDashboard with exactly the selected filters", async () => {
  let receivedFilters;
  const fetchDashboardImpl = async (filters) => {
    receivedFilters = filters;
    return { kpis: {}, trends: {}, breakdowns: {}, at_risk: [], delta: {}, cleaning_report: {} };
  };

  await applyFilterChange(
    { manager: "Mgr1", coach: "", discipline: "Yoga", dateFrom: "", dateTo: "" },
    { fetchDashboardImpl, setStateImpl: () => {} }
  );

  assert.deepEqual(receivedFilters, { manager: "Mgr1", coach: "", discipline: "Yoga", dateFrom: "", dateTo: "" });
});

// --- acceptance criterion 2 (partial — see filterWiring.test.js for the ---
// --- full cross-component check): shared state reflects filtered data ---

test("applyFilterChange sets loading, then loaded with the new payload and activeFilters", async () => {
  const calls = [];
  const fakePayload = { kpis: { renewal_rate: 0.9 } };
  const fetchDashboardImpl = async () => fakePayload;
  const setStateImpl = (partial) => calls.push(partial);
  const newFilters = { manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" };

  await applyFilterChange(newFilters, { fetchDashboardImpl, setStateImpl });

  assert.equal(calls[0].status, "loading");
  assert.deepEqual(calls[0].activeFilters, newFilters);
  assert.equal(calls[1].status, "loaded");
  assert.deepEqual(calls[1].payload, fakePayload);
  assert.deepEqual(calls[1].activeFilters, newFilters);
});

test("applyFilterChange never touches filterOptions — filtering must not shrink the dropdowns", async () => {
  const calls = [];
  const fetchDashboardImpl = async () => ({ kpis: {} });
  const setStateImpl = (partial) => calls.push(partial);

  await applyFilterChange({ manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" }, {
    fetchDashboardImpl,
    setStateImpl,
  });

  for (const call of calls) {
    assert.ok(!("filterOptions" in call));
  }
});

test("applyFilterChange sets an error state on fetch failure, keeping activeFilters updated", async () => {
  const calls = [];
  const fetchDashboardImpl = async () => {
    throw new Error("network down");
  };
  const setStateImpl = (partial) => calls.push(partial);
  const newFilters = { manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" };

  await applyFilterChange(newFilters, { fetchDashboardImpl, setStateImpl });

  const lastCall = calls[calls.length - 1];
  assert.equal(lastCall.status, "error");
  assert.equal(lastCall.error.type, "generic");
  assert.deepEqual(lastCall.activeFilters, newFilters);
});

// --- acceptance criterion 3: dropdown options derived from loaded dataset -

test("renderFilterBarHtml renders one option per value in filterOptions, plus 'All'", () => {
  const html = renderFilterBarHtml(
    { managers: ["Mgr1", "Mgr2"], coaches: ["CoachA"], disciplines: ["Yoga", "Swim"] },
    { manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" }
  );

  assert.ok(html.includes(`<option value="Mgr1">Mgr1</option>`));
  assert.ok(html.includes(`<option value="Mgr2">Mgr2</option>`));
  assert.ok(html.includes(`<option value="CoachA">CoachA</option>`));
  assert.ok(html.includes(`<option value="Yoga">Yoga</option>`));
  assert.ok(html.includes(`<option value="Swim">Swim</option>`));
});

test("renderFilterBarHtml marks the currently active filter value as selected", () => {
  const html = renderFilterBarHtml(
    { managers: ["Mgr1", "Mgr2"], coaches: [], disciplines: [] },
    { manager: "Mgr2", coach: "", discipline: "", dateFrom: "", dateTo: "" }
  );

  assert.ok(html.includes(`<option value="Mgr2" selected>Mgr2</option>`));
  assert.ok(!html.includes(`<option value="Mgr1" selected>`));
});

test("renderFilterBarHtml is safe with missing filterOptions/activeFilters", () => {
  const html = renderFilterBarHtml(null, null);
  assert.ok(html.includes("filter-bar"));
});

// --- SECURITY REGRESSION: stored XSS via uploaded file content -----------
//
// Dropdown option values (manager/coach/discipline names) come
// straight from the uploaded .xlsx file (SPEC.md §7: shared, no-auth
// link viewed by multiple staff). They must be escaped in BOTH the
// `value` attribute and the visible option text.

test("a malicious manager option value is rendered as inert text, not an executable tag", () => {
  const html = renderFilterBarHtml(
    { managers: ['<img src=x onerror="alert(document.cookie)">'], coaches: [], disciplines: [] },
    { manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" }
  );

  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes('onerror="alert'));
  assert.ok(html.includes("&lt;img"));
});

test("an attribute-breakout payload in an option value cannot escape the value attribute", () => {
  const html = renderFilterBarHtml(
    { managers: ['"><script>alert(1)</script>'], coaches: [], disciplines: [] },
    { manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" }
  );

  assert.ok(!html.includes('"><script>'));
  assert.ok(!html.includes("<script>"));
});
