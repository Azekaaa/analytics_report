"""Generated-dashboard HTML builder — local-script migration.

Produces one self-contained HTML file that works from a `file://` URL:
no server, no `fetch()`, no localhost. Two things make that possible:

1. **Bundling.** The frontend's ES modules (`import`/`export`) can't be
   loaded from `file://` in Chrome — cross-file module fetches are
   blocked by CORS for the `file:` scheme. There's no bundler available
   (no Vite/webpack/esbuild — no network access to install one), so
   `_bundle_js` does the minimum viable thing: read each source file in
   dependency order, strip `import ...;` lines and the `export ` keyword
   (every file in this project uses single-line imports and
   `export function`/`export const`/`export async function` — verified
   before writing this, so a simple line-based transform is safe; see
   `_strip_module_syntax`), and concatenate. No exported symbol name
   collides with another across these files (also verified) — real
   collisions would have to be caught by the tests below, since nothing
   here checks for them at runtime.

2. **Safe data embedding.** The processed rows (and everything else the
   dashboard needs) are embedded as JSON inside a
   `<script type="application/json">` tag, not interpolated into a JS
   expression. XSS-IN-GENERATED-HTML: a naive `json.dumps(...)` could
   contain a literal `</script>` substring (e.g. a malicious student
   name containing `</script><script>alert(1)</script>`), which would
   prematurely close the tag and let the rest execute as HTML — an
   entirely different injection vector from the `escapeHtml()`-guarded
   `innerHTML` rendering that happens later in the browser. `_safe_json_embed`
   neutralizes this the standard way: escape every `</` as `<\\/`, which
   round-trips correctly through `JSON.parse` (`\\/` is a valid JSON
   escape for `/`) but can never form a literal `</script>` sequence for
   the HTML parser to match.
"""

from __future__ import annotations

import datetime as dt
import html
import json
import re
from pathlib import Path

FRONTEND_SRC_DIR = Path(__file__).resolve().parent.parent.parent / "frontend" / "src"
STYLE_CSS_PATH = Path(__file__).resolve().parent.parent.parent / "frontend" / "style.css"

# Dependency order matters: a file using `const`/`function` from an
# earlier file must come after it once everything shares one scope.
# Verified against every file's actual `import` statements before
# writing this list.
JS_BUNDLE_FILES = [
    "constants/status.js",
    "utils/html.js",
    "charts/lineChart.js",
    "aggregation.js",
    "state/dashboardState.js",
    "components/KpiSummary.js",
    "components/RenewalTrendChart.js",
    "components/RevenueTrendChart.js",
    "components/StatusBreakdownChart.js",
    "components/DimensionBreakdownChart.js",
    "components/AtRiskTable.js",
    "components/DeltaCallout.js",
    "components/DataQualityNotice.js",
    "components/FilterBar.js",
    "components/SourceInfo.js",
    "pages/Dashboard.js",
]

_IMPORT_LINE_RE = re.compile(r"^\s*import\s.*;\s*$")
_EXPORT_PREFIX_RE = re.compile(r"^(\s*)export\s+(async\s+function|function|const|let|class)\b")


def _strip_module_syntax(source: str) -> str:
    """Remove `import` lines and the `export` keyword from one file's
    source, so it can be concatenated with others into a single
    classic (non-module) `<script>` block. See this module's docstring
    for why a simple, targeted transform is safe here.
    """
    lines = []
    for line in source.splitlines():
        if _IMPORT_LINE_RE.match(line):
            continue
        line = _EXPORT_PREFIX_RE.sub(r"\1\2", line)
        lines.append(line)
    return "\n".join(lines)


def bundle_js() -> str:
    """Concatenate every frontend source file (in dependency order) into
    one classic-script-safe JS blob.
    """
    parts = []
    for relative_path in JS_BUNDLE_FILES:
        file_path = FRONTEND_SRC_DIR / relative_path
        source = file_path.read_text(encoding="utf-8")
        parts.append(f"// ---- {relative_path} ----")
        parts.append(_strip_module_syntax(source))
    return "\n\n".join(parts)


def json_default(value: object) -> str:
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def safe_json_embed(data: object) -> str:
    """`json.dumps(data)`, safe to place inside an HTML `<script>` tag.

    Escapes every `</` as `<\\/` so the JSON payload can never contain a
    literal `</script>` (or `</style>`, etc.) sequence — see this
    module's docstring for the full explanation. `\\/` is a valid JSON
    escape for `/` and round-trips correctly through `JSON.parse`.
    """
    raw = json.dumps(data, default=json_default, ensure_ascii=False)
    return raw.replace("</", "<\\/")


def _load_style_css() -> str:
    if STYLE_CSS_PATH.exists():
        return STYLE_CSS_PATH.read_text(encoding="utf-8")
    return ""


_BOOTSTRAP_JS = """
(function () {
  var dataEl = document.getElementById("dashboard-data");
  var embedded = JSON.parse(dataEl.textContent);

  setRawData({
    rows: embedded.rows,
    previousRows: embedded.previous_rows,
    cleaningReport: embedded.cleaning_report,
    today: embedded.today,
  });

  setState({
    status: "loaded",
    payload: embedded.initial_payload,
    error: null,
    sourceInfo: { fileName: embedded.source_file_name, generatedAt: embedded.generated_at },
    filterOptions: deriveFilterOptions(embedded.initial_payload),
    activeFilters: DEFAULT_FILTERS,
  });

  mountDashboard(document.getElementById("dashboard-root"));
})();
"""


def generate_html(
    rows: list[dict],
    previous_rows: list[dict] | None,
    cleaning_report: object,
    initial_payload: dict,
    today: dt.date,
    source_file_name: str,
    generated_at: dt.datetime,
) -> str:
    """Build the complete, self-contained dashboard HTML document.

    `initial_payload` (from `backend.api.pipeline.build_dashboard_payload`,
    unfiltered) drives the first paint using the already-well-tested
    Python aggregation code; `rows`/`previous_rows` are embedded too, so
    the bundled `frontend/src/aggregation.js` can recompute the view
    entirely client-side once a filter is touched. See that file's
    "PARITY WARNING" docstring.
    """
    from dataclasses import asdict, is_dataclass

    cleaning_report_dict = asdict(cleaning_report) if is_dataclass(cleaning_report) else cleaning_report

    embedded_data = {
        "rows": rows,
        "previous_rows": previous_rows,
        "cleaning_report": cleaning_report_dict,
        "initial_payload": initial_payload,
        "today": {"year": today.year, "month": today.month, "day": today.day},
        "source_file_name": source_file_name,
        "generated_at": generated_at.strftime("%Y-%m-%d %H:%M:%S"),
    }

    safe_json = safe_json_embed(embedded_data)
    bundled_js = bundle_js()
    style_css = _load_style_css()
    escaped_file_name = html.escape(source_file_name)

    return f"""<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Renewal Analytics — {escaped_file_name}</title>
    <style>
{style_css}
    </style>
  </head>
  <body>
    <h1>Renewal Analytics</h1>
    <div id="dashboard-root"></div>
    <script type="application/json" id="dashboard-data">{safe_json}</script>
    <script>
{bundled_js}
{_BOOTSTRAP_JS}
    </script>
  </body>
</html>
"""
