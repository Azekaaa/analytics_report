"""Integration tests for `GET /at-risk/export` — T11.

Same hermetic pattern as T10's endpoint tests: real server on an
ephemeral port, injected `data_dir` (temp dir) and `today` (fixed date).
"""

from __future__ import annotations

import datetime as dt
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from backend.app import create_server
from backend.tests.fixtures.xlsx_builder import build_xlsx

_HEADERS = [
    "ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
    "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й",
]
_FIXED_TODAY = dt.date(2024, 3, 15)


def _multipart_body(boundary: str, filename: str, file_bytes: bytes) -> bytes:
    return (
        f"--{boundary}\r\n".encode()
        + f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'.encode()
        + b"Content-Type: application/octet-stream\r\n\r\n"
        + file_bytes
        + b"\r\n"
        + f"--{boundary}--\r\n".encode()
    )


class AtRiskExportEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)

        self.server = create_server(port=0, data_dir=self.data_dir, today=_FIXED_TODAY)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self._tmp_dir_ctx.cleanup()

    def _url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def _post_upload(self, xlsx_bytes: bytes) -> None:
        boundary = "----TestBoundary123"
        body = _multipart_body(boundary, "sample.xlsx", xlsx_bytes)
        request = urllib.request.Request(
            self._url("/upload"),
            data=body,
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        with urllib.request.urlopen(request, timeout=5) as response:
            json.loads(response.read().decode("utf-8"))

    def _get_csv(self, path: str) -> tuple[int, dict, bytes]:
        try:
            with urllib.request.urlopen(self._url(path), timeout=5) as response:
                return response.status, dict(response.headers.items()), response.read()
        except urllib.error.HTTPError as error:
            return error.code, dict(error.headers.items()), error.read()

    def test_export_with_no_upload_yet_returns_header_only_csv_not_an_error(self) -> None:
        status, headers, body = self._get_csv("/at-risk/export")

        self.assertEqual(status, 200)
        self.assertIn("text/csv", headers["Content-Type"])
        lines = body.decode("utf-8").strip().split("\r\n")
        self.assertEqual(len(lines), 1)
        self.assertEqual(
            lines[0], "Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status"
        )

    def test_export_returns_expected_columns_and_rows_for_a_fixture(self) -> None:
        self._post_upload(
            build_xlsx(
                [
                    _HEADERS,
                    [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                     "Иванов Иван", "Coach1", "Yoga", "Mgr1"],
                ]
            )
        )

        status, headers, body = self._get_csv("/at-risk/export")

        self.assertEqual(status, 200)
        self.assertIn("attachment", headers["Content-Disposition"])
        lines = body.decode("utf-8").strip().split("\r\n")
        self.assertEqual(len(lines), 2)
        self.assertIn("Иванов Иван", lines[1])
        self.assertIn("overdue_1mo", lines[1])

    def test_filters_narrow_the_exported_rows(self) -> None:
        self._post_upload(
            build_xlsx(
                [
                    _HEADERS,
                    [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                     "A", "Coach1", "Yoga", "Mgr1"],
                    [2, 101, "C2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                     "B", "Coach2", "Swim", "Mgr2"],
                ]
            )
        )

        status, _headers, body = self._get_csv("/at-risk/export?manager=Mgr1")

        self.assertEqual(status, 200)
        lines = body.decode("utf-8").strip().split("\r\n")
        self.assertEqual(len(lines), 2)  # header + Mgr1's row only
        self.assertTrue(lines[1].startswith("A,"))

    def test_no_matching_rows_after_upload_returns_header_only_csv(self) -> None:
        self._post_upload(
            build_xlsx(
                [
                    _HEADERS,
                    [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                     "A", "Coach1", "Yoga", "Mgr1"],
                ]
            )
        )

        status, _headers, body = self._get_csv("/at-risk/export?manager=NoSuchManager")

        self.assertEqual(status, 200)
        lines = body.decode("utf-8").strip().split("\r\n")
        self.assertEqual(len(lines), 1)


if __name__ == "__main__":
    unittest.main()
