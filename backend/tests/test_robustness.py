"""Robustness regression tests — code review follow-up (Priority 1.2).

Before this fix, an unhandled exception anywhere in the upload pipeline
(a corrupt/non-.xlsx file, a malformed `Content-Length` header) crashed
the connection instead of returning a clean HTTP response — confirmed
via a live server returning `RemoteDisconnected` to the client. These
tests exercise the real HTTP layer (not just the pipeline functions
directly, which `test_pipeline.py` already covers) to confirm the fix
holds at the level a real client actually observes.
"""

from __future__ import annotations

import datetime as dt
import http.client
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from backend.app import create_server
from backend.storage.upload_store import save_current_upload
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


def _valid_xlsx_bytes() -> bytes:
    rows = [[1, 100, "C1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "A", "Coach1", "Yoga", "Mgr1"]]
    return build_xlsx([_HEADERS, *rows])


class RobustnessTest(unittest.TestCase):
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

    def _post_upload_raw(self, xlsx_bytes: bytes) -> tuple[int, dict]:
        boundary = "----RobustnessBoundary"
        body = _multipart_body(boundary, "sample.xlsx", xlsx_bytes)
        request = urllib.request.Request(
            self._url("/upload"),
            data=body,
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read().decode("utf-8"))

    # --- corrupt / non-.xlsx upload -----------------------------------------

    def test_corrupt_non_zip_upload_returns_clean_400_not_a_crash(self) -> None:
        status, body = self._post_upload_raw(b"this is not a zip file, just garbage bytes")

        self.assertEqual(status, 400)
        self.assertIn("could not be read", body["detail"].lower())

    def test_empty_file_upload_returns_clean_400_not_a_crash(self) -> None:
        status, body = self._post_upload_raw(b"")

        self.assertEqual(status, 400)
        self.assertIn("detail", body)

    def test_server_stays_alive_and_healthy_after_a_corrupt_upload(self) -> None:
        self._post_upload_raw(b"garbage bytes, not a zip")

        with urllib.request.urlopen(self._url("/health"), timeout=5) as response:
            self.assertEqual(response.status, 200)

    def test_valid_upload_still_works_after_a_prior_corrupt_upload(self) -> None:
        self._post_upload_raw(b"garbage bytes, not a zip")

        status, body = self._post_upload_raw(_valid_xlsx_bytes())

        self.assertEqual(status, 200)
        self.assertIn("kpis", body)

    # --- malformed Content-Length --------------------------------------------

    def test_malformed_content_length_header_returns_clean_400_not_a_crash(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.putrequest("POST", "/upload")
            conn.putheader("Content-Type", "multipart/form-data; boundary=X")
            conn.putheader("Content-Length", "not-a-number")
            conn.endheaders()
            response = conn.getresponse()
            self.assertEqual(response.status, 400)
            body = json.loads(response.read().decode("utf-8"))
            self.assertIn("Content-Length", body["detail"])
        finally:
            conn.close()

        # Server must still be reachable afterward.
        with urllib.request.urlopen(self._url("/health"), timeout=5) as response:
            self.assertEqual(response.status, 200)

    # --- oversized upload ------------------------------------------------------

    def test_oversized_upload_is_rejected_cleanly_with_413(self) -> None:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            oversized_length = 21 * 1024 * 1024  # over the 20MB cap
            conn.putrequest("POST", "/upload")
            conn.putheader("Content-Type", "multipart/form-data; boundary=X")
            conn.putheader("Content-Length", str(oversized_length))
            conn.endheaders()
            # Deliberately do NOT send oversized_length bytes — the server
            # must reject based on the header alone, before reading the body.
            response = conn.getresponse()
            self.assertEqual(response.status, 413)
        finally:
            conn.close()

    # --- corrupted stored files (GET /dashboard, GET /at-risk/export) -------

    def test_dashboard_with_corrupted_stored_latest_file_returns_clean_500(self) -> None:
        save_current_upload(b"corrupted, not a valid zip", data_dir=self.data_dir)

        try:
            with urllib.request.urlopen(self._url("/dashboard"), timeout=5) as response:
                self.fail(f"expected an HTTPError, got status {response.status}")
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 500)
            body = json.loads(error.read().decode("utf-8"))
            self.assertIn("detail", body)

    def test_export_with_corrupted_stored_latest_file_returns_clean_500(self) -> None:
        save_current_upload(b"corrupted, not a valid zip", data_dir=self.data_dir)

        try:
            with urllib.request.urlopen(self._url("/at-risk/export"), timeout=5) as response:
                self.fail(f"expected an HTTPError, got status {response.status}")
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 500)

    def test_server_stays_alive_after_dashboard_hits_a_corrupted_stored_file(self) -> None:
        save_current_upload(b"corrupted, not a valid zip", data_dir=self.data_dir)
        try:
            urllib.request.urlopen(self._url("/dashboard"), timeout=5)
        except urllib.error.HTTPError:
            pass

        with urllib.request.urlopen(self._url("/health"), timeout=5) as response:
            self.assertEqual(response.status, 200)

    # --- corrupted previous file degrades gracefully rather than failing ----

    def test_corrupted_previous_file_does_not_break_a_new_valid_upload(self) -> None:
        # Simulate a corrupted "yesterday" file already on disk as
        # latest.xlsx (which the next upload will read as "previous").
        save_current_upload(b"corrupted, not a valid zip", data_dir=self.data_dir)

        status, body = self._post_upload_raw(_valid_xlsx_bytes())

        self.assertEqual(status, 200)
        self.assertIn("kpis", body)
        # No usable previous data -> no comparison, not a crash and not
        # a fabricated delta.
        self.assertFalse(body["delta"]["comparison_available"])


if __name__ == "__main__":
    unittest.main()
