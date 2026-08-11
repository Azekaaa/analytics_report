# Subscription Renewal Analytics

Implementation complete, ticket by ticket, per `TICKETS.md` / `SPEC.md`.

> **Read `DEVIATIONS.md` first.** The current sandbox this project is
> being built in has no network access, so several pieces of the
> intended stack (FastAPI, uvicorn, React, Vite, pandas, openpyxl,
> pytest, and any JS testing library) could not be installed. Everything
> below uses only what ships with Python 3.12 / Node 22 by default.
> `DEVIATIONS.md` lists every substitution and what it means.

## Quick start

Two processes, two terminals, from the project root:

```bash
# Terminal 1 — backend (port 8000)
python3 -m backend.app

# Terminal 2 — frontend (port 5173, proxies API calls to the backend above)
cd frontend
node dev_server.js
```

Then open **`http://127.0.0.1:5173`** in a browser. That's it — upload a
`.xlsx` file and the dashboard works end-to-end.

**Why this works out of the box:** the frontend's `client.js` calls the
backend with relative URLs (`/upload`, `/dashboard`, etc.) — a
deliberate same-origin design, not an oversight. `frontend/dev_server.js`
proxies those specific paths straight through to the real backend
(default `http://127.0.0.1:8000`, overridable via the `BACKEND_HOST`/
`BACKEND_PORT` env vars) and serves everything else as a static file, so
the browser only ever talks to one origin. No CORS handling exists
anywhere in the backend, and none is needed — see
`frontend/dev_server.js`'s header comment for the full reasoning. If the
backend isn't reachable, the proxy returns a clean `502` rather than
hanging or silently failing.

## Security & robustness

A post-implementation review found and fixed several issues. Every fix
has a dedicated regression test; search the codebase for
`SECURITY FIX`, `CONCURRENCY FIX`, or `ROBUSTNESS FIX` (each comment
names the specific issue) to find a fix and its rationale together.

- **Stored XSS**: values from the uploaded `.xlsx` file (member/coach/
  manager/discipline names) reach the DOM via `innerHTML` in several
  components. All are now escaped through `frontend/src/utils/html.js`'s
  `escapeHtml()` before interpolation. Regression tests use real
  payloads (`<img onerror=...>`, `<script>`, attribute/tag breakout) in
  `frontend/tests/escapeHtml.test.js` and the affected components' test
  files.
- **Unhandled exceptions on corrupt uploads**: a malformed or non-`.xlsx`
  file used to crash the connection (`RemoteDisconnected` for the
  client) instead of returning a clean error. Fixed via
  `backend/api/pipeline.py`'s `CorruptUploadError` and clean 4xx/5xx
  handling in `backend/api/routes.py`; a malformed `Content-Length`
  header and an oversized request body are also handled cleanly now
  (`backend/app.py`). Regression tests: `backend/tests/test_robustness.py`,
  `backend/tests/test_pipeline.py`.
- **CSV/Excel formula injection**: an untrusted value starting with
  `=`/`+`/`-`/`@` in the at-risk CSV export is now sanitized
  (`backend/domain/at_risk.py`, OWASP's standard single-quote-prefix
  mitigation). Tests: `backend/tests/test_at_risk.py`.
- **Concurrent-write safety**: `backend/storage/upload_store.py` writes
  atomically (temp file + rename) and holds a per-directory lock across
  reads and writes, since the backend runs on `ThreadingHTTPServer` and
  concurrent uploads are a real scenario. Regression tests include
  genuine multi-threaded stress tests in `backend/tests/test_upload_store.py`.
- **Resource exhaustion**: a 20MB request-body cap
  (`MAX_REQUEST_BODY_BYTES`, `backend/app.py`) and a 100MB per-member
  decompressed-size cap (`MAX_UNCOMPRESSED_MEMBER_BYTES`,
  `backend/parsing/excel_reader.py`, guarding against zip bombs) are
  both in place. See `DEVIATIONS.md` for the one residual gap (XML
  entity expansion isn't fully mitigated — `defusedxml` isn't
  installable in this environment).
- **Duplicated status constants**: consolidated into single sources of
  truth — `backend/domain/statuses.py` and `frontend/src/constants/status.js`.

## Backend

Stdlib-only (no `pip install` required — see `backend/requirements.txt`).

```bash
python3 -m backend.app
# -> Backend serving on http://127.0.0.1:8000
```

Verify it's up:

```bash
curl http://127.0.0.1:8000/health
# -> {"status": "ok"}
```

Run the backend tests (from the project root):

```bash
python3 -m unittest discover -s backend/tests -t .
```

## Frontend

No dependencies installed (no `npm install` required — see
`DEVIATIONS.md`). Plain HTML + ES modules, served by a small stdlib-only
Node static file server standing in for the Vite dev server, which also
proxies API requests to the backend (see "Quick start" above).

```bash
cd frontend
node dev_server.js
# -> Frontend serving on http://127.0.0.1:5173
#    API requests (/health, /upload, /dashboard, /at-risk/export)
#    proxied to http://127.0.0.1:8000
```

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

## Project layout

```
backend/
  app.py                       # stdlib HTTP transport (stand-in for FastAPI/uvicorn)
  requirements.txt
  api/
    routes.py                  # route handlers (framework-agnostic)
    pipeline.py                 # orchestrates parsing -> domain logic -> payload
    multipart.py                # minimal multipart/form-data parser
    http_types.py               # shared response types (e.g. CSV responses)
  parsing/
    excel_reader.py             # raw .xlsx -> list[dict] (T2)
    schema.py                   # column mapping & validation (T3)
    cleaning.py                 # dedupe / skip malformed rows (T4)
  domain/
    cancellation.py             # T5
    renewal.py                  # T6
    status.py                   # T7
    aggregation.py               # KPIs/trends/breakdowns (T8)
    at_risk.py                   # at-risk list + CSV export (T10/T11)
    delta.py                     # day-over-day delta (T9)
    statuses.py                  # shared status definitions (single source of truth)
  storage/
    upload_store.py              # latest.xlsx/previous.xlsx rotation (T9)
  tests/
    fixtures/xlsx_builder.py     # stdlib-only .xlsx writer, test fixtures only
    test_e2e.py                  # hand-computed synthetic-fixture end-to-end suite
    test_robustness.py           # corrupt-upload / malformed-request regression tests
    ...                          # one test file per module above

frontend/
  index.html
  dev_server.js                 # stdlib static file server + same-origin API proxy
  style.css
  src/
    app.js                      # bootstraps the health check + the dashboard page
    api/client.js                # fetch wrappers (upload/dashboard/export)
    state/dashboardState.js      # hand-rolled pub-sub app state store
    constants/status.js          # shared status labels/colors/order
    utils/html.js                # escapeHtml — used at every untrusted-string render site
    charts/lineChart.js          # shared SVG line-chart utility
    components/                  # one file per dashboard component (T12-T21)
    pages/Dashboard.js           # composes all components into the full page (T18)
  tests/
    e2e/dashboard.e2e.test.js    # real-browser end-to-end suite (T22)
    ...                          # one test file per component/module above

data/                            # gitignored; stores latest.xlsx/previous.xlsx
DEVIATIONS.md                    # every substitution made due to sandbox constraints
SPEC.md                          # original specification, as provided
TICKETS.md                       # ticket breakdown, corrected during spec-compliance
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
- Several sandbox-specific substitutions (stdlib HTTP server instead of
  FastAPI, vanilla JS instead of React, etc.) are documented in full in
  `DEVIATIONS.md`, along with exactly what's been verified against a
  real backend/browser versus what remains logic-only unit test
  coverage.
