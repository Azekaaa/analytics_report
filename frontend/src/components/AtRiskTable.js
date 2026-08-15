// AtRiskTable — T16, extended in T20 with CSV export.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same split
// as T12–T15. Sort-state transitions (`nextSortState`) and the actual
// comparison (`sortAtRiskRows`) are pure and DOM-free; only
// `mountAtRiskTable`'s click handling touches real DOM.
//
// Filtering to at-risk statuses is done here too, even though the
// currently-displayed `at_risk` payload is already filtered — the
// ticket explicitly requires "shows only Blue/Orange/Red bucket rows",
// and that's directly testable at this layer without relying on the
// payload already having the right shape.
//
// LOCAL-SCRIPT MIGRATION: CSV export used to fetch a fresh CSV from the
// backend with the active filters. There's no server now — it builds
// the CSV locally, from whatever `state.payload.at_risk` is currently
// displayed (already correctly filtered, since FilterBar.js already
// recomputed it) via `frontend/src/aggregation.js`'s
// `atRiskRowsToCsv` (a straight port of the same backend logic,
// formula-injection sanitization included). The actual browser
// download (`triggerBrowserDownload`) is unchanged — same DI pattern,
// which is also literally what the ticket's own acceptance criterion
// asked for: "verified via mocked fetch and download trigger in
// tests" (now "mocked CSV builder", same idea).
//
// SECURITY FIX (code review follow-up): `student_name`/`discipline`/
// `coach`/`manager` come straight from the processed .xlsx file and are
// rendered via `innerHTML` — previously with NO escaping, a stored XSS
// (SPEC.md §7's shared no-auth link means this would execute for every
// viewer). Every such field is now passed through `escapeHtml` before
// interpolation; see `frontend/src/utils/html.js`.
//
// Also consolidated: `AT_RISK_STATUSES`/`STATUS_LABELS`/`STATUS_COLORS`
// used to be defined locally here (and independently, with drift risk,
// in KpiSummary.js/StatusBreakdownChart.js) — now imported from
// `frontend/src/constants/status.js`, the single source of truth.

import { atRiskRowsToCsv } from "../aggregation.js";
import { getState, subscribe } from "../state/dashboardState.js";
import { escapeHtml } from "../utils/html.js";
import { AT_RISK_STATUSES, STATUS_COLORS, STATUS_LABELS } from "../constants/status.js";

export const COLUMNS = [
  { key: "student_name", label: "Member" },
  { key: "discipline", label: "Discipline" },
  { key: "coach", label: "Coach" },
  { key: "manager", label: "Manager" },
  { key: "end_date", label: "End date" },
  { key: "days_overdue", label: "Days overdue" },
  { key: "status", label: "Status" },
];

const COLUMN_ACCESSORS = {
  student_name: (row) => row.student_name || "",
  discipline: (row) => row.discipline || "",
  coach: (row) => row.coach || "",
  manager: (row) => row.manager || "",
  end_date: (row) => row.end_date || "", // ISO strings sort correctly lexicographically
  days_overdue: (row) => (row.days_overdue === null || row.days_overdue === undefined ? -1 : row.days_overdue),
  status: (row) => row.status || "",
};

// Filters an arbitrary row list down to Blue/Orange/Red (+ dormant)
// bucket statuses only — never `"renewed"` or `"cancelled"`. Safe with
// non-array input.
export function filterAtRiskRows(rows) {
  if (!Array.isArray(rows)) {
    return [];
  }
  return rows.filter((row) => AT_RISK_STATUSES.includes(row.status));
}

export function sortAtRiskRows(rows, column, direction = "asc") {
  const accessor = COLUMN_ACCESSORS[column];
  if (!accessor) {
    return rows.slice();
  }
  const sorted = rows.slice().sort((a, b) => {
    const va = accessor(a);
    const vb = accessor(b);
    if (va < vb) return -1;
    if (va > vb) return 1;
    return 0;
  });
  if (direction === "desc") {
    sorted.reverse();
  }
  return sorted;
}

// Given the currently active sort (or `null`) and a column that was
// just clicked, returns the sort state that should apply next:
// - clicking a new column sorts it ascending
// - clicking the already-active column toggles asc <-> desc
export function nextSortState(currentSort, column) {
  if (!currentSort || currentSort.column !== column) {
    return { column, direction: "asc" };
  }
  return { column, direction: currentSort.direction === "asc" ? "desc" : "asc" };
}

const EXPORT_FILENAME = "at_risk.csv";

function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

// Builds the CSV from whatever `at_risk` list is currently in shared
// state — already correctly filtered, since FilterBar.js's recompute
// already narrowed it. `deps.getStateImpl` exists purely for testing
// without touching the real store.
export function buildAtRiskCsvFromState(deps = {}) {
  const getStateImpl = deps.getStateImpl || getState;
  const state = getStateImpl();
  const atRisk = state.payload ? state.payload.at_risk : [];
  return atRiskRowsToCsv(atRisk || []);
}

// Core export flow: build the CSV locally, then trigger a browser
// download. `deps` exists so tests can inject a mocked `buildCsvImpl`/
// `triggerDownloadImpl` instead of touching the real store or a real
// `<a>` click — same DI pattern as `handleFileSelected` (T12) and
// `applyFilterChange` (T19).
export async function exportAtRiskCsv(deps = {}) {
  const buildCsvImpl = deps.buildCsvImpl || (() => buildAtRiskCsvFromState());
  const triggerDownloadImpl = deps.triggerDownloadImpl || triggerBrowserDownload;

  const csvText = buildCsvImpl();
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  triggerDownloadImpl(blob, EXPORT_FILENAME);
}

function formatEndDate(value) {
  if (!value) {
    return "\u2014";
  }
  return String(value).slice(0, 10); // ISO date portion, e.g. "2024-01-31"
}

function headerCellHtml(column, sortState) {
  const isActive = sortState && sortState.column === column.key;
  const arrow = isActive ? (sortState.direction === "asc" ? " \u25b2" : " \u25bc") : "";
  return `<th data-column="${column.key}" class="at-risk-th${isActive ? " at-risk-th-active" : ""}">${column.label}${arrow}</th>`;
}

function rowHtml(row) {
  const color = STATUS_COLORS[row.status] || "#6b7280";
  const label = STATUS_LABELS[row.status] || escapeHtml(row.status);
  return `
    <tr>
      <td>${escapeHtml(row.student_name)}</td>
      <td>${escapeHtml(row.discipline)}</td>
      <td>${escapeHtml(row.coach)}</td>
      <td>${escapeHtml(row.manager)}</td>
      <td>${formatEndDate(row.end_date)}</td>
      <td>${row.days_overdue ?? "\u2014"}</td>
      <td><span class="at-risk-status-badge" style="background:${color};">${label}</span></td>
    </tr>
  `;
}

const EXPORT_BUTTON_HTML = `<button type="button" id="at-risk-export-button" class="at-risk-export-button">Export CSV</button>`;

export function renderAtRiskTableHtml(rows, sortState = null) {
  const atRiskRows = filterAtRiskRows(rows);

  if (atRiskRows.length === 0) {
    // Still offer the export button here — atRiskRowsToCsv returns a
    // valid header-only CSV for "no matching rows", not an error, so
    // there's no reason to hide the button just because the table is
    // empty right now.
    return `${EXPORT_BUTTON_HTML}<div class="chart-placeholder">No at-risk members.</div>`;
  }

  const sortedRows = sortState ? sortAtRiskRows(atRiskRows, sortState.column, sortState.direction) : atRiskRows;

  const headerHtml = COLUMNS.map((column) => headerCellHtml(column, sortState)).join("");
  const bodyHtml = sortedRows.map(rowHtml).join("");

  return `
    ${EXPORT_BUTTON_HTML}
    <table class="at-risk-table">
      <thead><tr>${headerHtml}</tr></thead>
      <tbody>${bodyHtml}</tbody>
    </table>
  `;
}

export function mountAtRiskTable(container) {
  let sortState = null;

  const render = () => {
    const state = getState();
    const rows = state.payload ? state.payload.at_risk : null;
    container.innerHTML = renderAtRiskTableHtml(rows, sortState);
  };

  container.addEventListener("click", (event) => {
    const exportButton = event.target.closest("#at-risk-export-button");
    if (exportButton) {
      exportAtRiskCsv();
      return;
    }

    const th = event.target.closest("th[data-column]");
    if (!th) {
      return;
    }
    sortState = nextSortState(sortState, th.dataset.column);
    render();
  });

  subscribe(render);
  render();
}
