// RevenueTrendChart — T14.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`. Same split
// as RenewalTrendChart.

import { computeLinePoints, renderLineChartSvg } from "../charts/lineChart.js";
import { getState, subscribe } from "../state/dashboardState.js";

export function buildRevenueTrendSeries(trends) {
  if (!trends || !Array.isArray(trends.revenue_by_month)) {
    return [];
  }
  return trends.revenue_by_month.map((entry) => ({
    label: entry.month,
    value: entry.revenue,
  }));
}

export function renderRevenueTrendChartHtml(trends) {
  // Matches T13's handling: an explicit "not available" placeholder,
  // never a chart that quietly renders nothing and looks broken.
  if (!trends || !trends.revenue_available) {
    return `<div class="chart-placeholder revenue-unavailable">Revenue data not available in this export.</div>`;
  }

  const series = buildRevenueTrendSeries(trends);
  if (series.length === 0) {
    return `<div class="chart-placeholder">No revenue trend data yet.</div>`;
  }

  const computed = computeLinePoints(series);
  return `<div class="revenue-trend-chart">${renderLineChartSvg(computed, { strokeColor: "#16a34a" })}</div>`;
}

export function mountRevenueTrendChart(container) {
  const render = (state) => {
    const trends = state.payload ? state.payload.trends : null;
    container.innerHTML = renderRevenueTrendChartHtml(trends);
  };
  subscribe(render);
  render(getState());
}
