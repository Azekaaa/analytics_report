// Tests for frontend/src/charts/lineChart.js — T14.

import test from "node:test";
import assert from "node:assert/strict";
import { computeLinePoints, renderLineChartSvg, scaleLinear } from "../src/charts/lineChart.js";

test("scaleLinear maps a value proportionally into the target range", () => {
  assert.equal(scaleLinear(5, 0, 10, 0, 100), 50);
  assert.equal(scaleLinear(0, 0, 10, 0, 100), 0);
  assert.equal(scaleLinear(10, 0, 10, 0, 100), 100);
});

test("scaleLinear returns the range midpoint when domain has zero width", () => {
  assert.equal(scaleLinear(5, 5, 5, 0, 100), 50);
});

test("computeLinePoints produces one point per series entry with correct count", () => {
  const series = [
    { label: "2024-01", value: 0.5 },
    { label: "2024-02", value: 0.6 },
    { label: "2024-03", value: 0.4 },
  ];

  const computed = computeLinePoints(series);

  assert.equal(computed.points.length, 3);
  assert.deepEqual(computed.points.map((p) => p.value), [0.5, 0.6, 0.4]);
  assert.deepEqual(computed.points.map((p) => p.label), ["2024-01", "2024-02", "2024-03"]);
});

test("computeLinePoints leaves null values as gaps, not plotted points", () => {
  const series = [
    { label: "2024-01", value: 10 },
    { label: "2024-02", value: null },
    { label: "2024-03", value: 20 },
  ];

  const computed = computeLinePoints(series);

  assert.equal(computed.points[1].x, null);
  assert.equal(computed.points[1].y, null);
  assert.equal(computed.points[0].x !== null, true);
  assert.equal(computed.points[2].x !== null, true);
});

test("computeLinePoints on an empty series returns no points without throwing", () => {
  const computed = computeLinePoints([]);
  assert.deepEqual(computed.points, []);
});

test("renderLineChartSvg renders an svg with one circle per valid point", () => {
  const series = [
    { label: "a", value: 1 },
    { label: "b", value: 2 },
  ];
  const computed = computeLinePoints(series);

  const svg = renderLineChartSvg(computed);

  assert.ok(svg.includes("<svg"));
  assert.equal((svg.match(/<circle/g) || []).length, 2);
});

test("renderLineChartSvg on no valid points renders an empty (but valid) svg", () => {
  const computed = computeLinePoints([{ label: "a", value: null }]);

  const svg = renderLineChartSvg(computed);

  assert.ok(svg.includes("line-chart-empty"));
  assert.equal((svg.match(/<circle/g) || []).length, 0);
});
