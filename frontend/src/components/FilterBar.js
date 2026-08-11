// FilterBar — T19.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same
// DOM-free-logic/thin-wrapper split as T12–T18.
//
// On any filter change, re-fetches `/dashboard` with the new query
// params and merges the result into the shared app-state container
// (T12) — since KpiSummary/trend charts/breakdown charts/AtRiskTable/
// DeltaCallout all read from that same state, they update automatically
// with no per-component filter logic, per the ticket's own description.
//
// SECURITY FIX (code review follow-up): dropdown option values
// (manager/coach/discipline names) come straight from the uploaded
// .xlsx file and are now escaped via `escapeHtml` before being placed
// in both the `value` attribute and the visible option text.

import { fetchDashboard } from "../api/client.js";
import { DEFAULT_FILTERS, getState, setState, subscribe } from "../state/dashboardState.js";
import { escapeHtml } from "../utils/html.js";

// Pure: maps the UI-facing filters object to the query-param shape
// (this is exactly what `fetchDashboard` builds a URL from — exposed
// separately so it's directly testable, per the ticket's acceptance
// criterion "emits correct query params on interaction").
export function buildQueryParams(filters) {
  const params = {};
  if (filters.manager) params.manager = filters.manager;
  if (filters.coach) params.coach = filters.coach;
  if (filters.discipline) params.discipline = filters.discipline;
  if (filters.dateFrom) params.date_from = filters.dateFrom;
  if (filters.dateTo) params.date_to = filters.dateTo;
  return params;
}

// Core filter-change flow, independent of which input triggered it.
// `deps` exists so tests can inject a mocked `fetchDashboardImpl`/
// `setStateImpl` instead of hitting the real network or real store —
// same DI pattern as `handleFileSelected` (T12).
export async function applyFilterChange(newFilters, deps = {}) {
  const fetchDashboardImpl = deps.fetchDashboardImpl || fetchDashboard;
  const setStateImpl = deps.setStateImpl || setState;

  setStateImpl({ status: "loading", error: null, activeFilters: newFilters });

  try {
    const payload = await fetchDashboardImpl(newFilters);
    // Deliberately does NOT touch `filterOptions` — a filtered
    // /dashboard response's breakdowns are narrower than the full
    // dataset, and the dropdowns must keep offering every option, not
    // just the ones still present after filtering.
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
