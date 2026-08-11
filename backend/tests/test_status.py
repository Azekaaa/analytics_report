"""Tests for `backend.domain.status.classify_status` — T7."""

from __future__ import annotations

import datetime as dt
import unittest

from backend.domain.status import classify_status

_TODAY = dt.date(2024, 3, 15)


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "end_date": dt.datetime(2024, 1, 1),
        "cancelled": False,
        "renewed": False,
    }
    base.update(overrides)
    return base


class ClassifyStatusTest(unittest.TestCase):
    def test_cancelled_row_is_cancelled_regardless_of_dates_or_renewal(self) -> None:
        rows = [_row(cancelled=True, renewed=True, end_date=dt.datetime(2024, 3, 10))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "cancelled")
        self.assertIsNone(result[0]["days_overdue"])

    def test_renewed_row_is_renewed(self) -> None:
        rows = [_row(renewed=True, end_date=dt.datetime(2023, 1, 1))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "renewed")
        self.assertIsNone(result[0]["days_overdue"])

    def test_end_date_in_current_month_not_renewed_is_due_this_month(self) -> None:
        rows = [_row(end_date=dt.datetime(2024, 3, 1))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "due_this_month")
        self.assertEqual(result[0]["days_overdue"], 0)

    def test_end_date_45_days_ago_is_overdue_1mo(self) -> None:
        end_date = _TODAY - dt.timedelta(days=45)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "overdue_1mo")
        self.assertEqual(result[0]["days_overdue"], 45)

    def test_end_date_70_days_ago_is_overdue_2mo(self) -> None:
        end_date = _TODAY - dt.timedelta(days=70)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "overdue_2mo")
        self.assertEqual(result[0]["days_overdue"], 70)

    def test_boundary_exactly_30_days_is_overdue_1mo(self) -> None:
        end_date = _TODAY - dt.timedelta(days=30)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "overdue_1mo")
        self.assertEqual(result[0]["days_overdue"], 30)

    def test_boundary_exactly_60_days_is_overdue_2mo(self) -> None:
        end_date = _TODAY - dt.timedelta(days=60)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "overdue_2mo")
        self.assertEqual(result[0]["days_overdue"], 60)

    def test_dormant_cutoff_left_at_default_none_400_days_overdue_stays_overdue_2mo(self) -> None:
        end_date = _TODAY - dt.timedelta(days=400)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY)  # dormant_cutoff_days defaults to None

        self.assertEqual(result[0]["status"], "overdue_2mo")
        self.assertEqual(result[0]["days_overdue"], 400)

    def test_dormant_cutoff_set_reclassifies_rows_beyond_it(self) -> None:
        end_date = _TODAY - dt.timedelta(days=400)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY, dormant_cutoff_days=365)

        self.assertEqual(result[0]["status"], "dormant")
        self.assertEqual(result[0]["days_overdue"], 400)

    def test_dormant_cutoff_set_does_not_affect_rows_still_under_it(self) -> None:
        end_date = _TODAY - dt.timedelta(days=70)
        rows = [_row(end_date=dt.datetime(end_date.year, end_date.month, end_date.day))]

        result = classify_status(rows, today=_TODAY, dormant_cutoff_days=365)

        self.assertEqual(result[0]["status"], "overdue_2mo")

    def test_future_end_date_in_a_later_month_defaults_to_due_this_month(self) -> None:
        # Documented spec gap: no bucket exists for this case (see module
        # docstring). Verifies the chosen conservative default.
        rows = [_row(end_date=dt.datetime(2024, 5, 1))]

        result = classify_status(rows, today=_TODAY)

        self.assertEqual(result[0]["status"], "due_this_month")
        self.assertEqual(result[0]["days_overdue"], 0)

    def test_does_not_mutate_input(self) -> None:
        rows = [_row(end_date=dt.datetime(2024, 1, 1))]

        classify_status(rows, today=_TODAY)

        self.assertNotIn("status", rows[0])
        self.assertNotIn("days_overdue", rows[0])


if __name__ == "__main__":
    unittest.main()
