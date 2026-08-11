"""Data cleaning: dedupe and skip malformed rows — T4.

Takes mapped rows from T3 (`backend.parsing.schema.map_columns`) and
produces a clean row set per SPEC.md §8: rows missing `client_id`,
`start_date`, or `end_date` are dropped, and rows with a duplicate
subscription `id` are dropped (keeping only the first occurrence).
Reports how many rows were skipped for each reason so upload responses
(T10) can surface data-quality issues instead of hiding them.

Implementation note (not specified by the ticket, so documented here
rather than decided silently): a row with a missing/blank `id` is never
treated as a "duplicate" of another row with a missing `id` — there's
no reliable identity to compare, so such rows are left alone by the
dedup step (they can still be dropped by the missing-field check if
`client_id`/`start_date`/`end_date` also happen to be blank).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CleaningReport:
    skipped_missing_fields: int
    skipped_duplicates: int
    total_input: int
    total_output: int


def _is_blank(value: object) -> bool:
    if value is None:
        return True
    if isinstance(value, str) and value.strip() == "":
        return True
    return False


def clean_rows(mapped_rows: list[dict]) -> tuple[list[dict], CleaningReport]:
    """Return `(clean_rows, report)`. Does not mutate `mapped_rows`.

    Drop order: a row missing a required field is counted and dropped
    before the duplicate-id check ever sees it, so a row that's both
    missing a field and a duplicate id is counted once, as a missing
    field.
    """
    total_input = len(mapped_rows)
    skipped_missing_fields = 0
    skipped_duplicates = 0

    seen_ids: set = set()
    clean: list[dict] = []

    for row in mapped_rows:
        if (
            _is_blank(row.get("client_id"))
            or _is_blank(row.get("start_date"))
            or _is_blank(row.get("end_date"))
        ):
            skipped_missing_fields += 1
            continue

        subscription_id = row.get("id")
        if subscription_id is not None:
            if subscription_id in seen_ids:
                skipped_duplicates += 1
                continue
            seen_ids.add(subscription_id)

        clean.append(dict(row))  # shallow copy — never alias the input row

    report = CleaningReport(
        skipped_missing_fields=skipped_missing_fields,
        skipped_duplicates=skipped_duplicates,
        total_input=total_input,
        total_output=len(clean),
    )
    return clean, report
