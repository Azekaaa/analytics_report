// KpiSummary — T13.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx` (no React/
// bundler). Same split as T12's UploadPanel: DOM-free view-model and
// formatting functions (unit-tested under Node) plus a thin
// `mountKpiSummary(container)` that wires them to real DOM.
//
// Assumption made explicit (not decided silently): revenue's currency
// and locale are unconfirmed — the `amount` column itself is a
// documented stub (SPEC.md §10, backend/parsing/schema.py's
// AMOUNT_COLUMN). Rendering a currency symbol would presume something
// not in evidence, so revenue numbers are shown as plain
// thousands-separated numbers with no symbol.

import { getState, subscribe } from "../state/dashboardState.js";
import { STATUS_LABELS, STATUS_ORDER } from "../constants/status.js";

export function formatPercent(value) {
  if (value === null || value === undefined) {
    return "\u2014"; // em dash: no computable rate (e.g. 0/0)
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function formatNumber(value) {
  if (value === null || value === undefined) {
    return "\u2014";
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function formatRevenueDelta(thisMonth, priorMonth) {
  if (thisMonth === null || thisMonth === undefined || priorMonth === null || priorMonth === undefined) {
    return null;
  }
  const delta = thisMonth - priorMonth;
  if (delta === 0) {
    return { direction: "unchanged", amountText: formatNumber(0) };
  }
  return {
    direction: delta > 0 ? "up" : "down",
    amountText: formatNumber(Math.abs(delta)),
  };
}

// Builds a plain, display-ready object from a `kpis` payload (the
// `kpis` section of the dashboard JSON from T8/T10). Safe to call with
// `undefined`/`null` — e.g. before any upload has happened — so this
// never needs to be guarded by its caller.
export function buildKpiViewModel(kpis) {
  if (!kpis) {
    return {
      isEmpty: true,
      renewalRateText: formatPercent(null),
      revenueAvailable: false,
      revenueThisMonthText: null,
      revenuePriorMonthText: null,
      revenueDelta: null,
      statusCounts: STATUS_ORDER.map((status) => ({ status, label: STATUS_LABELS[status], count: 0 })),
    };
  }

  const statusCounts = STATUS_ORDER.map((status) => ({
    status,
    label: STATUS_LABELS[status],
    count: (kpis.status_counts && kpis.status_counts[status]) || 0,
  }));

  return {
    isEmpty: false,
    renewalRateText: formatPercent(kpis.renewal_rate),
    revenueAvailable: Boolean(kpis.revenue_available),
    revenueThisMonthText: kpis.revenue_available ? formatNumber(kpis.revenue_this_month) : null,
    revenuePriorMonthText: kpis.revenue_available ? formatNumber(kpis.revenue_prior_month) : null,
    revenueDelta: kpis.revenue_available
      ? formatRevenueDelta(kpis.revenue_this_month, kpis.revenue_prior_month)
      : null,
    statusCounts,
  };
}

function renderStatusCountsHtml(statusCounts) {
  return statusCounts
    .map(({ label, count }) => `<li><span class="kpi-status-label">${label}</span>: ${count}</li>`)
    .join("");
}

function renderRevenueSectionHtml(viewModel) {
  if (!viewModel.revenueAvailable) {
    return `<p class="kpi-revenue-unavailable">Revenue data not available in this export.</p>`;
  }
  const delta = viewModel.revenueDelta;
  const deltaHtml = delta
    ? `<span class="kpi-revenue-delta kpi-revenue-delta-${delta.direction}">(${delta.direction} ${delta.amountText} vs last month)</span>`
    : "";
  return `
    <p class="kpi-revenue">
      This month: ${viewModel.revenueThisMonthText} &middot;
      Prior month: ${viewModel.revenuePriorMonthText}
      ${deltaHtml}
    </p>
  `;
}

export function renderKpiSummaryHtml(viewModel) {
  return `
    <div class="kpi-summary">
      <div class="kpi-renewal-rate">
        <span class="kpi-label">Overall renewal rate</span>
        <span class="kpi-value">${viewModel.renewalRateText}</span>
      </div>
      ${renderRevenueSectionHtml(viewModel)}
      <ul class="kpi-status-counts">
        ${renderStatusCountsHtml(viewModel.statusCounts)}
      </ul>
    </div>
  `;
}

export function mountKpiSummary(container) {
  const render = (state) => {
    const kpis = state.payload ? state.payload.kpis : null;
    container.innerHTML = renderKpiSummaryHtml(buildKpiViewModel(kpis));
  };
  subscribe(render);
  render(getState());
}
