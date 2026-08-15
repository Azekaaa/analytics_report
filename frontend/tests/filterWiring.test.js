// Integration-style test for T19: "confirming a filter change updates
// shared state and that at least two dependent components (e.g. KPI
// summary and at-risk table) reflect the change." Uses the REAL shared
// store (dashboardState.js) and the REAL component functions from
// KpiSummary.js and AtRiskTable.js — only the local recompute call
// (`recomputeDashboardImpl`) is mocked.

import test from "node:test";
import assert from "node:assert/strict";
import { applyFilterChange } from "../src/components/FilterBar.js";
import { buildKpiViewModel } from "../src/components/KpiSummary.js";
import { filterAtRiskRows } from "../src/components/AtRiskTable.js";
import { buildDeltaViewModel } from "../src/components/DeltaCallout.js";
import { getState, setState, _resetForTests } from "../src/state/dashboardState.js";

const UNFILTERED_PAYLOAD = {
  kpis: {
    renewal_rate: 0.5,
    revenue_available: false,
    status_counts: { renewed: 2, due_this_month: 1, overdue_1mo: 1, overdue_2mo: 0, dormant: 0, cancelled: 0 },
  },
  breakdowns: {
    by_manager: { Mgr1: {}, Mgr2: {} },
    by_coach: { CoachA: {}, CoachB: {} },
    by_discipline: { Yoga: {}, Swim: {} },
  },
  at_risk: [
    { id: 1, student_name: "A", manager: "Mgr1", status: "due_this_month", days_overdue: 0 },
    { id: 2, student_name: "B", manager: "Mgr2", status: "overdue_1mo", days_overdue: 20 },
  ],
  delta: { comparison_available: false, newly_renewed: [], newly_at_risk: [] },
  cleaning_report: {},
};

// What a real filtered local recompute (manager=Mgr1) would produce:
// only Mgr1's rows remain, everywhere.
const FILTERED_PAYLOAD = {
  kpis: {
    renewal_rate: 0.0,
    revenue_available: false,
    status_counts: { renewed: 0, due_this_month: 1, overdue_1mo: 0, overdue_2mo: 0, dormant: 0, cancelled: 0 },
  },
  breakdowns: {
    by_manager: { Mgr1: { renewal_rate: 0.0, renewed_count: 0, total_count: 1 } },
    by_coach: { CoachA: {} },
    by_discipline: { Yoga: {} },
  },
  at_risk: [{ id: 1, student_name: "A", manager: "Mgr1", status: "due_this_month", days_overdue: 0 }],
  delta: { comparison_available: false, newly_renewed: [], newly_at_risk: [] },
  cleaning_report: {},
};

test("a filter change updates shared state, and KPI summary + at-risk table both reflect it", async () => {
  _resetForTests();
  setState({ status: "loaded", payload: UNFILTERED_PAYLOAD, error: null });

  // Before filtering: both real components see the unfiltered data.
  const kpiBefore = buildKpiViewModel(getState().payload.kpis);
  const atRiskBefore = filterAtRiskRows(getState().payload.at_risk);
  assert.equal(kpiBefore.renewalRateText, "50.0%");
  assert.equal(atRiskBefore.length, 2);

  // Apply the filter change (local recompute mocked; everything else real).
  const newFilters = { manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" };
  await applyFilterChange(newFilters, {
    recomputeDashboardImpl: async (filters) => {
      assert.deepEqual(filters, newFilters); // confirms the real filters were passed through
      return FILTERED_PAYLOAD;
    },
  });

  // After filtering: shared state itself reflects the change.
  assert.equal(getState().status, "loaded");
  assert.deepEqual(getState().payload, FILTERED_PAYLOAD);
  assert.deepEqual(getState().activeFilters, newFilters);

  // Both dependent components, reading the SAME shared state, now see
  // the filtered data — with no per-component filter logic of their own.
  const kpiAfter = buildKpiViewModel(getState().payload.kpis);
  const atRiskAfter = filterAtRiskRows(getState().payload.at_risk);
  assert.equal(kpiAfter.renewalRateText, "0.0%");
  assert.equal(atRiskAfter.length, 1);
  assert.equal(atRiskAfter[0].manager, "Mgr1");

  // A third dependent component (delta callout) also reflects the same
  // shared state consistently, with no special-casing.
  const deltaAfter = buildDeltaViewModel(getState().payload.delta);
  assert.equal(deltaAfter.comparisonAvailable, false);
});

test("filterOptions survive a filter change even though the filtered payload's breakdowns are narrower", async () => {
  _resetForTests();
  // Simulate what the bootstrap script would have set from the embedded data.
  setState({
    status: "loaded",
    payload: UNFILTERED_PAYLOAD,
    error: null,
    filterOptions: { managers: ["Mgr1", "Mgr2"], coaches: ["CoachA", "CoachB"], disciplines: ["Yoga", "Swim"] },
  });

  await applyFilterChange(
    { manager: "Mgr1", coach: "", discipline: "", dateFrom: "", dateTo: "" },
    { recomputeDashboardImpl: async () => FILTERED_PAYLOAD }
  );

  // The filtered response's breakdowns only have Mgr1/CoachA/Yoga, but
  // the dropdown options must still offer the full original set.
  assert.deepEqual(getState().filterOptions, {
    managers: ["Mgr1", "Mgr2"],
    coaches: ["CoachA", "CoachB"],
    disciplines: ["Yoga", "Swim"],
  });
});
