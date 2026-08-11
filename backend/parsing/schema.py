"""Column mapping & schema validation — T3.

Maps the raw column headers produced by T2's `read_excel_rows` into a
normalized internal schema, and validates that all *required* columns
are present, per SPEC.md §2.

Open items from SPEC.md §10, each isolated to a single named constant
so they're a one-line fix once a real sample export exists:

- `CLIENT_ID_COLUMN` — exact raw column name/position unconfirmed.
- `AMOUNT_COLUMN` — not present in the process diagram at all. SPEC.md
  §5 needs revenue KPIs/charts, but no price/amount column has been
  confirmed to exist in the export, so it's treated as optional: its
  absence never fails validation, and downstream code (T8) must detect
  that absence explicitly rather than assuming `0`.
- `STATUS_COLUMN` — added while implementing T5 (cancellation
  detection, SPEC.md §3/§8/§10 item 1). T5's `mark_cancelled` needs
  *some* raw column to check for a cancelled/refunded marker, but no
  such column is confirmed to exist, let alone under this name. Treated
  as optional exactly like `AMOUNT_COLUMN`, so it's a one-line fix once
  a real export shows the actual column — without this, T5 would have
  nothing to check, since unrecognized raw columns are dropped entirely
  by `map_columns` before T5 ever sees a row.
"""

from __future__ import annotations

# --- Raw (Bitrix export) column names, per SPEC.md §2 ----------------

ID_COLUMN = "ID"
NO_COLUMN = "No"
CLIENT_ID_COLUMN = "Client ID"  # UNCONFIRMED — see module docstring.
SALE_DATE_COLUMN = "Дата продажи"
START_DATE_COLUMN = "Дата начала"
END_DATE_COLUMN = "Дата окончания"
STUDENT_COLUMN = "Обуч-ся"
COACH_COLUMN = "Тренер"
DISCIPLINE_COLUMN = "Напр-ие"
MANAGER_COLUMN = "Ответств-й"
AMOUNT_COLUMN = "Amount"  # UNCONFIRMED / may not exist — see module docstring.
STATUS_COLUMN = "Статус"  # UNCONFIRMED / may not exist — see module docstring.

# --- Internal (normalized) field names --------------------------------

FIELD_ID = "id"
FIELD_NO = "no"
FIELD_CLIENT_ID = "client_id"
FIELD_SALE_DATE = "sale_date"
FIELD_START_DATE = "start_date"
FIELD_END_DATE = "end_date"
FIELD_STUDENT_NAME = "student_name"
FIELD_COACH = "coach"
FIELD_DISCIPLINE = "discipline"
FIELD_MANAGER = "manager"
FIELD_AMOUNT = "amount"
FIELD_STATUS_RAW = "status_raw"

# Raw column name -> internal field name, for columns SPEC.md §2 lists
# as always expected to be present.
REQUIRED_COLUMN_MAP: dict[str, str] = {
    ID_COLUMN: FIELD_ID,
    NO_COLUMN: FIELD_NO,
    CLIENT_ID_COLUMN: FIELD_CLIENT_ID,
    SALE_DATE_COLUMN: FIELD_SALE_DATE,
    START_DATE_COLUMN: FIELD_START_DATE,
    END_DATE_COLUMN: FIELD_END_DATE,
    STUDENT_COLUMN: FIELD_STUDENT_NAME,
    COACH_COLUMN: FIELD_COACH,
    DISCIPLINE_COLUMN: FIELD_DISCIPLINE,
    MANAGER_COLUMN: FIELD_MANAGER,
}

# Raw column name -> internal field name, for columns that may or may
# not be present in a given export. A missing optional column never
# fails validation.
OPTIONAL_COLUMN_MAP: dict[str, str] = {
    AMOUNT_COLUMN: FIELD_AMOUNT,
    STATUS_COLUMN: FIELD_STATUS_RAW,
}

_ALL_COLUMN_MAP: dict[str, str] = {**REQUIRED_COLUMN_MAP, **OPTIONAL_COLUMN_MAP}


def validate_columns(raw_rows: list[dict]) -> list[str]:
    """Return the required raw column names missing from `raw_rows`.

    An empty list means every required column is present. Only checks
    the *required* set (`REQUIRED_COLUMN_MAP`) — a missing optional
    column (e.g. amount) is never reported here.

    Note: this inspects the keys of `raw_rows`' row dicts (T2's output,
    where every row carries the full header set as keys, blanks as
    `None`), so it can only see column names that survived at least one
    data row. A file with headers but zero data rows can't be validated
    this way — that edge case belongs to the calling code (T10), not
    this function.
    """
    present_columns = set(raw_rows[0].keys()) if raw_rows else set()
    return [column for column in REQUIRED_COLUMN_MAP if column not in present_columns]


def map_columns(raw_rows: list[dict]) -> list[dict]:
    """Rename known raw column headers to internal field names.

    Unrecognized columns are dropped silently (not an error — that's
    `validate_columns`' job, and it only cares about the required set).
    A row whose file has no optional amount column at all simply has no
    `amount` key in its mapped output, rather than a fabricated `None`;
    a row where the amount column exists but this row's cell is blank
    still maps to `amount: None`.
    """
    mapped_rows = []
    for raw_row in raw_rows:
        mapped_row = {}
        for raw_column, field_name in _ALL_COLUMN_MAP.items():
            if raw_column in raw_row:
                mapped_row[field_name] = raw_row[raw_column]
        mapped_rows.append(mapped_row)
    return mapped_rows
