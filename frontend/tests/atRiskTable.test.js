// Tests for frontend/src/components/AtRiskTable.js — T16.
//
// mountAtRiskTable's click handling touches real DOM (no jsdom — see
// /DEVIATIONS.md). These tests exercise the DOM-free filtering,
// sorting, and sort-state-transition logic, plus the HTML rendering.

import test from "node:test";
import assert from "node:assert/strict";
import {
  filterAtRiskRows,
  nextSortState,
  renderAtRiskTableHtml,
  sortAtRiskRows,
} from "../src/components/AtRiskTable.js";

const MIXED_ROWS = [
  { id: 1, student_name: "Renewed Member", status: "renewed", end_date: "2024-01-10T00:00:00", days_overdue: null },
  { id: 2, student_name: "Cancelled Member", status: "cancelled", end_date: "2024-01-05T00:00:00", days_overdue: null },
  { id: 3, student_name: "Due Member", discipline: "Yoga", coach: "CoachA", manager: "Mgr1",
    status: "due_this_month", end_date: "2024-03-01T00:00:00", days_overdue: 0 },
  { id: 4, student_name: "Overdue Member A", discipline: "Swim", coach: "CoachB", manager: "Mgr2",
    status: "overdue_1mo", end_date: "2024-01-20T00:00:00", days_overdue: 45 },
  { id: 5, student_name: "Overdue Member B", discipline: "Yoga", coach: "CoachA", manager: "Mgr1",
    status: "overdue_2mo", end_date: "2023-12-01T00:00:00", days_overdue: 70 },
  { id: 6, student_name: "Dormant Member", status: "dormant", end_date: "2022-01-01T00:00:00", days_overdue: 700 },
];

// --- acceptance criterion 1: only at-risk rows appear ---------------------

test("filterAtRiskRows excludes renewed and cancelled, keeps blue/orange/red/dormant", () => {
  const filtered = filterAtRiskRows(MIXED_ROWS);

  assert.deepEqual(
    filtered.map((row) => row.id),
    [3, 4, 5, 6]
  );
});

test("filterAtRiskRows is safe with non-array input", () => {
  assert.deepEqual(filterAtRiskRows(null), []);
  assert.deepEqual(filterAtRiskRows(undefined), []);
});

test("renderAtRiskTableHtml from a mixed-status payload renders only at-risk rows", () => {
  const html = renderAtRiskTableHtml(MIXED_ROWS);

  assert.ok(!html.includes("Renewed Member"));
  assert.ok(!html.includes("Cancelled Member"));
  assert.ok(html.includes("Due Member"));
  assert.ok(html.includes("Overdue Member A"));
  assert.ok(html.includes("Overdue Member B"));
  assert.ok(html.includes("Dormant Member"));

  const tbodyMatch = html.match(/<tbody>([\s\S]*)<\/tbody>/);
  const bodyRowCount = (tbodyMatch[1].match(/<tr>/g) || []).length;
  assert.equal(bodyRowCount, 4); // exactly the 4 at-risk rows, header row excluded
});

test("no at-risk rows at all renders a placeholder, not an empty/broken table", () => {
  const html = renderAtRiskTableHtml([
    { id: 1, status: "renewed" },
    { id: 2, status: "cancelled" },
  ]);

  assert.ok(html.includes("chart-placeholder"));
  assert.ok(!html.includes("<table"));
});

// --- acceptance criterion 2: sorting, ascending then descending -----------

test("sortAtRiskRows sorts a text column ascending", () => {
  const atRisk = filterAtRiskRows(MIXED_ROWS);
  const sorted = sortAtRiskRows(atRisk, "student_name", "asc");

  assert.deepEqual(
    sorted.map((row) => row.student_name),
    ["Dormant Member", "Due Member", "Overdue Member A", "Overdue Member B"]
  );
});

test("sortAtRiskRows sorts a text column descending", () => {
  const atRisk = filterAtRiskRows(MIXED_ROWS);
  const sorted = sortAtRiskRows(atRisk, "student_name", "desc");

  assert.deepEqual(
    sorted.map((row) => row.student_name),
    ["Overdue Member B", "Overdue Member A", "Due Member", "Dormant Member"]
  );
});

test("sortAtRiskRows sorts a numeric column (days_overdue) ascending and descending", () => {
  const atRisk = filterAtRiskRows(MIXED_ROWS);

  const ascending = sortAtRiskRows(atRisk, "days_overdue", "asc");
  assert.deepEqual(ascending.map((row) => row.days_overdue), [0, 45, 70, 700]);

  const descending = sortAtRiskRows(atRisk, "days_overdue", "desc");
  assert.deepEqual(descending.map((row) => row.days_overdue), [700, 70, 45, 0]);
});

test("sortAtRiskRows sorts a date column (end_date) correctly via ISO string ordering", () => {
  const atRisk = filterAtRiskRows(MIXED_ROWS);
  const sorted = sortAtRiskRows(atRisk, "end_date", "asc");

  // id 6: 2022-01-01, id 5: 2023-12-01, id 4: 2024-01-20, id 3: 2024-03-01
  assert.deepEqual(
    sorted.map((row) => row.id),
    [6, 5, 4, 3]
  );
});

test("clicking a column header once sorts ascending, clicking it again sorts descending", () => {
  let sortState = null;

  sortState = nextSortState(sortState, "student_name");
  assert.deepEqual(sortState, { column: "student_name", direction: "asc" });

  sortState = nextSortState(sortState, "student_name");
  assert.deepEqual(sortState, { column: "student_name", direction: "desc" });

  sortState = nextSortState(sortState, "student_name");
  assert.deepEqual(sortState, { column: "student_name", direction: "asc" });
});

test("clicking a different column resets to ascending rather than toggling", () => {
  let sortState = { column: "student_name", direction: "desc" };

  sortState = nextSortState(sortState, "days_overdue");

  assert.deepEqual(sortState, { column: "days_overdue", direction: "asc" });
});

test("renderAtRiskTableHtml reflects the active sort state in row order", () => {
  const htmlAsc = renderAtRiskTableHtml(MIXED_ROWS, { column: "days_overdue", direction: "asc" });
  const dueIndex = htmlAsc.indexOf("Due Member");
  const dormantIndex = htmlAsc.indexOf("Dormant Member");
  assert.ok(dueIndex < dormantIndex); // days_overdue 0 comes before 700
});

// --- SECURITY REGRESSION: stored XSS via uploaded file content -----------
//
// student_name/discipline/coach/manager come straight from the
// uploaded .xlsx file (SPEC.md §7: shared, no-auth link viewed by
// multiple staff). Every field must be escaped before it reaches the
// innerHTML-rendered table.

test("a malicious student_name (img onerror) is rendered as inert text, not an executable tag", () => {
  const maliciousRows = [
    {
      id: 1,
      student_name: '<img src=x onerror="alert(document.cookie)">',
      discipline: "Yoga",
      coach: "Coach1",
      manager: "Mgr1",
      status: "overdue_1mo",
      end_date: "2024-01-31T00:00:00",
      days_overdue: 10,
    },
  ];

  const html = renderAtRiskTableHtml(maliciousRows);

  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes('onerror="alert'));
  assert.ok(html.includes("&lt;img"));
});

test("a malicious value in every untrusted column is escaped, not just student_name", () => {
  const payload = "<script>alert(1)</script>";
  const maliciousRows = [
    {
      id: 1,
      student_name: payload,
      discipline: payload,
      coach: payload,
      manager: payload,
      status: "overdue_1mo",
      end_date: "2024-01-31T00:00:00",
      days_overdue: 10,
    },
  ];

  const html = renderAtRiskTableHtml(maliciousRows);

  assert.ok(!html.includes("<script>"));
  assert.equal((html.match(/&lt;script&gt;/g) || []).length, 4); // one per field
});

test("a closing-tag-breakout payload in manager cannot escape its <td>", () => {
  const maliciousRows = [
    {
      id: 1,
      student_name: "Normal Name",
      discipline: "Yoga",
      coach: "Coach1",
      manager: '</td><td>injected',
      status: "overdue_1mo",
      end_date: "2024-01-31T00:00:00",
      days_overdue: 10,
    },
  ];

  const html = renderAtRiskTableHtml(maliciousRows);

  assert.ok(!html.includes("</td><td>injected"));
  assert.ok(html.includes("&lt;/td&gt;&lt;td&gt;injected"));
});
