"""Tests for `backend.domain.delta.compute_delta` — T9."""

from __future__ import annotations

import unittest

from backend.domain.delta import compute_delta


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "student_name": "Иванов Иван",
        "status": "overdue_1mo",
        "cancelled": False,
    }
    base.update(overrides)
    return base


class ComputeDeltaTest(unittest.TestCase):
    def test_no_previous_rows_returns_no_comparison_marker_not_empty_delta(self) -> None:
        current = [_row(id=1, status="renewed")]

        result = compute_delta(current, previous_rows=None)

        self.assertFalse(result["comparison_available"])
        self.assertEqual(result["newly_renewed"], [])
        self.assertEqual(result["newly_at_risk"], [])

    def test_same_id_moving_from_at_risk_to_renewed_is_newly_renewed(self) -> None:
        previous = [_row(id=1, status="overdue_1mo")]
        current = [_row(id=1, status="renewed")]

        result = compute_delta(current, previous)

        self.assertTrue(result["comparison_available"])
        self.assertEqual([m["id"] for m in result["newly_renewed"]], [1])
        self.assertEqual(result["newly_at_risk"], [])

    def test_same_id_moving_from_renewed_to_overdue_is_newly_at_risk(self) -> None:
        # A row can be "renewed" one day (matched against a later row)
        # and, if that later row later gets cancelled/removed, "overdue"
        # the next — status is recomputed fresh from each day's file.
        previous = [_row(id=1, status="renewed")]
        current = [_row(id=1, status="overdue_1mo")]

        result = compute_delta(current, previous)

        self.assertEqual(result["newly_renewed"], [])
        self.assertEqual([m["id"] for m in result["newly_at_risk"]], [1])

    def test_brand_new_row_with_no_prior_data_and_at_risk_status_is_newly_at_risk(self) -> None:
        previous: list[dict] = []
        current = [_row(id=99, client_id="C99", status="due_this_month")]

        result = compute_delta(current, previous)

        self.assertEqual([m["id"] for m in result["newly_at_risk"]], [99])

    def test_client_id_fallback_matches_a_renewal_that_changed_id(self) -> None:
        # SPEC.md §2: a renewal creates a NEW row/id. Same client_id,
        # different id, previously overdue -> newly renewed.
        previous = [_row(id=1, client_id="C1", status="overdue_2mo")]
        current = [_row(id=2, client_id="C1", status="renewed")]

        result = compute_delta(current, previous)

        self.assertEqual([m["id"] for m in result["newly_renewed"]], [2])

    def test_cancelled_rows_excluded_from_both_sides(self) -> None:
        previous = [_row(id=1, status="overdue_1mo", cancelled=True)]
        current = [_row(id=1, status="renewed", cancelled=True)]

        result = compute_delta(current, previous)

        self.assertEqual(result["newly_renewed"], [])
        self.assertEqual(result["newly_at_risk"], [])

    def test_status_unchanged_produces_no_delta_entries(self) -> None:
        previous = [_row(id=1, status="overdue_1mo")]
        current = [_row(id=1, status="overdue_2mo")]  # still at-risk, just aged further

        result = compute_delta(current, previous)

        self.assertEqual(result["newly_renewed"], [])
        self.assertEqual(result["newly_at_risk"], [])

    def test_full_scenario_with_multiple_members(self) -> None:
        previous = [
            _row(id=1, client_id="C1", status="overdue_1mo"),  # -> renewed: newly renewed
            _row(id=2, client_id="C2", status="renewed"),  # -> overdue: newly at-risk
            _row(id=3, client_id="C3", status="overdue_2mo"),  # -> overdue_2mo: unchanged
        ]
        current = [
            _row(id=1, client_id="C1", status="renewed"),
            _row(id=2, client_id="C2", status="overdue_1mo"),
            _row(id=3, client_id="C3", status="overdue_2mo"),
        ]

        result = compute_delta(current, previous)

        self.assertEqual([m["id"] for m in result["newly_renewed"]], [1])
        self.assertEqual([m["id"] for m in result["newly_at_risk"]], [2])


if __name__ == "__main__":
    unittest.main()
