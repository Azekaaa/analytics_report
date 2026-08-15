"""Upload-processing pipeline glue.

ARCHITECTURE CHANGE: this project was originally an HTTP server
(`backend/app.py`, `backend/api/routes.py` — both removed) with a
browser SPA talking to it over `fetch()`. It's now a local script:
`backend/local/run.py` calls the functions below directly, no HTTP
involved. Everything in this module was already fully HTTP-agnostic —
`process_upload_bytes`/`process_previous_upload_safely`/
`build_dashboard_payload` take bytes/rows in and return data out, with
no knowledge of requests or responses — so nothing here needed to
change for the migration. `parse_filters` (removed) was the one
genuinely HTTP-specific piece: it parsed a URL query-string dict into
the filter shape `backend.domain.aggregation` expects. There's no query
string anymore — the generated dashboard's initial view is unfiltered
(`build_dashboard_payload(..., filters=None)`), and any filtering after
that happens entirely client-side in the browser (see
`frontend/src/aggregation.js`, a JS port of this same aggregation
logic) rather than by re-calling this module.

Delta baseline design decision (unchanged by the migration): when
computing "since yesterday" deltas, both the current upload's rows and
the previous upload's rows are classified using the *same* `today`
value. This means a row's status can only differ between the two
purely because the underlying data changed (a new renewal row
appeared, a row was added/removed) — not merely because a day passed
since the previous upload. Classifying the previous file with its own
original generation date instead would conflate "time passing" with
"the data changed", which would make "5 members renewed since
yesterday" a less meaningful count.
"""

from __future__ import annotations

import datetime as dt
from dataclasses import asdict

from backend.domain.aggregation import apply_filters, compute_breakdowns, compute_kpis, compute_trends
from backend.domain.at_risk import build_at_risk_list
from backend.domain.cancellation import mark_cancelled
from backend.domain.delta import compute_delta
from backend.domain.renewal import detect_renewals
from backend.domain.status import classify_status
from backend.parsing.cleaning import clean_rows
from backend.parsing.excel_reader import read_excel_rows
from backend.parsing.schema import map_columns, validate_columns


class ColumnValidationError(Exception):
    """Raised when an uploaded file is missing required columns (T3)."""

    def __init__(self, missing_columns: list[str]) -> None:
        super().__init__(f"Missing required columns: {missing_columns}")
        self.missing_columns = missing_columns


class CorruptUploadError(Exception):
    """Raised when uploaded bytes can't be read as a valid `.xlsx` file at
    all — SECURITY/ROBUSTNESS FIX (code review follow-up, predates the
    local-script migration and still fully applies to it).

    Before this, a corrupt or non-`.xlsx` file (e.g. a mis-renamed
    `.csv`, a truncated download) made `read_excel_rows` raise
    `zipfile.BadZipFile` — or any other parsing step raise some other
    exception — uncaught. This wraps *any* exception from parsing/
    cleaning/domain-logic steps into one well-defined, catchable type,
    distinct from `ColumnValidationError` so callers can show a
    different, more specific message for each. `backend/local/run.py`
    catches both and prints a clean, user-friendly error instead of a
    raw traceback.
    """

    def __init__(self, original: Exception) -> None:
        super().__init__(f"Could not read uploaded file: {original}")
        self.original = original


def process_upload_bytes(xlsx_bytes: bytes, today: dt.date) -> tuple[list[dict], object]:
    """Run T2 through T7 on raw `.xlsx` bytes.

    Returns `(processed_rows, cleaning_report)`. Raises
    `ColumnValidationError` if required columns (T3) are missing, or
    `CorruptUploadError` if the bytes can't be read/processed as a
    valid `.xlsx` file at all — callers are expected to catch both and
    show a clean error rather than letting either propagate as an
    unhandled exception/raw traceback.
    """
    try:
        raw_rows = read_excel_rows(xlsx_bytes)
    except Exception as error:
        raise CorruptUploadError(error) from error

    missing_columns = validate_columns(raw_rows)
    if missing_columns:
        raise ColumnValidationError(missing_columns)

    try:
        mapped_rows = map_columns(raw_rows)
        clean, cleaning_report = clean_rows(mapped_rows)
        flagged = mark_cancelled(clean)
        renewed = detect_renewals(flagged)
        processed = classify_status(renewed, today=today)
    except Exception as error:
        raise CorruptUploadError(error) from error

    return processed, cleaning_report


def process_previous_upload_safely(previous_bytes: bytes | None, today: dt.date) -> list[dict] | None:
    """Reprocess the previous upload's bytes for delta purposes.

    Returns `None` if `previous_bytes` is `None` (no previous upload —
    the normal "first run ever" case), or if reprocessing fails for any
    reason. A corrupt `previous.xlsx` — e.g. from disk corruption, or a
    race with a concurrent write (see `backend/storage/upload_store.py`)
    — should degrade the delta callout to "no comparison available"
    rather than failing the *current* run's entire dashboard. This is a
    deliberate leniency: the previous file is infrastructure for one
    feature (the delta), not something the rest of the dashboard
    depends on.
    """
    if previous_bytes is None:
        return None
    try:
        previous_processed_rows, _cleaning_report = process_upload_bytes(previous_bytes, today=today)
        return previous_processed_rows
    except (ColumnValidationError, CorruptUploadError):
        return None


def build_dashboard_payload(
    processed_rows: list[dict],
    cleaning_report: object,
    previous_processed_rows: list[dict] | None,
    today: dt.date,
    filters: dict[str, object] | None = None,
) -> dict:
    """Assemble the full dashboard JSON payload from already-processed rows.

    Used for the generated dashboard's *initial* (unfiltered) view —
    `backend/local/run.py` calls this once with `filters=None`. Any
    filtering after that point happens client-side, via
    `frontend/src/aggregation.js`'s port of this same logic, operating
    on the raw processed rows that are also embedded in the generated
    HTML — see that file's docstring for why both the initial payload
    and the raw rows are embedded together.

    `previous_processed_rows` is filtered the same way as the current
    rows before the delta is computed, so filtering (manager/coach/
    discipline/date range) narrows the delta callout consistently with
    every other view — not just the unfiltered dataset.
    """
    filtered_rows = apply_filters(processed_rows, filters)
    filtered_previous_rows = (
        apply_filters(previous_processed_rows, filters)
        if previous_processed_rows is not None
        else None
    )

    return {
        "kpis": compute_kpis(processed_rows, today=today, filters=filters),
        "trends": compute_trends(processed_rows, filters=filters),
        "breakdowns": compute_breakdowns(processed_rows, filters=filters),
        "at_risk": build_at_risk_list(filtered_rows),
        "delta": compute_delta(filtered_rows, filtered_previous_rows),
        "cleaning_report": asdict(cleaning_report),
    }
