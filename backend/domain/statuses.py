"""Single source of truth for status definitions — backend.

Consolidates constants previously duplicated independently across
`aggregation.py`, `delta.py`, and `at_risk.py` (`NOT_RENEWED_STATUSES`
defined identically in two files under the same name; `at_risk.py`'s
`AT_RISK_STATUSES` was the exact same tuple under a third name) — code
review follow-up, Priority 3.6. Values are unchanged from what those
files already had; this is a pure de-duplication, not a behavior change.

Per SPEC.md §4's status model, plus T7's optional `dormant` bucket
(off by default).
"""

from __future__ import annotations

# Every status a fully processed row (T7's output) can have.
STATUS_BUCKETS = (
    "renewed",
    "due_this_month",
    "overdue_1mo",
    "overdue_2mo",
    "dormant",
    "cancelled",
)

# Non-renewed, non-cancelled statuses — used both for "not renewed" rate
# math (aggregation.py, delta.py) and for the at-risk list itself
# (at_risk.py: Blue/Orange/Red buckets, per SPEC.md §5). Historically
# two different names (`NOT_RENEWED_STATUSES` / `AT_RISK_STATUSES`) for
# the identical tuple — kept both names here, as aliases, so every
# existing call site's import stays meaningful for what it's doing,
# without three copies of the underlying data.
NOT_RENEWED_STATUSES = ("due_this_month", "overdue_1mo", "overdue_2mo", "dormant")
AT_RISK_STATUSES = NOT_RENEWED_STATUSES
