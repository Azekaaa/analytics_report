"""Day-over-day delta computation — T9.

Compares today's fully processed rows (post-T7: `status`, `days_overdue`,
`cancelled` all resolved) against yesterday's, per SPEC.md §6, to find:

- **Newly renewed**: a member whose previous status was at-risk
  (due/overdue/dormant) and whose current status is `"renewed"`.
- **Newly at-risk**: a member whose previous status was `"renewed"` or
  who had no comparable prior row at all ("absent"), and whose current
  status is now due/overdue/dormant.

Matching, per the ticket: primarily by subscription `id` — this covers
the common case directly, since a subscription that hasn't been
renewed keeps the same `id` day over day (a renewal creates a *new*
row/id per SPEC.md §2, so the same `id` reappearing with a flipped
`renewed` flag, or simply aged further past its `end_date`, is exactly
what a same-id match captures). Falls back to `client_id` for rows that
only exist on one side (a brand-new row from a renewal, or a row with
no `id`-level match at all).

Documented simplification: if the `client_id` fallback finds more than
one prior row for the same member (e.g. family/multi-plan members with
several subscriptions), the first one found is used as "the" prior
status for comparison. The ticket doesn't specify tie-breaking for this
case, and getting it exactly right requires knowing which specific
subscription instance a new row descends from — information this
dataset doesn't reliably carry. Flagged for revisiting if real data
shows this producing misleading deltas.

Cancelled rows are excluded from both sides of the comparison
entirely, consistent with T8's aggregation.
"""

from __future__ import annotations

from backend.domain.statuses import NOT_RENEWED_STATUSES


def _previous_status_for(
    row: dict,
    previous_by_id: dict[object, dict],
    previous_by_client: dict[object, list[dict]],
) -> str | None:
    subscription_id = row.get("id")
    if subscription_id is not None and subscription_id in previous_by_id:
        return previous_by_id[subscription_id]["status"]

    client_id = row.get("client_id")
    if client_id is not None and client_id in previous_by_client:
        return previous_by_client[client_id][0]["status"]

    return None  # no prior data found at all -> treated as "absent"


def _member_summary(row: dict) -> dict:
    return {
        "id": row.get("id"),
        "client_id": row.get("client_id"),
        "student_name": row.get("student_name"),
        "status": row.get("status"),
    }


def compute_delta(current_rows: list[dict], previous_rows: list[dict] | None) -> dict:
    """Return the day-over-day delta between `previous_rows` and `current_rows`.

    If `previous_rows` is `None` (first-ever upload, or the data dir was
    cleared), returns a result with `comparison_available: False` — a
    clearly marked "nothing to compare against" rather than an empty
    delta that would misleadingly read as "nothing changed."
    """
    if previous_rows is None:
        return {"comparison_available": False, "newly_renewed": [], "newly_at_risk": []}

    previous_by_id: dict[object, dict] = {}
    previous_by_client: dict[object, list[dict]] = {}
    for row in previous_rows:
        if row.get("cancelled"):
            continue
        subscription_id = row.get("id")
        if subscription_id is not None:
            previous_by_id[subscription_id] = row
        client_id = row.get("client_id")
        if client_id is not None:
            previous_by_client.setdefault(client_id, []).append(row)

    newly_renewed = []
    newly_at_risk = []

    for row in current_rows:
        if row.get("cancelled"):
            continue

        previous_status = _previous_status_for(row, previous_by_id, previous_by_client)
        current_status = row.get("status")

        was_at_risk = previous_status in NOT_RENEWED_STATUSES
        was_renewed_or_absent = previous_status == "renewed" or previous_status is None

        if was_at_risk and current_status == "renewed":
            newly_renewed.append(_member_summary(row))
        elif was_renewed_or_absent and current_status in NOT_RENEWED_STATUSES:
            newly_at_risk.append(_member_summary(row))

    return {
        "comparison_available": True,
        "newly_renewed": newly_renewed,
        "newly_at_risk": newly_at_risk,
    }
