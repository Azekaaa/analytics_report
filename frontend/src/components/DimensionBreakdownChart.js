// DimensionBreakdownChart — T15.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`. A single
// component parameterized by `dimension` ("manager" | "coach" |
// "discipline"), per the ticket's explicit instruction to render it
// three times with different props rather than duplicating it —
// there's exactly one `dimension` parameter threaded through every
// function here, not three near-identical files.
//
// SECURITY FIX (code review follow-up): `entry.label` (a manager/
// coach/discipline name) comes straight from the uploaded .xlsx file.
// It's now escaped via `escapeHtml` at the point it's interpolated
// into `renderDimensionBreakdownHtml`'s HTML — `buildDimensionBreakdownSeries`
// itself still returns the raw, unescaped label, since that's the pure
// data-building step and other consumers (tests, future callers)
// shouldn't be forced to un-escape it.

import { getState, subscribe } from "../state/dashboardState.js";
import { escapeHtml } from "../utils/html.js";

const BREAKDOWN_KEY_BY_DIMENSION = {
  manager: "by_manager",
  coach: "by_coach",
  discipline: "by_discipline",
};

// A manager/coach/discipline value that was blank in the source file
// serializes as the JSON string `"null"` (Python's json module
// stringifies a `None` dict key), not an actual `null` — an object key
// is always a string. Presenting the literal text "null" to a manager
// reading the chart would be confusing, so it's relabeled here.
function displayLabel(rawKey) {
  return rawKey === "null" ? "(unspecified)" : rawKey;
}

// Builds the bar series for one dimension from `breakdowns` (T8/T10's
// payload). Safe with `undefined`/`null`/an unknown `dimension` — all
// return an empty array rather than throwing. Sorted by renewal rate,
// descending, with rows that have no computable rate (0 total) last.
export function buildDimensionBreakdownSeries(breakdowns, dimension) {
  const key = BREAKDOWN_KEY_BY_DIMENSION[dimension];
  const group = breakdowns && key ? breakdowns[key] : null;
  if (!group) {
    return [];
  }

  return Object.keys(group)
    .map((rawKey) => {
      const entry = group[rawKey];
      return {
        label: displayLabel(rawKey),
        rate: entry.renewal_rate,
        renewedCount: entry.renewed_count,
        totalCount: entry.total_count,
      };
    })
    .sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
}

export function renderDimensionBreakdownHtml(breakdowns, dimension) {
  const series = buildDimensionBreakdownSeries(breakdowns, dimension);

  if (series.length === 0) {
    return `<div class="chart-placeholder">No ${dimension} breakdown data yet.</div>`;
  }

  const rows = series
    .map((entry) => {
      const hasRate = entry.rate !== null && entry.rate !== undefined;
      const percent = hasRate ? entry.rate * 100 : 0;
      const rateText = hasRate ? `${percent.toFixed(1)}%` : "\u2014";
      return `
        <div class="dimension-bar-row">
          <span class="dimension-bar-label">${escapeHtml(entry.label)}</span>
          <div class="dimension-bar-track">
            <div class="dimension-bar-fill" style="width:${percent.toFixed(2)}%;"></div>
          </div>
          <span class="dimension-bar-value">${rateText} (${entry.renewedCount}/${entry.totalCount})</span>
        </div>
      `;
    })
    .join("");

  return `<div class="dimension-breakdown-chart dimension-breakdown-${dimension}">${rows}</div>`;
}

export function mountDimensionBreakdownChart(container, dimension) {
  const render = (state) => {
    const breakdowns = state.payload ? state.payload.breakdowns : null;
    container.innerHTML = renderDimensionBreakdownHtml(breakdowns, dimension);
  };
  subscribe(render);
  render(getState());
}
