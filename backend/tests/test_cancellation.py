"""Tests for `backend.domain.cancellation.mark_cancelled` — T5."""

from __future__ import annotations

import copy
import unittest

from backend.domain.cancellation import (
    CANCELLATION_FIELD,
    CANCELLATION_VALUE,
    mark_cancelled,
)


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "student_name": "Иванов Иван",
    }
    base.update(overrides)
    return base


class MarkCancelledTest(unittest.TestCase):
    def test_rows_matching_the_stub_field_and_value_are_flagged_cancelled(self) -> None:
        rows = [
            _row(id=1, **{CANCELLATION_FIELD: CANCELLATION_VALUE}),
            _row(id=2, **{CANCELLATION_FIELD: "Активна"}),
        ]

        result = mark_cancelled(rows)

        self.assertEqual(result[0]["cancelled"], True)
        self.assertEqual(result[1]["cancelled"], False)

    def test_dataset_lacking_the_field_entirely_marks_everything_not_cancelled(self) -> None:
        rows = [_row(id=1), _row(id=2)]  # no CANCELLATION_FIELD key at all

        result = mark_cancelled(rows)

        self.assertTrue(all(row["cancelled"] is False for row in result))

    def test_every_row_gets_a_cancelled_key_even_when_mixed(self) -> None:
        rows = [
            _row(id=1, **{CANCELLATION_FIELD: CANCELLATION_VALUE}),
            _row(id=2),  # missing the field entirely
            _row(id=3, **{CANCELLATION_FIELD: "Активна"}),
        ]

        result = mark_cancelled(rows)

        self.assertEqual([row["cancelled"] for row in result], [True, False, False])

    def test_input_is_not_mutated(self) -> None:
        rows = [_row(id=1, **{CANCELLATION_FIELD: CANCELLATION_VALUE})]
        original_snapshot = copy.deepcopy(rows)

        mark_cancelled(rows)

        self.assertEqual(rows, original_snapshot)
        self.assertNotIn("cancelled", rows[0])

    def test_returned_rows_are_copies_not_aliases(self) -> None:
        rows = [_row(id=1)]

        result = mark_cancelled(rows)
        result[0]["client_id"] = "mutated"

        self.assertEqual(rows[0]["client_id"], "C1")


if __name__ == "__main__":
    unittest.main()
