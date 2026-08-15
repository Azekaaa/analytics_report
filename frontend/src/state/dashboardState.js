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
// LOCAL-SCRIPT MIGRATION: `status`/`payload`/`error` used to be driven
// by `fetch()` responses (`"loading"` while a request was in flight).
// There's no network now — the generated HTML embeds its data directly,
// so the page initializes straight into `"loaded"` with that embedded
// data, and a filter change synchronously recomputes via
// `frontend/src/aggregation.js` instead of awaiting a response. The
// shape is otherwise unchanged, so every consuming component's
// subscribe-based re-render pattern needed no changes at all.
//
// State shape:
//   status: "idle" | "loading" | "loaded" | "error"
//   payload: the full dashboard JSON (kpis/trends/breakdowns/at_risk/
//     delta/cleaning_report) — embedded at generation time, or
//     recomputed client-side on a filter change. `null` before the
//     embedded data has been loaded into state (should be near-instant
//     in practice, since it's already on the page, not fetched).
//   error: null, or { type: "generic", message: "..." } — kept for
//     structural consistency with the rest of the app, though a
//     synchronous local recompute has far fewer failure modes than an
//     HTTP request did.
//   sourceInfo: { fileName, generatedAt } | null — which local file was
//     processed and when, for SourceInfo.js's display (replaces
//     UploadPanel.js's live upload UI — see that file's docstring).
//   filterOptions (T19): { managers: [...], coaches: [...], disciplines: [...] } —
//     derived from the *initial unfiltered* embedded payload. This is
//     what FilterBar's dropdowns are populated from, so filtering down
//     to one manager doesn't also shrink the list of other managers
//     you could switch to.
//   activeFilters (T19): { manager, coach, discipline, dateFrom, dateTo } —
//     the currently selected filter values, all empty strings by
//     default (meaning "no filter" on that dimension).

export const DEFAULT_FILTERS = { manager: "", coach: "", discipline: "", dateFrom: "", dateTo: "" };
const DEFAULT_FILTER_OPTIONS = { managers: [], coaches: [], disciplines: [] };

let state = {
  status: "idle",
  payload: null,
  error: null,
  sourceInfo: null,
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

// Raw processed rows (current + previous), the cleaning report, and
// "today" — everything frontend/src/aggregation.js needs to recompute
// the dashboard on a filter change. Deliberately NOT part of the
// reactive `state` object above: unlike `payload`/`activeFilters`, this
// never changes after the generated page's bootstrap script sets it
// once from the embedded data, so nothing needs to re-render when it's
// set — only `getRawData()`'s callers (FilterBar.js, AtRiskTable.js's
// CSV export) read it, on demand.
let rawData = null;

export function setRawData(data) {
  rawData = data;
}

export function getRawData() {
  return rawData;
}

// Derives the full set of filter dropdown options from the *initial
// unfiltered* embedded dashboard payload. Deliberately only ever
// computed once, from that initial payload — never re-derived from a
// filtered recompute's narrower breakdowns (see FilterBar.js). A blank
// manager/coach/discipline serializes as the literal string `"null"`
// (see DimensionBreakdownChart.js's same note) — excluded here rather
// than offered as a selectable filter value.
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
    sourceInfo: null,
    filterOptions: { ...DEFAULT_FILTER_OPTIONS },
    activeFilters: { ...DEFAULT_FILTERS },
  };
  rawData = null;
  listeners.clear();
}
