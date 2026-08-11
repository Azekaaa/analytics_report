"""HTTP route handlers for the backend.

DEVIATION (T1, see /DEVIATIONS.md): in the target stack these will be
registered as FastAPI path operations, e.g.::

    @app.get("/health")
    def health():
        return {"status": "ok"}

FastAPI isn't installable in the current sandbox (no network access to
PyPI), so for now each handler is a plain Python function taking a
`backend.app.Request` and returning a `(status_code, dict)` tuple.
`backend/app.py` is the only place that knows about the stdlib HTTP
transport; this module stays framework-free so migrating later means
decorating these same functions instead of rewriting them.
"""

from __future__ import annotations

import datetime as dt

from backend.api.http_types import RawResponse
from backend.api.multipart import parse_multipart_file
from backend.api.pipeline import (
    ColumnValidationError,
    CorruptUploadError,
    build_dashboard_payload,
    parse_filters,
    process_previous_upload_safely,
    process_upload_bytes,
)
from backend.domain.aggregation import apply_filters
from backend.domain.at_risk import at_risk_rows_to_csv, build_at_risk_list
from backend.storage.upload_store import load_latest_upload, load_previous_upload, record_new_upload


def health(request) -> tuple[int, dict]:
    """Health check used to confirm the backend is reachable."""
    return 200, {"status": "ok"}


def upload(request) -> tuple[int, dict]:
    """`POST /upload` — T10.

    Accepts a `.xlsx` file as `multipart/form-data`, runs the full
    pipeline (T2→T9), stores it as the new "latest" upload, and returns
    the full dashboard payload. Returns 422 with the missing column
    names on a column-validation failure, or 400 if the file can't be
    read as a valid `.xlsx` at all (SECURITY/ROBUSTNESS FIX, code
    review follow-up — this used to crash the connection instead of
    returning a clean response) — and never touches storage in either
    case, so a bad upload can't corrupt the stored "latest"/"previous"
    state.
    """
    file_bytes = parse_multipart_file(request.headers.get("content-type", ""), request.body)
    if file_bytes is None:
        return 400, {"detail": "No file found in multipart/form-data body"}

    today = request.today or dt.date.today()

    # Read what's currently "latest" (yesterday's upload, if any) BEFORE
    # this upload overwrites it — that's the correct delta baseline, not
    # whatever's already sitting in previous.xlsx from an earlier cycle.
    previous_upload_bytes = load_latest_upload(data_dir=request.data_dir)

    try:
        processed_rows, cleaning_report = process_upload_bytes(file_bytes, today=today)
    except ColumnValidationError as error:
        return 422, {"detail": "Missing required columns", "missing_columns": error.missing_columns}
    except CorruptUploadError:
        return 400, {"detail": "The uploaded file could not be read as a valid .xlsx file"}

    record_new_upload(file_bytes, data_dir=request.data_dir)

    # A corrupt *previous* file must not fail *this* upload's response —
    # see process_previous_upload_safely's docstring.
    previous_processed_rows = process_previous_upload_safely(previous_upload_bytes, today=today)

    filters = parse_filters(request.query)
    payload = build_dashboard_payload(
        processed_rows, cleaning_report, previous_processed_rows, today=today, filters=filters
    )
    return 200, payload


def dashboard(request) -> tuple[int, dict]:
    """`GET /dashboard` — T10.

    Recomputes the same payload shape as the last successful `/upload`,
    from `data/latest.xlsx`, for page reloads without re-uploading.
    Returns a distinct empty-state response (not an error) if no
    upload exists yet.
    """
    latest_bytes = load_latest_upload(data_dir=request.data_dir)
    if latest_bytes is None:
        return 200, {"status": "empty", "detail": "No upload yet"}

    today = request.today or dt.date.today()

    # Already validated at upload time; a failure here indicates the
    # stored file was corrupted after the fact (disk corruption, a race
    # with a concurrent write — see backend/storage/upload_store.py) —
    # an internal inconsistency, not user input, so 500 rather than a
    # 4xx. Still a CLEAN response, not a crashed connection (SECURITY/
    # ROBUSTNESS FIX, code review follow-up).
    try:
        processed_rows, cleaning_report = process_upload_bytes(latest_bytes, today=today)
    except (ColumnValidationError, CorruptUploadError):
        return 500, {"detail": "Stored upload could not be reprocessed; it may be corrupted"}

    previous_bytes = load_previous_upload(data_dir=request.data_dir)
    previous_processed_rows = process_previous_upload_safely(previous_bytes, today=today)

    filters = parse_filters(request.query)
    payload = build_dashboard_payload(
        processed_rows, cleaning_report, previous_processed_rows, today=today, filters=filters
    )
    return 200, payload


# --- CSV attachment header shared by the export endpoint ---------------

_CSV_CONTENT_DISPOSITION = {"Content-Disposition": 'attachment; filename="at_risk.csv"'}


def export_at_risk_csv(request) -> tuple[int, object]:
    """`GET /at-risk/export` — T11.

    Returns the at-risk list (Blue/Orange/Red buckets, per SPEC.md §5)
    as a downloadable CSV, respecting the same filter query params as
    `/dashboard`. Reuses T10's pipeline and filtering rather than
    re-deriving either.

    Assumption beyond what the ticket states explicitly: if no upload
    has ever been made at all, this still returns a 200 header-only
    CSV (the most extreme case of "no matching rows") rather than the
    JSON empty-state `/dashboard` uses — a CSV endpoint should always
    return CSV, not sometimes JSON.
    """
    latest_bytes = load_latest_upload(data_dir=request.data_dir)
    if latest_bytes is None:
        csv_bytes = at_risk_rows_to_csv([])
        return 200, RawResponse(
            content_type="text/csv; charset=utf-8", body=csv_bytes, headers=_CSV_CONTENT_DISPOSITION
        )

    today = request.today or dt.date.today()
    # Already validated at upload time; a failure here indicates the
    # stored file was corrupted after the fact — an internal
    # inconsistency, not user input. Still a CLEAN response, not a
    # crashed connection (SECURITY/ROBUSTNESS FIX, code review
    # follow-up). No CSV to return in this case, so this is one of the
    # few places a JSON error body accompanies what's normally a
    # CSV-only endpoint.
    try:
        processed_rows, _cleaning_report = process_upload_bytes(latest_bytes, today=today)
    except (ColumnValidationError, CorruptUploadError):
        return 500, {"detail": "Stored upload could not be reprocessed; it may be corrupted"}

    filters = parse_filters(request.query)
    filtered_rows = apply_filters(processed_rows, filters)
    at_risk_rows = build_at_risk_list(filtered_rows)

    csv_bytes = at_risk_rows_to_csv(at_risk_rows)
    return 200, RawResponse(
        content_type="text/csv; charset=utf-8", body=csv_bytes, headers=_CSV_CONTENT_DISPOSITION
    )


# Route table: (HTTP method, path) -> handler.
# `backend/app.py` dispatches incoming requests through this table.
ROUTES = {
    ("GET", "/health"): health,
    ("POST", "/upload"): upload,
    ("GET", "/dashboard"): dashboard,
    ("GET", "/at-risk/export"): export_at_risk_csv,
}
