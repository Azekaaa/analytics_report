"""Tests for `backend.parsing.excel_reader.read_excel_rows` — T2.

DEVIATION (T2, see /DEVIATIONS.md): uses Python's built-in `unittest`
(pytest isn't installable here), and builds synthetic `.xlsx` fixtures
in-memory via `backend/tests/fixtures/xlsx_builder.py` (no `openpyxl`
available to author them another way).
"""

from __future__ import annotations

import datetime as dt
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from backend.parsing.excel_reader import MAX_UNCOMPRESSED_MEMBER_BYTES, ExcelTooLargeError, read_excel_rows
from backend.tests.fixtures.xlsx_builder import build_xlsx


class ReadExcelRowsTest(unittest.TestCase):
    def test_three_row_fixture_returns_exact_expected_content(self) -> None:
        headers = ["ID", "Обуч-ся", "Дата начала"]
        data_rows = [
            [1, "Иванов Иван", dt.date(2024, 1, 15)],
            [2, "Петров Петр", dt.date(2024, 2, 20)],
            [3, "Сидорова Анна", dt.date(2024, 3, 5)],
        ]
        xlsx_bytes = build_xlsx([headers, *data_rows])

        rows = read_excel_rows(xlsx_bytes)

        self.assertEqual(
            rows,
            [
                {"ID": 1, "Обуч-ся": "Иванов Иван", "Дата начала": dt.datetime(2024, 1, 15)},
                {"ID": 2, "Обуч-ся": "Петров Петр", "Дата начала": dt.datetime(2024, 2, 20)},
                {"ID": 3, "Обуч-ся": "Сидорова Анна", "Дата начала": dt.datetime(2024, 3, 5)},
            ],
        )
        # Dates must be real datetime objects, never strings or raw serials.
        for row in rows:
            self.assertIsInstance(row["Дата начала"], dt.datetime)

    def test_three_row_fixture_from_file_path_matches_bytes_result(self) -> None:
        headers = ["ID", "Name"]
        data_rows = [[1, "Alpha"], [2, "Beta"], [3, "Gamma"]]
        xlsx_bytes = build_xlsx([headers, *data_rows])

        with tempfile.TemporaryDirectory() as tmp_dir:
            file_path = Path(tmp_dir) / "sample.xlsx"
            file_path.write_bytes(xlsx_bytes)

            rows_from_path = read_excel_rows(file_path)
            rows_from_str_path = read_excel_rows(str(file_path))

        rows_from_bytes = read_excel_rows(xlsx_bytes)

        self.assertEqual(rows_from_path, rows_from_bytes)
        self.assertEqual(rows_from_str_path, rows_from_bytes)

    def test_empty_sheet_returns_empty_list(self) -> None:
        xlsx_bytes = build_xlsx([])

        rows = read_excel_rows(xlsx_bytes)

        self.assertEqual(rows, [])

    def test_blank_rows_interspersed_are_excluded(self) -> None:
        headers = ["ID", "Name"]
        data_rows = [
            [1, "Alpha"],
            [None, None],  # blank row in the middle
            [2, "Beta"],
            [None, None],  # blank trailing row
            [3, "Gamma"],
        ]
        xlsx_bytes = build_xlsx([headers, *data_rows])

        rows = read_excel_rows(xlsx_bytes)

        self.assertEqual(
            rows,
            [
                {"ID": 1, "Name": "Alpha"},
                {"ID": 2, "Name": "Beta"},
                {"ID": 3, "Name": "Gamma"},
            ],
        )

    def test_trailing_blank_rows_produce_no_garbage_entries(self) -> None:
        headers = ["ID", "Name"]
        data_rows = [
            [1, "Alpha"],
            [None, None],
            [None, None],
        ]
        xlsx_bytes = build_xlsx([headers, *data_rows])

        rows = read_excel_rows(xlsx_bytes)

        self.assertEqual(rows, [{"ID": 1, "Name": "Alpha"}])


class ReadExcelRowsResourceLimitTest(unittest.TestCase):
    """SECURITY/ROBUSTNESS FIX regression tests (code review follow-up,
    Priority 3.8): a zip-bomb-style crafted `.xlsx` (tiny compressed
    size, huge decompressed size) must be rejected cleanly, never
    decompressed into memory.
    """

    def _build_zip_bomb_xlsx(self) -> bytes:
        # Start from a minimal valid xlsx, then swap sheet1.xml for a
        # highly-compressible payload larger than the safety cap once
        # decompressed — the defining trait of a zip bomb: tiny on the
        # wire, huge once expanded.
        valid_bytes = build_xlsx([["ID"], [1]])
        huge_payload = b"A" * (MAX_UNCOMPRESSED_MEMBER_BYTES + 1024)

        buffer = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(valid_bytes)) as source:
            with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as dest:
                for name in source.namelist():
                    if name == "xl/worksheets/sheet1.xml":
                        dest.writestr(name, huge_payload)
                    else:
                        dest.writestr(name, source.read(name))
        return buffer.getvalue()

    def test_a_member_exceeding_the_uncompressed_size_cap_is_rejected(self) -> None:
        bomb_bytes = self._build_zip_bomb_xlsx()

        with self.assertRaises(ExcelTooLargeError):
            read_excel_rows(bomb_bytes)

    def test_the_crafted_fixture_is_actually_tiny_confirming_a_real_zip_bomb_pattern(self) -> None:
        bomb_bytes = self._build_zip_bomb_xlsx()

        # The whole crafted file is small on the wire despite claiming a
        # >100MB member once decompressed — confirms this test actually
        # exercises the "small compressed, huge uncompressed" pattern,
        # not just a large file that happens to exceed the cap anyway.
        self.assertLess(len(bomb_bytes), 1024 * 1024)

    def test_a_normal_sized_file_is_unaffected_by_the_cap(self) -> None:
        normal_bytes = build_xlsx([["ID", "Name"], [1, "Alpha"], [2, "Beta"]])

        rows = read_excel_rows(normal_bytes)  # must not raise

        self.assertEqual(len(rows), 2)


if __name__ == "__main__":
    unittest.main()
