// Dashboard page composition & layout — T18, adapted for the
// local-script migration.
//
// Assembles the individually-built components (SourceInfo — replaces
// T12's UploadPanel, see that file's docstring — T21's
// DataQualityNotice, T19's FilterBar, T13's KpiSummary, T14's trend
// charts, T15's breakdown charts, T16's AtRiskTable, T17's
// DeltaCallout) into one page, per SPEC.md §7 step 3: KPI summary,
// then the delta callout (surfaced prominently, right after the
// headline numbers per SPEC.md §6), then the trend charts, then the
// breakdown charts (status bucket, then one per dimension —
// manager/coach/discipline, per SPEC.md §5's three separate
// breakdowns), then the at-risk table. The source-info line sits right
// after at the top (what was processed, before anything else), and the
// filter bar after that, since SPEC.md §5 says filters apply across
// every view that follows it.
//
// LOCAL-SCRIPT MIGRATION: the generated page's bootstrap script embeds
// the dashboard payload and calls `setState`/`setRawData` BEFORE
// `mountDashboard` ever runs — there's no more "waiting for an upload"
// state, since there's no upload; the data is already on the page. The
// `state.payload` empty-state branch below is now a defensive fallback
// (e.g. if the embedded JSON somehow failed to parse) rather than a
// real day-to-day UX state.
//
// DEVIATION (see /DEVIATIONS.md) — a bigger one than T12–T17's, worth
// calling out on its own: this is the first ticket where the acceptance
// criteria are inherently *about* DOM composition (what's present in
// the DOM, in what order), not just logic that happens to touch DOM at
// the edges. There's no jsdom available to verify real DOM structure.
// Rather than leave this entirely unverified like T12–T17's mount
// functions, `mountDashboard` takes injectable dependencies (`sections`,
// `ensureSlot`, `getStateImpl`, `subscribeImpl` — same dependency-
// injection pattern already used in `handleFileSelected`), so tests can
// verify the actual decision logic — which sections get created, in
// what order, exactly once, and how a state transition affects that —
// using fake slots/sections instead of a real DOM. `computeVisibleSectionIds`
// itself needs no DOM or injection at all. What remains genuinely
// unverified is only `defaultEnsureSlot`'s real `document.createElement`/
// `appendChild` calls — the same class of gap already documented for
// T12–T17, not a new one.

import { getState, subscribe } from "../state/dashboardState.js";
import { mountSourceInfo } from "../components/SourceInfo.js";
import { mountDataQualityNotice } from "../components/DataQualityNotice.js";
import { mountFilterBar } from "../components/FilterBar.js";
import { mountKpiSummary } from "../components/KpiSummary.js";
import { mountDeltaCallout } from "../components/DeltaCallout.js";
import { mountRenewalTrendChart } from "../components/RenewalTrendChart.js";
import { mountRevenueTrendChart } from "../components/RevenueTrendChart.js";
import { mountStatusBreakdownChart } from "../components/StatusBreakdownChart.js";
import { mountDimensionBreakdownChart } from "../components/DimensionBreakdownChart.js";
import { mountAtRiskTable } from "../components/AtRiskTable.js";

// Declared once, in display order, so both the "what's visible" logic
// and the "what gets mounted" logic read from the same source of truth.
export const DEFAULT_SECTIONS = [
  { id: "source-info", mount: (el) => mountSourceInfo(el) },
  { id: "data-quality-notice", mount: (el) => mountDataQualityNotice(el) },
  { id: "filter-bar", mount: (el) => mountFilterBar(el) },
  { id: "kpi-summary", mount: (el) => mountKpiSummary(el) },
  { id: "delta-callout", mount: (el) => mountDeltaCallout(el) },
  { id: "renewal-trend-chart", mount: (el) => mountRenewalTrendChart(el) },
  { id: "revenue-trend-chart", mount: (el) => mountRevenueTrendChart(el) },
  { id: "status-breakdown-chart", mount: (el) => mountStatusBreakdownChart(el) },
  { id: "manager-breakdown-chart", mount: (el) => mountDimensionBreakdownChart(el, "manager") },
  { id: "coach-breakdown-chart", mount: (el) => mountDimensionBreakdownChart(el, "coach") },
  { id: "discipline-breakdown-chart", mount: (el) => mountDimensionBreakdownChart(el, "discipline") },
  { id: "at-risk-table", mount: (el) => mountAtRiskTable(el) },
];

const ALL_SECTION_IDS = DEFAULT_SECTIONS.map((section) => section.id);

// Pure decision logic — no DOM, no injection needed. Given the current
// app state, which section ids should be visible right now? If
// `state.payload` is somehow still falsy (the embedded data failed to
// load — should not happen in normal operation, since the bootstrap
// script sets it before mounting), show only the source-info line
// rather than a broken half-page of components with nothing to render.
export function computeVisibleSectionIds(state) {
  if (!state || !state.payload) {
    return ["source-info"];
  }
  return ALL_SECTION_IDS;
}

function defaultEnsureSlot(rootContainer, id) {
  let el = rootContainer.querySelector(`#${id}`);
  if (!el) {
    el = document.createElement("div");
    el.id = id;
    el.className = `dashboard-section dashboard-section-${id}`;
    rootContainer.appendChild(el);
  }
  return el;
}

// Mounts each section's slot into `rootContainer`, lazily: a section is
// only ever created and mounted the first time it becomes visible, and
// never re-mounted or removed afterward. In normal operation the
// embedded payload is present from the very first render, so every
// section mounts immediately, once, on page load.
export function mountDashboard(rootContainer, options = {}) {
  const sections = options.sections || DEFAULT_SECTIONS;
  const ensureSlot = options.ensureSlot || defaultEnsureSlot;
  const getStateImpl = options.getStateImpl || getState;
  const subscribeImpl = options.subscribeImpl || subscribe;

  const mountedIds = new Set();

  function render(state) {
    const visibleIds = computeVisibleSectionIds(state);
    for (const section of sections) {
      if (visibleIds.includes(section.id) && !mountedIds.has(section.id)) {
        const slot = ensureSlot(rootContainer, section.id);
        section.mount(slot);
        mountedIds.add(section.id);
      }
    }
  }

  subscribeImpl(render);
  render(getStateImpl());
}
