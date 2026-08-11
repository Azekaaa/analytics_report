"""At-risk member list projection.

Not one of T10's explicitly named files, but necessary: T10's `/upload`
response must include "the at-risk list", and no earlier ticket built
one. Extracted into its own small module (rather than inlined in
`backend/api/routes.py`) because T11 (CSV export) will need the exact
same projection and shouldn't have to duplicate it.

Per SPEC.md §5, the at-risk list is Blue/Orange/Red bucket rows only —
`due_this_month`, `overdue_1mo`, `overdue_2mo`. `dormant` (T7's optional
extra bucket, off by default) is included too: a documented assumption,
since a dormant member is still non-renewed and, functionally, still
someone who needs a call — SPEC.md's original five-status table
predates that bucket and doesn't say either way.
"""

from __future__ import annotations

import csv
import datetime as dt
import io

from backend.domain.statuses import AT_RISK_STATUSES

CSV_COLUMNS = ["Member Name", "Discipline", "Coach", "Manager", "End Date", "Days Overdue", "Status"]


def build_at_risk_list(rows: list[dict]) -> list[dict]:
    """Project fully processed rows (T7's output) down to the at-risk
    columns from SPEC.md §5: member name, plan/discipline, coach,
    responsible manager, end date, days overdue, status.
    """
    at_risk = []
    for row in rows:
        if row.get("status") not in AT_RISK_STATUSES:
            continue
        at_risk.append(
            {
                "id": row.get("id"),
                "client_id": row.get("client_id"),
                "student_name": row.get("student_name"),
                "discipline": row.get("discipline"),
                "coach": row.get("coach"),
                "manager": row.get("manager"),
                "end_date": row.get("end_date"),
                "days_overdue": row.get("days_overdue"),
                "status": row.get("status"),
            }
        )
    return at_risk


def _format_end_date(value: object) -> str:
    if isinstance(value, dt.datetime):
        return value.date().isoformat()
    if isinstance(value, dt.date):
        return value.isoformat()
    return "" if value is None else str(value)


# SECURITY FIX (code review follow-up, Priority 3.5): CSV/Excel formula
# injection. `student_name`/`discipline`/`coach`/`manager` come straight
# from the uploaded .xlsx file, and this CSV is designed to be opened in
# Excel (SPEC.md's own workflow). If one of those values starts with a
# character a spreadsheet app treats as the start of a formula, Excel
# would execute it as a formula on open — a well-known attack vector
# (e.g. a cell reading `=cmd|'/c calc'!A1`).
_FORMULA_TRIGGER_CHARS = ("=", "+", "-", "@")


def _sanitize_csv_cell(value: str) -> str:
    """Neutralize CSV/Excel formula injection (OWASP's standard
    mitigation): prefix a value starting with `=`/`+`/`-`/`@` with a
    single quote, which Excel/Sheets treat as forcing the cell to be
    read as literal text rather than a formula. The visible content is
    otherwise unaffected.
    """
    if value and value[0] in _FORMULA_TRIGGER_CHARS:
        return "'" + value
    return value


def at_risk_rows_to_csv(rows: list[dict]) -> bytes:
    """Render `build_at_risk_list`'s output as CSV bytes — T11.

    Columns per SPEC.md §5: member name, plan/discipline, coach,
    responsible manager, end date, days overdue, status. Always writes
    the header row, even for an empty `rows` list — a header-only CSV,
    not an empty file, so a spreadsheet opening it still shows the
    expected columns (SPEC.md §5: "no matching rows -> header-only CSV,
    not an error"). Untrusted text fields are passed through
    `_sanitize_csv_cell` first — see its docstring.
    """
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(CSV_COLUMNS)
    for row in rows:
        writer.writerow(
            [
                _sanitize_csv_cell(row.get("student_name") or ""),
                _sanitize_csv_cell(row.get("discipline") or ""),
                _sanitize_csv_cell(row.get("coach") or ""),
                _sanitize_csv_cell(row.get("manager") or ""),
                _format_end_date(row.get("end_date")),
                row.get("days_overdue") if row.get("days_overdue") is not None else "",
                row.get("status") or "",
            ]
        )
    return buffer.getvalue().encode("utf-8")
