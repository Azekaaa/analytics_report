# Subscription Renewal Analytics

A local, offline dashboard: point it at a subscription export, and it
generates a self-contained HTML dashboard that opens in your browser.
No server, no localhost, no network access required at runtime.

> **Read `DEVIATIONS.md` first.** The current sandbox this project is
> being built in has no network access, so several pieces of the
> intended stack (FastAPI, uvicorn, React, Vite, pandas, openpyxl,
> pytest, and any JS testing library) could not be installed. Everything
> below uses only what ships with Python 3.12 / Node 22 by default.
> `DEVIATIONS.md` lists every substitution and what it means.

## Quick start (Windows)

1. Put your `.xlsx` subscription export at `data\input.xlsx` (create
   the `data` folder if it doesn't exist yet).
2. Double-click `run.bat`.
3. The dashboard opens automatically in your default browser.

To process a different file instead of the default location:

```
run.bat "C:\path\to\your\file.xlsx"
```

If no input file is found, `run.bat` prints a clear message explaining
exactly where to put one or how to pass a path.

## How it works

`run.py` (invoked by `run.bat`, or runnable directly via
`python run.py`) does everything in one step:

1. Reads and parses the `.xlsx` file — the exact same parsing/
   validation/classification pipeline this project has always used
   (`backend/parsing/`, `backend/domain/`).
2. Rotates local storage: the file just processed becomes
   `data/latest.xlsx`, and whatever was `data/latest.xlsx` before this
   run becomes `data/previous.xlsx` — the day-over-day "since
   yesterday" comparison is computed from that pair, exactly as before.
3. Generates one self-contained HTML file (`data/dashboard.html`) with
   the processed data embedded directly in it, and opens it in your
   default browser via Python's `webbrowser` module.

The generated HTML has **no** dependency on a running process after
that point. Every interaction — filtering, sorting, CSV export — runs
entirely in the browser via bundled JavaScript
(`frontend/src/aggregation.js`, a JS port of the backend's aggregation
logic) against the data already embedded in the page. Opening
`data/dashboard.html` directly via a `file://` URL works identically to
opening it through `run.bat` — the file is the deliverable, not a view
into a live process.

**Changing the input file**: there's no in-browser upload — replace the
file at the input path (or pass a new path as an argument) and re-run
`run.bat`. A static HTML page can't invoke Python, so re-processing
always means re-running the script; see `DEVIATIONS.md` for the full
reasoning behind this design choice.

**Where things are**: input defaults to `data/input.xlsx`; the
generated dashboard is always written to `data/dashboard.html`;
`data/latest.xlsx`/`data/previous.xlsx` hold the rotation state used
for day-over-day comparison. The whole `data/` folder is gitignored —
none of it is meant to be committed.

## Security & robustness

A post-implementation review found and fixed several issues, all
still fully in force after the migration to a local script (see
`DEVIATIONS.md` for exactly what changed and what didn't). Every fix
has a dedicated regression test; search the codebase for
`SECURITY FIX`, `CONCURRENCY FIX`, or `ROBUSTNESS FIX` (each comment
names the specific issue) to find a fix and its rationale together.

- **Stored XSS**: values from the processed `.xlsx` file (member/coach/
  manager/discipline names) reach the DOM via `innerHTML` in several
  components. All are now escaped through `frontend/src/utils/html.js`'s
  `escapeHtml()` before interpolation — this applies identically
  whether that data arrived via the old HTTP payload or, now, via the
  JSON embedded directly in the generated HTML. Regression tests use
  real payloads (`<img onerror=...>`, `<script>`, attribute/tag
  breakout) in `frontend/tests/escapeHtml.test.js` and the affected
  components' test files.
- **XSS in the generated HTML itself** (new with this architecture): a
  malicious value could contain a literal `</script>` sequence, which
  would prematurely close the `<script type="application/json">` tag
  the data is embedded in and let arbitrary HTML execute — a different
  vector from the `innerHTML` case above, caught at the point the JSON
  is written into the page. `backend/local/html_generator.py`'s
  `safe_json_embed` neutralizes this (escapes `</` as `<\/`, which
  round-trips correctly through `JSON.parse`).
- **Unhandled exceptions on corrupt input files**: a malformed or
  non-`.xlsx` file prints a clean, user-facing error and exits — never
  a raw Python traceback. `backend/api/pipeline.py`'s
  `CorruptUploadError`, caught by `backend/local/run.py`. Regression
  tests: `backend/tests/test_local_run.py`, `backend/tests/test_pipeline.py`.
- **CSV/Excel formula injection**: an untrusted value starting with
  `=`/`+`/`-`/`@` in the at-risk CSV export is sanitized on both
  sides — `backend/domain/at_risk.py` (Python, still used for anything
  server-side) and `frontend/src/aggregation.js`'s `sanitizeCsvCell`
  (JS, since CSV export now happens entirely client-side, as a browser
  download) — both implement OWASP's standard single-quote-prefix
  mitigation. Tests: `backend/tests/test_at_risk.py`,
  `frontend/tests/aggregation.test.js`.
- **Concurrent-write safety**: `backend/storage/upload_store.py` writes
  atomically (temp file + rename) and holds a per-directory lock across
  reads and writes. Less critical now (each `run.py` invocation is a
  single-shot process, not a long-running server handling concurrent
  requests), but kept as-is — harmless, and still relevant if this were
  ever invoked by some other concurrent automation. Regression tests
  include genuine multi-threaded stress tests in
  `backend/tests/test_upload_store.py`.
- **Resource exhaustion**: a 100MB per-member decompressed-size cap
  (`MAX_UNCOMPRESSED_MEMBER_BYTES`, `backend/parsing/excel_reader.py`)
  guards against zip bombs in the input file. See `DEVIATIONS.md` for
  the one residual gap (XML entity expansion isn't fully mitigated —
  `defusedxml` isn't installable in this environment).
- **Duplicated status constants**: consolidated into single sources of
  truth — `backend/domain/statuses.py` and
  `frontend/src/constants/status.js`.

## Backend

Stdlib-only (no `pip install` required — see `backend/requirements.txt`).

Run the backend tests (from the project root):

```bash
python3 -m unittest discover -s backend/tests -t .
```

## Frontend

No dependencies installed (no `npm install` required — see
`DEVIATIONS.md`). Plain HTML + ES modules, bundled into a single inline
`<script>` at generation time by `backend/local/html_generator.py` (no
bundler like Vite/webpack is available — see that file's docstring for
exactly how the minimal bundling works and why it's safe for this
project's specific set of source files).

Run the frontend unit/component tests:

```bash
cd frontend
node --test
```

This also runs a real-browser end-to-end suite
(`frontend/tests/e2e/dashboard.e2e.test.js`) if this machine has both a
Chrome/Chromium binary and the `playwright` package available (checked
dynamically at test time, via `E2E_PLAYWRIGHT_ENTRY`/`E2E_CHROME_PATH`
env vars or sandbox-specific default paths — see the file's header
comment). If neither is found, those tests are skipped with a message
rather than failing — the rest of the suite is unaffected either way.
This suite runs the real `run.py` as a subprocess (exactly as `run.bat`
would) and opens the real generated HTML via a `file://` URL — the
actual end-user experience, not a simulation of it.

## Project layout

```
run.py                           # root entry point (thin shim; see backend/local/run.py)
run.bat                          # Windows launcher

backend/
  requirements.txt
  local/
    run.py                       # CLI orchestration: resolve input -> process -> generate -> open
    html_generator.py            # JS bundling, safe JSON embedding, HTML templating
  api/
    pipeline.py                  # orchestrates parsing -> domain logic -> payload (HTTP-agnostic,
                                  # unchanged by the local-script migration — see its docstring)
  parsing/
    excel_reader.py              # raw .xlsx -> list[dict]
    schema.py                    # column mapping & validation
    cleaning.py                  # dedupe / skip malformed rows
  domain/
    cancellation.py
    renewal.py
    status.py
    aggregation.py                # KPIs/trends/breakdowns
    at_risk.py                    # at-risk list + CSV row shaping
    delta.py                      # day-over-day delta
    statuses.py                   # shared status definitions (single source of truth)
  storage/
    upload_store.py               # latest.xlsx/previous.xlsx rotation
  tests/
    fixtures/xlsx_builder.py      # stdlib-only .xlsx writer, test fixtures only
    test_e2e.py                   # hand-computed synthetic-fixture pipeline-correctness suite
    test_local_run.py             # CLI entry point: paths, errors, storage rotation, HTML output
    ...                           # one test file per module above

frontend/
  style.css                       # inlined into the generated HTML
  src/
    aggregation.js                # client-side JS port of backend/domain's aggregation logic —
                                   # powers fully-offline filtering after the page loads
    state/dashboardState.js       # hand-rolled pub-sub app state store
    constants/status.js           # shared status labels/colors/order
    utils/html.js                 # escapeHtml — used at every untrusted-string render site
    charts/lineChart.js           # shared SVG line-chart utility
    components/                   # one file per dashboard component
      SourceInfo.js                # replaces the old interactive upload panel — see its docstring
    pages/Dashboard.js            # composes all components into the full page
  tests/
    e2e/dashboard.e2e.test.js     # real-browser suite against the actual generated file:// HTML
    aggregation.test.js           # parity tests against the Python aggregation test fixtures
    ...                           # one test file per component/module above

data/                             # gitignored; input.xlsx, latest.xlsx, previous.xlsx, dashboard.html
DEVIATIONS.md                     # every substitution made due to sandbox constraints, including
                                   # the full local-script migration rationale
SPEC.md                           # original specification, as provided
TICKETS.md                        # ticket breakdown, corrected during spec-compliance
                                   # review before implementation began (see the file's
                                   # own "Review notes" section for what changed and why)
```

## Known limitations

- **Unconfirmed export assumptions** (SPEC.md §10): the exact `Client ID`
  column, how cancellations are marked, and whether an amount/revenue
  column exists at all are all stub constants (see
  `backend/parsing/schema.py`, `backend/domain/cancellation.py`) pending
  a real Bitrix sample export.
- **XML entity-expansion risk not fully mitigated** — see "Security &
  robustness" above and `DEVIATIONS.md`'s T2 section.
- **`dormant_cutoff_days`** (SPEC.md §8's "very old rows" tuning
  parameter) has no operator-facing configuration surface yet — it's a
  code constant, intentionally left disabled by default per the spec's
  own "revisit once real data is seen."
- **No live in-browser upload/re-upload** — an intentional, approved
  architecture decision (a static `file://` page can't invoke Python);
  see `DEVIATIONS.md` for the full reasoning and the alternative
  considered (porting the entire parsing pipeline to JS, rejected as
  disproportionate).
- **Client-side aggregation logic duplicates Python logic** — necessary
  for instant, fully-offline filtering after the page loads;
  `frontend/tests/aggregation.test.js` guards against the two drifting
  apart, using the same fixtures as the Python test suite.
- Several sandbox-specific substitutions (vanilla JS instead of React,
  a hand-rolled bundler instead of Vite/webpack, etc.) are documented
  in full in `DEVIATIONS.md`, along with exactly what's been verified
  against a real backend/browser versus what remains logic-only unit
  test coverage.
