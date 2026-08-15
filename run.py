#!/usr/bin/env python3
"""Renewal Analytics — local entry point.

Usage:
  python run.py
      Processes data/input.xlsx (the default location) and opens the
      generated dashboard in your browser.
  python run.py "C:\\path\\to\\your\\file.xlsx"
      Processes the specified file instead.

No server, no localhost port, no network access — see README.md.

This file is a thin shim: it exists at the project root so
`python run.py` and `run.bat` work exactly as documented, regardless of
which directory the command is actually launched from (double-clicking
a `.bat` file on Windows, for example, doesn't guarantee any particular
working directory). The actual implementation is in
`backend/local/run.py`, which is unit-tested directly.
"""

import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(PROJECT_ROOT))

from backend.local.run import main  # noqa: E402 - must follow sys.path setup

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
