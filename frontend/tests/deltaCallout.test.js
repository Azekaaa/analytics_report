// Tests for frontend/src/components/DeltaCallout.js — T17.
//
// mountDeltaCallout touches real DOM (no jsdom — see /DEVIATIONS.md).
// These test the DOM-free view-model and rendering logic.

import test from "node:test";
import assert from "node:assert/strict";
import { buildDeltaViewModel, renderDeltaCalloutHtml } from "../src/components/DeltaCallout.js";

// --- acceptance criterion 1: sample delta data renders correct counts ---

test("sample delta data produces correct newly-renewed/newly-at-risk counts", () => {
  const delta = {
    comparison_available: true,
    newly_renewed: [{ id: 1 }, { id: 2 }, { id: 3 }],
    newly_at_risk: [{ id: 4 }],
  };

  const viewModel = buildDeltaViewModel(delta);

  assert.equal(viewModel.comparisonAvailable, true);
  assert.equal(viewModel.newlyRenewedCount, 3);
  assert.equal(viewModel.newlyAtRiskCount, 1);
});

test("sample delta data renders the correct counts in the HTML, with correct pluralization", () => {
  const delta = {
    comparison_available: true,
    newly_renewed: [{ id: 1 }, { id: 2 }, { id: 3 }],
    newly_at_risk: [{ id: 4 }],
  };

  const html = renderDeltaCalloutHtml(delta);

  assert.ok(html.includes("3 members renewed since yesterday"));
  assert.ok(html.includes("1 member newly overdue"));
});

test("zero-change delta (comparison available, nothing changed) renders explicit zeros", () => {
  const delta = { comparison_available: true, newly_renewed: [], newly_at_risk: [] };

  const html = renderDeltaCalloutHtml(delta);

  assert.ok(html.includes("0 members renewed since yesterday"));
  assert.ok(html.includes("0 members newly overdue"));
  assert.ok(!html.includes("delta-callout-no-comparison"));
});

// --- acceptance criterion 2: no-comparison marker renders distinctly ------

test("comparison_available: false renders the no-prior-upload note, not a misleading zero", () => {
  const delta = { comparison_available: false, newly_renewed: [], newly_at_risk: [] };

  const viewModel = buildDeltaViewModel(delta);
  const html = renderDeltaCalloutHtml(delta);

  assert.equal(viewModel.comparisonAvailable, false);
  assert.ok(html.includes("No prior upload to compare"));
  assert.ok(!html.includes("0 members"));
});

test("the no-comparison state is distinct from the zero-change state", () => {
  const noComparisonHtml = renderDeltaCalloutHtml({ comparison_available: false, newly_renewed: [], newly_at_risk: [] });
  const zeroChangeHtml = renderDeltaCalloutHtml({ comparison_available: true, newly_renewed: [], newly_at_risk: [] });

  assert.notEqual(noComparisonHtml, zeroChangeHtml);
  assert.ok(noComparisonHtml.includes("delta-callout-no-comparison"));
  assert.ok(!zeroChangeHtml.includes("delta-callout-no-comparison"));
});

test("missing delta payload entirely (no upload yet) is treated as no-comparison, not a crash", () => {
  const html = renderDeltaCalloutHtml(null);

  assert.ok(html.includes("No prior upload to compare"));
});
