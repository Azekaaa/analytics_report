"""Tests for `backend.local.run` — the local CLI entry point that
replaced the HTTP server.
"""

from __future__ import annotations

import datetime as dt
import tempfile
import unittest
from pathlib import Path

from backend.api.pipeline import ColumnValidationError, CorruptUploadError
from backend.local.run import (
    InputFileNotFoundError,
    format_input_not_found_message,
    generate_dashboard,
    main,
    resolve_input_path,
)
from backend.storage.upload_store import load_latest_upload, load_previous_upload
from backend.tests.fixtures.xlsx_builder import build_xlsx

_HEADERS = [
    "ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
    "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й",
]
_TODAY = dt.date(2024, 3, 15)


def _valid_xlsx_bytes(student_name: str = "A", manager: str = "Mgr1") -> bytes:
    rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             student_name, "Coach1", "Yoga", manager]]
    return build_xlsx([_HEADERS, *rows])


class ResolveInputPathTest(unittest.TestCase):
    def test_no_cli_arg_and_no_default_file_raises_not_found_not_explicit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            default_path = Path(tmp_dir) / "data" / "input.xlsx"

            with self.assertRaises(InputFileNotFoundError) as ctx:
                resolve_input_path(None, default_input_path=default_path)

            self.assertEqual(ctx.exception.was_explicit, False)
            self.assertEqual(ctx.exception.path, default_path)

    def test_no_cli_arg_but_default_file_exists_returns_it(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            default_path = Path(tmp_dir) / "data" / "input.xlsx"
            default_path.parent.mkdir(parents=True)
            default_path.write_bytes(b"placeholder")

            result = resolve_input_path(None, default_input_path=default_path)

            self.assertEqual(result, default_path)

    def test_explicit_nonexistent_path_raises_not_found_as_explicit(self) -> None:
        with self.assertRaises(InputFileNotFoundError) as ctx:
            resolve_input_path("/nonexistent/path/to/file.xlsx")

        self.assertEqual(ctx.exception.was_explicit, True)

    def test_explicit_existing_path_is_returned(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            explicit_path = Path(tmp_dir) / "custom.xlsx"
            explicit_path.write_bytes(b"placeholder")

            result = resolve_input_path(str(explicit_path))

            self.assertEqual(result, explicit_path)

    def test_relative_explicit_path_resolves_against_cwd(self) -> None:
        # Not exhaustively testable without changing cwd mid-suite, but
        # confirm a bare relative filename in the current directory
        # resolves correctly (the common case: `run.bat myfile.xlsx`
        # run from the folder containing myfile.xlsx).
        with tempfile.TemporaryDirectory() as tmp_dir:
            import os

            original_cwd = os.getcwd()
            try:
                os.chdir(tmp_dir)
                Path("relative.xlsx").write_bytes(b"placeholder")
                result = resolve_input_path("relative.xlsx")
                self.assertTrue(result.is_absolute())
                self.assertTrue(result.exists())
            finally:
                os.chdir(original_cwd)


class FormatInputNotFoundMessageTest(unittest.TestCase):
    def test_explicit_path_message_mentions_the_given_path_and_suggests_checking_it(self) -> None:
        error = InputFileNotFoundError(Path("/some/path.xlsx"), was_explicit=True)

        message = format_input_not_found_message(error)

        self.assertIn("/some/path.xlsx", message)
        self.assertIn("Check the path", message)

    def test_default_path_message_explains_where_to_put_the_file(self) -> None:
        error = InputFileNotFoundError(Path("/project/data/input.xlsx"), was_explicit=False)

        message = format_input_not_found_message(error)

        self.assertIn("/project/data/input.xlsx", message)
        self.assertIn("Place your .xlsx export", message)
        self.assertIn("explicit path", message)


class GenerateDashboardTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)

    def tearDown(self) -> None:
        self._tmp_dir_ctx.cleanup()

    def _write_input(self, xlsx_bytes: bytes, name: str = "input.xlsx") -> Path:
        input_path = self.data_dir / name
        input_path.write_bytes(xlsx_bytes)
        return input_path

    def test_valid_file_generates_an_html_file_with_expected_content(self) -> None:
        input_path = self._write_input(_valid_xlsx_bytes(student_name="Test Member"))

        output_path = generate_dashboard(input_path, today=_TODAY, data_dir=self.data_dir)

        self.assertTrue(output_path.exists())
        html = output_path.read_text(encoding="utf-8")
        self.assertIn("Test Member", html)
        self.assertIn("<!doctype html>", html.lower())

    def test_corrupt_file_raises_and_does_not_touch_storage(self) -> None:
        input_path = self._write_input(b"not a valid zip file", name="corrupt.xlsx")

        with self.assertRaises(CorruptUploadError):
            generate_dashboard(input_path, today=_TODAY, data_dir=self.data_dir)

        self.assertIsNone(load_latest_upload(data_dir=self.data_dir))

    def test_missing_columns_raises_and_does_not_touch_storage(self) -> None:
        headers_missing_end_date = _HEADERS[:5] + _HEADERS[6:]
        rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), "A", "Coach1", "Yoga", "Mgr1"]]
        input_path = self._write_input(build_xlsx([headers_missing_end_date, *rows]), name="badcols.xlsx")

        with self.assertRaises(ColumnValidationError):
            generate_dashboard(input_path, today=_TODAY, data_dir=self.data_dir)

        self.assertIsNone(load_latest_upload(data_dir=self.data_dir))

    def test_first_run_has_no_previous_comparison(self) -> None:
        input_path = self._write_input(_valid_xlsx_bytes())

        output_path = generate_dashboard(input_path, today=_TODAY, data_dir=self.data_dir)

        html = output_path.read_text(encoding="utf-8")
        self.assertIn('"comparison_available": false', html)

    def test_second_run_rotates_storage_and_enables_comparison(self) -> None:
        # Day 1: a subscription that's overdue.
        day1_rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                      "Member One", "Coach1", "Yoga", "Mgr1"]]
        input_path_1 = self._write_input(build_xlsx([_HEADERS, *day1_rows]), name="day1.xlsx")
        generate_dashboard(input_path_1, today=dt.date(2024, 2, 4), data_dir=self.data_dir)

        self.assertIsNotNone(load_latest_upload(data_dir=self.data_dir))
        self.assertIsNone(load_previous_upload(data_dir=self.data_dir))

        # Day 2: same member renews (new row/id), within the grace window.
        day2_rows = [
            [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member One", "Coach1", "Yoga", "Mgr1"],
            [2, 101, "C1", dt.date(2024, 2, 3), dt.date(2024, 2, 3), dt.date(2024, 3, 3),
             "Member One", "Coach1", "Yoga", "Mgr1"],
        ]
        input_path_2 = self._write_input(build_xlsx([_HEADERS, *day2_rows]), name="day2.xlsx")
        output_path = generate_dashboard(input_path_2, today=dt.date(2024, 2, 4), data_dir=self.data_dir)

        # latest.xlsx is now day2's bytes; previous.xlsx is day1's.
        self.assertEqual(load_latest_upload(data_dir=self.data_dir), input_path_2.read_bytes())
        self.assertEqual(load_previous_upload(data_dir=self.data_dir), input_path_1.read_bytes())

        html = output_path.read_text(encoding="utf-8")
        self.assertIn('"comparison_available": true', html)
        self.assertIn("Member One", html)

    def test_a_third_run_with_a_corrupt_file_does_not_disturb_existing_storage(self) -> None:
        input_path_1 = self._write_input(_valid_xlsx_bytes(), name="good.xlsx")
        generate_dashboard(input_path_1, today=_TODAY, data_dir=self.data_dir)
        latest_before = load_latest_upload(data_dir=self.data_dir)

        bad_input_path = self._write_input(b"garbage", name="bad.xlsx")
        with self.assertRaises(CorruptUploadError):
            generate_dashboard(bad_input_path, today=_TODAY, data_dir=self.data_dir)

        self.assertEqual(load_latest_upload(data_dir=self.data_dir), latest_before)

    def test_a_valid_run_still_succeeds_after_a_prior_corrupt_run(self) -> None:
        # Full round-trip: a corrupt run must not leave the system in a
        # state where the NEXT, legitimate run also fails.
        bad_input_path = self._write_input(b"garbage, not a zip", name="bad.xlsx")
        with self.assertRaises(CorruptUploadError):
            generate_dashboard(bad_input_path, today=_TODAY, data_dir=self.data_dir)

        good_input_path = self._write_input(_valid_xlsx_bytes(student_name="Recovered"), name="good.xlsx")
        output_path = generate_dashboard(good_input_path, today=_TODAY, data_dir=self.data_dir)

        self.assertIn("Recovered", output_path.read_text(encoding="utf-8"))

    def test_a_corrupted_stored_previous_file_degrades_delta_instead_of_crashing(self) -> None:
        # Simulate a corrupted data/latest.xlsx already on disk (e.g.
        # from a prior disk issue) — this run's "previous" baseline.
        (self.data_dir / "latest.xlsx").write_bytes(b"corrupted, not a valid zip")

        input_path = self._write_input(_valid_xlsx_bytes(student_name="New Upload"))
        output_path = generate_dashboard(input_path, today=_TODAY, data_dir=self.data_dir)

        html = output_path.read_text(encoding="utf-8")
        self.assertIn('"comparison_available": false', html)
        self.assertIn("New Upload", html)
        # And the corrupted file has now been correctly rotated out —
        # this run's valid input is the new latest.xlsx.
        self.assertEqual(load_latest_upload(data_dir=self.data_dir), input_path.read_bytes())


class MainTest(unittest.TestCase):
    """Exercises `main()` end-to-end, including its error-message
    printing — the actual `run.py`/`run.bat` user experience.
    """

    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)

    def tearDown(self) -> None:
        self._tmp_dir_ctx.cleanup()

    def test_main_with_missing_default_input_returns_1_without_raising(self) -> None:
        import backend.local.run as run_module

        original_default = run_module.DEFAULT_INPUT_PATH
        original_data_dir = run_module.DATA_DIR
        try:
            run_module.DEFAULT_INPUT_PATH = self.data_dir / "input.xlsx"
            run_module.DATA_DIR = self.data_dir
            exit_code = main([])
            self.assertEqual(exit_code, 1)
        finally:
            run_module.DEFAULT_INPUT_PATH = original_default
            run_module.DATA_DIR = original_data_dir

    def test_main_with_explicit_valid_path_returns_0_and_writes_html(self) -> None:
        import backend.local.run as run_module

        input_path = self.data_dir / "custom.xlsx"
        input_path.write_bytes(_valid_xlsx_bytes())

        original_data_dir = run_module.DATA_DIR
        original_open = run_module.webbrowser.open
        opened_urls = []
        try:
            run_module.DATA_DIR = self.data_dir
            run_module.webbrowser.open = lambda url: opened_urls.append(url)

            exit_code = main([str(input_path)])

            self.assertEqual(exit_code, 0)
            self.assertTrue((self.data_dir / "dashboard.html").exists())
            self.assertEqual(len(opened_urls), 1)
            self.assertTrue(opened_urls[0].startswith("file://"))
        finally:
            run_module.DATA_DIR = original_data_dir
            run_module.webbrowser.open = original_open

    def test_main_with_corrupt_explicit_file_returns_1(self) -> None:
        import backend.local.run as run_module

        input_path = self.data_dir / "corrupt.xlsx"
        input_path.write_bytes(b"not a zip")

        original_data_dir = run_module.DATA_DIR
        try:
            run_module.DATA_DIR = self.data_dir
            exit_code = main([str(input_path)])
            self.assertEqual(exit_code, 1)
        finally:
            run_module.DATA_DIR = original_data_dir


if __name__ == "__main__":
    unittest.main()
