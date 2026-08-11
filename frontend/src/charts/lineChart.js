// Shared SVG line-chart utilities — T14.
//
// DEVIATION (see /DEVIATIONS.md): T14 says "pick one charting library
// now (e.g. Recharts) and reuse it in T15" — but there's no way to
// install Recharts, or any npm package, in this sandbox (no registry
// access). Since the actual target is a real browser, native SVG needs
// no dependency at all, so this hand-rolls a small, reusable SVG
// line-chart generator instead of a library. `computeLinePoints` is the
// "data passed to the chart" for testing purposes — the equivalent of
// what T14's acceptance criteria describe verifying for a real
// charting library, just via a plain object instead of a component's
// props. T15's bar/donut charts are a different shape, but reuse this
// module's `scaleLinear`/SVG-wrapper conventions rather than starting
// from nothing.

const DEFAULT_OPTIONS = {
  width: 600,
  height: 200,
  paddingLeft: 40,
  paddingRight: 10,
  paddingTop: 10,
  paddingBottom: 30,
};

export function scaleLinear(value, domainMin, domainMax, rangeMin, rangeMax) {
  if (domainMax === domainMin) {
    return (rangeMin + rangeMax) / 2;
  }
  const ratio = (value - domainMin) / (domainMax - domainMin);
  return rangeMin + ratio * (rangeMax - rangeMin);
}

// `series` is `[{ label: string, value: number | null }]` — a `null`
// value means a gap in the data (not plotted, not interpolated over).
export function computeLinePoints(series, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  const chartLeft = opts.paddingLeft;
  const chartRight = opts.width - opts.paddingRight;
  const chartTop = opts.paddingTop;
  const chartBottom = opts.height - opts.paddingBottom;

  const usableValues = series.map((point) => point.value).filter((v) => v !== null && v !== undefined);
  const maxValue = usableValues.length ? Math.max(...usableValues) : 1;
  const minValue = usableValues.length ? Math.min(0, ...usableValues) : 0;

  const points = series.map((point, index) => {
    if (point.value === null || point.value === undefined) {
      return { x: null, y: null, label: point.label, value: null };
    }
    const xRatio = series.length > 1 ? index / (series.length - 1) : 0.5;
    const x = chartLeft + xRatio * (chartRight - chartLeft);
    const y = scaleLinear(point.value, minValue, maxValue, chartBottom, chartTop);
    return { x, y, label: point.label, value: point.value };
  });

  return { points, width: opts.width, height: opts.height, minValue, maxValue };
}

export function renderLineChartSvg(computed, options = {}) {
  const strokeColor = options.strokeColor || "#2563eb";
  const validPoints = computed.points.filter((point) => point.x !== null);

  if (validPoints.length === 0) {
    return `<svg viewBox="0 0 ${computed.width} ${computed.height}" class="line-chart line-chart-empty" role="img"></svg>`;
  }

  const polyline = validPoints.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const circles = validPoints
    .map((point) => `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3"></circle>`)
    .join("");

  return `
    <svg viewBox="0 0 ${computed.width} ${computed.height}" class="line-chart" role="img">
      <polyline points="${polyline}" fill="none" stroke="${strokeColor}" stroke-width="2"></polyline>
      ${circles}
    </svg>
  `;
}
