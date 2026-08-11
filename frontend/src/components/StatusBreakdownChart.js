// StatusBreakdownChart — T15.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same split
// as T12–T14. A stacked bar rendered as plain HTML/CSS divs sized by
// percentage width — simple proportional bars don't need SVG
// coordinate math the way T14's line chart did.

import { getState, subscribe } from "../state/dashboardState.js";
import { STATUS_COLORS, STATUS_LABELS, STATUS_ORDER } from "../constants/status.js";

// Builds the segment data for the stacked bar from `kpis.status_counts`
// (T8/T10's payload). Safe with `undefined`/`null` — returns an empty
// array rather than throwing.
export function buildStatusBreakdownSegments(kpis) {
  if (!kpis || !kpis.status_counts) {
    return [];
  }
  const counts = kpis.status_counts;
  const total = STATUS_ORDER.reduce((sum, status) => sum + (counts[status] || 0), 0);

  return STATUS_ORDER.map((status) => {
    const count = counts[status] || 0;
    const percent = total > 0 ? (count / total) * 100 : 0;
    return { status, label: STATUS_LABELS[status], count, percent, color: STATUS_COLORS[status] };
  });
}

export function renderStatusBreakdownHtml(kpis) {
  const segments = buildStatusBreakdownSegments(kpis);
  const total = segments.reduce((sum, segment) => sum + segment.count, 0);

  if (total === 0) {
    return `<div class="chart-placeholder">No status data yet.</div>`;
  }

  const bars = segments
    .filter((segment) => segment.count > 0)
    .map(
      (segment) =>
        `<div class="status-segment" style="width:${segment.percent.toFixed(2)}%;background:${segment.color};" title="${segment.label}: ${segment.count}"></div>`
    )
    .join("");

  const legend = segments
    .map(
      (segment) =>
        `<li><span class="legend-swatch" style="background:${segment.color};"></span>${segment.label}: ${segment.count}</li>`
    )
    .join("");

  return `
    <div class="status-breakdown-chart">
      <div class="status-breakdown-bar">${bars}</div>
      <ul class="status-breakdown-legend">${legend}</ul>
    </div>
  `;
}

export function mountStatusBreakdownChart(container) {
  const render = (state) => {
    const kpis = state.payload ? state.payload.kpis : null;
    container.innerHTML = renderStatusBreakdownHtml(kpis);
  };
  subscribe(render);
  render(getState());
}
