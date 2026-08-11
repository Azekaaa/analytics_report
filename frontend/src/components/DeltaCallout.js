// DeltaCallout — T17.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same
// DOM-free-logic/thin-wrapper split as T12–T16.
//
// Reads the `delta` section of the dashboard payload (T9/T10):
// `{ comparison_available: bool, newly_renewed: [...], newly_at_risk: [...] }`.
// Per SPEC.md §6, a first-ever upload (no prior file to compare
// against) must render a distinct "no prior upload" note — never a
// `0`, which would misleadingly read as "nothing changed" rather than
// "nothing to compare."

import { getState, subscribe } from "../state/dashboardState.js";

// Builds a display-ready view model from the `delta` payload. Safe
// with `undefined`/`null` (before any upload at all) — treated the
// same as "no comparison available" rather than throwing.
export function buildDeltaViewModel(delta) {
  if (!delta || !delta.comparison_available) {
    return { comparisonAvailable: false, newlyRenewedCount: 0, newlyAtRiskCount: 0 };
  }
  return {
    comparisonAvailable: true,
    newlyRenewedCount: (delta.newly_renewed || []).length,
    newlyAtRiskCount: (delta.newly_at_risk || []).length,
  };
}

export function renderDeltaCalloutHtml(delta) {
  const viewModel = buildDeltaViewModel(delta);

  if (!viewModel.comparisonAvailable) {
    return `<div class="delta-callout delta-callout-no-comparison">No prior upload to compare against yet.</div>`;
  }

  return `
    <div class="delta-callout">
      <span class="delta-newly-renewed">${viewModel.newlyRenewedCount} member${viewModel.newlyRenewedCount === 1 ? "" : "s"} renewed since yesterday</span>
      <span class="delta-newly-at-risk">${viewModel.newlyAtRiskCount} member${viewModel.newlyAtRiskCount === 1 ? "" : "s"} newly overdue</span>
    </div>
  `;
}

export function mountDeltaCallout(container) {
  const render = (state) => {
    const delta = state.payload ? state.payload.delta : null;
    container.innerHTML = renderDeltaCalloutHtml(delta);
  };
  subscribe(render);
  render(getState());
}
