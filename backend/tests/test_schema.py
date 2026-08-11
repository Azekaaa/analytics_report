"""Tests for `backend.parsing.schema` — T3.

Builds raw row dicts by hand (matching T2's `read_excel_rows` output
shape) rather than round-tripping through a real `.xlsx` fixture — T3
is pure post-processing of that shape and doesn't need file parsing to
exercise it.
"""

from __future__ import annotations

import datetime as dt
import unittest

from backend.parsing.schema import map_columns, validate_columns

_FULL_RAW_ROW_WITH_AMOUNT = {
    "ID": 1,
    "No": 100,
    "Client ID": "C1",
    "Дата продажи": dt.datetime(2024, 1, 1),
    "Дата начала": dt.datetime(2024, 1, 5),
    "Дата окончания": dt.datetime(2024, 2, 5),
    "Обуч-ся": "Иванов Иван",
    "Тренер": "Coach A",
    "Напр-ие": "Yoga",
    "Ответств-й": "Manager X",
    "Amount": 5000,
}


class ValidateColumnsTest(unittest.TestCase):
    def test_valid_fixture_with_amount_passes(self) -> None:
        self.assertEqual(validate_columns([_FULL_RAW_ROW_WITH_AMOUNT]), [])

    def test_valid_fixture_without_amount_column_still_passes(self) -> None:
        row_without_amount = {
            key: value for key, value in _FULL_RAW_ROW_WITH_AMOUNT.items() if key != "Amount"
        }
        self.assertEqual(validate_columns([row_without_amount]), [])

    def test_fixture_missing_a_required_column_is_flagged(self) -> None:
        row_missing_end_date = {
            key: value
            for key, value in _FULL_RAW_ROW_WITH_AMOUNT.items()
            if key != "Дата окончания"
        }
        self.assertEqual(validate_columns([row_missing_end_date]), ["Дата окончания"])

    def test_fixture_with_unexpected_extra_column_is_not_flagged(self) -> None:
        row_with_extra = {**_FULL_RAW_ROW_WITH_AMOUNT, "SomeOtherColumn": "junk"}
        self.assertEqual(validate_columns([row_with_extra]), [])

    def test_valid_fixture_with_status_column_still_passes(self) -> None:
        row_with_status = {**_FULL_RAW_ROW_WITH_AMOUNT, "Статус": "Отказ"}
        self.assertEqual(validate_columns([row_with_status]), [])

    def test_empty_row_list_flags_all_required_columns(self) -> None:
        from backend.parsing.schema import REQUIRED_COLUMN_MAP

        self.assertEqual(sorted(validate_columns([])), sorted(REQUIRED_COLUMN_MAP.keys()))


class MapColumnsTest(unittest.TestCase):
    def test_full_valid_fixture_with_amount_maps_correctly(self) -> None:
        mapped = map_columns([_FULL_RAW_ROW_WITH_AMOUNT])

        self.assertEqual(
            mapped,
            [
                {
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
            ],
        )

    def test_fixture_without_amount_column_has_no_amount_key(self) -> None:
        row_without_amount = {
            key: value for key, value in _FULL_RAW_ROW_WITH_AMOUNT.items() if key != "Amount"
        }

        mapped = map_columns([row_without_amount])

        self.assertNotIn("amount", mapped[0])
        # Everything else still maps correctly.
        self.assertEqual(mapped[0]["client_id"], "C1")

    def test_amount_column_present_but_row_blank_maps_to_none(self) -> None:
        row_with_blank_amount = {**_FULL_RAW_ROW_WITH_AMOUNT, "Amount": None}

        mapped = map_columns([row_with_blank_amount])

        self.assertIn("amount", mapped[0])
        self.assertIsNone(mapped[0]["amount"])

    def test_status_column_maps_to_status_raw_when_present(self) -> None:
        row_with_status = {**_FULL_RAW_ROW_WITH_AMOUNT, "Статус": "Отказ"}

        mapped = map_columns([row_with_status])

        self.assertEqual(mapped[0]["status_raw"], "Отказ")

    def test_status_column_absent_means_no_status_raw_key(self) -> None:
        mapped = map_columns([_FULL_RAW_ROW_WITH_AMOUNT])

        self.assertNotIn("status_raw", mapped[0])

    def test_unexpected_extra_column_is_ignored_not_an_error(self) -> None:
        row_with_extra = {**_FULL_RAW_ROW_WITH_AMOUNT, "SomeOtherColumn": "junk"}

        mapped = map_columns([row_with_extra])

        self.assertNotIn("SomeOtherColumn", mapped[0])
        self.assertNotIn("some_other_column", mapped[0])
        self.assertEqual(mapped[0]["id"], 1)


if __name__ == "__main__":
    unittest.main()
