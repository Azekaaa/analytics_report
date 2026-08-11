// Dashboard page composition & layout — T18.
//
// Assembles the individually-built components (T12's UploadPanel, T21's
// DataQualityNotice, T19's FilterBar, T13's KpiSummary, T14's trend
// charts, T15's breakdown charts, T16's AtRiskTable, T17's
// DeltaCallout) into one page, per SPEC.md §7 step 3: KPI summary,
// then the delta callout (surfaced prominently, right after the
// headline numbers per SPEC.md §6), then the trend charts, then the
// breakdown charts (status bucket, then one per dimension —
// manager/coach/discipline, per SPEC.md §5's three separate
// breakdowns), then the at-risk table. The data-quality notice sits
// right after the upload panel (what happened with your upload, before
// anything else), and the filter bar after that, since SPEC.md §5 says
// filters apply across every view that follows it.
//
// The upload panel stays visible in both the empty and populated
// states (not just before data arrives) — SPEC.md doesn't say the
// upload control should disappear once data loads, and letting a
// manager upload a newer file without a page reload is clearly useful,
// consistent with T9's storage design already supporting repeated
// uploads.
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
import { mountUploadPanel } from "../components/UploadPanel.js";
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
  { id: "upload-panel", mount: (el) => mountUploadPanel(el) },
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
// app state, which section ids should be visible right now? Before any
// upload (`state.payload` is falsy), only the upload panel — per
// SPEC.md §7 steps 1–2, and directly matching T18's acceptance
// criterion that no other component is present in that state, not
// merely hidden.
export function computeVisibleSectionIds(state) {
  if (!state || !state.payload) {
    return ["upload-panel"];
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
// never re-mounted or removed afterward — once a real dashboard payload
// exists, it stays displayed even if a later re-upload attempt fails
// (T12's error handling already never clears `payload` on a failed
// upload, only `status`/`error`), so there is no "populated -> empty"
// transition to handle here.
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
