"""Cancellation detection — T5.

Identifies cancelled/refunded subscriptions per SPEC.md §3 and §8,
*before* renewal detection (T6) and status classification (T7) run —
both need to know which rows are cancelled so a cancelled row is never
treated as a valid renewal target and never gets a due/overdue status.

Open dependency on real data (SPEC.md §10 item 1: how cancellations
appear in the export is unconfirmed). Implemented against a
configurable rule: a row is cancelled if `CANCELLATION_FIELD` equals
`CANCELLATION_VALUE`. Both are stub constants — a one-line fix once a
real sample export shows the actual field/value.

Cross-ticket note: `CANCELLATION_FIELD` names an internal (post-T3)
field, `status_raw` — added to `backend.parsing.schema`'s
`OPTIONAL_COLUMN_MAP` while implementing this ticket. Without that
addition, an unrecognized raw "status" column would have been dropped
entirely by T3's `map_columns` before this module ever saw a row, no
matter what `CANCELLATION_FIELD` was set to here.
"""

from __future__ import annotations

CANCELLATION_FIELD = "status_raw"
CANCELLATION_VALUE = "Отказ"  # placeholder — real value unconfirmed


def mark_cancelled(clean_rows: list[dict]) -> list[dict]:
    """Return `clean_rows` with a `cancelled: bool` field added to every row.

    If `CANCELLATION_FIELD` isn't present in a given row at all (e.g.
    this dataset has no `status_raw` key because the export had no
    status column to map — see `backend.parsing.schema`), that row's
    `.get()` simply returns `None`, which never equals
    `CANCELLATION_VALUE` — so every row is marked `cancelled=False`
    rather than raising. Does not mutate `clean_rows`.
    """
    result = []
    for row in clean_rows:
        new_row = dict(row)
        new_row["cancelled"] = row.get(CANCELLATION_FIELD) == CANCELLATION_VALUE
        result.append(new_row)
    return result
