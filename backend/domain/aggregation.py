"""Aggregation: KPIs, breakdowns, and trends — T8.

Computes all dashboard-level numbers from SPEC.md §5, from T7's fully
processed rows (`status`, `days_overdue`, `cancelled`, `manager`,
`coach`, `discipline`, `end_date`, `sale_date`, and `amount` if
present).

Signature deviation from the ticket text (documented, same precedent as
T7): `compute_kpis` needs a reference date to know what "this month"
and "prior month" mean, but the ticket's `compute_kpis(rows) -> dict`
has no such parameter. Reaching for `datetime.date.today()` internally
would make results non-deterministic and untestable, so `today` is an
explicit required parameter here, mirroring T7's `classify_status`.

Two assumptions the ticket doesn't pin down, made explicit here:
- Revenue is recognized on `sale_date` (when the sale happened), not
  `end_date` or `start_date` — the natural reading of "revenue this
  month" as money that came in this month.
- Date-range filtering (`date_from`/`date_to`) applies to `end_date`,
  consistent with the at-risk table's own date field (T16 in the
  ticket numbering) and with SPEC.md §5's filters applying uniformly
  "across all views".

Cancelled rows are excluded everywhere a rate or a revenue figure is
computed — from renewal-rate numerators/denominators (per SPEC.md §3)
and from revenue sums (a refunded/cancelled sale shouldn't count as
revenue; SPEC.md doesn't say this explicitly, so it's called out here
as an assumption, not left implicit).
"""

from __future__ import annotations

import datetime as dt

from backend.domain.statuses import NOT_RENEWED_STATUSES, STATUS_BUCKETS

BREAKDOWN_DIMENSIONS = ("manager", "coach", "discipline")


def _as_date(value: object) -> dt.date | None:
    if isinstance(value, dt.datetime):
        return value.date()
    if isinstance(value, dt.date):
        return value
    return None


def _matches_filters(row: dict, filters: dict | None) -> bool:
    if not filters:
        return True
    for dimension in ("manager", "coach", "discipline"):
        wanted = filters.get(dimension)
        if wanted is not None and row.get(dimension) != wanted:
            return False

    date_from = filters.get("date_from")
    date_to = filters.get("date_to")
    if date_from is not None or date_to is not None:
        end_date = _as_date(row.get("end_date"))
        if end_date is None:
            return False
        if date_from is not None and end_date < date_from:
            return False
        if date_to is not None and end_date > date_to:
            return False

    return True


def apply_filters(rows: list[dict], filters: dict | None) -> list[dict]:
    """Apply manager/coach/discipline/date-range filters to `rows`.

    Public (not module-private) because T10's pipeline glue and the
    at-risk list projection also need to filter rows the same way the
    KPI/trend/breakdown functions in this module do — one shared
    definition of "what a filter means" rather than three.
    """
    return [row for row in rows if _matches_filters(row, filters)]


def _amount_available(rows: list[dict]) -> bool:
    """Whether the *dataset* has an amount column at all.

    Deliberately checked against the full (unfiltered) row set: this is
    a property of the export's schema, not of whatever a manager/coach/
    discipline filter happens to narrow the view down to.
    """
    return any("amount" in row for row in rows)


def _prior_month(today: dt.date) -> tuple[int, int]:
    if today.month == 1:
        return (today.year - 1, 12)
    return (today.year, today.month - 1)


def _is_numeric_amount(amount: object) -> bool:
    """True for a real number, excluding bool (a subclass of int in
    Python, but never a valid amount). Guards against a malformed or
    non-numeric cell (e.g. stray text in the amount column) crashing
    revenue summation with a `TypeError` — found via T22's e2e testing.
    A non-numeric amount is treated the same as a missing one for that
    row's contribution to revenue, rather than failing the whole request.
    """
    return isinstance(amount, (int, float)) and not isinstance(amount, bool)


def _sum_amount_for_month(rows: list[dict], year_month: tuple[int, int]) -> float:
    total = 0.0
    for row in rows:
        if row.get("cancelled"):
            continue
        sale_date = _as_date(row.get("sale_date"))
        amount = row.get("amount")
        if sale_date is None or not _is_numeric_amount(amount):
            continue
        if (sale_date.year, sale_date.month) == year_month:
            total += amount
    return total


def compute_kpis(rows: list[dict], today: dt.date, filters: dict | None = None) -> dict:
    """Overall renewal rate, status-bucket counts, and revenue KPIs.

    Renewal rate = renewed / (renewed + due_this_month + overdue_1mo +
    overdue_2mo + dormant); cancelled rows are excluded from both the
    numerator and the denominator. `None` when there's nothing to
    divide by (denominator is 0).
    """
    filtered = apply_filters(rows, filters)

    counts = {status: 0 for status in STATUS_BUCKETS}
    for row in filtered:
        status = row.get("status")
        if status in counts:
            counts[status] += 1

    renewed_count = counts["renewed"]
    not_renewed_count = sum(counts[status] for status in NOT_RENEWED_STATUSES)
    denominator = renewed_count + not_renewed_count
    renewal_rate = (renewed_count / denominator) if denominator else None

    revenue_available = _amount_available(rows)
    if revenue_available:
        revenue_this_month = _sum_amount_for_month(filtered, (today.year, today.month))
        revenue_prior_month = _sum_amount_for_month(filtered, _prior_month(today))
    else:
        revenue_this_month = None
        revenue_prior_month = None

    return {
        "renewal_rate": renewal_rate,
        "renewed_count": renewed_count,
        "not_renewed_count": not_renewed_count,
        "status_counts": dict(counts),
        "revenue_available": revenue_available,
        "revenue_this_month": revenue_this_month,
        "revenue_prior_month": revenue_prior_month,
    }


def compute_trends(rows: list[dict], filters: dict | None = None) -> dict:
    """Monthly renewal-rate series (by `end_date` month) and, if amount
    data exists, a monthly revenue series (by `sale_date` month).
    Cancelled rows are excluded from both series.
    """
    filtered = apply_filters(rows, filters)
    revenue_available = _amount_available(rows)

    renewal_buckets: dict[tuple[int, int], dict[str, int]] = {}
    revenue_buckets: dict[tuple[int, int], float] = {}

    for row in filtered:
        if row.get("cancelled"):
            continue

        end_date = _as_date(row.get("end_date"))
        if end_date is not None:
            key = (end_date.year, end_date.month)
            bucket = renewal_buckets.setdefault(key, {"renewed": 0, "not_renewed": 0})
            if row.get("status") == "renewed":
                bucket["renewed"] += 1
            elif row.get("status") in NOT_RENEWED_STATUSES:
                bucket["not_renewed"] += 1

        if revenue_available:
            sale_date = _as_date(row.get("sale_date"))
            amount = row.get("amount")
            if sale_date is not None and _is_numeric_amount(amount):
                key = (sale_date.year, sale_date.month)
                revenue_buckets[key] = revenue_buckets.get(key, 0.0) + amount

    renewal_rate_by_month = []
    for year, month in sorted(renewal_buckets.keys()):
        bucket = renewal_buckets[(year, month)]
        total = bucket["renewed"] + bucket["not_renewed"]
        rate = (bucket["renewed"] / total) if total else None
        renewal_rate_by_month.append(
            {
                "month": f"{year:04d}-{month:02d}",
                "renewal_rate": rate,
                "renewed_count": bucket["renewed"],
                "total_count": total,
            }
        )

    revenue_by_month = None
    if revenue_available:
        revenue_by_month = [
            {"month": f"{year:04d}-{month:02d}", "revenue": revenue_buckets[(year, month)]}
            for year, month in sorted(revenue_buckets.keys())
        ]

    return {
        "renewal_rate_by_month": renewal_rate_by_month,
        "revenue_available": revenue_available,
        "revenue_by_month": revenue_by_month,
    }


def compute_breakdowns(rows: list[dict], filters: dict | None = None) -> dict:
    """Renewal rate grouped by manager, coach, and discipline.

    Cancelled rows are excluded. A row whose grouping field is
    missing/blank is grouped under the key `None` rather than dropped —
    downstream presentation (T15 in the ticket numbering) can decide
    whether to display that bucket. A manager/coach/discipline whose
    *only* rows are cancelled has nothing left to compute a rate from,
    so it has no entry in the output at all, rather than a fabricated
    0/0 bucket.
    """
    filtered = apply_filters(rows, filters)
    result: dict[str, dict] = {}

    for dimension in BREAKDOWN_DIMENSIONS:
        groups: dict[object, dict[str, int]] = {}
        for row in filtered:
            if row.get("cancelled"):
                continue
            key = row.get(dimension)
            bucket = groups.setdefault(key, {"renewed": 0, "not_renewed": 0})
            if row.get("status") == "renewed":
                bucket["renewed"] += 1
            elif row.get("status") in NOT_RENEWED_STATUSES:
                bucket["not_renewed"] += 1

        breakdown = {}
        for key, bucket in groups.items():
            total = bucket["renewed"] + bucket["not_renewed"]
            rate = (bucket["renewed"] / total) if total else None
            breakdown[key] = {
                "renewal_rate": rate,
                "renewed_count": bucket["renewed"],
                "total_count": total,
            }
        result[f"by_{dimension}"] = breakdown

    return result
