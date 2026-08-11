"""Status bucket classification — T7.

Assigns every subscription to one of SPEC.md §4's five statuses
(Renewed / Due this month / Not renewed ≥1mo / Not renewed ≥2mo /
Cancelled), and computes `days_overdue` for the at-risk table (T16 in
the ticket numbering).

The 30/60-day approximation for "month" is a deliberate simplification,
since SPEC.md doesn't pin down calendar-month vs. 30-day precisely:
`days_overdue` in `[1, 60)` is `overdue_1mo`; `>= 60` is `overdue_2mo`.

Documented spec gap: SPEC.md §4's five-status table has no bucket for
a non-cancelled, non-renewed row whose `end_date` falls in a *future*
month (i.e. not the current month, and not in the past either — a
long-dated active subscription). The ticket's described logic only
covers "current month" and "in the past". Rather than inventing an
undocumented sixth status, such a row defaults to `due_this_month` /
`days_overdue=0` — the least-alarming existing bucket, and a reasonable
reading of "not yet due" — but this is a default chosen to fill a real
gap, not something SPEC.md actually specifies. Flag for revisiting once
real data shows whether this case occurs in practice.
"""

from __future__ import annotations

import datetime as dt
from typing import Literal

Status = Literal[
    "renewed",
    "due_this_month",
    "overdue_1mo",
    "overdue_2mo",
    "cancelled",
    "dormant",
]

_ONE_MONTH_APPROX_DAYS = 60


def _as_date(value: object) -> dt.date | None:
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    return None


def classify_status(
    rows: list[dict],
    today: dt.date,
    dormant_cutoff_days: int | None = None,
) -> list[dict]:
    """Return `rows` augmented with `status` and `days_overdue`.

    `today` is an explicit parameter (never `date.today()` internally)
    so callers/tests stay deterministic. `dormant_cutoff_days` is
    optional and defaults to `None` (disabled); when set, a row whose
    `days_overdue` reaches that cutoff is classified `"dormant"` instead
    of `"overdue_2mo"` — SPEC.md §8's "very old rows" edge case. Leaving
    it at the default must not change current Red-bucket (`overdue_2mo`)
    behavior. Does not mutate `rows`.
    """
    result = []
    for row in rows:
        new_row = dict(row)

        if row.get("cancelled"):
            new_row["status"] = "cancelled"
            new_row["days_overdue"] = None
            result.append(new_row)
            continue

        if row.get("renewed"):
            new_row["status"] = "renewed"
            new_row["days_overdue"] = None
            result.append(new_row)
            continue

        end_date = _as_date(row.get("end_date"))

        if end_date is not None and end_date.year == today.year and end_date.month == today.month:
            new_row["status"] = "due_this_month"
            new_row["days_overdue"] = 0
            result.append(new_row)
            continue

        if end_date is None:
            # Shouldn't occur post-T4 (end_date is a required field), but
            # stay well-defined rather than raising.
            new_row["status"] = "due_this_month"
            new_row["days_overdue"] = 0
            result.append(new_row)
            continue

        days_overdue = (today - end_date).days

        if days_overdue < 1:
            # Documented spec gap (see module docstring): end_date is in
            # a future month. Default to the least-alarming bucket.
            new_row["status"] = "due_this_month"
            new_row["days_overdue"] = 0
        elif dormant_cutoff_days is not None and days_overdue >= dormant_cutoff_days:
            new_row["status"] = "dormant"
            new_row["days_overdue"] = days_overdue
        elif days_overdue >= _ONE_MONTH_APPROX_DAYS:
            new_row["status"] = "overdue_2mo"
            new_row["days_overdue"] = days_overdue
        else:
            new_row["status"] = "overdue_1mo"
            new_row["days_overdue"] = days_overdue

        result.append(new_row)

    return result
