# Implementation Tickets — Subscription Renewal Analytics

Based on SPEC.md. Assumed stack (decided in T1): Python backend (FastAPI)
for parsing/analytics, a lightweight React frontend, `pandas`/`openpyxl`
for Excel parsing. No database — filesystem storage only, per spec.

> **Revised after spec-compliance review (this pass).** See "Review notes"
> at the end for what changed and why. Key fix this pass: the ticket set
> built every dashboard component (KPI summary, charts, at-risk table,
> delta callout) individually but never actually assembled them onto one
> page — added T18 to close that gap, and tightened the dependencies of
> the tickets that assumed the assembled page already existed.
>
> *(From the prior pass, still in effect: renewal-detection matching is
> tied to `end_date` proximity, not just row order, to avoid mis-matching
> concurrent/overlapping subscriptions as renewals — see T6.)*

Tickets are ordered so each is buildable and testable independently, using
synthetic fixtures where a real Bitrix sample isn't yet available.

---

## Recommended build order

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11 → T12 → T13 → T14 → T15 → T16 → T17 → T18 → T19 → T20 → T21 → T22

T2–T9 (parsing/domain logic) can be built and unit-tested with synthetic
fixtures before any real Bitrix sample exists. T13, T14, T15, T16, T17
(presentational frontend components) only need T12's app-state shape and
can be built in parallel with each other. T18 (dashboard page composition)
comes after those — it's the first point where the built components are
actually assembled onto one page, so it depends on all of them. T19
(filter wiring) comes after T18, since it wires filtering into the
composed page rather than into each component individually. Swap in a
real sample file before T3 if at all possible — T3's column mapping is
currently based on an unconfirmed diagram.

---

## T1 — Project scaffolding

**Goal:** Stand up an empty but runnable project skeleton for both backend
and frontend, with no business logic yet.

**Files/components affected:**
- `backend/` — FastAPI app skeleton, `requirements.txt`
- `frontend/` — React app skeleton (e.g. via Vite), `package.json`
- `README.md` — how to run both locally
- `.gitignore`

**Implementation details:**
- Backend: single FastAPI app with one placeholder `GET /health` endpoint
  returning `{"status": "ok"}`.
- Frontend: minimal React app that renders "Renewal Analytics" and fetches
  `/health` on load to confirm connectivity.
- Define a `data/` directory (gitignored) for storing uploaded files —
  this is where T9's "previous upload" file will live.
- Pin dependency versions in `requirements.txt` / `package.json`.
- **No authentication/authorization layer.** Per SPEC.md §9, access
  control is intentionally out of scope for v1 (single shared link). Do
  not add login/session scaffolding anywhere in this ticket set.

**Acceptance criteria:**
- `uvicorn` serves the backend locally; `/health` returns 200 — verified
  by an automated test (below), not just manual checking.
- Frontend dev server starts and renders a page showing the health-check
  result; verified by a component test with a mocked fetch response.
- README documents both run commands.

**Tests required:**
- Backend test hitting `/health`, asserting 200 + expected body.
- Frontend component test with mocked `/health` response, asserting the
  status text renders.

**Dependencies:** None.

---

## T2 — Excel file parsing (raw row extraction)

**Goal:** Given an uploaded `.xlsx` file, extract all rows as raw
dictionaries (header → cell value), with no business logic or validation
yet.

**Files/components affected:**
- `backend/parsing/excel_reader.py`
- `backend/tests/fixtures/` — synthetic sample `.xlsx` files

**Implementation details:**
- Function `read_excel_rows(file_path_or_bytes) -> list[dict]` using
  `openpyxl` (via pandas or directly).
- Read the first sheet only; use the first row as headers verbatim
  (Russian column names as-is — mapping happens in T3).
- Preserve raw cell values (dates as datetime objects, not strings).
- Skip fully empty rows at this stage; do not attempt field-level
  validation yet (that's T4's job).

**Acceptance criteria:**
- Given a small synthetic `.xlsx` fixture with known rows, function
  returns a list of dicts matching expected content exactly.
- Empty trailing rows in the sheet don't produce garbage entries.

**Tests required:**
- Unit test with a 3-row synthetic fixture, asserting exact row contents.
- Unit test with an empty sheet → returns `[]`.
- Unit test with a sheet containing blank rows interspersed → blank rows
  excluded.

**Dependencies:** T1.

---

## T3 — Column mapping & schema validation

**Goal:** Map the raw Russian column headers from T2 into a normalized
internal schema, and validate that all expected columns are present.

**Files/components affected:**
- `backend/parsing/schema.py`

**Implementation details:**
- Define the expected column set as constants, per SPEC.md §2: ID, No,
  Client ID, Дата продажи, Дата начала, Дата окончания, Обуч-ся, Тренер,
  Напр-ие, Ответств-й. **Open items, each a single named constant so
  they're a one-line fix once a real sample export exists:**
  - `CLIENT_ID_COLUMN` — exact column name unconfirmed (SPEC.md §10).
  - `AMOUNT_COLUMN` — **not present in the diagram at all.** SPEC.md §5
    requires revenue KPIs/charts, but no price/amount column has been
    confirmed in the export. Define this as an optional column: if
    absent, `validate_columns` does **not** fail (amount isn't part of
    the required set), but downstream code (T8) must be able to detect
    its absence and degrade gracefully rather than assume `0`.
- Function `map_columns(raw_rows: list[dict]) -> list[dict]` renames
  Russian headers to internal English field names (e.g. `end_date`,
  `client_id`, `manager`, `coach`, `discipline`, `amount` if present).
- Function `validate_columns(raw_rows: list[dict]) -> list[str]` returns
  missing *required* columns (empty list = valid). Amount is excluded
  from the required set per above.
- Calling code surfaces validation failures as errors (wired in T10);
  this ticket only detects and reports.

**Acceptance criteria:**
- Valid fixture with all required columns (amount included) → validation
  passes, mapping produces correct field names.
- Valid fixture with all required columns but **no** amount column →
  validation still passes; mapped rows simply lack `amount`.
- Fixture missing a required column (e.g. "Дата окончания") → validation
  flags it.
- Fixture with an unexpected extra column → ignored, not an error.

**Tests required:**
- Unit test: full valid fixture (with amount) maps correctly.
- Unit test: valid fixture without amount column → validation still
  passes, `amount` absent/`None` in mapped output.
- Unit test: fixture missing a required column → validation flags it.
- Unit test: fixture with an unexpected extra column → no error.

**Dependencies:** T2.

---

## T4 — Data cleaning (dedupe, skip malformed rows)

**Goal:** Take mapped rows from T3 and produce a clean row set, per
SPEC.md §8: skip rows with missing Client ID/start/end date, de-duplicate
by subscription ID, and report how many rows were skipped.

**Files/components affected:**
- `backend/parsing/cleaning.py`

**Implementation details:**
- Function `clean_rows(mapped_rows: list[dict]) -> tuple[list[dict], CleaningReport]`.
- `CleaningReport`: `skipped_missing_fields: int`, `skipped_duplicates: int`,
  `total_input: int`, `total_output: int`.
- Skip logic: drop a row if `client_id`, `start_date`, or `end_date` is
  missing/blank.
- Dedup logic: if the same subscription `id` appears more than once,
  keep only the first occurrence.
- Do not mutate input; return a new list.

**Acceptance criteria:**
- Fixture with one row missing `client_id` → dropped, reflected in
  `skipped_missing_fields`.
- Fixture with a duplicated subscription ID → second occurrence dropped,
  reflected in `skipped_duplicates`.
- Clean fixture with no issues → report shows zero skips, output length
  equals input length.

**Tests required:**
- Unit tests for each skip condition independently (missing client_id,
  missing start_date, missing end_date, duplicate ID).
- Unit test combining multiple issues in one fixture, asserting correct
  counts for each.

**Dependencies:** T3.

---

## T5 — Cancellation detection

**Goal:** Identify cancelled/refunded subscriptions, per SPEC.md §3 and
§8, *before* renewal detection and status classification run — both of
those need to know which rows are cancelled so cancelled rows are never
treated as valid renewal targets and never get a due/overdue status.

**Files/components affected:**
- `backend/domain/cancellation.py`

**Implementation details:**
- **Open dependency on real data** (SPEC.md §10 item 1: how
  cancellations appear in the export is unconfirmed). Implement against
  a configurable rule: a row is cancelled if a designated field (stub
  `CANCELLATION_FIELD` constant) equals a designated value (stub
  `CANCELLATION_VALUE`). If that field doesn't exist in a given dataset,
  treat zero rows as cancelled — a safe default, not a crash.
- Function `mark_cancelled(clean_rows: list[dict]) -> list[dict]` adding
  a `cancelled: bool` field to every row.

**Acceptance criteria:**
- With the stub field/value present and matching on some rows → those
  rows flagged `cancelled=True`, others `False`.
- With no matching field in the dataset → all rows `cancelled=False`, no
  errors raised.

**Tests required:**
- Unit test with a fixture containing the stub field/value on some rows
  → correct flagging.
- Unit test with a fixture lacking the field entirely → no crash, all
  `False`.

**Dependencies:** T4.

---

## T6 — Renewal detection

**Goal:** Group cleaned, cancellation-flagged rows by member and
determine, for each non-cancelled subscription, whether it was renewed —
per SPEC.md §3.

**Files/components affected:**
- `backend/domain/renewal.py`

**Implementation details:**
- Function `detect_renewals(rows: list[dict], grace_days: int = 7, early_window_days: int = 14) -> list[dict]`
  returning the same rows augmented with `renewed: bool` and
  `renewed_by_id: str | None`.
- Group by `client_id`; within each group, consider only rows where
  `cancelled == False` as renewal candidates (a cancelled row should
  never be counted as "the renewal" of an earlier subscription, and
  itself never needs a renewal determination — its status is simply
  "cancelled").
- **Matching rule (tightened from the original draft to avoid
  mis-matching concurrent subscriptions):** for subscription A, find a
  candidate B (same member, not cancelled, B ≠ A) whose `start_date`
  falls in the window
  `[A.end_date - early_window_days, A.end_date + grace_days]`.
  This anchors the match to *proximity to A's end date* rather than
  merely "starts after A's start date" — a family add-on or second
  concurrent plan that starts mid-way through A's active period (well
  before `A.end_date - early_window_days`) will **not** be wrongly
  matched as a renewal. If multiple candidates qualify, pick the one
  with `start_date` closest to `A.end_date`.
- Both `grace_days` and `early_window_days` are named, tunable
  parameters, not magic numbers — flagged as values to revisit once real
  renewal-timing patterns are visible (SPEC.md §9).
- A renewal that changes discipline/plan type still counts (no
  discipline/plan comparison in the matching rule).

**Acceptance criteria:**
- Member with subscription A (ends Jan 31) and subscription B (starts
  Feb 3) → A marked renewed, linked to B.
- Member with subscription A (ends Jan 31) and subscription B (starts
  Feb 20, outside the 7-day grace window) → A marked not renewed.
- Member with only one subscription → marked not renewed.
- Member renewing early (B starts Jan 25, before A's Jan 31 end date, but
  within `early_window_days`) → correctly linked as a renewal.
- **Overlap/concurrency case:** member with subscription A (yoga, Jan
  1–31) and subscription B (swim add-on, Jan 15–Feb 15, i.e. starting
  well before `A.end_date - early_window_days`) → B is **not** matched
  as a renewal of A; A is correctly marked not renewed (or renewed only
  if a genuine later row qualifies).
- A renewal to a different discipline/plan still counts as renewed.
- Cancelled rows are never selected as a match target.

**Tests required:**
- One unit test per acceptance criterion above, using small synthetic
  row sets (pure function tests, no file parsing needed).
- Test with two members' rows interleaved to confirm no cross-member
  matching occurs.

**Dependencies:** T5 (needs `cancelled` flags before matching).

---

## T7 — Status bucket classification

**Goal:** Assign every subscription to one of the five statuses from
SPEC.md §4 (Renewed / Due this month / Not renewed ≥1mo / Not renewed
≥2mo / Cancelled), and compute a `days_overdue` value for use by the
at-risk table (T16).

**Files/components affected:**
- `backend/domain/status.py`

**Implementation details:**
- Function `classify_status(rows: list[dict], today: date, dormant_cutoff_days: int | None = None) -> list[dict]`
  adding `status: Literal["renewed","due_this_month","overdue_1mo","overdue_2mo","cancelled"]`
  and `days_overdue: int | None` fields. `today` is an explicit
  parameter (never `date.today()` internally) for deterministic tests.
- Logic:
  - If `cancelled` is True → `status = "cancelled"`, `days_overdue = None`.
    Skip all other checks for this row.
  - Else if `renewed` is True → `status = "renewed"`, `days_overdue = None`.
  - Else if `end_date` falls within `today`'s calendar month →
    `status = "due_this_month"`, `days_overdue = 0`.
  - Else, compute `days_overdue = (today - end_date).days`; if between 1
    and <60 → `"overdue_1mo"`; if ≥60 → `"overdue_2mo"`. Document the
    30/60-day approximation for "month" in a code comment, since
    SPEC.md doesn't pin down calendar-month vs. 30-day precisely.
  - `dormant_cutoff_days`: optional parameter, **default `None`
    (disabled)**. If set to an integer in the future, rows with
    `days_overdue` beyond it would be classified separately (e.g.
    `"dormant"`) instead of `"overdue_2mo"`, per SPEC.md §8's "very old
    rows" edge case. Implement the parameter and pass-through logic now
    so it's ready to enable, but leave it off by default — current
    Red-bucket behavior must not change until this is deliberately
    tuned against real data.

**Acceptance criteria:**
- Row with `cancelled=True` → status `"cancelled"` regardless of dates
  or renewal flag.
- Row with `renewed=True` → status `"renewed"`.
- Row with `end_date` in the current month, not renewed → `"due_this_month"`,
  `days_overdue == 0`.
- Row with `end_date` 45 days ago, not renewed → `"overdue_1mo"`,
  `days_overdue == 45`.
- Row with `end_date` 70 days ago, not renewed → `"overdue_2mo"`,
  `days_overdue == 70`.
- Boundary tests at exactly 30 and 60 days confirm documented bucket
  edges.
- With `dormant_cutoff_days` left at default `None`, a row 400 days
  overdue still classifies as `"overdue_2mo"` (no behavior change).

**Tests required:**
- One test per acceptance criterion, with `today` fixed for determinism.

**Dependencies:** T6.

---

## T8 — Aggregation: KPIs, breakdowns, and trends

**Goal:** Compute all dashboard-level numbers from SPEC.md §5: KPIs,
chart series, and manager/coach/discipline breakdowns.

**Files/components affected:**
- `backend/domain/aggregation.py`

**Implementation details:**
- Input: fully processed rows from T7 (`status`, `days_overdue`,
  `cancelled`, `manager`, `coach`, `discipline`, `end_date`, and
  `amount` if present per T3).
- `compute_kpis(rows) -> dict`: overall renewal rate
  (`renewed / (renewed + due_this_month + overdue_1mo + overdue_2mo)`,
  cancelled excluded from both numerator and denominator), counts per
  status bucket, revenue this month vs. prior month.
  - **If `amount` is absent from the dataset** (per T3's flagged gap),
    `compute_kpis` must return an explicit `revenue_available: false`
    marker rather than fabricating a `0` — downstream consumers (T10,
    T13) must be able to distinguish "no revenue this month" from
    "revenue data doesn't exist in this export."
- `compute_trends(rows) -> dict`: monthly renewal rate series and (if
  `amount` available) monthly revenue series.
- `compute_breakdowns(rows) -> dict`: renewal rate grouped by `manager`,
  `coach`, `discipline`.
- All functions accept an optional filter (manager/coach/discipline/date
  range) applied before aggregation, so the same functions serve both
  filtered and unfiltered views (SPEC.md §5).

**Acceptance criteria:**
- Given a fixture with a known mix of statuses across two managers,
  `compute_kpis` and `compute_breakdowns` produce hand-verifiable
  correct numbers.
- Filtering by manager restricts metrics to that manager's rows only.
- Cancelled rows never appear in renewal-rate denominators anywhere.
- Fixture without an `amount` column → `revenue_available: false` in the
  KPI output, no crash, no fabricated zero.
- Fixture with an `amount` column → revenue numbers computed correctly.

**Tests required:**
- Unit test for `compute_kpis` against a hand-computed fixture (with and
  without `amount` present — two separate tests).
- Unit test for `compute_breakdowns` verifying per-manager numbers sum
  correctly to the overall total.
- Unit test confirming cancelled rows are excluded from rate math.

**Dependencies:** T7.

---

## T9 — Previous-upload storage & delta computation

**Goal:** Persist the most recent upload to disk and compute
day-over-day deltas per SPEC.md §6, without a database.

**Files/components affected:**
- `backend/storage/upload_store.py`
- `backend/domain/delta.py`

**Implementation details:**
- `upload_store.py`: `save_current_upload(file_bytes)`,
  `load_previous_upload() -> bytes | None`, `promote_current_to_previous()`.
  Keep exactly two files on disk: `data/latest.xlsx` and
  `data/previous.xlsx`. On each new upload: if `latest.xlsx` exists,
  move it to `previous.xlsx` (overwriting), then save the new upload as
  `latest.xlsx`.
- `delta.py`: `compute_delta(current_rows, previous_rows) -> dict`,
  both inputs being fully processed rows (post-T7, so cancellation and
  status are already resolved consistently on both sides). Keyed by
  subscription ID where possible, falling back to `client_id` matching
  for rows that only exist in one side: identifies newly renewed
  (was due/overdue, now renewed) and newly at-risk (was renewed/absent,
  now due/overdue) members.
- If `previous_rows` is `None` (first-ever upload), return a clearly
  marked "no comparison available" result — not an empty delta — so the
  frontend can distinguish "nothing changed" from "nothing to compare."

**Acceptance criteria:**
- Second upload correctly moves prior `latest.xlsx` to `previous.xlsx`
  before saving the new file.
- `compute_delta` with two fixtures (yesterday/today, both pre-processed
  through T7) correctly lists members who moved from at-risk to renewed,
  and vice versa.
- `compute_delta` with `previous_rows=None` returns the "no comparison"
  marker, not an empty list.

**Tests required:**
- Unit test for file-rotation logic using a temp directory.
- Unit test for `compute_delta` with a hand-built before/after fixture
  pair covering both delta directions.
- Unit test for the no-previous-file case.

**Dependencies:** T7.

---

## T10 — Backend API: upload & dashboard endpoints

**Goal:** Wire T2–T9 into the two core HTTP endpoints the frontend needs
to load and refresh the dashboard.

**Files/components affected:**
- `backend/api/routes.py`

**Implementation details:**
- `POST /upload` — accepts an `.xlsx` file, runs the full pipeline
  (T2→T9), stores it as the new "latest" upload, returns the full
  dashboard payload: KPIs (including `revenue_available` flag), trends,
  breakdowns, at-risk list, delta vs. previous upload, and the cleaning
  report (skipped-row counts) from T4. On column validation failure
  (T3), return 422 with the list of missing columns instead of a
  generic 500.
- `GET /dashboard` — returns the same payload shape as the last
  successful `/upload`, recomputed from `data/latest.xlsx`, for page
  reloads without re-uploading. Returns a distinct empty-state response
  (not an error) if no upload exists yet.
- Both endpoints accept optional query params: `manager`, `coach`,
  `discipline`, `date_from`, `date_to`.

**Acceptance criteria:**
- Uploading a valid fixture returns 200 with a complete, correctly-shaped
  JSON payload.
- Uploading a file missing required columns returns 422 with the
  specific missing column names.
- `GET /dashboard` after an upload returns matching data without the
  file being re-sent.
- `GET /dashboard` with no prior upload returns a distinct empty state,
  not an error.
- Filter query params correctly narrow the response on both endpoints.

**Tests required:**
- Integration test: upload fixture → assert response shape and key
  values, including `revenue_available` for both with/without-amount
  fixtures.
- Integration test: upload invalid fixture (missing column) → 422 with
  correct error content.
- Integration test: `/dashboard` after upload, and with no prior upload.
- Integration test: filtering narrows results as expected on both
  endpoints.

**Dependencies:** T2, T3, T4, T5, T6, T7, T8, T9.

---

## T11 — Backend API: at-risk CSV export endpoint

**Goal:** Provide the CSV export capability from SPEC.md §7 step 5 as
its own endpoint.

**Files/components affected:**
- `backend/api/routes.py`

**Implementation details:**
- `GET /at-risk/export` — returns the at-risk list (Blue/Orange/Red
  buckets only) as a downloadable CSV, respecting the same filter query
  params as `/dashboard`: `manager`, `coach`, `discipline`, `date_from`,
  `date_to`.
- Columns: member name, plan/discipline, coach, responsible manager, end
  date, days overdue, status (per SPEC.md §5).
- Returns an empty CSV (headers only) rather than an error if no
  at-risk members match the filters.

**Acceptance criteria:**
- Returns valid CSV content with the expected columns and correct rows
  for a given fixture.
- Filter query params correctly narrow the exported rows.
- No matching rows → header-only CSV, 200 status, not an error.

**Tests required:**
- Integration test: export content and headers for an unfiltered
  request.
- Integration test: export narrowed by filters.
- Integration test: export with no matching rows.

**Dependencies:** T10 (reuses its data pipeline and route setup).

---

## T12 — Frontend scaffolding: upload UI & app state

**Goal:** Build the file upload screen per SPEC.md §7 step 2, and
establish the shared app-state container that all later frontend
tickets will read from.

**Files/components affected:**
- `frontend/src/components/UploadPanel.jsx`
- `frontend/src/state/dashboardState.js` (or context/store of choice)
- `frontend/src/api/client.js`

**Implementation details:**
- Drag-and-drop area plus a fallback file picker, accepting only
  `.xlsx`.
- On file selection, `POST` to `/upload`; show a loading state while
  waiting.
- On success, store the returned dashboard payload in a shared app-state
  container (context, store, or lifted state) that T13–T17 will consume
  — this is the single source of truth the rest of the frontend reads
  from, so later tickets don't each invent their own data-fetching. T18
  then assembles those consuming components into the actual page.
- On 422 (column validation error), display the specific missing
  columns.
- On any other error, show a generic retry-able error state.

**Acceptance criteria:**
- Selecting a valid file triggers upload and populates shared app state
  (verified via a test reading the state container after a mocked
  upload response, even before other components consume it).
- Selecting a non-`.xlsx` file is rejected client-side before upload.
- Simulated 422 response renders the missing-columns message.

**Tests required:**
- Component test: file selection triggers the mocked upload call and
  updates shared state.
- Component test: non-xlsx file rejected without a network call.
- Component test: mocked 422 response renders the expected error UI.

**Dependencies:** T10 (or a mocked contract matching T10's documented
response shape, if built in parallel).

---

## T13 — KPI summary component

**Goal:** Render the top-level KPIs from SPEC.md §5.

**Files/components affected:**
- `frontend/src/components/KpiSummary.jsx`

**Implementation details:**
- Displays: overall renewal rate, revenue this month vs. prior month
  (with delta indicator), and counts per status bucket, reading from
  shared app state (T12).
- If the KPI payload's `revenue_available` is `false`, render a clear
  "revenue data not available in this export" note instead of a `$0`/
  blank value.
- Pure presentational component — no fetching, no filter logic (filters
  are wired centrally in T19).

**Acceptance criteria:**
- Given a representative payload, all KPI values render with correct
  formatting (percentages, currency).
- Given a payload with `revenue_available: false`, the explicit
  unavailable-data note renders instead of a misleading zero.
- Given a zero-data payload, renders a zero-state without crashing.

**Tests required:**
- Component test with a representative payload → correct values.
- Component test with `revenue_available: false` → correct note.
- Component test with a zero/empty payload → zero-state, no errors.

**Dependencies:** T12.

---

## T14 — Trend charts (renewal rate & revenue)

**Goal:** Render the two trend-over-time charts from SPEC.md §5.

**Files/components affected:**
- `frontend/src/components/RenewalTrendChart.jsx`
- `frontend/src/components/RevenueTrendChart.jsx`

**Implementation details:**
- Line charts consuming the `trends` section of app state (monthly
  renewal rate, monthly revenue).
- Pick one charting library now (e.g. Recharts) and reuse it in T15.
- `RevenueTrendChart` renders a "revenue data not available" placeholder
  when trends data indicates it's absent, matching T13's handling.

**Acceptance criteria:**
- Given sample trend data, both charts render the correct number of
  data points with correct values (verified via data passed to the
  chart library, not pixel inspection).
- Empty trend data renders an empty/placeholder state, not a broken
  chart.
- Missing revenue data renders the explicit placeholder, not an empty
  chart that looks broken.

**Tests required:**
- Component test per chart with sample data.
- Component test per chart with empty data.
- Component test for `RevenueTrendChart` with revenue unavailable.

**Dependencies:** T12.

---

## T15 — Breakdown charts

**Goal:** Render status-bucket breakdown and per-dimension
(manager/coach/discipline) renewal-rate charts from SPEC.md §5.

**Files/components affected:**
- `frontend/src/components/StatusBreakdownChart.jsx`
- `frontend/src/components/DimensionBreakdownChart.jsx`

**Implementation details:**
- `StatusBreakdownChart`: stacked bar or donut of the four active-status
  buckets plus Cancelled shown separately/greyed.
- `DimensionBreakdownChart`: single reusable component parameterized by
  which field to group by (`manager` | `coach` | `discipline`), rendered
  three times with different props rather than duplicated.
- Both are pure presentational components reading from app state (T12);
  no filter logic here (T19 handles that).

**Acceptance criteria:**
- Both chart types render correctly from sample payloads.
- `DimensionBreakdownChart` produces correct output for all three
  dimension values from the same component code.

**Tests required:**
- Component test for `StatusBreakdownChart` with sample data.
- Component test for `DimensionBreakdownChart` for each of the three
  dimensions.

**Dependencies:** T12.

---

## T16 — At-risk member table

**Goal:** Build the actionable at-risk list from SPEC.md §5.

**Files/components affected:**
- `frontend/src/components/AtRiskTable.jsx`

**Implementation details:**
- Columns: member name, plan/discipline, coach, responsible manager, end
  date, days overdue, status (color-coded per SPEC.md §4).
- Client-side sortable by any column.
- Reads from shared app state (T12); shows only Blue/Orange/Red bucket
  rows (never Renewed or Cancelled). No filter logic here (T19 handles
  that centrally).

**Acceptance criteria:**
- Given a sample payload with mixed statuses, only at-risk rows appear.
- Clicking a column header sorts correctly (ascending, then descending
  on second click).

**Tests required:**
- Component test: only at-risk rows rendered from a mixed fixture.
- Component test: sorting behavior on at least two columns (one text,
  one date/numeric).

**Dependencies:** T12.

---

## T17 — "Since yesterday" delta callout

**Goal:** Surface the day-over-day delta from SPEC.md §6 in the UI.

**Files/components affected:**
- `frontend/src/components/DeltaCallout.jsx`

**Implementation details:**
- Displays counts of newly renewed and newly at-risk members since the
  previous upload, reading the `delta` section of shared app state.
- If the payload indicates "no comparison available" (first upload),
  render a clear "no prior upload to compare" note — never a misleading
  zero.

**Acceptance criteria:**
- Given sample delta data, correct counts render.
- Given the "no comparison available" marker, that state renders
  distinctly from a zero-change state.

**Tests required:**
- Component test with sample delta data.
- Component test with the no-comparison marker.

**Dependencies:** T12.

---

## T18 — Dashboard page composition & layout

**Goal:** Assemble the individually-built components (T12's upload
panel, T13's KPI summary, T14's trend charts, T15's breakdown charts,
T16's at-risk table, T17's delta callout) into one actual page, matching
the display order in SPEC.md §7 step 3. Without this, the components
exist and pass their own tests but nothing ever renders them together —
this ticket is what actually produces the dashboard the manager sees.

**Files/components affected:**
- `frontend/src/pages/Dashboard.jsx` (or `App.jsx`, per project structure)

**Implementation details:**
- When shared app state has no dashboard payload yet, render only
  `UploadPanel` (T12), per SPEC.md §7 steps 1–2.
- Once a payload is present, render, top to bottom: `KpiSummary` (T13),
  the delta callout (T17, surfaced prominently per SPEC.md §6), the
  trend charts (T14), the breakdown charts (T15), then `AtRiskTable`
  (T16) below.
- No new data-fetching or filter logic here — this ticket only lays out
  already-built, state-consuming components. `FilterBar` is intentionally
  not included yet; it is added in T19, once there is a composed page to
  attach it to.
- Basic responsive layout only (e.g. stacked on narrow viewports); no
  visual design system beyond what T13–T17 already define.

**Acceptance criteria:**
- Given shared state with no payload, only the upload panel renders —
  no other component is present or partially rendered.
- Given shared state with a full representative payload, all six
  components (KPI summary, delta callout, both trend charts, both
  breakdown charts, at-risk table) render simultaneously on the page, in
  the documented order.
- Switching shared state from empty → populated (simulating a completed
  upload) transitions the rendered page from upload-only to full
  dashboard without a manual reload.

**Tests required:**
- Component test: empty state renders only the upload panel.
- Component test: populated state renders all six components, asserting
  each is present (not necessarily pixel order, but each exists).
- Component test: state transition from empty to populated re-renders
  the page correctly.

**Dependencies:** T12, T13, T14, T15, T16, T17.

---

## T19 — Filter bar & cross-component filter wiring

**Goal:** Add the manager/coach/discipline/date-range filters from
SPEC.md §5 and wire them so changing a filter updates every dependent
view consistently.

**Files/components affected:**
- `frontend/src/components/FilterBar.jsx`
- `frontend/src/state/dashboardState.js` (extended)
- `frontend/src/pages/Dashboard.jsx` (add `FilterBar` to the composed
  layout from T18)

**Implementation details:**
- `FilterBar`: manager/coach/discipline dropdowns (options derived from
  the currently loaded dataset, not hardcoded) plus a date range picker.
- On any filter change, re-fetch `/dashboard` with the new query params
  and update the shared app-state container from T12 — since T13, T14,
  T15, T16, and T17 all read from that same state, they update
  automatically with no per-component filter logic.
- Requires T18's composed page to exist, since this ticket is what wires
  filtering into that page rather than into each component individually.

**Acceptance criteria:**
- Changing a filter triggers a new `/dashboard` call with correct query
  params.
- After the response returns, KPIs, trends, breakdowns, the at-risk
  table, and the delta callout all reflect the filtered data
  consistently (verified via shared state, not per-component mocks).
- Filter dropdown options are derived from the loaded dataset.

**Tests required:**
- Component test confirming `FilterBar` emits correct query params on
  interaction.
- Integration-style test confirming a filter change updates shared state
  and that at least two dependent components (e.g. KPI summary and
  at-risk table) reflect the change.

**Dependencies:** T18 (wires filtering into the composed page; T18 in
turn already depends on T12–T17, so those are satisfied transitively).

---

## T20 — CSV export wiring (frontend)

**Goal:** Wire the frontend to the CSV export endpoint (T11) per
SPEC.md §7 step 5.

**Files/components affected:**
- `frontend/src/components/AtRiskTable.jsx` (add export button)
- `frontend/src/api/client.js`

**Implementation details:**
- Button triggers `GET /at-risk/export` with the currently active
  filters (from shared app state), and downloads the returned CSV via
  the browser (blob + anchor download).

**Acceptance criteria:**
- Clicking export requests the CSV with query params matching current
  filter state.
- Download triggers correctly (verified via mocked fetch + download
  trigger in tests).

**Tests required:**
- Component test confirming the export call includes current filter
  state in query params.

**Dependencies:** T16, T19 (needs active filter state), T11.

---

## T21 — Data quality & error-state UI polish

**Goal:** Make the remaining SPEC.md §8 edge cases visible in the UI,
not just handled silently in the backend.

**Files/components affected:**
- `frontend/src/components/DataQualityNotice.jsx`
- `frontend/src/pages/Dashboard.jsx` (add the notice to the composed
  layout from T18)

**Implementation details:**
- Surface T4's skipped-row counts (missing fields, duplicates), already
  included in `/upload`'s response, in a small dismissible notice
  ("12 rows skipped due to missing data").
- Ensure column-validation errors (T3/T10's 422 case, already handled in
  T12) are visually distinct from generic/transient errors — e.g. a
  persistent banner for validation errors vs. a toast for network
  errors.

**Acceptance criteria:**
- Skipped-row counts visible on the composed dashboard page after an
  upload with known bad rows in the fixture.
- Column-validation errors and generic errors are visually
  distinguishable from each other.

**Tests required:**
- Component test: data-quality notice renders with correct counts from
  a sample payload.
- Component test: distinct rendering for validation-error vs.
  generic-error states.

**Dependencies:** T4, T10, T12, T18 (the notice is added into the
already-composed page).

---

## T22 — End-to-end test suite with synthetic fixtures

**Goal:** Validate the full pipeline (upload → parse → classify →
aggregate → API → frontend render) against a small set of realistic
synthetic Bitrix-style fixtures covering the main scenarios from
SPEC.md, including the composed dashboard page and UI polish added in
T18–T21.

**Files/components affected:**
- `backend/tests/fixtures/` (expanded)
- `backend/tests/test_e2e.py`
- `frontend/tests/e2e/` (if a browser-level test tool is set up)

**Implementation details:**
- Build 4–5 synthetic `.xlsx` fixtures covering: normal renewals,
  early/late renewals near the grace boundary, concurrent/overlapping
  subscriptions (the case fixed in T6), cancelled subscriptions, family
  memberships, malformed rows, and a fixture with no `amount` column.
- Backend e2e test: POST each fixture to `/upload`, assert the full
  response payload matches hand-computed expected values, including
  `revenue_available` and skipped-row counts.
- Frontend e2e (if included): load each fixture through the composed
  dashboard page (T18) and confirm the malformed-row fixture surfaces
  the T21 data-quality notice, the no-amount fixture surfaces the T13/T14
  revenue-unavailable states, and a filter change (T19) narrows the
  rendered at-risk table (T16).
- Comment clearly in the test suite which assertions depend on the
  unconfirmed Client ID / cancellation-field / amount-column assumptions
  (SPEC.md §10), so they're easy to find and correct once real data is
  available.

**Acceptance criteria:**
- All fixtures produce correct, hand-verified dashboard payloads
  end-to-end.
- Test suite clearly documents which assumptions are provisional pending
  real data.

**Tests required:** (this ticket *is* the test suite)

**Dependencies:** T10, T11, T18, T19 (backend e2e depends on T10/T11
only; frontend e2e additionally depends on T18 for the composed page,
T19 for filter-driven scenarios, T13/T14 for revenue-unavailable
assertions, T16 for the at-risk table, and T20/T21 if the export or
data-quality-notice flows are included).

---

## Summary table

| Ticket | Depends on | Can start in parallel with |
|---|---|---|
| T1 | — | — |
| T2 | T1 | — |
| T3 | T2 | — |
| T4 | T3 | — |
| T5 | T4 | — |
| T6 | T5 | — |
| T7 | T6 | — |
| T8 | T7 | — |
| T9 | T7 | T8 |
| T10 | T2–T9 | — |
| T11 | T10 | — |
| T12 | T10 (or mocked contract) | — |
| T13 | T12 | T14, T15, T16, T17 |
| T14 | T12 | T13, T15, T16, T17 |
| T15 | T12 | T13, T14, T16, T17 |
| T16 | T12 | T13, T14, T15, T17 |
| T17 | T12 | T13, T14, T15, T16 |
| T18 | T12, T13, T14, T15, T16, T17 | — |
| T19 | T18 | — |
| T20 | T16, T19, T11 | — |
| T21 | T4, T10, T12, T18 | T19, T20 |
| T22 | T10, T11, T18, T19 | — |

---

## Review notes (this pass)

1. **Coverage gap — revenue column not confirmed to exist.** SPEC.md §5
   requires revenue KPIs and a revenue trend chart, but the confirmed
   export columns (§2) don't include a price/amount field. T3 marks it
   optional-but-flagged, T8/T13/T14 require an explicit "unavailable"
   state instead of a fabricated `0`.
2. **No unnecessary tickets.** Two were split for size and separation of
   concerns: API export split from upload/dashboard (T10/T11), and
   breakdown charts split from filter-bar wiring (now T15/T19).
3. **Dependency-order bug fixed (prior pass).** Status classification is
   correctly sequenced after cancellation detection and renewal
   detection.
4. **Algorithm bug fixed (prior pass).** Renewal matching (T6) anchors to
   proximity of the *next* subscription's start date to *this*
   subscription's `end_date`, with a bounded early-renewal window,
   instead of "any later subscription for this member" — the latter
   could wrongly match an unrelated concurrent subscription (e.g. a
   family add-on) as a renewal.
5. **Testability tightened (prior pass)** in a few places (T1's
   scaffolding criteria, explicit `revenue_available` and `days_overdue`
   fields so later tickets don't have to invent where those values come
   from).
6. **Missing ticket added — dashboard page composition (this pass).**
   The prior ticket set built every individual dashboard component
   (T13–T17) and then jumped straight to filter wiring (old T16), whose
   acceptance criteria assumed a page already existed where the KPI
   summary, both chart types, the at-risk table, and the delta callout
   were all rendered together — but no ticket ever assembled them. Added
   T18 to do that assembly, which also fixed a latent dependency bug:
   filter wiring's acceptance criteria referenced the delta callout
   without depending on the ticket that builds it. Renumbered old
   T16–T21 to T19–T22 to make room; also tightened T21 (data-quality
   notice) and T22 (e2e suite) dependencies, which referenced UI states
   from T13/T14/T18 that weren't previously listed as dependencies.
