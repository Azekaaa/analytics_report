// Tests for frontend/src/aggregation.js — created for the local-script
// migration. Fixtures mirror backend/tests/test_aggregation.py,
// test_at_risk.py, and test_delta.py's, so a value computed here can be
// directly checked against the same value already hand-verified in the
// Python test suite (parity, not just "this function doesn't crash").

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFilters,
  atRiskRowsToCsv,
  buildAtRiskList,
  computeBreakdowns,
  computeDelta,
  computeKpis,
  computeTrends,
  dateOnly,
  recomputeDashboard,
  sanitizeCsvCell,
} from "../src/aggregation.js";

const TODAY = { year: 2024, month: 3, day: 15 };

function row(overrides = {}) {
  return {
    id: 1,
    client_id: "C1",
    manager: "MgrA",
    coach: "CoachA",
    discipline: "Yoga",
    sale_date: "2024-03-01T00:00:00",
    end_date: "2024-03-10T00:00:00",
    cancelled: false,
    status: "renewed",
    days_overdue: null,
    ...overrides,
  };
}

// --- dateOnly --------------------------------------------------------------

test("dateOnly parses an ISO datetime string down to year/month/day", () => {
  assert.deepEqual(dateOnly("2024-01-31T00:00:00"), { year: 2024, month: 1, day: 31, iso: "2024-01-31" });
});

test("dateOnly parses a bare ISO date string", () => {
  assert.deepEqual(dateOnly("2024-01-31"), { year: 2024, month: 1, day: 31, iso: "2024-01-31" });
});

test("dateOnly returns null for null/undefined/empty", () => {
  assert.equal(dateOnly(null), null);
  assert.equal(dateOnly(undefined), null);
  assert.equal(dateOnly(""), null);
});

// --- computeKpis (mirrors test_aggregation.py's ComputeKpisTest) -----------

test("hand-verifiable KPI numbers match the Python test's fixture exactly", () => {
  const rows = [
    row({ id: 1, manager: "MgrA", status: "renewed" }),
    row({ id: 2, manager: "MgrA", status: "due_this_month", days_overdue: 0 }),
    row({ id: 3, manager: "MgrA", status: "overdue_1mo", days_overdue: 45 }),
    row({ id: 4, manager: "MgrB", status: "renewed" }),
    row({ id: 5, manager: "MgrB", status: "overdue_2mo", days_overdue: 70 }),
    row({ id: 6, manager: "MgrA", status: "cancelled", cancelled: true }),
  ];

  const result = computeKpis(rows, TODAY);

  assert.equal(result.renewal_rate, 2 / 5);
  assert.equal(result.renewed_count, 2);
  assert.equal(result.not_renewed_count, 3);
  assert.equal(result.status_counts.renewed, 2);
  assert.equal(result.status_counts.due_this_month, 1);
  assert.equal(result.status_counts.overdue_1mo, 1);
  assert.equal(result.status_counts.overdue_2mo, 1);
  assert.equal(result.status_counts.cancelled, 1);
});

test("filtering by manager restricts to that manager's rows only", () => {
  const rows = [
    row({ id: 1, manager: "MgrA", status: "renewed" }),
    row({ id: 4, manager: "MgrB", status: "renewed" }),
    row({ id: 5, manager: "MgrB", status: "overdue_2mo" }),
  ];

  const result = computeKpis(rows, TODAY, { manager: "MgrB" });

  assert.equal(result.renewal_rate, 1 / 2);
  assert.equal(result.renewed_count, 1);
  assert.equal(result.not_renewed_count, 1);
});

test("cancelled rows are excluded from the renewal-rate denominator entirely (0/0 -> null)", () => {
  const rows = [row({ id: 1, status: "cancelled", cancelled: true })];

  const result = computeKpis(rows, TODAY);

  assert.equal(result.renewal_rate, null);
  assert.equal(result.renewed_count, 0);
  assert.equal(result.not_renewed_count, 0);
});

test("no amount column reports revenue_available: false, not a fabricated zero", () => {
  const rows = [row({ id: 1 })]; // no "amount" key anywhere

  const result = computeKpis(rows, TODAY);

  assert.equal(result.revenue_available, false);
  assert.equal(result.revenue_this_month, null);
  assert.equal(result.revenue_prior_month, null);
});

test("revenue computed correctly, cancelled rows excluded, matching the Python fixture", () => {
  const rows = [
    row({ id: 1, sale_date: "2024-03-05T00:00:00", amount: 1000 }),
    row({ id: 2, sale_date: "2024-03-20T00:00:00", amount: 500 }),
    row({ id: 3, sale_date: "2024-02-10T00:00:00", amount: 750 }),
    row({ id: 4, sale_date: "2024-01-01T00:00:00", amount: 999 }),
    row({ id: 5, sale_date: "2024-03-01T00:00:00", amount: 10000, cancelled: true, status: "cancelled" }),
  ];

  const result = computeKpis(rows, TODAY);

  assert.equal(result.revenue_available, true);
  assert.equal(result.revenue_this_month, 1500);
  assert.equal(result.revenue_prior_month, 750);
});

test("a non-numeric amount value is skipped, not a crash (parity with the Python regression fix)", () => {
  const rows = [
    row({ id: 1, sale_date: "2024-03-05T00:00:00", amount: "not-a-number" }),
    row({ id: 2, sale_date: "2024-03-06T00:00:00", amount: 500 }),
  ];

  const result = computeKpis(rows, TODAY); // must not throw

  assert.equal(result.revenue_available, true);
  assert.equal(result.revenue_this_month, 500);
});

// --- computeBreakdowns -------------------------------------------------

test("per-manager breakdown sums to the overall total, matching the Python fixture", () => {
  const rows = [
    row({ id: 1, manager: "MgrA", status: "renewed" }),
    row({ id: 2, manager: "MgrA", status: "due_this_month" }),
    row({ id: 3, manager: "MgrA", status: "overdue_1mo" }),
    row({ id: 4, manager: "MgrB", status: "renewed" }),
    row({ id: 5, manager: "MgrB", status: "overdue_2mo" }),
    row({ id: 6, manager: "MgrA", status: "cancelled", cancelled: true }),
  ];

  const breakdowns = computeBreakdowns(rows);

  assert.equal(breakdowns.by_manager.MgrA.renewal_rate, 1 / 3);
  assert.equal(breakdowns.by_manager.MgrA.total_count, 3);
  assert.equal(breakdowns.by_manager.MgrB.renewal_rate, 1 / 2);
  assert.equal(breakdowns.by_manager.MgrB.total_count, 2);
});

test("a manager with only cancelled rows has no entry at all (not a fabricated 0/0 bucket)", () => {
  const rows = [row({ id: 1, manager: "MgrA", status: "cancelled", cancelled: true })];

  const breakdowns = computeBreakdowns(rows);

  assert.equal("MgrA" in breakdowns.by_manager, false);
});

test("a blank/null discipline groups under the literal string 'null', matching Python's json.dumps behavior", () => {
  const rows = [
    row({ id: 1, discipline: "Yoga", status: "renewed" }),
    row({ id: 2, discipline: null, status: "overdue_1mo" }),
  ];

  const breakdowns = computeBreakdowns(rows);

  assert.ok("null" in breakdowns.by_discipline);
  assert.equal(breakdowns.by_discipline.null.total_count, 1);
});

// --- computeTrends -------------------------------------------------------

test("monthly renewal rate and revenue series match the Python fixture exactly", () => {
  const rows = [
    row({ id: 1, end_date: "2024-01-15T00:00:00", sale_date: "2024-01-01T00:00:00", status: "renewed", amount: 100 }),
    row({ id: 2, end_date: "2024-01-20T00:00:00", sale_date: "2024-01-05T00:00:00", status: "overdue_2mo", amount: 200 }),
    row({ id: 3, end_date: "2024-02-10T00:00:00", sale_date: "2024-02-01T00:00:00", status: "renewed", amount: 300 }),
  ];

  const trends = computeTrends(rows);

  assert.deepEqual(trends.renewal_rate_by_month, [
    { month: "2024-01", renewal_rate: 0.5, renewed_count: 1, total_count: 2 },
    { month: "2024-02", renewal_rate: 1.0, renewed_count: 1, total_count: 1 },
  ]);
  assert.equal(trends.revenue_available, true);
  assert.deepEqual(trends.revenue_by_month, [
    { month: "2024-01", revenue: 300 },
    { month: "2024-02", revenue: 300 },
  ]);
});

// --- buildAtRiskList -------------------------------------------------------

test("only Blue/Orange/Red(+dormant) statuses appear in the at-risk list", () => {
  const rows = [
    row({ id: 1, status: "renewed" }),
    row({ id: 2, status: "due_this_month" }),
    row({ id: 3, status: "overdue_1mo" }),
    row({ id: 4, status: "overdue_2mo" }),
    row({ id: 5, status: "cancelled" }),
    row({ id: 6, status: "dormant" }),
  ];

  const atRisk = buildAtRiskList(rows);

  assert.deepEqual(atRisk.map((r) => r.id), [2, 3, 4, 6]);
});

// --- computeDelta (mirrors test_delta.py) ---------------------------------

test("no previous rows returns the no-comparison marker, not an empty-looking delta", () => {
  const result = computeDelta([row({ id: 1, status: "renewed" })], null);

  assert.equal(result.comparison_available, false);
  assert.deepEqual(result.newly_renewed, []);
  assert.deepEqual(result.newly_at_risk, []);
});

test("same id moving from at-risk to renewed is newly renewed", () => {
  const previous = [row({ id: 1, status: "overdue_1mo" })];
  const current = [row({ id: 1, status: "renewed" })];

  const result = computeDelta(current, previous);

  assert.deepEqual(result.newly_renewed.map((m) => m.id), [1]);
});

test("client_id fallback matches a renewal that changed id", () => {
  const previous = [row({ id: 1, client_id: "C1", status: "overdue_2mo" })];
  const current = [row({ id: 2, client_id: "C1", status: "renewed" })];

  const result = computeDelta(current, previous);

  assert.deepEqual(result.newly_renewed.map((m) => m.id), [2]);
});

test("cancelled rows are excluded from both sides of the delta", () => {
  const previous = [row({ id: 1, status: "overdue_1mo", cancelled: true })];
  const current = [row({ id: 1, status: "renewed", cancelled: true })];

  const result = computeDelta(current, previous);

  assert.deepEqual(result.newly_renewed, []);
  assert.deepEqual(result.newly_at_risk, []);
});

// --- recomputeDashboard: full-payload parity ------------------------------

test("recomputeDashboard returns the same top-level shape as the Python payload", () => {
  const rows = [row({ id: 1, status: "overdue_1mo" })];
  const result = recomputeDashboard(rows, null, { skipped_missing_fields: 0, skipped_duplicates: 0 }, TODAY);

  assert.deepEqual(Object.keys(result).sort(), [
    "at_risk",
    "breakdowns",
    "cleaning_report",
    "delta",
    "kpis",
    "trends",
  ]);
});

test("filters narrow at_risk consistently with kpis, matching filtered-view expectations", () => {
  const rows = [
    row({ id: 1, manager: "MgrX", status: "due_this_month" }),
    row({ id: 2, manager: "MgrY", status: "overdue_1mo" }),
  ];

  const result = recomputeDashboard(rows, null, {}, TODAY, { manager: "MgrX" });

  assert.equal(result.at_risk.length, 1);
  assert.equal(result.at_risk[0].manager, "MgrX");
  assert.equal(result.kpis.not_renewed_count, 1);
});

// --- CSV export / formula-injection sanitization (security regression) ----

test("sanitizeCsvCell prefixes all four formula-trigger characters", () => {
  assert.equal(sanitizeCsvCell("=cmd|'/c calc'!A1"), "'=cmd|'/c calc'!A1");
  assert.equal(sanitizeCsvCell("+1+1"), "'+1+1");
  assert.equal(sanitizeCsvCell("-2+3"), "'-2+3");
  assert.equal(sanitizeCsvCell("@SUM(A1:A10)"), "'@SUM(A1:A10)");
});

test("sanitizeCsvCell leaves ordinary text unchanged", () => {
  assert.equal(sanitizeCsvCell("Иванов Иван"), "Иванов Иван");
  assert.equal(sanitizeCsvCell("Coach = Best"), "Coach = Best"); // trigger char not at position 0
});

test("atRiskRowsToCsv renders a header-only CSV for an empty list", () => {
  const csv = atRiskRowsToCsv([]);
  const lines = csv.trim().split("\r\n");

  assert.equal(lines.length, 1);
  assert.equal(lines[0], "Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status");
});

test("atRiskRowsToCsv sanitizes a formula payload in every untrusted column", () => {
  const atRiskRows = buildAtRiskList([
    row({ id: 1, student_name: "=A1", discipline: "+A1", coach: "-A1", manager: "@A1", status: "overdue_1mo" }),
  ]);

  const csv = atRiskRowsToCsv(atRiskRows);
  const firstDataLine = csv.trim().split("\r\n")[1];

  assert.ok(firstDataLine.startsWith("'=A1,'+A1,'-A1,'@A1"));
});

test("atRiskRowsToCsv quotes a field containing a comma, per RFC 4180", () => {
  const atRiskRows = buildAtRiskList([
    row({ id: 1, student_name: "Smith, John", status: "overdue_1mo" }),
  ]);

  const csv = atRiskRowsToCsv(atRiskRows);

  assert.ok(csv.includes('"Smith, John"'));
});

// --- applyFilters ------------------------------------------------------

test("applyFilters narrows by date range against end_date", () => {
  const rows = [
    row({ id: 1, end_date: "2024-01-31T00:00:00" }),
    row({ id: 2, end_date: "2024-06-30T00:00:00" }),
  ];

  const result = applyFilters(rows, { dateTo: "2024-02-01" });

  assert.deepEqual(result.map((r) => r.id), [1]);
});
