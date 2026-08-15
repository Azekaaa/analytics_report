"""Local CLI entry point — replaces the HTTP server entirely.

Run via the project root's `run.py` (a thin shim over this module) or
directly:
  python -m backend.local.run
  python -m backend.local.run "C:\\path\\to\\file.xlsx"

Workflow, per the approved migration plan:
  1. Resolve the input `.xlsx` path: the CLI argument if given, else
     `DEFAULT_INPUT_PATH` (`data/input.xlsx`, relative to the project
     root).
  2. If that file doesn't exist, print a clear, actionable error and
     exit(1) — no traceback.
  3. Read the CURRENT `data/latest.xlsx` (if any) as the previous-
     upload baseline for the day-over-day delta, BEFORE it gets
     overwritten.
  4. Process the new input file (T2–T7). A corrupt file or one missing
     required columns prints a clean error and exits(1) WITHOUT
     touching storage — a bad run must not corrupt the stored
     `latest.xlsx`/`previous.xlsx` state.
  5. Only once the new file is confirmed valid: rotate storage via
     `backend.storage.upload_store.record_new_upload` — the file just
     processed becomes the new `data/latest.xlsx`, and whatever was
     `latest.xlsx` before this run becomes `data/previous.xlsx`. This
     is the exact same rotation `upload_store.py` has always done —
     the only thing that changed is what TRIGGERS it (a script run,
     not an HTTP `POST`).
  6. Reprocess the previous file (if any) for the delta, generate the
     dashboard HTML (embedding both the current and previous processed
     rows, plus the initial unfiltered payload), write it to
     `data/dashboard.html`, and open it in the default browser.

No HTTP server, no socket, no localhost port, at any point.
"""

from __future__ import annotations

import datetime as dt
import os
import sys
import webbrowser
from pathlib import Path

from backend.api.pipeline import (
    ColumnValidationError,
    CorruptUploadError,
    build_dashboard_payload,
    process_previous_upload_safely,
    process_upload_bytes,
)
from backend.local.html_generator import generate_html
from backend.storage.upload_store import load_latest_upload, record_new_upload

PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent

# Override for test isolation: real Python unit tests monkeypatch
# `DATA_DIR` in-process (see test_local_run.py), but a subprocess
# invocation (the e2e suite spawns a real `python run.py` process)
# can't do that — it needs an actual, separate mechanism. Set only for
# tests; production usage (via run.bat/run.py) never sets this and
# gets the real `data/` folder.
_data_dir_override = os.environ.get("RENEWAL_ANALYTICS_DATA_DIR")
DATA_DIR = Path(_data_dir_override) if _data_dir_override else PROJECT_ROOT / "data"
DEFAULT_INPUT_PATH = DATA_DIR / "input.xlsx"


class InputFileNotFoundError(Exception):
    """Raised when the resolved input path doesn't exist. Carries enough
    context for `main()` to print a clear, actionable message — distinct
    from `ColumnValidationError`/`CorruptUploadError` (a file that DOES
    exist but is bad in some way).
    """

    def __init__(self, path: Path, was_explicit: bool) -> None:
        super().__init__(f"Input file not found: {path}")
        self.path = path
        self.was_explicit = was_explicit  # True if the user passed this path explicitly


def resolve_input_path(cli_arg: str | None, default_input_path: Path = DEFAULT_INPUT_PATH) -> Path:
    """Resolve the input `.xlsx` path: the CLI argument if given, else
    the default location. Raises `InputFileNotFoundError` if the
    resolved path doesn't exist — never returns a nonexistent path.
    """
    if cli_arg:
        path = Path(cli_arg).expanduser()
        if not path.is_absolute():
            path = Path.cwd() / path
        if not path.exists():
            raise InputFileNotFoundError(path, was_explicit=True)
        return path

    if not default_input_path.exists():
        raise InputFileNotFoundError(default_input_path, was_explicit=False)
    return default_input_path


def format_input_not_found_message(error: InputFileNotFoundError) -> str:
    """A clear, user-friendly (not a traceback) explanation of what to
    do next — one message for "you gave an explicit path and it's
    wrong", a different one for "no file at the default location".
    """
    if error.was_explicit:
        return (
            "ERROR: The specified file does not exist:\n"
            f"  {error.path}\n\n"
            "Check the path and try again, e.g.:\n"
            '  run.bat "C:\\path\\to\\your\\file.xlsx"'
        )
    return (
        "ERROR: No input file found.\n\n"
        "Expected the subscription export at:\n"
        f"  {error.path}\n\n"
        "Either:\n"
        "  1. Place your .xlsx export at that location, or\n"
        "  2. Run again with an explicit path:\n"
        '       run.bat "C:\\path\\to\\your\\file.xlsx"'
    )


def generate_dashboard(input_path: Path, today: dt.date | None = None, data_dir: Path | None = None) -> Path:
    """Run the full local pipeline for `input_path` and write the
    generated dashboard HTML. Returns the output HTML path.

    Raises `ColumnValidationError`/`CorruptUploadError` (from
    `backend.api.pipeline`) if the file is bad — callers (`main()`)
    are expected to catch these and print a clean message.

    `today`/`data_dir` are keyword overrides for tests; production
    usage (via `main()`) leaves both at their real-world defaults —
    `today` is deliberately NOT defaulted at import time (no
    `today: dt.date = dt.date.today()` in the signature), so every call
    gets today's actual date, not whatever date happened to be current
    when the module was first imported.
    """
    resolved_today = today if today is not None else dt.date.today()
    resolved_data_dir = data_dir if data_dir is not None else DATA_DIR

    new_bytes = input_path.read_bytes()

    # Peek at the CURRENT latest.xlsx (if any) BEFORE this run
    # overwrites it — that's the correct delta baseline, exactly the
    # ordering the original HTTP upload() handler used.
    previous_upload_bytes = load_latest_upload(data_dir=resolved_data_dir)

    # Validate/process the NEW file first. If it's bad, an exception
    # propagates here and storage is never touched below.
    processed_rows, cleaning_report = process_upload_bytes(new_bytes, today=resolved_today)

    # Only now, with a confirmed-valid file, rotate storage: the file
    # just processed becomes the new latest.xlsx, and whatever was
    # latest.xlsx before this call becomes previous.xlsx.
    record_new_upload(new_bytes, data_dir=resolved_data_dir)

    previous_processed_rows = process_previous_upload_safely(previous_upload_bytes, today=resolved_today)

    initial_payload = build_dashboard_payload(
        processed_rows, cleaning_report, previous_processed_rows, today=resolved_today
    )

    html_content = generate_html(
        processed_rows,
        previous_processed_rows,
        cleaning_report,
        initial_payload,
        resolved_today,
        input_path.name,
        dt.datetime.now(),
    )

    output_path = resolved_data_dir / "dashboard.html"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(html_content, encoding="utf-8")
    return output_path


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    cli_arg = argv[0] if argv else None

    try:
        input_path = resolve_input_path(cli_arg)
    except InputFileNotFoundError as error:
        print(format_input_not_found_message(error), file=sys.stderr)
        return 1

    try:
        output_path = generate_dashboard(input_path)
    except ColumnValidationError as error:
        print(
            "ERROR: The input file is missing required columns:\n  "
            + ", ".join(error.missing_columns)
            + "\n\nCheck that this is a genuine Bitrix subscription export.",
            file=sys.stderr,
        )
        return 1
    except CorruptUploadError as error:
        print(
            f"ERROR: Could not read '{input_path.name}' as a valid .xlsx file.\n"
            f"({error.original})\n\n"
            "Check that the file isn't corrupted and is a genuine .xlsx export.",
            file=sys.stderr,
        )
        return 1

    print(f"Dashboard generated: {output_path}")
    webbrowser.open(output_path.resolve().as_uri())
    return 0


if __name__ == "__main__":
    sys.exit(main())
