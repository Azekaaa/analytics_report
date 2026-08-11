"""Tests for `backend.parsing.cleaning.clean_rows` — T4.

Builds mapped-row dicts by hand (matching T3's `map_columns` output
shape) rather than round-tripping through T2/T3 — T4 is pure
post-processing of that shape.
"""

from __future__ import annotations

import copy
import datetime as dt
import unittest

from backend.parsing.cleaning import clean_rows


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "no": 100,
        "client_id": "C1",
        "sale_date": dt.datetime(2024, 1, 1),
        "start_date": dt.datetime(2024, 1, 5),
        "end_date": dt.datetime(2024, 2, 5),
        "student_name": "Иванов Иван",
        "coach": "Coach A",
        "discipline": "Yoga",
        "manager": "Manager X",
        "amount": 5000,
    }
    base.update(overrides)
    return base


class CleanRowsTest(unittest.TestCase):
    def test_clean_fixture_with_no_issues_has_zero_skips(self) -> None:
        rows = [_row(id=1), _row(id=2, client_id="C2"), _row(id=3, client_id="C3")]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_missing_fields, 0)
        self.assertEqual(report.skipped_duplicates, 0)
        self.assertEqual(report.total_input, 3)
        self.assertEqual(report.total_output, 3)
        self.assertEqual(len(clean), len(rows))

    def test_row_missing_client_id_is_dropped_and_counted(self) -> None:
        rows = [_row(id=1, client_id=None), _row(id=2, client_id="C2")]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_missing_fields, 1)
        self.assertEqual([row["id"] for row in clean], [2])

    def test_row_with_blank_string_client_id_is_dropped(self) -> None:
        rows = [_row(id=1, client_id="   "), _row(id=2, client_id="C2")]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_missing_fields, 1)
        self.assertEqual([row["id"] for row in clean], [2])

    def test_row_missing_start_date_is_dropped_and_counted(self) -> None:
        rows = [_row(id=1, start_date=None), _row(id=2, client_id="C2")]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_missing_fields, 1)
        self.assertEqual([row["id"] for row in clean], [2])

    def test_row_missing_end_date_is_dropped_and_counted(self) -> None:
        rows = [_row(id=1, end_date=None), _row(id=2, client_id="C2")]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_missing_fields, 1)
        self.assertEqual([row["id"] for row in clean], [2])

    def test_duplicated_subscription_id_drops_second_occurrence(self) -> None:
        rows = [
            _row(id=1, client_id="C1"),
            _row(id=1, client_id="C1-resubmitted"),  # same id, later row
            _row(id=2, client_id="C2"),
        ]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_duplicates, 1)
        self.assertEqual([row["id"] for row in clean], [1, 2])
        # First occurrence is kept, not the later duplicate.
        self.assertEqual(clean[0]["client_id"], "C1")

    def test_multiple_rows_with_missing_id_are_not_treated_as_duplicates(self) -> None:
        rows = [
            _row(id=None, client_id="C1"),
            _row(id=None, client_id="C2"),
        ]

        clean, report = clean_rows(rows)

        self.assertEqual(report.skipped_duplicates, 0)
        self.assertEqual(len(clean), 2)

    def test_combined_issues_produce_correct_counts(self) -> None:
        rows = [
            _row(id=1, client_id="C1"),
            _row(id=1, client_id="C1-dup"),  # duplicate id
            _row(id=2, client_id=None),  # missing client_id
            _row(id=3, start_date=None),  # missing start_date
            _row(id=4, end_date=None),  # missing end_date
            _row(id=5, client_id="C5"),  # clean
        ]

        clean, report = clean_rows(rows)

        self.assertEqual(report.total_input, 6)
        self.assertEqual(report.skipped_missing_fields, 3)
        self.assertEqual(report.skipped_duplicates, 1)
        self.assertEqual(report.total_output, 2)
        self.assertEqual([row["id"] for row in clean], [1, 5])

    def test_input_is_not_mutated(self) -> None:
        rows = [_row(id=1), _row(id=1, client_id="dup"), _row(id=2, client_id=None)]
        original_snapshot = copy.deepcopy(rows)

        clean_rows(rows)

        self.assertEqual(rows, original_snapshot)

    def test_returned_rows_are_copies_not_aliases(self) -> None:
        rows = [_row(id=1)]

        clean, _report = clean_rows(rows)
        clean[0]["client_id"] = "mutated"

        self.assertEqual(rows[0]["client_id"], "C1")


if __name__ == "__main__":
    unittest.main()
