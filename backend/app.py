"""Minimal stdlib-only HTTP server standing in for the future FastAPI app.

DEVIATION (T1, see /DEVIATIONS.md): FastAPI and uvicorn are unavailable
in this environment — there is no network access to install them from
PyPI. This module implements just enough of an HTTP server using only
Python's standard library (``http.server``) to satisfy the API tickets'
acceptance criteria: routing by method+path, query-string parsing, and
raw POST bodies (T10 needs a multipart file upload).

Route *behavior* lives in ``backend/api/routes.py`` and is framework
agnostic — handlers take a single `Request` and return
`(status_code, dict)` — so migrating to FastAPI later means replacing
this file's dispatch loop and decorating the existing handler functions
with `@app.get(...)`/`@app.post(...)`, not rewriting their bodies.

T10 addition: routes that touch storage (T9) need to know which `data_dir`
to use, so tests can point at a temporary directory instead of the real
project `data/` folder. Since `BaseHTTPRequestHandler` instances are
constructed per-request by the stdlib server (no constructor hook for
extra kwargs), the standard approach is used: the server instance itself
(`self.server`) carries `data_dir`, and each request's `Request` picks it
up from there.
"""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from backend.api.http_types import RawResponse
from backend.api.routes import ROUTES

# Resource-exhaustion guard (code review follow-up, Priority 3.8): 20 MB
# is generous for an .xlsx export at this app's scale (SPEC.md: ~24
# months of one sports centre's subscription history — realistically a
# few MB at most), while bounding worst-case per-request memory use.
MAX_REQUEST_BODY_BYTES = 20 * 1024 * 1024


@dataclass
class Request:
    """Everything a route handler needs, independent of the HTTP transport.

    `headers` keys are normalized to lowercase. HTTP header names are
    case-insensitive per RFC 7230, but different clients send different
    casing in practice (curl sends `Content-Type`; Node's `fetch`/undici
    sends `content-type`) — a plain case-sensitive dict lookup against
    one specific casing silently breaks for the other. Look headers up
    with a lowercase key, e.g. `request.headers.get("content-type")`.
    """

    method: str
    path: str
    query: dict[str, str] = field(default_factory=dict)
    headers: dict[str, str] = field(default_factory=dict)
    body: bytes = b""
    data_dir: Path | str | None = None
    today: dt.date | None = None


def _json_default(value: object) -> str:
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


class Server(ThreadingHTTPServer):
    """Same as ThreadingHTTPServer, plus a `data_dir`/`today` every request can read.

    `today` exists purely for tests: production traffic leaves it unset,
    and route handlers fall back to `datetime.date.today()`. Without
    this, integration tests would be date-dependent — a test asserting
    a row is `"due_this_month"` would silently start failing on the 1st
    of the next month.
    """

    def __init__(
        self, *args, data_dir: Path | str | None = None, today: dt.date | None = None, **kwargs
    ) -> None:
        super().__init__(*args, **kwargs)
        self.data_dir = data_dir
        self.today = today


class RequestHandler(BaseHTTPRequestHandler):
    """Parses the request into a `Request` and dispatches via ROUTES."""

    def _build_request(self, method: str, body: bytes) -> Request:
        split = urlsplit(self.path)
        query = {key: value for key, value in parse_qsl(split.query)}
        headers = {key.lower(): value for key, value in self.headers.items()}
        data_dir = getattr(self.server, "data_dir", None)
        today = getattr(self.server, "today", None)
        return Request(
            method=method, path=split.path, query=query, headers=headers,
            body=body, data_dir=data_dir, today=today,
        )

    def _dispatch(self, method: str, body: bytes = b"") -> None:
        request = self._build_request(method, body)
        handler = ROUTES.get((method, request.path))
        if handler is None:
            self._send_json(404, {"detail": "Not Found"})
            return
        status, response_body = handler(request)
        if isinstance(response_body, RawResponse):
            self._send_raw(status, response_body)
        else:
            self._send_json(status, response_body)

    def _send_raw(self, status: int, response: RawResponse) -> None:
        self.send_response(status)
        self.send_header("Content-Type", response.content_type)
        self.send_header("Content-Length", str(len(response.body)))
        for key, value in response.headers.items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(response.body)

    def _send_json(self, status: int, body: dict) -> None:
        payload = json.dumps(body, default=_json_default).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:  # noqa: N802 - stdlib-mandated method name
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        # SECURITY/ROBUSTNESS FIX (code review follow-up): a missing or
        # non-numeric Content-Length used to crash `int(...)` uncaught,
        # dropping the connection instead of returning a clean error.
        try:
            content_length = int(self.headers.get("Content-Length", 0))
        except (TypeError, ValueError):
            self._send_json(400, {"detail": "Invalid or missing Content-Length header"})
            return
        if content_length < 0:
            self._send_json(400, {"detail": "Invalid Content-Length header"})
            return

        # Resource-exhaustion guard: reject an oversized body before
        # reading any of it into memory, rather than unboundedly
        # buffering whatever a client claims to be sending.
        if content_length > MAX_REQUEST_BODY_BYTES:
            self._send_json(
                413,
                {"detail": f"Request body too large (max {MAX_REQUEST_BODY_BYTES} bytes)"},
            )
            return

        body = self.rfile.read(content_length) if content_length else b""
        self._dispatch("POST", body)

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        # Silence default request logging so test/CI output stays clean.
        pass


def create_server(
    host: str = "127.0.0.1",
    port: int = 8000,
    data_dir: Path | str | None = None,
    today: dt.date | None = None,
) -> Server:
    """Build (but do not start) the server. `port=0` picks a free port."""
    return Server((host, port), RequestHandler, data_dir=data_dir, today=today)


def run(host: str = "127.0.0.1", port: int = 8000) -> None:
    server = create_server(host, port)
    actual_port = server.server_address[1]
    print(
        f"Backend serving on http://{host}:{actual_port} "
        "(stdlib http.server stand-in for FastAPI/uvicorn — see DEVIATIONS.md)"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run()

