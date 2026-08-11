// Shared app-state container — T12, extended in T19.
//
// DEVIATION (see /DEVIATIONS.md): with no React (no Vite/bundler in
// this sandbox), there's no `useState`/context/Redux-style store
// available either. This is a minimal hand-rolled pub-sub store: a
// single state object, a `setState` that merges and notifies, and a
// `subscribe` for listeners. It fills the same role T12 describes —
// "the single source of truth the rest of the frontend reads from, so
// later tickets don't each invent their own data-fetching" — just
// without a framework underneath it.
//
// State shape:
//   status: "idle" | "loading" | "loaded" | "error"
//   payload: the full dashboard JSON from POST /upload or GET
//     /dashboard (kpis/trends/breakdowns/at_risk/delta/cleaning_report),
//     or null
//   error: null, or { type: "validation", missingColumns: [...] }
//     | { type: "generic", message: "..." }
//   filterOptions (T19): { managers: [...], coaches: [...], disciplines: [...] } —
//     derived from the most recent *unfiltered* payload (i.e. right
//     after an upload, never from a filtered /dashboard re-fetch — see
//     deriveFilterOptions below). This is what FilterBar's dropdowns
//     are populated from, so filtering down to one manager doesn't
//     also shrink the list of other managers you could switch to.
//   activeFilters (T19): { manager, coach, discipline, dateFrom, dateTo } —
//     the currently selected filter values, all empty strings by
//     default (meaning "no filter" on that dimension).

export const DEFAULT_FILTERS = { manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" };
const DEFAULT_FILTER_OPTIONS = { managers: [], coaches: [], disciplines: [] };

let state = {
  status: "idle",
  payload: null,
  error: null,
  filterOptions: { ...DEFAULT_FILTER_OPTIONS },
  activeFilters: { ...DEFAULT_FILTERS },
};

const listeners = new Set();

export function getState() {
  return state;
}

export function setState(partial) {
  state = { ...state, ...partial };
  for (const listener of listeners) {
    listener(state);
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Derives the full set of filter dropdown options from an *unfiltered*
// dashboard payload's breakdowns. Deliberately only ever called on an
// upload's own response (never on a filtered /dashboard re-fetch's
// response) — see UploadPanel.js/FilterBar.js for which is which.
// A blank manager/coach/discipline serializes from the backend as the
// literal JSON string `"null"` (see DimensionBreakdownChart.js's same
// note) — excluded here rather than offered as a selectable filter
// value.
export function deriveFilterOptions(payload) {
  if (!payload || !payload.breakdowns) {
    return { ...DEFAULT_FILTER_OPTIONS };
  }
  const namesFrom = (group) =>
    Object.keys(group || {})
      .filter((key) => key !== "null")
      .sort();
  return {
    managers: namesFrom(payload.breakdowns.by_manager),
    coaches: namesFrom(payload.breakdowns.by_coach),
    disciplines: namesFrom(payload.breakdowns.by_discipline),
  };
}

// Test-only: reset to the initial state so tests don't leak state into
// each other (there is no way to construct a fresh store instance,
// since this is a module-level singleton by design — every consumer
// imports the same one).
export function _resetForTests() {
  state = {
    status: "idle",
    payload: null,
    error: null,
    filterOptions: { ...DEFAULT_FILTER_OPTIONS },
    activeFilters: { ...DEFAULT_FILTERS },
  };
  listeners.clear();
}
