"""Minimal `multipart/form-data` parsing — supporting code for T10.

DEVIATION-adjacent (not a package-availability issue, but the same
sandbox constraint applies): a real FastAPI app gets multipart parsing
for free via `python-multipart`. There's no network access to install
that either, so this hand-rolls just enough of RFC 7578 to extract a
single uploaded file's bytes from a request body — not a general
multipart implementation (no nested parts, no non-file fields beyond
what's needed to find the file part).
"""

from __future__ import annotations

import re

_BOUNDARY_RE = re.compile(r'boundary="?([^";]+)"?')


def extract_boundary(content_type: str) -> bytes | None:
    match = _BOUNDARY_RE.search(content_type or "")
    if not match:
        return None
    return match.group(1).encode("ascii")


def parse_multipart_file(content_type: str, body: bytes) -> bytes | None:
    """Return the bytes of the first file part in a multipart body.

    Returns `None` if `content_type` has no boundary, or no part in the
    body looks like a file upload (its headers include `filename=`).
    """
    boundary = extract_boundary(content_type)
    if boundary is None:
        return None

    delimiter = b"--" + boundary
    for raw_part in body.split(delimiter):
        part = raw_part.strip(b"\r\n")
        if not part or part in (b"--", b""):
            continue

        header_blob, separator, content = part.partition(b"\r\n\r\n")
        if not separator:
            continue
        if b"filename=" not in header_blob:
            continue  # a non-file form field, not what we're looking for

        return content[:-2] if content.endswith(b"\r\n") else content

    return None
