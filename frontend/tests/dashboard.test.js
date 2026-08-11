// Tests for frontend/src/pages/Dashboard.js — T18.
//
// This ticket's acceptance criteria are inherently about DOM
// composition, unlike T12–T17 where the core logic was DOM-free by
// design. With no jsdom available, `mountDashboard` takes injectable
// dependencies (fake sections, a fake slot-provider, a fake state
// store) so these tests verify the real decision/ordering logic —
// which sections get created, in what order, exactly once — without
// needing a real DOM. `computeVisibleSectionIds` needs no injection at
// all. See the DEVIATION note in Dashboard.js and /DEVIATIONS.md for
// what remains genuinely unverified (the real `document.createElement`
// calls inside `defaultEnsureSlot`).

import test from "node:test";
import assert from "node:assert/strict";
import { computeVisibleSectionIds, mountDashboard } from "../src/pages/Dashboard.js";

function makeFakeSections(ids) {
  const calls = [];
  const sections = ids.map((id) => ({
    id,
    mount: (el) => calls.push({ id, el }),
  }));
  return { sections, calls };
}

function makeFakeHarness(ids, initialState) {
  const { sections, calls } = makeFakeSections(ids);
  const slots = {};
  const ensureSlot = (root, id) => {
    if (!slots[id]) {
      slots[id] = { id };
    }
    return slots[id];
  };
  let listener = null;
  const subscribeImpl = (fn) => {
    listener = fn;
  };
  let currentState = initialState;
  const getStateImpl = () => currentState;

  return {
    sections,
    calls,
    slots,
    ensureSlot,
    subscribeImpl,
    getStateImpl,
    triggerStateChange(newState) {
      currentState = newState;
      listener(newState);
    },
  };
}

const ALL_IDS = [
  "upload-panel",
  "data-quality-notice",
  "filter-bar",
  "kpi-summary",
  "delta-callout",
  "renewal-trend-chart",
  "revenue-trend-chart",
  "status-breakdown-chart",
  "manager-breakdown-chart",
  "coach-breakdown-chart",
  "discipline-breakdown-chart",
  "at-risk-table",
];

// --- computeVisibleSectionIds: pure, no DOM/injection needed -----------

test("computeVisibleSectionIds returns only upload-panel when there is no payload", () => {
  assert.deepEqual(computeVisibleSectionIds({ status: "idle", payload: null, error: null }), [
    "upload-panel",
  ]);
});

test("computeVisibleSectionIds is safe with a completely missing state", () => {
  assert.deepEqual(computeVisibleSectionIds(null), ["upload-panel"]);
  assert.deepEqual(computeVisibleSectionIds(undefined), ["upload-panel"]);
});

test("computeVisibleSectionIds returns every section once a payload exists", () => {
  const visible = computeVisibleSectionIds({ status: "loaded", payload: { kpis: {} }, error: null });
  assert.deepEqual(visible, ALL_IDS);
});

// --- acceptance criterion 1: empty state renders only the upload panel --

test("empty state mounts only the upload-panel section, nothing else present", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "idle", payload: null, error: null });

  mountDashboard({}, harness);

  assert.deepEqual(harness.calls.map((c) => c.id), ["upload-panel"]);
});

// --- acceptance criterion 2: populated state renders all sections, in order --

test("a populated state mounts every section exactly once, in the declared order", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "loaded", payload: { kpis: {} }, error: null });

  mountDashboard({}, harness);

  assert.deepEqual(harness.calls.map((c) => c.id), ALL_IDS);
  // Exactly once each — no duplicates.
  assert.equal(harness.calls.length, ALL_IDS.length);
});

test("each section's mount function receives a distinct slot", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "loaded", payload: { kpis: {} }, error: null });

  mountDashboard({}, harness);

  const slotIds = harness.calls.map((c) => c.el.id);
  assert.equal(new Set(slotIds).size, slotIds.length); // all distinct
});

// --- acceptance criterion 3: empty -> populated transition, no reload ---

test("transitioning from empty to populated mounts the remaining sections without a reload", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "idle", payload: null, error: null });

  mountDashboard({}, harness);
  assert.deepEqual(harness.calls.map((c) => c.id), ["upload-panel"]);

  harness.triggerStateChange({ status: "loaded", payload: { kpis: {} }, error: null });

  assert.deepEqual(harness.calls.map((c) => c.id), ALL_IDS);
});

test("upload-panel is not re-mounted a second time after the transition", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "idle", payload: null, error: null });

  mountDashboard({}, harness);
  harness.triggerStateChange({ status: "loaded", payload: { kpis: {} }, error: null });
  harness.triggerStateChange({ status: "loaded", payload: { kpis: { updated: true } }, error: null });

  const uploadPanelCalls = harness.calls.filter((c) => c.id === "upload-panel");
  assert.equal(uploadPanelCalls.length, 1);
});

test("a payload that arrives already on first render (no prior idle state) still mounts everything", () => {
  const harness = makeFakeHarness(ALL_IDS, { status: "loaded", payload: { kpis: {} }, error: null });

  mountDashboard({}, harness);

  assert.deepEqual(harness.calls.map((c) => c.id), ALL_IDS);
});

// --- real (non-fake) DEFAULT_SECTIONS sanity check ------------------------

test("the real DEFAULT_SECTIONS list matches computeVisibleSectionIds' full set, in the same order", async () => {
  const { DEFAULT_SECTIONS } = await import("../src/pages/Dashboard.js");
  assert.deepEqual(DEFAULT_SECTIONS.map((s) => s.id), ALL_IDS);
});
