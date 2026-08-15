// Tests for frontend/src/state/dashboardState.js — T12, extended in T19.

import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FILTERS,
  deriveFilterOptions,
  getState,
  setState,
  subscribe,
  _resetForTests,
} from "../src/state/dashboardState.js";

test("initial state is idle with no payload/error and empty filters", () => {
  _resetForTests();
  assert.deepEqual(getState(), {
    status: "idle",
    payload: null,
    error: null,
    sourceInfo: null,
    filterOptions: { managers: [], coaches: [], disciplines: [] },
    activeFilters: DEFAULT_FILTERS,
  });
});

test("setState merges into existing state rather than replacing it", () => {
  _resetForTests();
  setState({ status: "loading" });
  assert.equal(getState().status, "loading");
  assert.equal(getState().payload, null);

  setState({ status: "loaded", payload: { kpis: {} } });
  assert.equal(getState().status, "loaded");
  assert.deepEqual(getState().payload, { kpis: {} });
  assert.equal(getState().error, null);
});

test("subscribe is notified on every setState call with the new state", () => {
  _resetForTests();
  const seen = [];
  const unsubscribe = subscribe((state) => seen.push(state.status));

  setState({ status: "loading" });
  setState({ status: "loaded" });

  assert.deepEqual(seen, ["loading", "loaded"]);
  unsubscribe();
});

test("unsubscribe stops further notifications", () => {
  _resetForTests();
  const seen = [];
  const unsubscribe = subscribe((state) => seen.push(state.status));
  unsubscribe();

  setState({ status: "loading" });

  assert.deepEqual(seen, []);
});

// --- deriveFilterOptions (T19) -------------------------------------------

test("deriveFilterOptions extracts sorted manager/coach/discipline names from breakdowns", () => {
  const payload = {
    breakdowns: {
      by_manager: { Mgr2: {}, Mgr1: {} },
      by_coach: { CoachA: {} },
      by_discipline: { Yoga: {}, Swim: {} },
    },
  };

  assert.deepEqual(deriveFilterOptions(payload), {
    managers: ["Mgr1", "Mgr2"],
    coaches: ["CoachA"],
    disciplines: ["Swim", "Yoga"],
  });
});

test("deriveFilterOptions excludes the literal 'null' key (a blank value in the source file)", () => {
  const payload = { breakdowns: { by_manager: { Mgr1: {}, null: {} }, by_coach: {}, by_discipline: {} } };

  assert.deepEqual(deriveFilterOptions(payload).managers, ["Mgr1"]);
});

test("deriveFilterOptions is safe with missing payload/breakdowns", () => {
  assert.deepEqual(deriveFilterOptions(null), { managers: [], coaches: [], disciplines: [] });
  assert.deepEqual(deriveFilterOptions({}), { managers: [], coaches: [], disciplines: [] });
});
