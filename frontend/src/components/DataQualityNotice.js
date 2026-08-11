// DataQualityNotice — T21.
//
// DEVIATION (see /DEVIATIONS.md): `.js` instead of `.jsx`, same
// DOM-free-logic/thin-wrapper split as T12–T20.
//
// Surfaces T4's skipped-row counts (already included in every
// dashboard payload's `cleaning_report`, per T10) in a small
// dismissible notice, so a manager can see "why do I have fewer rows
// than expected" without digging through the export by hand.
//
// Dismissal is local UI state, not shared app state — but it's keyed
// to a signature of the cleaning report's actual numbers, not simply
// reset on every re-render: the report is a property of the *uploaded
// file* (computed once, before any filtering), so a filter change
// re-fetches the same report and a dismissed notice should stay
// dismissed. A genuinely new upload (different skipped counts) resets
// it, since that's new information worth re-surfacing.

import { getState, subscribe } from "../state/dashboardState.js";

export function buildDataQualityViewModel(cleaningReport) {
  const skippedMissingFields = (cleaningReport && cleaningReport.skipped_missing_fields) || 0;
  const skippedDuplicates = (cleaningReport && cleaningReport.skipped_duplicates) || 0;
  return {
    hasIssues: skippedMissingFields > 0 || skippedDuplicates > 0,
    skippedMissingFields,
    skippedDuplicates,
  };
}

export function renderDataQualityNoticeHtml(cleaningReport, dismissed = false) {
  const viewModel = buildDataQualityViewModel(cleaningReport);
  if (!viewModel.hasIssues || dismissed) {
    return "";
  }

  const parts = [];
  if (viewModel.skippedMissingFields > 0) {
    const noun = viewModel.skippedMissingFields === 1 ? "row" : "rows";
    parts.push(`${viewModel.skippedMissingFields} ${noun} skipped due to missing data`);
  }
  if (viewModel.skippedDuplicates > 0) {
    const noun = viewModel.skippedDuplicates === 1 ? "row" : "rows";
    parts.push(`${viewModel.skippedDuplicates} duplicate ${noun} skipped`);
  }

  return `
    <div class="data-quality-notice">
      <span>${parts.join("; ")}.</span>
      <button type="button" id="data-quality-dismiss-button" aria-label="Dismiss">&times;</button>
    </div>
  `;
}

function cleaningReportSignature(cleaningReport) {
  if (!cleaningReport) {
    return null;
  }
  return [
    cleaningReport.skipped_missing_fields || 0,
    cleaningReport.skipped_duplicates || 0,
    cleaningReport.total_input || 0,
  ].join(":");
}

export function mountDataQualityNotice(container) {
  let dismissed = false;
  let lastSignature = null;

  const render = (state) => {
    const cleaningReport = state.payload ? state.payload.cleaning_report : null;
    const signature = cleaningReportSignature(cleaningReport);
    if (signature !== lastSignature) {
      dismissed = false; // a genuinely different report — surface it again
      lastSignature = signature;
    }
    container.innerHTML = renderDataQualityNoticeHtml(cleaningReport, dismissed);
  };

  container.addEventListener("click", (event) => {
    if (event.target.closest("#data-quality-dismiss-button")) {
      dismissed = true;
      render(getState());
    }
  });

  subscribe(render);
  render(getState());
}
