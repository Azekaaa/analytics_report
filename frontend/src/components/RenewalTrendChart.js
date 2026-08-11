// RenewalTrendChart — T14.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`. Same split
// as T12/T13: DOM-free series-extraction/rendering functions, plus a
// thin `mountRenewalTrendChart(container)`.

import { computeLinePoints, renderLineChartSvg } from "../charts/lineChart.js";
import { getState, subscribe } from "../state/dashboardState.js";

// Extracts the `{label, value}` series `computeLinePoints` expects from
// the `trends` section of the dashboard payload (T8/T10). Safe with
// `undefined`/`null`/malformed input — returns an empty series rather
// than throwing.
export function buildRenewalTrendSeries(trends) {
  if (!trends || !Array.isArray(trends.renewal_rate_by_month)) {
    return [];
  }
  return trends.renewal_rate_by_month.map((entry) => ({
    label: entry.month,
    value: entry.renewal_rate,
  }));
}

export function renderRenewalTrendChartHtml(trends) {
  const series = buildRenewalTrendSeries(trends);
  if (series.length === 0) {
    return `<div class="chart-placeholder">No renewal-rate trend data yet.</div>`;
  }
  const computed = computeLinePoints(series);
  return `<div class="renewal-trend-chart">${renderLineChartSvg(computed)}</div>`;
}

export function mountRenewalTrendChart(container) {
  const render = (state) => {
    const trends = state.payload ? state.payload.trends : null;
    container.innerHTML = renderRenewalTrendChartHtml(trends);
  };
  subscribe(render);
  render(getState());
}
