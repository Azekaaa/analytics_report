"""Tests for `backend.domain.aggregation` — T8."""

from __future__ import annotations

import datetime as dt
import unittest

from backend.domain.aggregation import compute_breakdowns, compute_kpis, compute_trends

_TODAY = dt.date(2024, 3, 15)


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "manager": "MgrA",
        "coach": "CoachA",
        "discipline": "Yoga",
        "sale_date": dt.datetime(2024, 3, 1),
        "end_date": dt.datetime(2024, 3, 10),
        "cancelled": False,
        "status": "renewed",
        "days_overdue": None,
    }
    base.update(overrides)
    return base


class ComputeKpisTest(unittest.TestCase):
    def _fixture(self) -> list[dict]:
        return [
            # MgrA: renewed, due_this_month, overdue_1mo -> rate 1/3
            _row(id=1, manager="MgrA", status="renewed"),
            _row(id=2, manager="MgrA", status="due_this_month", days_overdue=0),
            _row(id=3, manager="MgrA", status="overdue_1mo", days_overdue=45),
            # MgrB: renewed, overdue_2mo -> rate 1/2
            _row(id=4, manager="MgrB", status="renewed"),
            _row(id=5, manager="MgrB", status="overdue_2mo", days_overdue=70),
            # Cancelled row, must be excluded from all rate math.
            _row(id=6, manager="MgrA", status="cancelled", cancelled=True),
        ]

    def test_hand_verifiable_kpi_numbers(self) -> None:
        result = compute_kpis(self._fixture(), today=_TODAY)

        # Overall: 2 renewed / (2 renewed + 3 not-renewed) = 2/5
        self.assertAlmostEqual(result["renewal_rate"], 2 / 5)
        self.assertEqual(result["renewed_count"], 2)
        self.assertEqual(result["not_renewed_count"], 3)
        self.assertEqual(result["status_counts"]["renewed"], 2)
        self.assertEqual(result["status_counts"]["due_this_month"], 1)
        self.assertEqual(result["status_counts"]["overdue_1mo"], 1)
        self.assertEqual(result["status_counts"]["overdue_2mo"], 1)
        self.assertEqual(result["status_counts"]["cancelled"], 1)

    def test_filtering_by_manager_restricts_to_that_managers_rows(self) -> None:
        result = compute_kpis(self._fixture(), today=_TODAY, filters={"manager": "MgrB"})

        self.assertAlmostEqual(result["renewal_rate"], 1 / 2)
        self.assertEqual(result["renewed_count"], 1)
        self.assertEqual(result["not_renewed_count"], 1)
        # MgrA's rows (including the cancelled one) must not leak in.
        self.assertEqual(result["status_counts"]["cancelled"], 0)

    def test_cancelled_rows_excluded_from_renewal_rate_denominator(self) -> None:
        # A dataset that is entirely cancelled must show no computable
        # rate (0/0), not a rate that silently ignores cancellations by
        # treating them as renewed or not-renewed.
        rows = [_row(id=1, status="cancelled", cancelled=True)]

        result = compute_kpis(rows, today=_TODAY)

        self.assertIsNone(result["renewal_rate"])
        self.assertEqual(result["renewed_count"], 0)
        self.assertEqual(result["not_renewed_count"], 0)

    def test_fixture_without_amount_column_reports_unavailable_not_zero(self) -> None:
        rows = [_row(id=1)]  # no "amount" key anywhere, matching T3's no-amount case

        result = compute_kpis(rows, today=_TODAY)

        self.assertFalse(result["revenue_available"])
        self.assertIsNone(result["revenue_this_month"])
        self.assertIsNone(result["revenue_prior_month"])

    def test_fixture_with_amount_column_computes_revenue_correctly(self) -> None:
        rows = [
            _row(id=1, sale_date=dt.datetime(2024, 3, 5), amount=1000),  # this month
            _row(id=2, sale_date=dt.datetime(2024, 3, 20), amount=500),  # this month
            _row(id=3, sale_date=dt.datetime(2024, 2, 10), amount=750),  # prior month
            _row(id=4, sale_date=dt.datetime(2024, 1, 1), amount=999),  # neither
            _row(id=5, sale_date=dt.datetime(2024, 3, 1), amount=10_000, cancelled=True,
                 status="cancelled"),  # cancelled, must be excluded
        ]

        result = compute_kpis(rows, today=_TODAY)

        self.assertTrue(result["revenue_available"])
        self.assertEqual(result["revenue_this_month"], 1500)
        self.assertEqual(result["revenue_prior_month"], 750)


    def test_non_numeric_amount_value_is_skipped_not_a_crash(self) -> None:
        # Regression test — found via T22's e2e testing: a malformed
        # export could put a non-numeric value in the amount column
        # (e.g. misaligned columns, a stray text cell). This must never
        # crash the request; the row's contribution to revenue is
        # simply skipped, same as a missing amount.
        rows = [
            _row(id=1, sale_date=dt.datetime(2024, 3, 5), amount="not-a-number"),
            _row(id=2, sale_date=dt.datetime(2024, 3, 6), amount=500),
        ]

        result = compute_kpis(rows, today=_TODAY)  # must not raise

        self.assertTrue(result["revenue_available"])
        self.assertEqual(result["revenue_this_month"], 500)


class ComputeBreakdownsTest(unittest.TestCase):
    def test_per_manager_breakdown_sums_to_overall_total(self) -> None:
        rows = [
            _row(id=1, manager="MgrA", status="renewed"),
            _row(id=2, manager="MgrA", status="due_this_month"),
            _row(id=3, manager="MgrA", status="overdue_1mo"),
            _row(id=4, manager="MgrB", status="renewed"),
            _row(id=5, manager="MgrB", status="overdue_2mo"),
            _row(id=6, manager="MgrA", status="cancelled", cancelled=True),
        ]

        breakdowns = compute_breakdowns(rows)
        by_manager = breakdowns["by_manager"]

        self.assertAlmostEqual(by_manager["MgrA"]["renewal_rate"], 1 / 3)
        self.assertEqual(by_manager["MgrA"]["total_count"], 3)
        self.assertAlmostEqual(by_manager["MgrB"]["renewal_rate"], 1 / 2)
        self.assertEqual(by_manager["MgrB"]["total_count"], 2)

        overall = compute_kpis(rows, today=_TODAY)
        self.assertEqual(
            sum(bucket["total_count"] for bucket in by_manager.values()),
            overall["renewed_count"] + overall["not_renewed_count"],
        )
        self.assertEqual(
            sum(bucket["renewed_count"] for bucket in by_manager.values()),
            overall["renewed_count"],
        )

    def test_cancelled_rows_excluded_from_breakdown_rate_math(self) -> None:
        rows = [
            _row(id=1, manager="MgrA", status="cancelled", cancelled=True),
        ]

        breakdowns = compute_breakdowns(rows)

        # A manager with only cancelled rows has nothing to compute a
        # rate from, so no entry at all — not a fabricated 0/0 bucket.
        self.assertNotIn("MgrA", breakdowns["by_manager"])

    def test_filtering_by_discipline_restricts_breakdowns(self) -> None:
        rows = [
            _row(id=1, discipline="Yoga", manager="MgrA", status="renewed"),
            _row(id=2, discipline="Swim", manager="MgrA", status="overdue_1mo"),
        ]

        breakdowns = compute_breakdowns(rows, filters={"discipline": "Yoga"})

        self.assertEqual(breakdowns["by_manager"]["MgrA"]["total_count"], 1)
        self.assertEqual(breakdowns["by_manager"]["MgrA"]["renewed_count"], 1)


class ComputeTrendsTest(unittest.TestCase):
    def test_monthly_renewal_rate_and_revenue_series(self) -> None:
        rows = [
            _row(id=1, end_date=dt.datetime(2024, 1, 15), sale_date=dt.datetime(2024, 1, 1),
                 status="renewed", amount=100),
            _row(id=2, end_date=dt.datetime(2024, 1, 20), sale_date=dt.datetime(2024, 1, 5),
                 status="overdue_2mo", amount=200),
            _row(id=3, end_date=dt.datetime(2024, 2, 10), sale_date=dt.datetime(2024, 2, 1),
                 status="renewed", amount=300),
        ]

        trends = compute_trends(rows)

        self.assertEqual(
            trends["renewal_rate_by_month"],
            [
                {"month": "2024-01", "renewal_rate": 0.5, "renewed_count": 1, "total_count": 2},
                {"month": "2024-02", "renewal_rate": 1.0, "renewed_count": 1, "total_count": 1},
            ],
        )
        self.assertTrue(trends["revenue_available"])
        self.assertEqual(
            trends["revenue_by_month"],
            [
                {"month": "2024-01", "revenue": 300},
                {"month": "2024-02", "revenue": 300},
            ],
        )

    def test_no_amount_column_reports_revenue_unavailable(self) -> None:
        rows = [_row(id=1)]

        trends = compute_trends(rows)

        self.assertFalse(trends["revenue_available"])
        self.assertIsNone(trends["revenue_by_month"])

    def test_non_numeric_amount_value_is_skipped_not_a_crash(self) -> None:
        rows = [
            _row(id=1, end_date=dt.datetime(2024, 1, 15), sale_date=dt.datetime(2024, 1, 1),
                 status="renewed", amount="not-a-number"),
            _row(id=2, end_date=dt.datetime(2024, 1, 20), sale_date=dt.datetime(2024, 1, 1),
                 status="renewed", amount=200),
        ]

        trends = compute_trends(rows)  # must not raise

        self.assertEqual(trends["revenue_by_month"], [{"month": "2024-01", "revenue": 200}])


if __name__ == "__main__":
    unittest.main()
