"""Tests for `backend.storage.upload_store`.

Uses a temporary directory via the `data_dir` parameter on every call
so these tests never touch the project's real `data/` folder.
"""

from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path

from backend.storage.upload_store import (
    load_latest_upload,
    load_previous_upload,
    promote_current_to_previous,
    record_new_upload,
    save_current_upload,
)


class UploadStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)

    def tearDown(self) -> None:
        self._tmp_dir_ctx.cleanup()

    def test_promote_is_a_noop_when_no_latest_file_exists(self) -> None:
        promote_current_to_previous(data_dir=self.data_dir)  # must not raise

        self.assertIsNone(load_previous_upload(data_dir=self.data_dir))

    def test_save_then_promote_moves_latest_to_previous(self) -> None:
        save_current_upload(b"first-upload", data_dir=self.data_dir)

        promote_current_to_previous(data_dir=self.data_dir)

        self.assertEqual(load_previous_upload(data_dir=self.data_dir), b"first-upload")
        self.assertFalse((self.data_dir / "latest.xlsx").exists())

    def test_second_upload_moves_prior_latest_to_previous_before_saving_new(self) -> None:
        record_new_upload(b"first-upload", data_dir=self.data_dir)
        record_new_upload(b"second-upload", data_dir=self.data_dir)

        self.assertEqual((self.data_dir / "latest.xlsx").read_bytes(), b"second-upload")
        self.assertEqual(load_previous_upload(data_dir=self.data_dir), b"first-upload")

    def test_third_upload_correctly_rotates_again(self) -> None:
        record_new_upload(b"first-upload", data_dir=self.data_dir)
        record_new_upload(b"second-upload", data_dir=self.data_dir)
        record_new_upload(b"third-upload", data_dir=self.data_dir)

        self.assertEqual((self.data_dir / "latest.xlsx").read_bytes(), b"third-upload")
        self.assertEqual(load_previous_upload(data_dir=self.data_dir), b"second-upload")

    def test_save_current_upload_creates_data_dir_if_missing(self) -> None:
        nested_dir = self.data_dir / "nested" / "path"

        save_current_upload(b"content", data_dir=nested_dir)

        self.assertEqual((nested_dir / "latest.xlsx").read_bytes(), b"content")

    def test_load_latest_upload_returns_none_when_no_upload_exists(self) -> None:
        self.assertIsNone(load_latest_upload(data_dir=self.data_dir))

    def test_load_latest_upload_returns_current_latest_bytes(self) -> None:
        save_current_upload(b"current-content", data_dir=self.data_dir)

        self.assertEqual(load_latest_upload(data_dir=self.data_dir), b"current-content")

    def test_load_latest_upload_reflects_rotation(self) -> None:
        record_new_upload(b"first-upload", data_dir=self.data_dir)
        record_new_upload(b"second-upload", data_dir=self.data_dir)

        self.assertEqual(load_latest_upload(data_dir=self.data_dir), b"second-upload")

    def test_no_leftover_temp_files_after_a_normal_save(self) -> None:
        save_current_upload(b"content", data_dir=self.data_dir)

        leftover_tmp_files = list(self.data_dir.glob(".*.tmp-*"))
        self.assertEqual(leftover_tmp_files, [])


class UploadStoreConcurrencyTest(unittest.TestCase):
    """CONCURRENCY FIX regression tests (code review follow-up, Priority
    3.7) — HISTORICAL CONTEXT: written when the application was an
    HTTP server on `ThreadingHTTPServer`, where concurrent uploads/reads
    were a real, frequent scenario. The application is now a local
    script (`backend/local/run.py`, one short-lived process per run —
    see `/DEVIATIONS.md`'s "Local-script migration" section), so this
    exact race is far less likely in normal use. Kept and still run:
    the underlying guarantee (no torn reads, no interleaved rotation)
    is harmless to keep and would still matter if `upload_store`'s
    functions were ever called concurrently by some other automation.
    """

    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)

    def tearDown(self) -> None:
        self._tmp_dir_ctx.cleanup()

    def test_many_concurrent_uploads_never_raise_and_leave_a_consistent_final_state(self) -> None:
        errors: list[Exception] = []
        num_threads = 20

        def upload(index: int) -> None:
            try:
                record_new_upload(f"upload-{index}".encode(), data_dir=self.data_dir)
            except Exception as error:  # pragma: no cover - failure path
                errors.append(error)

        threads = [threading.Thread(target=upload, args=(i,)) for i in range(num_threads)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)

        self.assertEqual(errors, [])

        # Whatever ended up as "latest"/"previous" must be one COMPLETE
        # upload's content — never a corrupted mix of two different ones.
        latest = load_latest_upload(data_dir=self.data_dir)
        self.assertIsNotNone(latest)
        self.assertRegex(latest.decode(), r"^upload-\d+$")

        previous = load_previous_upload(data_dir=self.data_dir)
        if previous is not None:
            self.assertRegex(previous.decode(), r"^upload-\d+$")

    def test_concurrent_reads_during_writes_never_observe_a_torn_file(self) -> None:
        record_new_upload(b"seed" * 1000, data_dir=self.data_dir)

        stop = threading.Event()
        torn_reads: list[int] = []
        big_payload_a = b"A" * 500_000
        big_payload_b = b"B" * 500_000

        def writer() -> None:
            for i in range(15):
                payload = big_payload_a if i % 2 == 0 else big_payload_b
                save_current_upload(payload, data_dir=self.data_dir)
            stop.set()

        def reader() -> None:
            while not stop.is_set():
                content = load_latest_upload(data_dir=self.data_dir)
                if content is None:
                    continue
                unique_bytes = set(content)
                is_valid = (
                    unique_bytes <= {ord("A")}
                    or unique_bytes <= {ord("B")}
                    or content == b"seed" * 1000
                )
                if not is_valid:
                    torn_reads.append(len(content))

        reader_threads = [threading.Thread(target=reader) for _ in range(4)]
        writer_thread = threading.Thread(target=writer)
        for thread in reader_threads:
            thread.start()
        writer_thread.start()
        writer_thread.join(timeout=20)
        stop.set()
        for thread in reader_threads:
            thread.join(timeout=5)

        self.assertEqual(torn_reads, [])


if __name__ == "__main__":
    unittest.main()
