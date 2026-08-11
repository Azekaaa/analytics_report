"""Upload-processing pipeline glue — supporting code for T10.

Not one of T10's explicitly named files (the ticket only lists
`backend/api/routes.py`), but necessary: something has to connect
T2–T9's independently-built pure functions into the single "run the
whole pipeline on an uploaded file" operation that both `/upload` and
`/dashboard` need. Kept separate from `routes.py` so the HTTP layer
stays thin and this orchestration logic is unit-testable without a
running server.

Delta baseline design decision (not specified by the ticket, so made
explicit here): when computing "since yesterday" deltas, both the
current upload's rows and the previous upload's rows are classified
using the *same* `today` value. This means a row's status can only
differ between the two purely because the underlying data changed
(a new renewal row appeared, a row was added/removed) — not merely
because a day passed since the previous upload. Classifying the
previous file with its own original upload date instead would conflate
"time passing" with "the data changed", which would make "5 members
renewed since yesterday" a less meaningful count.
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
    all — SECURITY/ROBUSTNESS FIX (code review follow-up).

    Before this, a corrupt or non-`.xlsx` file (e.g. a mis-renamed
    `.csv`, a truncated download) made `read_excel_rows` raise
    `zipfile.BadZipFile` — or any other parsing step raise some other
    exception — uncaught, all the way up through the HTTP handler. The
    stdlib server has no built-in "convert an unhandled exception into
    a 500" behavior (unlike a real framework), so the connection was
    simply dropped: the client saw a raw connection reset instead of a
    clean 4xx. This wraps *any* exception from parsing/cleaning/
    domain-logic steps into one well-defined, catchable type, distinct
    from `ColumnValidationError` so callers can return a different,
    more specific message for each.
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
    turn them into a clean 4xx/5xx response rather than letting either
    propagate as an unhandled exception.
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
    the normal "first upload ever" case), or if reprocessing fails for
    any reason. A corrupt `previous.xlsx` — e.g. from disk corruption,
    or a race with a concurrent write (see `backend/storage/upload_store.py`)
    — should degrade the delta callout to "no comparison available"
    rather than failing the *current* upload's entire dashboard
    response. This is a deliberate leniency: the previous file is
    infrastructure for one feature (the delta), not something the rest
    of the response depends on.
    """
    if previous_bytes is None:
        return None
    try:
        previous_processed_rows, _cleaning_report = process_upload_bytes(previous_bytes, today=today)
        return previous_processed_rows
    except (ColumnValidationError, CorruptUploadError):
        return None


def parse_filters(query: dict[str, str]) -> dict[str, object]:
    """Parse `manager`/`coach`/`discipline`/`date_from`/`date_to` query
    params into the filter shape `backend.domain.aggregation` expects.

    An invalid or malformed `date_from`/`date_to` value is treated as
    absent rather than raising — a documented leniency, not a strict
    validation ticket's job.
    """
    filters: dict[str, object] = {}
    for key in ("manager", "coach", "discipline"):
        value = query.get(key)
        if value:
            filters[key] = value

    for key in ("date_from", "date_to"):
        value = query.get(key)
        if not value:
            continue
        try:
            filters[key] = dt.date.fromisoformat(value)
        except ValueError:
            continue  # malformed date filter — ignored, not an error

    return filters


def build_dashboard_payload(
    processed_rows: list[dict],
    cleaning_report: object,
    previous_processed_rows: list[dict] | None,
    today: dt.date,
    filters: dict[str, object] | None = None,
) -> dict:
    """Assemble the full dashboard JSON payload from already-processed rows.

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
