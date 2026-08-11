"""Backend end-to-end test suite — T22.

Validates the full pipeline (upload -> parse -> clean -> cancellation ->
renewal -> status -> aggregate -> at-risk -> delta) against synthetic
`.xlsx` fixtures, via the real `/upload` HTTP endpoint on a live server
(same pattern as T10's/T11's integration tests), asserting the FULL
response payload against hand-computed expected values.

======================================================================
ASSUMPTIONS THIS SUITE DEPENDS ON (per SPEC.md §10 — provisional until
a real Bitrix export is available; each is a single named constant
elsewhere in the codebase, flagged there too):

  - `CLIENT_ID_COLUMN` (backend/parsing/schema.py) — exact raw column
    name/position for the member-identity join key is UNCONFIRMED.
    Every fixture below uses the literal string "Client ID" for it.
  - `STATUS_COLUMN` / `CANCELLATION_VALUE`
    (backend/domain/cancellation.py) — how a cancelled/refunded
    subscription is actually marked in a real export is UNCONFIRMED.
    Fixture 3 below uses a stub "Статус" column with value "Отказ".
  - `AMOUNT_COLUMN` (backend/parsing/schema.py) — whether revenue data
    exists in the real export AT ALL, and under what column name, is
    UNCONFIRMED. Fixtures 1/2/3/4 include a stub "Amount" column;
    fixture 5 deliberately omits it to test the `revenue_available:
    false` path.
  - The `.xlsx` reader (T2) has only been exercised against fixtures
    built by this project's own `xlsx_builder.py` (inline strings,
    specific style-index conventions) — never against a real Bitrix
    file. Real exports commonly use shared strings instead, which the
    reader supports, but that path is untested against real data.

None of this suite's assertions would need to change in *shape* if
these constants turn out wrong — only their literal values (the column
name strings used when building each fixture below) would need
updating once real data is available.
======================================================================
"""

from __future__ import annotations

import datetime as dt
import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

from backend.app import create_server
from backend.tests.fixtures.xlsx_builder import build_xlsx

TODAY = dt.date(2024, 3, 15)

# Column sets, matching backend/parsing/schema.py's REQUIRED_COLUMN_MAP
# plus the optional AMOUNT_COLUMN/STATUS_COLUMN stubs.
BASE_HEADERS = [
    "ID", "No", "Client ID", "Дата продажи", "Дата начала", "Дата окончания",
    "Обуч-ся", "Тренер", "Напр-ие", "Ответств-й",
]
HEADERS_WITH_AMOUNT = BASE_HEADERS + ["Amount"]
HEADERS_WITH_AMOUNT_AND_STATUS = HEADERS_WITH_AMOUNT + ["Статус"]


class EndToEndFixtureTest(unittest.TestCase):
    """Each test method spins its own server + temp data dir, so
    fixtures never interact with each other's "previous upload" state.
    """

    def setUp(self) -> None:
        self._tmp_dir_ctx = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp_dir_ctx.name)
        self.server = create_server(port=0, data_dir=self.data_dir, today=TODAY)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self._tmp_dir_ctx.cleanup()

    def _upload(self, xlsx_bytes: bytes) -> dict:
        boundary = "----E2EBoundary"
        body = (
            f"--{boundary}\r\n".encode()
            + b'Content-Disposition: form-data; name="file"; filename="sample.xlsx"\r\n'
            + b"Content-Type: application/octet-stream\r\n\r\n"
            + xlsx_bytes
            + b"\r\n"
            + f"--{boundary}--\r\n".encode()
        )
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/upload",
            data=body,
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            return json.loads(response.read().decode("utf-8"))

    # --- Fixture 1: normal renewal + concurrent/overlapping subscription --
    #
    # Client A: sub1 (Jan1-Jan31) renews via sub2 (Feb3-Mar3, within the
    # 7-day grace window) -> sub1 renewed; sub2 itself ends this month
    # (today = Mar15) -> due_this_month.
    # Client B: sub3 (Yoga, Jan1-Jan31) has a concurrent add-on, sub4
    # (Swim, Jan15-Feb15) — starting well before sub3's early-renewal
    # window opens (Jan31 - 14 = Jan17) — so sub4 must NOT be matched as
    # sub3's renewal (this is T6's overlap fix). Neither is renewed by
    # anything else, so both end up overdue.

    def test_fixture_normal_renewal_and_concurrent_overlap(self) -> None:
        rows = [
            [1, 100, "A", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member A", "Coach1", "Yoga", "Mgr1", 1000],
            [2, 101, "A", dt.date(2024, 2, 1), dt.date(2024, 2, 3), dt.date(2024, 3, 3),
             "Member A", "Coach1", "Yoga", "Mgr1", 1000],
            [3, 102, "B", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member B", "Coach2", "Yoga", "Mgr2", 800],
            [4, 103, "B", dt.date(2024, 1, 10), dt.date(2024, 1, 15), dt.date(2024, 2, 15),
             "Member B", "Coach2", "Swim", "Mgr2", 300],
        ]
        payload = self._upload(build_xlsx([HEADERS_WITH_AMOUNT, *rows]))

        counts = payload["kpis"]["status_counts"]
        self.assertEqual(counts["renewed"], 1)  # sub1
        self.assertEqual(counts["due_this_month"], 1)  # sub2
        self.assertEqual(counts["overdue_1mo"], 2)  # sub3, sub4 (NOT renewed into each other)
        self.assertEqual(counts["overdue_2mo"], 0)
        self.assertEqual(counts["cancelled"], 0)
        self.assertAlmostEqual(payload["kpis"]["renewal_rate"], 1 / 4)

        self.assertTrue(payload["kpis"]["revenue_available"])
        self.assertEqual(payload["kpis"]["revenue_this_month"], 0)  # no sale_date in March
        self.assertEqual(payload["kpis"]["revenue_prior_month"], 1000)  # sub2's Feb sale

        at_risk_ids = sorted(row["id"] for row in payload["at_risk"])
        self.assertEqual(at_risk_ids, [2, 3, 4])

        self.assertAlmostEqual(payload["breakdowns"]["by_manager"]["Mgr1"]["renewal_rate"], 0.5)
        self.assertAlmostEqual(payload["breakdowns"]["by_manager"]["Mgr2"]["renewal_rate"], 0.0)

        self.assertEqual(payload["cleaning_report"]["skipped_missing_fields"], 0)
        self.assertEqual(payload["cleaning_report"]["skipped_duplicates"], 0)

    # --- Fixture 2: early/late renewal exactly at the grace/early boundaries --
    #
    # Window for an end_date of Jan31 is [Jan17, Feb7] (early_window=14,
    # grace=7). Four client pairs, one at each edge of that window:
    #   C: renews exactly on the late boundary (Feb7) -> counts.
    #   D: renews one day past the late boundary (Feb8) -> does NOT count.
    #   E: renews exactly on the early boundary (Jan17) -> counts.
    #   F: renews one day before the early boundary (Jan16) -> does NOT count.

    def test_fixture_grace_and_early_window_boundaries(self) -> None:
        rows = [
            [5, 200, "C", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member C", "CoachX", "Yoga", "MgrX"],
            [6, 201, "C", dt.date(2024, 2, 7), dt.date(2024, 2, 7), dt.date(2024, 3, 7),
             "Member C", "CoachX", "Yoga", "MgrX"],
            [7, 202, "D", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member D", "CoachX", "Yoga", "MgrX"],
            [8, 203, "D", dt.date(2024, 2, 8), dt.date(2024, 2, 8), dt.date(2024, 3, 8),
             "Member D", "CoachX", "Yoga", "MgrX"],
            [9, 204, "E", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member E", "CoachX", "Yoga", "MgrX"],
            [10, 205, "E", dt.date(2024, 1, 17), dt.date(2024, 1, 17), dt.date(2024, 2, 17),
             "Member E", "CoachX", "Yoga", "MgrX"],
            [11, 206, "F", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member F", "CoachX", "Yoga", "MgrX"],
            [12, 207, "F", dt.date(2024, 1, 16), dt.date(2024, 1, 16), dt.date(2024, 2, 16),
             "Member F", "CoachX", "Yoga", "MgrX"],
        ]
        payload = self._upload(build_xlsx([BASE_HEADERS, *rows]))

        counts = payload["kpis"]["status_counts"]
        # Renewed: sub5 (via sub6 on the late boundary), sub9 (via sub10
        # on the early boundary). sub6 (end Mar7) and sub8 (end Mar8)
        # both fall in the current month (today = Mar15) -> due_this_month.
        # Everything else (sub7, sub10, sub11, sub12) is overdue.
        self.assertEqual(counts["renewed"], 2)
        self.assertEqual(counts["due_this_month"], 2)
        self.assertEqual(counts["overdue_1mo"], 4)
        self.assertEqual(counts["overdue_2mo"], 0)
        self.assertAlmostEqual(payload["kpis"]["renewal_rate"], 2 / 8)

        # Confirm exactly which subscriptions were (not) renewed, by id.
        # sub7 (id=7) and sub11 (id=11) must be at-risk (not renewed),
        # despite sub8/sub12 existing — those are one day outside the
        # matching windows.
        at_risk_ids = {row["id"] for row in payload["at_risk"]}
        self.assertIn(7, at_risk_ids)
        self.assertIn(11, at_risk_ids)
        self.assertNotIn(5, at_risk_ids)  # sub5 was renewed, not at-risk
        self.assertNotIn(9, at_risk_ids)  # sub9 was renewed, not at-risk

    # --- Fixture 3: cancellation + family memberships under one manager --
    #
    # Per SPEC.md §2, family members have independent rows under the
    # same responsible manager. Client G is cancelled (excluded from
    # rate math entirely); client H (same manager) is a plain overdue
    # member; client I (same manager) renews via a second row.

    def test_fixture_cancellation_and_family_memberships(self) -> None:
        rows = [
            [13, 300, "G", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member G", "CoachFam", "Yoga", "MgrFam", 1000, "Отказ"],
            [14, 301, "H", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member H", "CoachFam", "Yoga", "MgrFam", 1000, ""],
            [15, 302, "I", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member I", "CoachFam", "Yoga", "MgrFam", 1000, ""],
            [16, 303, "I", dt.date(2024, 2, 1), dt.date(2024, 2, 2), dt.date(2024, 3, 2),
             "Member I", "CoachFam", "Yoga", "MgrFam", 1000, ""],
        ]
        payload = self._upload(build_xlsx([HEADERS_WITH_AMOUNT_AND_STATUS, *rows]))

        counts = payload["kpis"]["status_counts"]
        self.assertEqual(counts["cancelled"], 1)  # sub13
        self.assertEqual(counts["overdue_1mo"], 1)  # sub14
        self.assertEqual(counts["renewed"], 1)  # sub15
        self.assertEqual(counts["due_this_month"], 1)  # sub16

        # Cancelled row excluded from BOTH numerator and denominator.
        self.assertAlmostEqual(payload["kpis"]["renewal_rate"], 1 / 3)

        # All three non-cancelled rows share one manager; its breakdown
        # must match the overall rate exactly (single-manager dataset).
        manager_breakdown = payload["breakdowns"]["by_manager"]["MgrFam"]
        self.assertEqual(manager_breakdown["total_count"], 3)
        self.assertAlmostEqual(manager_breakdown["renewal_rate"], 1 / 3)

        at_risk_ids = {row["id"] for row in payload["at_risk"]}
        self.assertEqual(at_risk_ids, {14, 16})
        self.assertNotIn(13, at_risk_ids)  # cancelled -> never at-risk

    # --- Fixture 4: malformed rows (T4's cleaning) ------------------------
    #
    # A duplicate subscription id, a missing client_id, a missing
    # start_date, and a missing end_date — one of each skip condition —
    # plus two genuinely valid rows.

    def test_fixture_malformed_rows_are_cleaned_and_counted(self) -> None:
        rows = [
            [100, 400, "J", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member J", "CoachY", "Yoga", "MgrY"],
            [100, 400, "J2", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member J duplicate", "CoachY", "Yoga", "MgrY"],  # duplicate id=100
            [101, 401, None, dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member K", "CoachY", "Yoga", "MgrY"],  # missing client_id
            [102, 402, "L", dt.date(2024, 1, 1), None, dt.date(2024, 1, 31),
             "Member L", "CoachY", "Yoga", "MgrY"],  # missing start_date
            [103, 403, "M", dt.date(2024, 1, 1), dt.date(2024, 1, 1), None,
             "Member M", "CoachY", "Yoga", "MgrY"],  # missing end_date
            [104, 404, "N", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member N", "CoachY", "Yoga", "MgrY"],
        ]
        payload = self._upload(build_xlsx([BASE_HEADERS, *rows]))

        report = payload["cleaning_report"]
        self.assertEqual(report["total_input"], 6)
        self.assertEqual(report["skipped_missing_fields"], 3)
        self.assertEqual(report["skipped_duplicates"], 1)
        self.assertEqual(report["total_output"], 2)

        # The 2 surviving rows (id=100's first occurrence, id=104) are
        # both unrenewed -> both overdue_1mo.
        counts = payload["kpis"]["status_counts"]
        self.assertEqual(counts["overdue_1mo"], 2)
        self.assertEqual(sum(counts.values()), 2)
        at_risk_ids = sorted(row["id"] for row in payload["at_risk"])
        self.assertEqual(at_risk_ids, [100, 104])

    # --- Fixture 5: no amount column at all -------------------------------

    def test_fixture_with_no_amount_column_reports_revenue_unavailable(self) -> None:
        rows = [
            [200, 500, "D1", dt.date(2024, 1, 1), dt.date(2024, 1, 1), dt.date(2024, 1, 31),
             "Member D1", "CoachZ", "Yoga", "MgrZ"],
            [201, 501, "D1", dt.date(2024, 2, 1), dt.date(2024, 2, 3), dt.date(2024, 3, 3),
             "Member D1", "CoachZ", "Yoga", "MgrZ"],
        ]
        payload = self._upload(build_xlsx([BASE_HEADERS, *rows]))  # no "Amount" column

        self.assertFalse(payload["kpis"]["revenue_available"])
        self.assertIsNone(payload["kpis"]["revenue_this_month"])
        self.assertIsNone(payload["kpis"]["revenue_prior_month"])
        self.assertFalse(payload["trends"]["revenue_available"])
        self.assertIsNone(payload["trends"]["revenue_by_month"])

        counts = payload["kpis"]["status_counts"]
        self.assertEqual(counts["renewed"], 1)  # sub200
        self.assertEqual(counts["due_this_month"], 1)  # sub201


if __name__ == "__main__":
    unittest.main()
