"""Integration tests for `POST /upload` and `GET /dashboard` — T10.

Spins the real stdlib server up on an ephemeral loopback port (as T1's
`test_health.py` does), with an injected `data_dir` (temp directory) and
`today` (fixed date) so these tests are hermetic and deterministic —
they never touch the real project `data/` folder or depend on the
actual current date.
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


class UploadDashboardEndpointsTest(unittest.TestCase):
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

    def _post_upload(self, xlsx_bytes: bytes, query: str = "") -> tuple[int, dict]:
        boundary = "----TestBoundary123"
        body = _multipart_body(boundary, "sample.xlsx", xlsx_bytes)
        request = urllib.request.Request(
            self._url(f"/upload{query}"),
            data=body,
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def _get(self, path: str) -> tuple[int, dict]:
        try:
            with urllib.request.urlopen(self._url(path), timeout=5) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    def _valid_xlsx(self, rows: list[list]) -> bytes:
        return build_xlsx([_HEADERS, *rows])

    # --- /upload -----------------------------------------------------

    def test_valid_upload_returns_200_with_full_payload_shape(self) -> None:
        xlsx_bytes = self._valid_xlsx(
            [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
              dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"]]
        )

        status, body = self._post_upload(xlsx_bytes)

        self.assertEqual(status, 200)
        self.assertEqual(
            set(body.keys()), {"kpis", "trends", "breakdowns", "at_risk", "delta", "cleaning_report"}
        )
        self.assertIn("revenue_available", body["kpis"])
        self.assertFalse(body["kpis"]["revenue_available"])  # no Amount column in this fixture

    def test_upload_missing_required_column_returns_422_with_missing_columns(self) -> None:
        headers_missing_end_date = _HEADERS[:5] + _HEADERS[6:]
        xlsx_bytes = build_xlsx(
            [headers_missing_end_date,
             [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), "A", "Coach1", "Yoga", "Mgr1"]]
        )

        status, body = self._post_upload(xlsx_bytes)

        self.assertEqual(status, 422)
        self.assertIn("Дата окончания", body["missing_columns"])

    def test_filter_query_params_narrow_upload_response(self) -> None:
        xlsx_bytes = self._valid_xlsx(
            [
                [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                 "A", "Coach1", "Yoga", "Mgr1"],
                [2, 101, "C2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                 "B", "Coach2", "Swim", "Mgr2"],
            ]
        )

        status, body = self._post_upload(xlsx_bytes, query="?manager=Mgr1")

        self.assertEqual(status, 200)
        self.assertEqual(len(body["at_risk"]), 1)
        self.assertEqual(body["at_risk"][0]["manager"], "Mgr1")

    # --- /dashboard ----------------------------------------------------

    def test_dashboard_with_no_prior_upload_returns_distinct_empty_state(self) -> None:
        status, body = self._get("/dashboard")

        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "empty")

    def test_dashboard_after_upload_returns_matching_data_without_resending_file(self) -> None:
        xlsx_bytes = self._valid_xlsx(
            [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
              dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"]]
        )
        upload_status, upload_body = self._post_upload(xlsx_bytes)
        self.assertEqual(upload_status, 200)

        dashboard_status, dashboard_body = self._get("/dashboard")

        self.assertEqual(dashboard_status, 200)
        self.assertEqual(dashboard_body["kpis"], upload_body["kpis"])
        self.assertEqual(dashboard_body["at_risk"], upload_body["at_risk"])

    def test_dashboard_filter_query_params_narrow_response(self) -> None:
        xlsx_bytes = self._valid_xlsx(
            [
                [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                 "A", "Coach1", "Yoga", "Mgr1"],
                [2, 101, "C2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
                 "B", "Coach2", "Swim", "Mgr2"],
            ]
        )
        self._post_upload(xlsx_bytes)

        status, body = self._get("/dashboard?discipline=Swim")

        self.assertEqual(status, 200)
        self.assertEqual(len(body["at_risk"]), 1)
        self.assertEqual(body["at_risk"][0]["discipline"], "Swim")

    # --- day-over-day delta across two uploads --------------------------

    def test_second_upload_produces_a_real_delta_against_the_first(self) -> None:
        day1_bytes = self._valid_xlsx(
            [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
              dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"]]
        )
        status1, body1 = self._post_upload(day1_bytes)
        self.assertEqual(status1, 200)
        self.assertFalse(body1["delta"]["comparison_available"])

        # Day 2: the same subscription renews in time (new row/id, per
        # SPEC.md §2), landing within the 7-day grace window of end_date.
        day2_bytes = self._valid_xlsx(
            [
                [1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1),
                 dt.date(2024, 1, 31), "A", "Coach1", "Yoga", "Mgr1"],
                [2, 101, "C1", dt.date(2024, 2, 3), dt.date(2024, 2, 3),
                 dt.date(2024, 3, 3), "A", "Coach1", "Yoga", "Mgr1"],
            ]
        )
        status2, body2 = self._post_upload(day2_bytes)

        self.assertEqual(status2, 200)
        self.assertTrue(body2["delta"]["comparison_available"])
        self.assertEqual([m["id"] for m in body2["delta"]["newly_renewed"]], [1])


if __name__ == "__main__":
    unittest.main()
