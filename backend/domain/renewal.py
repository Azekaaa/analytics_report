"""Renewal detection — T6.

Groups cancellation-flagged rows (T5's output) by member and determines,
for each non-cancelled subscription, whether it was renewed — per
SPEC.md §3.

Matching rule (tightened from an earlier draft to avoid mis-matching
concurrent subscriptions): for subscription A, a candidate B (same
`client_id`, not cancelled, B != A) qualifies if B's `start_date` falls
in the window `[A.end_date - early_window_days, A.end_date + grace_days]`
— i.e. anchored to *proximity to A's end date*, not merely "starts after
A's start date". A family add-on or second concurrent plan that starts
mid-way through A's active period (well before that window opens) is
therefore not wrongly matched as a renewal. If several candidates
qualify, the one whose `start_date` is closest to `A.end_date` wins.

A cancelled row is never selected as a match target, and never has a
renewal determination attempted on it at all — per SPEC.md, its status
is simply "cancelled" (T7), so `renewed`/`renewed_by_id` are set to
their empty defaults without running the matching logic.

Implementation note: the ticket's function signature describes
`renewed_by_id` as `str | None`, but this returns whatever native type
`id` happens to be for the matched row (an `int`, per T2's numeric
handling) rather than forcing a string — so downstream equality checks
against other rows' `id` values (e.g. a future delta computation) stay
simple or don't need a redundant conversion in either direction.
"""

from __future__ import annotations

import datetime as dt

DEFAULT_GRACE_DAYS = 7
DEFAULT_EARLY_WINDOW_DAYS = 14


def detect_renewals(
    rows: list[dict],
    grace_days: int = DEFAULT_GRACE_DAYS,
    early_window_days: int = DEFAULT_EARLY_WINDOW_DAYS,
) -> list[dict]:
    """Return `rows` augmented with `renewed: bool` and `renewed_by_id`.

    Does not mutate `rows`. Grouping is by `client_id`; rows with a
    missing/`None` `client_id` are never matched against each other
    (each is treated as its own group of one), since that's not a
    reliable identity to group on — such rows shouldn't reach this
    point anyway (T4 drops rows with a missing `client_id`), but this
    keeps the function well-defined even if called out of pipeline
    order.
    """
    groups: dict[object, list[int]] = {}
    for idx, row in enumerate(rows):
        client_id = row.get("client_id")
        key = idx if client_id is None else client_id
        groups.setdefault(key, []).append(idx)

    result = [dict(row) for row in rows]
    for row in result:
        row["renewed"] = False
        row["renewed_by_id"] = None

    for indices in groups.values():
        for a_idx in indices:
            row_a = rows[a_idx]
            if row_a.get("cancelled"):
                continue  # cancelled rows never need a renewal determination

            end_date = row_a.get("end_date")
            if end_date is None:
                continue  # shouldn't occur post-T4, but stay well-defined

            window_start = end_date - dt.timedelta(days=early_window_days)
            window_end = end_date + dt.timedelta(days=grace_days)

            best_idx: int | None = None
            best_gap: float | None = None
            for b_idx in indices:
                if b_idx == a_idx:
                    continue
                row_b = rows[b_idx]
                if row_b.get("cancelled"):
                    continue
                start_date = row_b.get("start_date")
                if start_date is None:
                    continue
                if window_start <= start_date <= window_end:
                    gap = abs((start_date - end_date).total_seconds())
                    if best_gap is None or gap < best_gap:
                        best_gap = gap
                        best_idx = b_idx

            if best_idx is not None:
                result[a_idx]["renewed"] = True
                result[a_idx]["renewed_by_id"] = rows[best_idx].get("id")

    return result
