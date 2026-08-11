"""Tests for `backend.domain.renewal.detect_renewals` — T6."""

from __future__ import annotations

import datetime as dt
import unittest

from backend.domain.renewal import detect_renewals


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "start_date": dt.datetime(2024, 1, 1),
        "end_date": dt.datetime(2024, 1, 31),
        "discipline": "Yoga",
        "cancelled": False,
    }
    base.update(overrides)
    return base


class DetectRenewalsTest(unittest.TestCase):
    def test_renewal_within_grace_window_is_linked(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 3)),
        ]

        result = detect_renewals(rows)

        self.assertTrue(result[0]["renewed"])
        self.assertEqual(result[0]["renewed_by_id"], 2)
        # B itself is a separate subscription; whether *it* is renewed
        # depends on whether something else renews it (nothing here).
        self.assertFalse(result[1]["renewed"])

    def test_renewal_outside_grace_window_is_not_linked(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 20)),
        ]

        result = detect_renewals(rows)

        self.assertFalse(result[0]["renewed"])
        self.assertIsNone(result[0]["renewed_by_id"])

    def test_member_with_only_one_subscription_is_not_renewed(self) -> None:
        rows = [_row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31))]

        result = detect_renewals(rows)

        self.assertFalse(result[0]["renewed"])
        self.assertIsNone(result[0]["renewed_by_id"])

    def test_early_renewal_within_early_window_is_linked(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 1, 25)),
        ]

        result = detect_renewals(rows)

        self.assertTrue(result[0]["renewed"])
        self.assertEqual(result[0]["renewed_by_id"], 2)

    def test_concurrent_add_on_starting_well_before_end_date_is_not_matched(self) -> None:
        # A: yoga, Jan 1-31. B: swim add-on, Jan 15 - Feb 15 — starts well
        # before A.end_date (Jan 31) - early_window_days (14) = Jan 17.
        rows = [
            _row(id=1, client_id="C1", discipline="Yoga",
                 start_date=dt.datetime(2024, 1, 1), end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", discipline="Swim",
                 start_date=dt.datetime(2024, 1, 15), end_date=dt.datetime(2024, 2, 15)),
        ]

        result = detect_renewals(rows)

        self.assertFalse(result[0]["renewed"])
        self.assertIsNone(result[0]["renewed_by_id"])

    def test_renewal_to_a_different_discipline_still_counts(self) -> None:
        rows = [
            _row(id=1, client_id="C1", discipline="Yoga", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", discipline="Swim", start_date=dt.datetime(2024, 2, 2)),
        ]

        result = detect_renewals(rows)

        self.assertTrue(result[0]["renewed"])
        self.assertEqual(result[0]["renewed_by_id"], 2)

    def test_cancelled_row_is_never_selected_as_a_match_target(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 3), cancelled=True),
        ]

        result = detect_renewals(rows)

        self.assertFalse(result[0]["renewed"])
        self.assertIsNone(result[0]["renewed_by_id"])

    def test_cancelled_subscription_itself_is_not_evaluated_for_renewal(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31), cancelled=True),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 3)),
        ]

        result = detect_renewals(rows)

        self.assertFalse(result[0]["renewed"])
        self.assertIsNone(result[0]["renewed_by_id"])

    def test_multiple_candidates_picks_the_closest_start_date(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 5)),  # farther
            _row(id=3, client_id="C1", start_date=dt.datetime(2024, 2, 1)),  # closest
        ]

        result = detect_renewals(rows)

        self.assertTrue(result[0]["renewed"])
        self.assertEqual(result[0]["renewed_by_id"], 3)

    def test_no_cross_member_matching_with_interleaved_rows(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C2", end_date=dt.datetime(2024, 1, 31)),
            _row(id=3, client_id="C2", start_date=dt.datetime(2024, 2, 3)),
            _row(id=4, client_id="C1", start_date=dt.datetime(2024, 2, 3)),
        ]

        result = detect_renewals(rows)

        # C1's subscription (id=1) must link to C1's renewal (id=4), not
        # C2's (id=3), despite interleaved list order and identical dates.
        self.assertTrue(result[0]["renewed"])
        self.assertEqual(result[0]["renewed_by_id"], 4)
        self.assertTrue(result[1]["renewed"])
        self.assertEqual(result[1]["renewed_by_id"], 3)

    def test_does_not_mutate_input(self) -> None:
        rows = [
            _row(id=1, client_id="C1", end_date=dt.datetime(2024, 1, 31)),
            _row(id=2, client_id="C1", start_date=dt.datetime(2024, 2, 3)),
        ]

        detect_renewals(rows)

        self.assertNotIn("renewed", rows[0])
        self.assertNotIn("renewed_by_id", rows[0])


if __name__ == "__main__":
    unittest.main()
