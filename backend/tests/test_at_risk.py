"""Tests for `backend.domain.at_risk.build_at_risk_list`."""

from __future__ import annotations

import datetime as dt
import unittest

from backend.domain.at_risk import _sanitize_csv_cell, at_risk_rows_to_csv, build_at_risk_list


def _row(**overrides) -> dict:
    base = {
        "id": 1,
        "client_id": "C1",
        "student_name": "Иванов Иван",
        "discipline": "Yoga",
        "coach": "Coach A",
        "manager": "Mgr1",
        "end_date": dt.datetime(2024, 1, 31),
        "days_overdue": 45,
        "status": "overdue_1mo",
    }
    base.update(overrides)
    return base


class BuildAtRiskListTest(unittest.TestCase):
    def test_includes_only_at_risk_statuses(self) -> None:
        rows = [
            _row(id=1, status="renewed"),
            _row(id=2, status="due_this_month"),
            _row(id=3, status="overdue_1mo"),
            _row(id=4, status="overdue_2mo"),
            _row(id=5, status="cancelled"),
            _row(id=6, status="dormant"),
        ]

        at_risk = build_at_risk_list(rows)

        self.assertEqual([row["id"] for row in at_risk], [2, 3, 4, 6])

    def test_projects_expected_columns(self) -> None:
        rows = [_row(id=1, status="overdue_1mo")]

        at_risk = build_at_risk_list(rows)

        self.assertEqual(
            set(at_risk[0].keys()),
            {"id", "client_id", "student_name", "discipline", "coach", "manager",
             "end_date", "days_overdue", "status"},
        )

    def test_empty_input_returns_empty_list(self) -> None:
        self.assertEqual(build_at_risk_list([]), [])


class AtRiskRowsToCsvTest(unittest.TestCase):
    def test_header_only_csv_for_empty_input(self) -> None:
        csv_bytes = at_risk_rows_to_csv([])

        text = csv_bytes.decode("utf-8")
        lines = text.strip().split("\r\n")
        self.assertEqual(len(lines), 1)
        self.assertEqual(
            lines[0], "Member Name,Discipline,Coach,Manager,End Date,Days Overdue,Status"
        )

    def test_renders_expected_columns_and_values(self) -> None:
        at_risk_rows = build_at_risk_list(
            [_row(id=1, student_name="Иванов Иван", status="overdue_1mo", days_overdue=45)]
        )

        csv_bytes = at_risk_rows_to_csv(at_risk_rows)

        text = csv_bytes.decode("utf-8")
        lines = text.strip().split("\r\n")
        self.assertEqual(len(lines), 2)
        self.assertEqual(
            lines[1], "Иванов Иван,Yoga,Coach A,Mgr1,2024-01-31,45,overdue_1mo"
        )

    def test_multiple_rows_render_in_order(self) -> None:
        at_risk_rows = build_at_risk_list(
            [
                _row(id=1, student_name="A", status="due_this_month", days_overdue=0),
                _row(id=2, student_name="B", status="overdue_2mo", days_overdue=70),
            ]
        )

        csv_bytes = at_risk_rows_to_csv(at_risk_rows)

        lines = csv_bytes.decode("utf-8").strip().split("\r\n")
        self.assertEqual(len(lines), 3)  # header + 2 rows
        self.assertTrue(lines[1].startswith("A,"))
        self.assertTrue(lines[2].startswith("B,"))


class SanitizeCsvCellTest(unittest.TestCase):
    """SECURITY FIX regression tests (code review follow-up, Priority
    3.5): CSV/Excel formula injection via untrusted uploaded values.
    """

    def test_leaves_ordinary_text_unchanged(self) -> None:
        self.assertEqual(_sanitize_csv_cell("Иванов Иван"), "Иванов Иван")
        self.assertEqual(_sanitize_csv_cell(""), "")

    def test_prefixes_a_leading_equals_sign(self) -> None:
        self.assertEqual(_sanitize_csv_cell("=cmd|'/c calc'!A1"), "'=cmd|'/c calc'!A1")

    def test_prefixes_a_leading_plus_sign(self) -> None:
        self.assertEqual(_sanitize_csv_cell("+1+1"), "'+1+1")

    def test_prefixes_a_leading_minus_sign(self) -> None:
        self.assertEqual(_sanitize_csv_cell("-2+3"), "'-2+3")

    def test_prefixes_a_leading_at_sign(self) -> None:
        self.assertEqual(_sanitize_csv_cell("@SUM(A1:A10)"), "'@SUM(A1:A10)")

    def test_does_not_prefix_a_trigger_character_in_the_middle(self) -> None:
        self.assertEqual(_sanitize_csv_cell("Coach = Best"), "Coach = Best")


class AtRiskRowsToCsvFormulaInjectionTest(unittest.TestCase):
    def test_a_formula_payload_in_student_name_is_sanitized_in_the_output_csv(self) -> None:
        at_risk_rows = build_at_risk_list(
            [_row(id=1, student_name="=cmd|'/c calc'!A1", status="overdue_1mo")]
        )

        csv_bytes = at_risk_rows_to_csv(at_risk_rows)

        text = csv_bytes.decode("utf-8")
        self.assertIn("'=cmd|'/c calc'!A1", text)
        # The raw, unescaped formula must never appear as the first
        # character of a field (i.e. never actually interpretable as a
        # formula by a spreadsheet application).
        first_data_line = text.strip().split("\r\n")[1]
        self.assertFalse(first_data_line.startswith("="))

    def test_a_formula_payload_in_every_untrusted_column_is_sanitized(self) -> None:
        at_risk_rows = build_at_risk_list(
            [
                _row(
                    id=1,
                    student_name="=A1",
                    discipline="+A1",
                    coach="-A1",
                    manager="@A1",
                    status="overdue_1mo",
                )
            ]
        )

        csv_bytes = at_risk_rows_to_csv(at_risk_rows)
        first_data_line = csv_bytes.decode("utf-8").strip().split("\r\n")[1]

        self.assertTrue(first_data_line.startswith("'=A1,'+A1,'-A1,'@A1"))


if __name__ == "__main__":
    unittest.main()
