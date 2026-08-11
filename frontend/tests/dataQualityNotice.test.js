// Tests for frontend/src/components/DataQualityNotice.js — T21.
//
// mountDataQualityNotice's click-to-dismiss wiring touches real DOM
// (no jsdom — see /DEVIATIONS.md). These test the DOM-free view-model
// and rendering logic.

import test from "node:test";
import assert from "node:assert/strict";
import { buildDataQualityViewModel, renderDataQualityNoticeHtml } from "../src/components/DataQualityNotice.js";

// --- acceptance criterion: renders with correct counts from a payload --

test("a sample cleaning report with both kinds of skips renders correct counts", () => {
  const report = { skipped_missing_fields: 12, skipped_duplicates: 3, total_input: 50, total_output: 35 };

  const viewModel = buildDataQualityViewModel(report);
  const html = renderDataQualityNoticeHtml(report);

  assert.equal(viewModel.hasIssues, true);
  assert.equal(viewModel.skippedMissingFields, 12);
  assert.equal(viewModel.skippedDuplicates, 3);
  assert.ok(html.includes("12 rows skipped due to missing data"));
  assert.ok(html.includes("3 duplicate rows skipped"));
});

test("singular wording is used for exactly one skipped row of each kind", () => {
  const report = { skipped_missing_fields: 1, skipped_duplicates: 1 };

  const html = renderDataQualityNoticeHtml(report);

  assert.ok(html.includes("1 row skipped due to missing data"));
  assert.ok(html.includes("1 duplicate row skipped"));
  assert.ok(!html.includes("1 rows"));
});

test("only missing-fields skips renders just that clause, not an empty duplicates mention", () => {
  const report = { skipped_missing_fields: 5, skipped_duplicates: 0 };

  const html = renderDataQualityNoticeHtml(report);

  assert.ok(html.includes("5 rows skipped due to missing data"));
  assert.ok(!html.includes("duplicate"));
});

test("a clean report (zero skips) renders nothing at all", () => {
  const report = { skipped_missing_fields: 0, skipped_duplicates: 0, total_input: 10, total_output: 10 };

  const viewModel = buildDataQualityViewModel(report);
  const html = renderDataQualityNoticeHtml(report);

  assert.equal(viewModel.hasIssues, false);
  assert.equal(html, "");
});

test("a missing cleaning report renders nothing, without throwing", () => {
  assert.equal(renderDataQualityNoticeHtml(null), "");
  assert.equal(buildDataQualityViewModel(undefined).hasIssues, false);
});

// --- dismissal ------------------------------------------------------------

test("dismissed=true suppresses the notice even when there are real issues", () => {
  const report = { skipped_missing_fields: 12, skipped_duplicates: 0 };

  const html = renderDataQualityNoticeHtml(report, true);

  assert.equal(html, "");
});

test("the notice includes a dismiss button when shown", () => {
  const html = renderDataQualityNoticeHtml({ skipped_missing_fields: 1, skipped_duplicates: 0 }, false);

  assert.ok(html.includes("data-quality-dismiss-button"));
});
