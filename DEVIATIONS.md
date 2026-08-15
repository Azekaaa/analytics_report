# Deviations from SPEC.md / TICKETS.md

This sandbox has **no network access** (confirmed: `pip install fastapi`
returns "No matching distribution found"; `npm install vite` returns
`403 Forbidden` from the npm registry). None of the third-party packages
the spec/tickets assume — FastAPI, uvicorn, pandas, openpyxl, pytest,
React, Vite, any JS test runner — can be installed here. The deviations
below are all consequences of that single constraint, applied per T1's
explicit instructions: stdlib-only substitutes, no CDNs, no pretending
unavailable packages are installed, and structure kept close to the spec
so migrating later is a swap, not a rewrite.

## Local-script migration (post-implementation architecture change)

After the initial implementation (T1–T22 below) and a security/
robustness review, the application's architecture was deliberately
changed at the user's explicit request: from an HTTP server (a
`ThreadingHTTPServer` backend + a browser SPA talking to it over
`fetch()`) to a standalone local script that generates one
self-contained HTML file and opens it via `file://` — no server, no
socket, no localhost port, no network access at runtime, at any point.
This section documents that change; the T1–T22 sections below describe
the (now superseded, but historically accurate) HTTP-era decisions.

**What was removed entirely**: `backend/app.py` (the stdlib HTTP
server), `backend/api/routes.py`/`multipart.py`/`http_types.py` (HTTP
request/response handling), `frontend/dev_server.js` (the static file
server + API proxy), `frontend/src/api/client.js` (`fetch()` wrappers),
`frontend/index.html`/`src/app.js` (the dev-mode page shell), and
`frontend/src/components/UploadPanel.js` (interactive drag-and-drop
upload — see below).

**What needed zero changes**: everything under `backend/parsing/` and
`backend/domain/`, plus `backend/api/pipeline.py`'s
`process_upload_bytes`/`process_previous_upload_safely`/
`build_dashboard_payload` and `backend/storage/upload_store.py` in
full. All of this was already fully decoupled from HTTP — it takes
bytes/rows in and returns data out — so `backend/local/run.py` calls
it directly, the exact same way `backend/api/routes.py` used to. This
is the majority of the actual business logic and test suite; see
`backend/tests/`'s file list for how much of it is untouched.

**Bundling**: the frontend's ES modules (`import`/`export`) can't be
loaded from a `file://` URL in Chrome — cross-file module fetches are
blocked by CORS for the `file:` scheme, and there is still no
Vite/webpack/esbuild available to properly bundle them (same no-network
constraint as everything else in this file). `backend/local/html_generator.py`'s
`bundle_js()` does the minimum viable thing instead: concatenate the
source files (unchanged) in dependency order, stripping `import`/
`export` syntax with a small, targeted line-based transform — verified
safe before writing it, by checking that every file in this project
uses single-line imports and `export function`/`export const`/
`export async function` (true for all of them), and that no two files'
top-level declarations share a name (also true, checked directly). See
that file's own docstring for the full reasoning.

**XSS in the generated HTML** (a new attack surface this architecture
introduced, found and fixed before shipping): embedding the processed
rows as JSON directly in the page means a malicious cell value
containing a literal `</script>` could prematurely close the
`<script type="application/json">` tag it's embedded in and let
arbitrary HTML execute — a different vector from the already-existing
`innerHTML`/`escapeHtml()` XSS protection, which still applies
separately and unchanged. `safe_json_embed` neutralizes this by
escaping `</` as `<\/` in the JSON output (a valid JSON escape for `/`,
so it round-trips correctly through `JS.parse`), the standard mitigation
for this class of issue.

**Live in-browser upload/re-upload was removed, by design, with
explicit approval.** A static `file://` page cannot invoke Python —
there's no way to re-parse a different `.xlsx` file without either (a)
re-running the script, or (b) porting the entire parsing pipeline
(`backend/parsing/excel_reader.py`'s zip/XML handling, schema mapping,
cleaning, cancellation, renewal, status classification — not just
aggregation) to JavaScript. Option (b) was considered and explicitly
rejected: it would duplicate far more logic than this single
interaction is worth, and contradicts the requested architecture's own
instruction that "Python should read and process the XLSX file
locally." Changing the input file is now: replace it at the input path
(or pass a new path as a CLI argument), then re-run `run.bat` — see
`frontend/src/components/SourceInfo.js`, which replaced the old upload
panel with a plain "here's what was processed and when" display.

**Client-side aggregation is a deliberate, documented duplication.**
Filtering must still update every dependent view instantly (SPEC.md
§5), but there's no server to re-fetch a filtered view from anymore.
`frontend/src/aggregation.js` is a straight port of
`backend/domain/aggregation.py` + `at_risk.py`'s list-builder +
`delta.py`'s `compute_delta`, running entirely in the browser against
the raw processed rows embedded in the page. The dashboard's *initial*
(unfiltered) view is still driven by the original, well-tested Python
implementation (embedded as `initial_payload` alongside the raw rows —
see `html_generator.py`'s `generate_html`) — the JS port is only
exercised once a filter is actually touched. To guard against the two
implementations drifting apart, `frontend/tests/aggregation.test.js`
uses fixtures mirrored directly from the Python test suite and checks
for exact numeric parity, not just "doesn't crash."

**Storage semantics are unchanged, only the trigger changed.**
`data/latest.xlsx`/`data/previous.xlsx` still exist, still rotate the
same way (`backend/storage/upload_store.py`, untouched), and still
drive the same day-over-day delta computation. The only difference:
rotation used to happen on each `POST /upload`; it now happens on each
`run.py` invocation, in the same order (peek at the current
`latest.xlsx` as the delta baseline, validate the new file, only then
rotate storage) as the original HTTP handler used.

**CSV export moved client-side.** The at-risk CSV (with its formula-
injection sanitization — see the code review's `SECURITY FIX` history
in the T1–T22 sections below) is now built entirely in the browser via
`frontend/src/aggregation.js`'s `atRiskRowsToCsv`/`sanitizeCsvCell`
(a straight port of `backend/domain/at_risk.py`'s equivalents) and
downloaded via the same `Blob` + `<a download>` mechanism the app
already used — no server round-trip needed, since the data to export
is already in the page.

**Testing**: `backend/tests/test_e2e.py` (hand-computed synthetic-
fixture pipeline correctness) and most of the backend test suite needed
no changes at all — they were already testing HTTP-agnostic functions
directly. `backend/tests/test_local_run.py` is new, covering the CLI
orchestration layer itself (path resolution, error messages, storage
rotation, HTML generation) that replaced `backend/api/routes.py`.
`backend/tests/test_robustness.py` (HTTP-transport-specific: malformed
`Content-Length`, oversized-request-body 413s) was removed outright —
there's no HTTP transport left for those tests to exercise, and the
underlying concerns that still apply (corrupt-file handling, zip-bomb
protection) remain covered by `test_local_run.py`/`test_pipeline.py`/
`test_excel_reader.py`. `frontend/tests/e2e/dashboard.e2e.test.js` was
rewritten to run the real `run.py` as a subprocess (exactly as
`run.bat` would) and drive a real browser against the real generated
`file://` HTML — closer to the actual end-user experience than the
previous two-server setup ever was, and confirms, via a direct request-
count assertion, that filtering triggers zero network requests.

## T1 — Project scaffolding

> **Status note:** most of this section describes files that were
> later removed entirely by the local-script migration (see that
> section above). Rows below are marked `[REMOVED]` where the "Where"
> column's file no longer exists — kept here as historical record of
> the original decision, not as a current file-location reference.

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| FastAPI app, `@app.get(...)` | `http.server.ThreadingHTTPServer` dispatching to plain functions | `backend/app.py` + `backend/api/routes.py` `[REMOVED — see "Local-script migration"]` | Handlers returned `(status_code, dict)` and knew nothing about HTTP transport — which is exactly why, when the architecture changed, `backend/api/pipeline.py`'s handler-adjacent functions needed zero changes and `backend/local/run.py` could just call them directly. |
| `uvicorn` serving the app | `python3 -m backend.app` | `backend/app.py` `[REMOVED]` | Same entry-point shape (`run()`/`__main__`) carried forward into `run.py`/`run.bat`; just a different mechanism (a CLI script, not a server) underneath now. |
| pytest | `unittest` | `backend/tests/test_health.py` `[REMOVED — the /health endpoint no longer exists]` | Test bodies used `unittest.TestCase` instead of bare functions/fixtures; assertions were equivalent. `unittest` itself is still used throughout the current test suite — only this specific HTTP-endpoint test is gone. |
| React app via Vite | Plain HTML + vanilla ES modules, no bundler | `frontend/index.html`, `frontend/src/app.js` `[REMOVED]`; `frontend/src/api/client.js` `[REMOVED]` | No JSX, no component tree. Superseded by `backend/local/html_generator.py`'s bundling (concatenates the still-current `frontend/src/` component files into one inline script) — see "Local-script migration" above. |
| Vite dev server | Minimal stdlib Node static file server, extended with a same-origin API proxy | `frontend/dev_server.js` `[REMOVED]` | **Historical, in full:** this server originally just served static files, which meant the app didn't actually work end-to-end when run per the README (the frontend's relative API calls resolved against this server's own origin, which had no backend routes) — fixed at the time by adding a same-origin proxy for `/health`/`/upload`/`/dashboard`/`/at-risk/export`. Both the bug and the fix are moot now: the local-script migration removed the HTTP layer this proxy pointed at, and `dev_server.js` itself along with it. There is no dev server of any kind in the current architecture. |
| JS component-test library (implied by later tickets: Jest/RTL) | Node's built-in `node:test` + `node:assert` | `frontend/tests/client.test.js` `[REMOVED — client.js itself is gone]` | Test syntax differed (`test(...)`, `assert.equal`) but coverage intent was the same. `node:test`/`node:assert` are still used throughout the current frontend test suite. |
| CDN script tags for React/ReactDOM | **Not used at all** | — | Explicitly disallowed for this pass. Confirmed React 19 doesn't ship a UMD build that could be loaded via `<script>` without a bundler or import map anyway, so a local-file equivalent wasn't viable either — reinforces the choice to skip React entirely for now rather than half-support it. Still true, unaffected by the later architecture change. |

## T2 — Excel file parsing (raw row extraction)

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| `openpyxl` (via pandas) to read `.xlsx` | Direct OOXML parsing with stdlib `zipfile` + `xml.etree.ElementTree` | `backend/parsing/excel_reader.py` | `read_excel_rows(file_path_or_bytes) -> list[dict]` has exactly the signature/behavior the ticket specifies; only the internals differ. Swapping to `openpyxl` later means replacing this file's body, not its callers (T3 onward only ever import `read_excel_rows`). |
| `openpyxl` to *author* sample `.xlsx` fixtures for tests | Hand-rolled minimal `.xlsx` writer | `backend/tests/fixtures/xlsx_builder.py` | Test-only code, never imported by the application. Produces a real, valid zip/OOXML file (independently verified with `zipfile.testzip()` — not just round-tripped through our own reader), covering shared/inline strings, blank cells, and date-styled numeric cells via a built-in `numFmtId`. |

**Known limitation carried over from SPEC.md §10 (open item 1):** this
reader has only been exercised against synthetic fixtures, not a real
Bitrix export. It supports both shared strings and inline strings (real
exports commonly use shared strings; our own fixture writer happens to
use inline strings for simplicity), and both built-in and custom
date-format styles, to reduce the chance of surprises — but the exact
shape of a real Bitrix file (e.g. any unusual number formats, merged
cells, or multiple sheets) remains unverified until a real sample
exists.

**Residual limitation, added in post-implementation review:** a
decompressed-size cap (`MAX_UNCOMPRESSED_MEMBER_BYTES`, checked via
`ZipInfo.file_size` before reading any zip member) now guards against a
"zip bomb" — a tiny compressed file that decompresses to gigabytes.
What's *not* fully mitigated is XML entity-expansion ("billion laughs")
within a member that's under that size cap: the standard fix is
`defusedxml`, which — like every other third-party package in this
project — can't be installed here (no network access to PyPI).
Python's stdlib `xml.etree.ElementTree`/expat has some built-in
protection (no external entity resolution by default), but not a
complete one. Acceptable given SPEC.md's own threat model (a single
small trusted team, low-sensitivity data), but worth swapping to
`defusedxml` if that threat model ever changes.

## T12 — Frontend scaffolding: upload UI & app state

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`UploadPanel.jsx`) | Plain JS module exporting `mountUploadPanel(container)`, plus DOM-free helper functions | `frontend/src/components/UploadPanel.js` `[REMOVED — see "Local-script migration" above; replaced by SourceInfo.js, a static display with no interactive upload]` | Same file location/name T12 specifies, `.js` instead of `.jsx` (no JSX without a bundler). Logic (`isXlsxFile`, `describeUploadError`, `handleFileSelected`, `renderStatus`) is deliberately DOM-free so it's unit-testable under Node; only `mountUploadPanel` touches real DOM APIs, and it hasn't been exercised by an automated test here (no jsdom) — see "what could not be verified" below. |
| React state/store (context, Redux, etc.) | Hand-rolled pub-sub singleton (`getState`/`setState`/`subscribe`) | `frontend/src/state/dashboardState.js` | Fulfills the same role T12 describes — "the single source of truth the rest of the frontend reads from" — without a framework underneath. |

**Bug found and fixed via cross-implementation testing (not a deviation, a genuine fix):** the backend's `Request.headers` was a plain case-sensitive dict. `curl` sends `Content-Type`; Node's `fetch`/undici sends `content-type` — a lookup hardcoded to one casing silently breaks for the other. Caught by scripting a real upload through the frontend's own `uploadFile`/`handleFileSelected` against a live backend server (not just curl, and not just mocked-fetch unit tests) and getting an unexpected "no file found" error. Fixed by normalizing all header keys to lowercase in `backend/app.py`'s `Request` construction (`[HISTORICAL — backend/app.py no longer exists; this fix and the HTTP-layer bug it addressed are both moot post-migration]`); documented as a required convention (`request.headers.get("content-type")`, not `"Content-Type"`) in `Request`'s docstring. All 115 backend tests still passed after the fix, and both curl and Node `fetch` were re-verified working afterward.

## T13 — KPI summary component

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`KpiSummary.jsx`) | Plain JS module exporting `mountKpiSummary(container)`, plus DOM-free view-model/formatting functions | `frontend/src/components/KpiSummary.js` | Same split as T12: `buildKpiViewModel`, `formatPercent`, `formatNumber`, `formatRevenueDelta`, and `renderKpiSummaryHtml` are all DOM-free and unit-tested under Node; only `mountKpiSummary` touches real DOM, unverified here for the same jsdom-unavailable reason as T12. |

**Assumption made explicit (not decided silently):** revenue's currency and locale are unconfirmed — `amount` is itself a documented stub column (SPEC.md §10). Revenue numbers render as plain thousands-separated figures with no currency symbol, rather than presuming e.g. `$`.

## T14 — Trend charts (renewal rate & revenue)

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| A charting library (e.g. Recharts), picked once and reused in T15 | Hand-rolled SVG line-chart module | `frontend/src/charts/lineChart.js` | No npm registry access to install Recharts or any charting package. Since the real target is a browser, native SVG needs no dependency — `computeLinePoints` plays the role of "data passed to the chart" for testing purposes, and `scaleLinear` plus the SVG-wrapper convention are reused by T15's bar/donut charts rather than starting over. |
| React components (`RenewalTrendChart.jsx`, `RevenueTrendChart.jsx`) | Plain JS modules, same DOM-free-logic/thin-wrapper split as T12/T13 | `frontend/src/components/RenewalTrendChart.js`, `.../RevenueTrendChart.js` | `buildRenewalTrendSeries`/`buildRevenueTrendSeries`/`renderXxxChartHtml` are unit-tested; only `mountXxxChart` touches real DOM, unverified for the same jsdom-unavailable reason as T12/T13. |

## T15 — Breakdown charts

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React components (`StatusBreakdownChart.jsx`, `DimensionBreakdownChart.jsx`) | Plain JS modules, same DOM-free-logic/thin-wrapper split as T12–T14 | `frontend/src/components/StatusBreakdownChart.js`, `.../DimensionBreakdownChart.js` | Proportional bars rendered as HTML/CSS divs sized by percentage width, rather than a charting library's stacked-bar/donut primitive — no coordinate math needed for simple proportional widths, unlike T14's line chart. `DimensionBreakdownChart` is genuinely one component parameterized by `dimension`, per the ticket's explicit instruction. |

## T16 — At-risk member table

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`AtRiskTable.jsx`) | Plain JS module, same DOM-free-logic/thin-wrapper split as T12–T15 | `frontend/src/components/AtRiskTable.js` | `filterAtRiskRows`, `sortAtRiskRows`, `nextSortState`, and `renderAtRiskTableHtml` are unit-tested; only `mountAtRiskTable`'s click-delegation wiring touches real DOM, unverified for the same jsdom-unavailable reason as T12–T15. |

**Note:** `AtRiskTable.js` and its test file already existed in the
project when this ticket was started (present before this session's
work on T16, origin unclear). Before treating them as done, they were
inspected and actually run — which surfaced two genuine bugs in the
*test* file (not the component): an off-by-one in a `<tr>` count that
didn't account for the header row, and a hardcoded expected sort order
for `end_date` that was simply wrong (the file even had a leftover
`// wait, verify below` comment flagging the author's own uncertainty).
Both were independently verified (a standalone date-sort check) and
fixed; the component code itself was correct. All 11 tests pass now.

## T17 — "Since yesterday" delta callout

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`DeltaCallout.jsx`) | Plain JS module, same DOM-free-logic/thin-wrapper split as T12–T16 | `frontend/src/components/DeltaCallout.js` | `buildDeltaViewModel`/`renderDeltaCalloutHtml` are unit-tested; only `mountDeltaCallout` touches real DOM, unverified for the same jsdom-unavailable reason as T12–T16. |

## T18 — Dashboard page composition & layout

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React page component (`Dashboard.jsx`) assembling child components | Plain JS module (`mountDashboard`) with dependency-injected composition | `frontend/src/pages/Dashboard.js` | Unlike T12–T17 (where the *logic* was DOM-free by design and only trivial wiring was left unverified), this ticket's acceptance criteria are inherently about DOM composition itself — what's present, in what order. `computeVisibleSectionIds` needs no DOM at all; `mountDashboard` takes injectable `sections`/`ensureSlot`/`getStateImpl`/`subscribeImpl` (same DI pattern as `handleFileSelected`) so tests verify the real decision/ordering/exactly-once-mounting logic against fakes, rather than leaving composition entirely unverified. |

Wired into the actual served page at the time: `frontend/index.html`
gained a `<div id="dashboard-root">`, and `frontend/src/app.js` now
called `mountDashboard(...)` alongside its existing T1 health check.
`[HISTORICAL — both files are removed; the generated HTML's bootstrap
script, built by backend/local/html_generator.py, does the equivalent
wiring now — see "Local-script migration" above]`

**Considered and rejected:** a hand-rolled "fake DOM" object for a more
end-to-end manual check, the way earlier tickets scripted real uploads
against a live backend. Rejected because several components (e.g.
`UploadPanel`, `AtRiskTable`) call `container.querySelector(...)` back
into content they just wrote via `innerHTML` — a fake element without
a real HTML parser can't satisfy that, and a stub good enough to try
would either need a real parser (out of scope) or would produce
misleading false-negative crashes from its own incompleteness rather
than real signal. The DI-based tests above are the accurate
verification for what this ticket actually delivers.

## T19 — Filter bar & cross-component filter wiring

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`FilterBar.jsx`) | Plain JS module, same DOM-free-logic/thin-wrapper split as T12–T18 | `frontend/src/components/FilterBar.js` | `buildQueryParams`/`applyFilterChange`/`renderFilterBarHtml` are unit-tested via dependency injection (same pattern as `handleFileSelected`); only the real `<select>`/`<input>` DOM wiring in `mountFilterBar` is unverified. |

**Design decision made explicit (the ticket doesn't specify this):**
filter dropdown options must come from the *full* dataset, but a
filtered `/dashboard` response's own `breakdowns` are narrower than
that (they respect the active filters too, per T8). `dashboardState.js`
now tracks `filterOptions` separately from `payload`, refreshed only on
a fresh upload (`UploadPanel.js`, always unfiltered — `[HISTORICAL:
UploadPanel.js is removed; the current equivalent is the generated
page's bootstrap script, which populates `filterOptions` from the
initial unfiltered payload exactly once, at load — see "Local-script
migration" above]`) and left untouched by a filtered re-fetch
(`FilterBar.js`) — verified directly in both the unit tests and the
manual end-to-end check below (filtering to one
manager doesn't shrink the other manager out of the dropdown).

## T20 — CSV export wiring (frontend)

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| Export button wired into `AtRiskTable.jsx` | Same, in `AtRiskTable.js` | `frontend/src/components/AtRiskTable.js`, `frontend/src/api/client.js` `[HISTORICAL — client.js is removed; CSV export now builds the CSV locally via frontend/src/aggregation.js's atRiskRowsToCsv, no fetch involved — see "Local-script migration" above]` | `exportAtRiskCsv` took injectable `fetchAtRiskExportImpl`/`triggerDownloadImpl` at the time — the ticket's own acceptance criterion literally asked for "verified via mocked fetch and download trigger in tests," which this satisfied. The DI pattern carried forward unchanged into the current `buildCsvImpl`/`triggerDownloadImpl` shape; only the data source changed. `triggerBrowserDownload`'s real `document.createElement("a")`/`.click()` mechanics remain unverified by an automated test, now as then. |

Also factored the filter → query-string mapping (previously
duplicated between `fetchDashboard` and `FilterBar.buildQueryParams`)
into one shared `buildFilterQueryString` helper in `client.js`, reused
by both `fetchDashboard` and the new `fetchAtRiskExportCsv` — avoided
adding a third copy of the same mapping.

## T21 — Data quality & error-state UI polish

| Spec'd | Used instead | Where | Why it's a contained swap |
|---|---|---|---|
| React component (`DataQualityNotice.jsx`) | Plain JS module, same DOM-free-logic/thin-wrapper split as T12–T20 | `frontend/src/components/DataQualityNotice.js` | `buildDataQualityViewModel`/`renderDataQualityNoticeHtml` are unit-tested; only `mountDataQualityNotice`'s dismiss-button click handling is unverified. |

**First real stylesheet in the project.** Every prior ticket's "styling" was semantic class names with nothing behind them — fine when the acceptance criteria were about logic/data, but T21 explicitly requires validation errors and generic errors to be *visually* distinguishable, which genuinely needs CSS. Added `frontend/style.css` (at the time, linked from `index.html`; `dev_server.js` served `.css` correctly from T1 — `[HISTORICAL: both files are removed; style.css is now inlined directly into the generated HTML by backend/local/html_generator.py]`) with distinct styling for `.upload-status-error-validation` (persistent banner) vs `.upload-status-error-generic` (toast-like pill), plus basic styling for the new data-quality notice.

## T22 — End-to-end test suite with synthetic fixtures

**Backend e2e** (`backend/tests/test_e2e.py`): 5 synthetic fixtures
covering every scenario the ticket names — a normal renewal alongside
a concurrent/overlapping subscription (T6's fix), exact grace/early-
window boundary renewals, cancellation + family memberships under one
manager, malformed rows (duplicate id, missing client_id/start/end),
and a no-amount-column dataset. Every fixture's expected values are
hand-computed in comments and asserted against the real `/upload`
response. Assumptions this suite depends on (`CLIENT_ID_COLUMN`,
`STATUS_COLUMN`/`CANCELLATION_VALUE`, `AMOUNT_COLUMN` — all
unconfirmed per SPEC.md §10) are called out in one block at the top of
the file, per the ticket's explicit requirement.

**A real bug found and fixed while building this suite** (not a
fixture mistake): a malformed export could put a non-numeric value in
the amount column, and `compute_kpis`/`compute_trends` (T8) would crash
with an unhandled `TypeError` trying to sum it — the whole `/upload`
request would fail with a connection reset rather than a clean error.
Hardened `backend/domain/aggregation.py` with an `_is_numeric_amount`
guard so a non-numeric amount is treated the same as a missing one for
that row, with two new regression tests in `test_aggregation.py`. (Three
of my own fixture-data bugs — a wrong column index, a miscounted
month, and a missing column value — were also found and fixed the same
way: by actually running the suite rather than assuming the hand
computation was right.)

**Frontend e2e — a major discovery**: this sandbox turned out to have
a real Chrome binary (cached by `puppeteer`, under
`~/.cache/puppeteer/chrome/`) and the globally-installed `playwright`
npm package, together capable of real browser automation — something
not available (or not investigated) for any earlier ticket. Used them,
at the time, to build `frontend/tests/e2e/dashboard.e2e.test.js`, which
drove an actual Chrome instance against the real backend (as a
subprocess) and the real `dev_server.js` (also a subprocess), covering
exactly what the ticket asked for: the malformed fixture surfacing
T21's data-quality notice, the no-amount fixture surfacing T13/T14's
revenue-unavailable states, and a filter change (T19) narrowing the
real rendered at-risk table (T16) — plus one more check T18 never had
real-DOM coverage for: the initial page load rendering only the upload
panel. All 4 pass

`[HISTORICAL, entirely: this describes the e2e suite's original
HTTP-era design. The backend/frontend-server/upload-panel setup
described in this paragraph no longer exists — see "Local-script
migration" above. The suite was substantially rewritten to run the
real `run.py` as a subprocess and open the real generated `file://`
HTML directly, with 12 tests as of the current codebase (filtering,
sorting, CSV export, dismissing the data-quality notice, and more —
drag-and-drop was removed rather than adapted, since there's no upload
UI left to drag a file onto). The rest of this T22 section below is
kept for historical record of the original 4-test suite's reasoning
and discovery-path logic, which the rewrite reused unchanged.]`
consistently.

This is the first ticket to close the "could not be verified in this
sandbox" gap documented for every DOM-touching function since T12 —
for the specific scenarios this suite covers. The discovery and fix of
two real bugs along the way (below) is itself evidence that the earlier
dependency-injection-based testing, while thorough for logic, could not
have caught either:

1. **Real bug #1** (documented above): the aggregation crash on a
   non-numeric amount value.
2. **Real bug #2**: `postDataBuffer()` on an intercepted Playwright
   request does not reliably capture the actual file bytes from a
   `FormData`/`File` upload in this Chromium build — a first attempt
   at proxying (`route.fulfill()` after manually re-fetching the
   captured body) silently produced a multipart body with the file
   content missing, and the backend correctly rejected it. Fixed by
   using `route.continue({ url })` instead, which redirects the
   destination while letting the browser send its own untouched
   request — this preserves the real file bytes, since nothing is
   captured/re-serialized through Node at all.

**DEVIATION** (see the top of `dashboard.e2e.test.js` for the full
version): the discovery paths for Chrome/Playwright are specific to
this sandbox (`$HOME` and the actual puppeteer-cache owner differ here
— `$HOME=/root`, cache under `/home/claude/`; both are checked). A
normal project would have `playwright` as a devDependency and run
`npx playwright install chromium`, neither possible here (no npm
registry access). The suite resolves both dynamically via
`E2E_PLAYWRIGHT_ENTRY`/`E2E_CHROME_PATH` overrides or sandbox-specific
defaults, and skips gracefully (printing a message, not failing) if
neither is found — so it degrades safely on a machine without this
sandbox's specific paths.

## What this means for later tickets

- **T3–T9 (parsing/domain logic):** T2 resolved the `.xlsx`-reading
  question with a stdlib `zipfile`/`ElementTree` reader (see the T2
  section above) — later tickets in this range consume its
  `list[dict]` output and don't need their own `openpyxl`/`pandas`
  workaround. `pandas` itself is still unavailable; T4's cleaning and
  T5–T8's domain logic will need to operate on plain `list[dict]` /
  loops instead of DataFrames, which is a reasonable fit for the
  ticket-sized pure functions those tickets already call for.
- **T10–T22 (API wiring, frontend components):** the `(status_code, dict)`
  handler shape and the `frontend/src/api/client.js` file are deliberately
  positioned so those tickets' file paths and interfaces stay valid;
  only the underlying transport/framework changes when FastAPI/Vite
  become available.

  `[SUPERSEDED — this prediction assumed the eventual swap would be
  FastAPI/Vite becoming available, per this file's original no-network
  framing. What actually happened was a deliberate architecture change
  in the opposite direction — HTTP removed entirely in favor of a local
  script (see "Local-script migration" above) — not a framework
  swap-in. Kept here as the original (incorrect, in hindsight)
  prediction, for an honest record of the reasoning at the time.]`

## What could not be verified in this sandbox

**Update (local-script migration):** the real-browser e2e suite
(`frontend/tests/e2e/dashboard.e2e.test.js`) now runs the actual
`run.py` as a subprocess (exactly as `run.bat` would) and drives a real
Chrome instance against the actual generated `file://` HTML — closer
to the true end-user experience than the previous two-server setup
ever was, since there's no dev-only proxy/harness standing in for
anything anymore. As of the current test suite, this confirms, via a
real generated file opened with no mocks or fakes:

- The dashboard is fully populated on first paint, with zero network
  requests — confirmed by directly counting every request the page
  makes (exactly one: the initial `file://` document load).
- The malformed fixture surfaces the data-quality notice with the
  correct real skipped-row counts; dismissing it hides it.
- The no-amount-column fixture surfaces revenue-unavailable placeholders
  in both the KPI summary and the revenue trend chart.
- The manager, coach, discipline, and date-range filters each narrow
  the at-risk table via a real `<select>`/`<input>` change event —
  with a second request-count assertion confirming the recompute is
  genuinely local (still exactly one request total, the same as before
  the filter was touched).
- Clicking an at-risk table column header sorts it, ascending then
  descending on a second click.
- The CSV export button triggers a real browser download with correct,
  correctly-escaped CSV content.
- Running `run.py` twice in sequence (a second, different input file)
  produces a new dashboard reflecting the new data, with the delta
  callout showing a real comparison against the first run's file,
  rotated to `previous.xlsx` — the actual "change the input and
  re-run" workflow this architecture replaced live upload with.

**Removed, not just unverified**: the drag-and-drop live-upload
scenario the previous version of this section covered no longer
applies at all — there's no upload UI anymore (see the "Local-script
migration" section above for why).

What genuinely remains unverified: every populated-dashboard e2e test
above mounts all dashboard sections at once, so
`StatusBreakdownChart`'s and `DimensionBreakdownChart`'s mount
functions do run, successfully, in a real browser during each of those
tests (nothing crashes) — but no test specifically asserts their
rendered bar/percentage content, the way the at-risk table's and KPI
summary's content is asserted. And separately, no test checks the
*visual* appearance (as opposed to the structural class names) of the
CSS — e.g. that the validation-error banner and the generic-error pill
actually look distinct to a human, not just that they carry different
class names. That would need screenshot/visual-regression tooling,
which is out of scope here. A follow-up pass could close both the same
way the rest of this section's gaps were closed, now that the tooling
is known to exist.
