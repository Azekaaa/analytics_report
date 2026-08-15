// FilterBar — T19, adapted for the local-script migration.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same
// DOM-free-logic/thin-wrapper split as T12–T18.
//
// LOCAL-SCRIPT MIGRATION: on any filter change, this used to re-fetch
// `/dashboard` with new query params. There's no server now — it
// synchronously recomputes the dashboard via
// `frontend/src/aggregation.js` (a JS port of the same backend logic)
// against the raw processed rows embedded in the page, and merges the
// result into shared app state (T12) exactly as before — since
// KpiSummary/trend charts/breakdown charts/AtRiskTable/DeltaCallout all
// read from that same state, they update automatically with no
// per-component filter logic, unchanged from the original design.
//
// SECURITY FIX (code review follow-up, predates this migration):
// dropdown option values (manager/coach/discipline names) come
// straight from the processed .xlsx file and are escaped via
// `escapeHtml` before being placed in both the `value` attribute and
// the visible option text.

import { recomputeDashboard } from "../aggregation.js";
import { DEFAULT_FILTERS, getRawData, getState, setState, subscribe } from "../state/dashboardState.js";
import { escapeHtml } from "../utils/html.js";

// Recomputes the dashboard payload locally from the embedded raw rows
// — the default implementation `applyFilterChange` uses. A separate,
// named function (rather than inlining this in `applyFilterChange`) so
// tests can inject a fake in its place via `deps` without needing to
// populate `getRawData()` first.
export function recomputeFromRawData(filters) {
  const raw = getRawData();
  return recomputeDashboard(raw.rows, raw.previousRows, raw.cleaningReport, raw.today, filters);
}

// Core filter-change flow, independent of which input triggered it.
// `deps` exists so tests can inject a mocked `recomputeDashboardImpl`/
// `setStateImpl` instead of touching the real embedded data or the
// real store — same DI pattern as `handleFileSelected` (T12). Kept
// `async` even though the local recompute is synchronous, so callers
// and existing call sites don't need to change shape.
export async function applyFilterChange(newFilters, deps = {}) {
  const recomputeDashboardImpl = deps.recomputeDashboardImpl || recomputeFromRawData;
  const setStateImpl = deps.setStateImpl || setState;

  setStateImpl({ status: "loading", error: null, activeFilters: newFilters });

  try {
    const payload = await recomputeDashboardImpl(newFilters);
    // Deliberately does NOT touch `filterOptions` — a filtered
    // recompute's breakdowns are narrower than the full dataset, and
    // the dropdowns must keep offering every option, not just the
    // ones still present after filtering.
    setStateImpl({ status: "loaded", payload, error: null, activeFilters: newFilters });
  } catch (error) {
    setStateImpl({
      status: "error",
      error: { type: "generic", message: error.message },
      activeFilters: newFilters,
    });
  }
}

function optionTagsHtml(values, selectedValue) {
  const options = [`<option value="">All</option>`];
  for (const value of values) {
    const isSelected = value === selectedValue ? " selected" : "";
    const escapedValue = escapeHtml(value);
    options.push(`<option value="${escapedValue}"${isSelected}>${escapedValue}</option>`);
  }
  return options.join("");
}

export function renderFilterBarHtml(filterOptions, activeFilters) {
  const options = filterOptions || { managers: [], coaches: [], disciplines: [] };
  const active = activeFilters || DEFAULT_FILTERS;

  return `
    <div class="filter-bar">
      <label>Manager
        <select id="filter-manager">${optionTagsHtml(options.managers, active.manager)}</select>
      </label>
      <label>Coach
        <select id="filter-coach">${optionTagsHtml(options.coaches, active.coach)}</select>
      </label>
      <label>Discipline
        <select id="filter-discipline">${optionTagsHtml(options.disciplines, active.discipline)}</select>
      </label>
      <label>From
        <input type="date" id="filter-date-from" value="${escapeHtml(active.dateFrom)}" />
      </label>
      <label>To
        <input type="date" id="filter-date-to" value="${escapeHtml(active.dateTo)}" />
      </label>
    </div>
  `;
}

export function mountFilterBar(container) {
  const render = (state) => {
    container.innerHTML = renderFilterBarHtml(state.filterOptions, state.activeFilters);

    const managerEl = container.querySelector("#filter-manager");
    const coachEl = container.querySelector("#filter-coach");
    const disciplineEl = container.querySelector("#filter-discipline");
    const dateFromEl = container.querySelector("#filter-date-from");
    const dateToEl = container.querySelector("#filter-date-to");

    const onChange = () => {
      applyFilterChange({
        manager: managerEl.value,
        coach: coachEl.value,
        discipline: disciplineEl.value,
        dateFrom: dateFromEl.value,
        dateTo: dateToEl.value,
      });
    };

    [managerEl, coachEl, disciplineEl, dateFromEl, dateToEl].forEach((el) =>
      el.addEventListener("change", onChange)
    );
  };

  subscribe(render);
  render(getState());
}
