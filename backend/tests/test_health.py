"""Tests for the /health endpoint.

DEVIATION (T1, see /DEVIATIONS.md): uses Python's built-in `unittest`
instead of pytest, which isn't installable in this sandbox. Spins the
stdlib server up on an ephemeral loopback port (127.0.0.1, port 0) so no
external network access is required.
"""

from __future__ import annotations

import json
import threading
import unittest
import urllib.error
import urllib.request

from backend.app import create_server


class HealthEndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = create_server(port=0)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def _url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def test_health_returns_200_and_expected_body(self) -> None:
        with urllib.request.urlopen(self._url("/health"), timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get("Content-Type"), "application/json")
            body = json.loads(response.read().decode("utf-8"))
        self.assertEqual(body, {"status": "ok"})

    def test_unknown_route_returns_404(self) -> None:
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(self._url("/nonexistent"), timeout=5)
        self.assertEqual(ctx.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
