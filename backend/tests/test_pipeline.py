"""Tests for `backend.api.pipeline` — T10 supporting code."""

from __future__ import annotations

import datetime as dt
import unittest

from backend.api.pipeline import (
    ColumnValidationError,
    CorruptUploadError,
    build_dashboard_payload,
    parse_filters,
    process_previous_upload_safely,
    process_upload_bytes,
)
from backend.tests.fixtures.xlsx_builder import build_xlsx

_HEADERS = [
    "ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
    "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й",
]


class ProcessUploadBytesTest(unittest.TestCase):
    def test_valid_file_processes_through_full_pipeline(self) -> None:
        rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
                 dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"]]
        xlsx_bytes = build_xlsx([_HEADERS, *rows])

        processed, cleaning_report = process_upload_bytes(xlsx_bytes, today=dt.date(2024, 3, 15))

        self.assertEqual(len(processed), 1)
        self.assertIn("status", processed[0])
        self.assertEqual(cleaning_report.total_output, 1)

    def test_missing_required_column_raises_column_validation_error(self) -> None:
        headers_missing_end_date = _HEADERS[:5] + _HEADERS[6:]  # drop "Дата окончания"
        rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), "A", "Coach1", "Yoga", "Mgr1"]]
        xlsx_bytes = build_xlsx([headers_missing_end_date, *rows])

        with self.assertRaises(ColumnValidationError) as ctx:
            process_upload_bytes(xlsx_bytes, today=dt.date(2024, 3, 15))

        self.assertIn("Дата окончания", ctx.exception.missing_columns)


class ParseFiltersTest(unittest.TestCase):
    def test_parses_manager_coach_discipline(self) -> None:
        filters = parse_filters({"manager": "Mgr1", "coach": "CoachA", "discipline": "Yoga"})

        self.assertEqual(filters, {"manager": "Mgr1", "coach": "CoachA", "discipline": "Yoga"})

    def test_parses_valid_date_range(self) -> None:
        filters = parse_filters({"date_from": "2024-01-01", "date_to": "2024-01-31"})

        self.assertEqual(filters["date_from"], dt.date(2024, 1, 1))
        self.assertEqual(filters["date_to"], dt.date(2024, 1, 31))

    def test_malformed_date_is_ignored_not_an_error(self) -> None:
        filters = parse_filters({"date_from": "not-a-date"})

        self.assertNotIn("date_from", filters)

    def test_empty_query_returns_empty_filters(self) -> None:
        self.assertEqual(parse_filters({}), {})


class BuildDashboardPayloadTest(unittest.TestCase):
    def test_payload_has_all_expected_top_level_keys(self) -> None:
        rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
                 dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"]]
        xlsx_bytes = build_xlsx([_HEADERS, *rows])
        processed, cleaning_report = process_upload_bytes(xlsx_bytes, today=dt.date(2024, 3, 15))

        payload = build_dashboard_payload(
            processed, cleaning_report, previous_processed_rows=None, today=dt.date(2024, 3, 15)
        )

        self.assertEqual(
            set(payload.keys()),
            {"kpis", "trends", "breakdowns", "at_risk", "delta", "cleaning_report"},
        )
        self.assertFalse(payload["delta"]["comparison_available"])

    def test_filters_narrow_kpis_and_at_risk_list_consistently(self) -> None:
        rows = [
            [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "A", "Coach1", "Yoga", "Mgr1"],
            [2, 101, "C2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "B", "Coach2", "Swim", "Mgr2"],
        ]
        xlsx_bytes = build_xlsx([_HEADERS, *rows])
        processed, cleaning_report = process_upload_bytes(xlsx_bytes, today=dt.date(2024, 3, 15))

        payload = build_dashboard_payload(
            processed, cleaning_report, previous_processed_rows=None,
            today=dt.date(2024, 3, 15), filters={"manager": "Mgr1"},
        )

        self.assertEqual(len(payload["at_risk"]), 1)
        self.assertEqual(payload["at_risk"][0]["manager"], "Mgr1")


class ProcessUploadBytesCorruptFileTest(unittest.TestCase):
    """SECURITY/ROBUSTNESS FIX regression tests (code review follow-up):
    a corrupt or non-.xlsx upload must raise a well-defined,
    catchable `CorruptUploadError` — never an unhandled exception from
    deep inside `zipfile`/`xml.etree` that a caller has no way to
    catch specifically.
    """

    def test_non_zip_bytes_raise_corrupt_upload_error(self) -> None:
        with self.assertRaises(CorruptUploadError):
            process_upload_bytes(b"this is not a zip file at all", today=dt.date(2024, 3, 15))

    def test_empty_bytes_raise_corrupt_upload_error(self) -> None:
        with self.assertRaises(CorruptUploadError):
            process_upload_bytes(b"", today=dt.date(2024, 3, 15))

    def test_truncated_zip_raises_corrupt_upload_error(self) -> None:
        # A real xlsx's first few bytes only — a valid zip local-file
        # header signature but nothing else, i.e. genuinely truncated.
        valid_bytes = build_xlsx([_HEADERS, [1, 100, "C1", dt.date(2024, 1, 1),
                                              dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                                              "A", "Coach1", "Yoga", "Mgr1"]])
        truncated = valid_bytes[:20]
        with self.assertRaises(CorruptUploadError):
            process_upload_bytes(truncated, today=dt.date(2024, 3, 15))

    def test_corrupt_upload_error_does_not_mask_column_validation_error(self) -> None:
        # A well-formed but column-incomplete file must still raise the
        # more specific ColumnValidationError, not get swallowed into
        # the broader CorruptUploadError.
        headers_missing_end_date = _HEADERS[:5] + _HEADERS[6:]
        rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), "A", "Coach1", "Yoga", "Mgr1"]]
        xlsx_bytes = build_xlsx([headers_missing_end_date, *rows])

        with self.assertRaises(ColumnValidationError):
            process_upload_bytes(xlsx_bytes, today=dt.date(2024, 3, 15))


class ProcessPreviousUploadSafelyTest(unittest.TestCase):
    def test_none_bytes_returns_none(self) -> None:
        self.assertIsNone(process_previous_upload_safely(None, today=dt.date(2024, 3, 15)))

    def test_valid_bytes_returns_processed_rows(self) -> None:
        xlsx_bytes = build_xlsx([_HEADERS, [1, 100, "C1", dt.date(2024, 1, 1),
                                             dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                                             "A", "Coach1", "Yoga", "Mgr1"]])

        result = process_previous_upload_safely(xlsx_bytes, today=dt.date(2024, 3, 15))

        self.assertEqual(len(result), 1)

    def test_corrupt_bytes_degrade_to_none_rather_than_raising(self) -> None:
        result = process_previous_upload_safely(b"garbage, not a zip", today=dt.date(2024, 3, 15))
        self.assertIsNone(result)


if __name__ == "__main__":
    unittest.main()
