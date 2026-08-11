"""Raw .xlsx row extraction — T2.

DEVIATION (T2, see /DEVIATIONS.md): the spec calls for `openpyxl` (via
pandas), which isn't installable in this sandbox (no network access to
PyPI). This module reads the OOXML spreadsheet format directly using
only `zipfile` and `xml.etree.ElementTree` from the standard library:
it resolves shared strings (`xl/sharedStrings.xml`), inline strings,
and uses style information (`xl/styles.xml`) to tell numeric-looking
date cells apart from plain numbers — both Excel's built-in date/time
format ids and a heuristic over custom `formatCode` strings.

This has been exercised against synthetic fixtures built by
`backend/tests/fixtures/xlsx_builder.py`, not against a real Bitrix
export (SPEC.md §10 open item 1 — no real sample file exists yet).
Real exports commonly use shared strings rather than inline strings,
which is why both are supported here rather than only the inline form
the synthetic fixtures happen to use.

No business logic or field-level validation happens here — that's T3
(column mapping/validation) and T4's (cleaning) job. This function only
turns worksheet XML into `list[dict]` of header -> raw cell value, with
dates already converted to `datetime.datetime` (never left as serial
numbers or strings) and blank cells as `None`.
"""

from __future__ import annotations

import datetime as dt
import io
import re
import zipfile
from pathlib import Path
from typing import Union
from xml.etree import ElementTree as ET

_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
_EXCEL_EPOCH = dt.datetime(1899, 12, 30)

# RESOURE-EXHAUSTION GUARD (code review follow-up, Priority 3.8): a zip
# file's compressed size says nothing about its decompressed size — a
# tiny, maliciously (or accidentally) crafted zip can decompress to
# gigabytes ("zip bomb"). 100 MB is generous for any single part of a
# realistic .xlsx at this app's scale (SPEC.md: ~24 months of one sports
# centre's subscription history — realistically low single-digit MB
# even fully uncompressed), while bounding worst-case memory use per
# upload. Checked via `ZipInfo.file_size`, which zipfile already knows
# from the central directory — no decompression needed to check it.
MAX_UNCOMPRESSED_MEMBER_BYTES = 100 * 1024 * 1024


class ExcelTooLargeError(Exception):
    """Raised when a zip member's uncompressed size exceeds the safety
    cap — see `MAX_UNCOMPRESSED_MEMBER_BYTES`.
    """


def _safe_read_member(archive: zipfile.ZipFile, name: str) -> bytes:
    """Read a zip member's bytes, refusing to decompress anything whose
    *uncompressed* size exceeds `MAX_UNCOMPRESSED_MEMBER_BYTES`.
    """
    info = archive.getinfo(name)  # raises KeyError if absent — unchanged behavior
    if info.file_size > MAX_UNCOMPRESSED_MEMBER_BYTES:
        raise ExcelTooLargeError(
            f"{name!r} would decompress to {info.file_size} bytes, "
            f"exceeding the {MAX_UNCOMPRESSED_MEMBER_BYTES}-byte safety limit"
        )
    return archive.read(name)

# Excel's built-in numFmtId values that represent a date and/or time
# (ECMA-376 Part 1, the reserved/built-in number format ids).
_BUILTIN_DATE_FMT_IDS = {
    14, 15, 16, 17, 18, 19, 20, 21, 22,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
    45, 46, 47, 50, 57,
}

# Heuristic for custom formatCode strings (e.g. "dd.mm.yyyy"): treat it
# as date-like if a date/time token appears outside of a quoted literal
# or a [bracketed] color/condition tag.
_QUOTED_OR_BRACKETED = re.compile(r'"[^"]*"|\[[^\]]*\]')
_DATE_TOKEN = re.compile(r"[ymdhs]", re.IGNORECASE)

_CELL_REF_RE = re.compile(r"([A-Za-z]+)(\d+)")


def _col_letters(cell_ref: str) -> str:
    match = _CELL_REF_RE.match(cell_ref)
    if not match:
        raise ValueError(f"Unrecognized cell reference: {cell_ref!r}")
    return match.group(1).upper()


def _col_to_number(col: str) -> int:
    number = 0
    for char in col:
        number = number * 26 + (ord(char.upper()) - ord("A") + 1)
    return number


def _load_shared_strings(archive: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in archive.namelist():
        return []
    root = ET.fromstring(_safe_read_member(archive, "xl/sharedStrings.xml"))
    strings = []
    for si in root.findall("m:si", _NS):
        # A shared string item is either a single <t> or multiple <r><t> runs.
        text_parts = [t.text or "" for t in si.findall(".//m:t", _NS)]
        strings.append("".join(text_parts))
    return strings


def _is_date_format_code(format_code: str) -> bool:
    stripped = _QUOTED_OR_BRACKETED.sub("", format_code)
    return bool(_DATE_TOKEN.search(stripped)) and "general" not in format_code.lower()


def _load_date_style_flags(archive: zipfile.ZipFile) -> list[bool]:
    """Return, per cellXfs index, whether that style renders as a date/time."""
    if "xl/styles.xml" not in archive.namelist():
        return []
    root = ET.fromstring(_safe_read_member(archive, "xl/styles.xml"))

    custom_formats: dict[int, str] = {}
    num_fmts = root.find("m:numFmts", _NS)
    if num_fmts is not None:
        for num_fmt in num_fmts.findall("m:numFmt", _NS):
            fmt_id = int(num_fmt.get("numFmtId"))
            custom_formats[fmt_id] = num_fmt.get("formatCode", "")

    cell_xfs = root.find("m:cellXfs", _NS)
    if cell_xfs is None:
        return []

    flags = []
    for xf in cell_xfs.findall("m:xf", _NS):
        fmt_id = int(xf.get("numFmtId", "0"))
        if fmt_id in _BUILTIN_DATE_FMT_IDS:
            flags.append(True)
        elif fmt_id in custom_formats:
            flags.append(_is_date_format_code(custom_formats[fmt_id]))
        else:
            flags.append(False)
    return flags


def _serial_to_datetime(serial: float) -> dt.datetime:
    return _EXCEL_EPOCH + dt.timedelta(days=serial)


def _cell_value(cell: ET.Element, shared_strings: list[str], date_style_flags: list[bool]):
    cell_type = cell.get("t")
    style_index = int(cell.get("s", "0"))
    is_date_style = style_index < len(date_style_flags) and date_style_flags[style_index]

    if cell_type == "inlineStr":
        is_elem = cell.find("m:is", _NS)
        if is_elem is None:
            return None
        return "".join(t.text or "" for t in is_elem.findall(".//m:t", _NS))

    value_elem = cell.find("m:v", _NS)
    if value_elem is None or value_elem.text is None:
        return None
    raw = value_elem.text

    if cell_type == "s":  # shared string
        index = int(raw)
        return shared_strings[index] if index < len(shared_strings) else None
    if cell_type == "str":  # formula result, given as a string
        return raw
    if cell_type == "b":  # boolean
        return raw == "1"
    if cell_type == "e":  # error code, e.g. "#N/A" — surfaced as-is
        return raw

    # Otherwise it's numeric — either a plain number or, per its style, a date.
    number = float(raw)
    if is_date_style:
        return _serial_to_datetime(number)
    if number == int(number):
        return int(number)
    return number


def _read_workbook_bytes(source: Union[str, "Path", bytes, bytearray]) -> bytes:
    if isinstance(source, (bytes, bytearray)):
        return bytes(source)
    return Path(source).read_bytes()


def read_excel_rows(file_path_or_bytes: Union[str, "Path", bytes, bytearray]) -> list[dict]:
    """Read the first sheet of an `.xlsx` file into `list[dict]` rows.

    `file_path_or_bytes` may be a filesystem path (`str`/`Path`) or raw
    file bytes. Headers come from the first row, verbatim (no renaming
    — that's T3's job). Fully blank rows (every header column empty)
    are skipped and never appear in the output; this covers both
    interspersed blank rows and empty trailing rows.
    """
    data = _read_workbook_bytes(file_path_or_bytes)

    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        shared_strings = _load_shared_strings(archive)
        date_style_flags = _load_date_style_flags(archive)
        sheet_xml = _safe_read_member(archive, "xl/worksheets/sheet1.xml")

    root = ET.fromstring(sheet_xml)
    sheet_data = root.find("m:sheetData", _NS)
    if sheet_data is None:
        return []

    xml_rows = sheet_data.findall("m:row", _NS)
    if not xml_rows:
        return []

    def parse_row(row_elem: ET.Element) -> dict[str, object]:
        row: dict[str, object] = {}
        for cell in row_elem.findall("m:c", _NS):
            col = _col_letters(cell.get("r"))
            row[col] = _cell_value(cell, shared_strings, date_style_flags)
        return row

    header_row = parse_row(xml_rows[0])
    # Preserve header column order left-to-right (by spreadsheet column,
    # not string-sorted — "K" must sort before "AA").
    header_cols = sorted(header_row.keys(), key=_col_to_number)
    headers = [header_row[col] for col in header_cols]

    rows: list[dict] = []
    for row_elem in xml_rows[1:]:
        raw_row = parse_row(row_elem)
        record = {headers[i]: raw_row.get(col) for i, col in enumerate(header_cols)}
        if all(value is None for value in record.values()):
            continue  # fully blank row — not surfaced at this stage
        rows.append(record)

    return rows
