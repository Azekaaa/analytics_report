"""Tests for `backend.api.multipart.parse_multipart_file`."""

from __future__ import annotations

import unittest

from backend.api.multipart import extract_boundary, parse_multipart_file


def _build_multipart_body(boundary: str, filename: str, file_bytes: bytes) -> bytes:
    parts = [
        f"--{boundary}\r\n".encode(),
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'.encode(),
        b"Content-Type: application/octet-stream\r\n\r\n",
        file_bytes,
        b"\r\n",
        f"--{boundary}--\r\n".encode(),
    ]
    return b"".join(parts)


class ExtractBoundaryTest(unittest.TestCase):
    def test_extracts_boundary_from_content_type(self) -> None:
        self.assertEqual(
            extract_boundary("multipart/form-data; boundary=----WebKitBoundaryXYZ"),
            b"----WebKitBoundaryXYZ",
        )

    def test_returns_none_when_no_boundary_present(self) -> None:
        self.assertIsNone(extract_boundary("application/json"))
        self.assertIsNone(extract_boundary(""))


class ParseMultipartFileTest(unittest.TestCase):
    def test_extracts_file_bytes_from_a_simple_body(self) -> None:
        body = _build_multipart_body("BOUNDARY123", "sample.xlsx", b"fake-xlsx-bytes")

        result = parse_multipart_file(
            "multipart/form-data; boundary=BOUNDARY123", body
        )

        self.assertEqual(result, b"fake-xlsx-bytes")

    def test_extracts_binary_file_content_containing_crlf_like_bytes(self) -> None:
        # A real .xlsx (a zip) is arbitrary binary; make sure we don't
        # corrupt it by naively stripping bytes that happen to look like
        # line endings.
        binary_content = bytes(range(256)) * 4
        body = _build_multipart_body("BOUNDARY123", "sample.xlsx", binary_content)

        result = parse_multipart_file("multipart/form-data; boundary=BOUNDARY123", body)

        self.assertEqual(result, binary_content)

    def test_returns_none_when_content_type_has_no_boundary(self) -> None:
        self.assertIsNone(parse_multipart_file("application/json", b"{}"))

    def test_returns_none_when_no_file_part_present(self) -> None:
        boundary = "BOUNDARY123"
        body = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="manager"\r\n\r\n'
            "Mgr1\r\n"
            f"--{boundary}--\r\n"
        ).encode()

        result = parse_multipart_file(f"multipart/form-data; boundary={boundary}", body)

        self.assertIsNone(result)

    def test_picks_the_file_part_even_when_a_non_file_field_precedes_it(self) -> None:
        boundary = "BOUNDARY123"
        body = (
            f"--{boundary}\r\n".encode()
            + b'Content-Disposition: form-data; name="note"\r\n\r\n'
            + b"hello\r\n"
            + f"--{boundary}\r\n".encode()
            + b'Content-Disposition: form-data; name="file"; filename="a.xlsx"\r\n\r\n'
            + b"file-content"
            + b"\r\n"
            + f"--{boundary}--\r\n".encode()
        )

        result = parse_multipart_file(f"multipart/form-data; boundary={boundary}", body)

        self.assertEqual(result, b"file-content")


if __name__ == "__main__":
    unittest.main()
