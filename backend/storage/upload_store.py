"""Previous-upload storage.

Persists the most recent upload to disk (no database) so day-over-day
deltas (`backend.domain.delta`) can be computed against it. Keeps
exactly two files: `latest.xlsx` (the current upload) and
`previous.xlsx` (whatever was `latest.xlsx` immediately before it).

CURRENT CALLER: `backend/local/run.py`'s `generate_dashboard()`, once
per script invocation — see that function's docstring for the exact
ordering it relies on. `record_new_upload()` below does the two-step
promote-then-save sequence together, as a convenience, so a caller
can't get the ordering wrong: promote *before* save, so today's
about-to-be-overwritten `latest.xlsx` becomes the next run's
comparison baseline rather than being lost.

Testability: every function accepts an optional `data_dir` keyword
(defaulting to this module's `DATA_DIR`, the project's gitignored
`data/` folder) so tests can point at a temporary directory instead of
touching real upload state.

CONCURRENCY FIX (code review follow-up, Priority 3.7) — HISTORICAL
CONTEXT, still fully in effect: this fix predates the local-script
migration (see `/DEVIATIONS.md`'s "Local-script migration" section).
At the time, the application was an HTTP server running on
`ThreadingHTTPServer`, so two uploads — or an upload racing a
`GET /dashboard` read — could genuinely happen at the same time. Two
problems existed before this fix:

1. `save_current_upload` wrote directly to `latest.xlsx` with a plain
   `write_bytes` call, which is NOT atomic — a concurrent reader could
   observe a partially-written (corrupt) file mid-write.
2. Nothing serialized `promote_current_to_previous` against
   `save_current_upload` across threads, so two concurrent uploads
   could interleave their rotation steps unpredictably, and a reader
   could land in the narrow window between "old latest.xlsx moved to
   previous.xlsx" and "new latest.xlsx written" and see "no upload"
   state that never should have been externally visible.

Both are fixed by (a) writing via a temp-file-then-atomic-rename
(`_atomic_write`) and (b) one reentrant lock per `data_dir`, held
across every read and write in this module. CURRENT RELEVANCE: each
`run.py` invocation is a single, short-lived process now, not a
long-running server handling concurrent requests, so the specific race
this fix targeted no longer arises in normal use. The fix is kept
as-is regardless — it's harmless, adds no meaningful complexity, and
would still matter if this module were ever called from more than one
place concurrently (e.g. some other automation invoking `run.py`
programmatically).
"""

from __future__ import annotations

import threading
import uuid
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"
LATEST_FILENAME = "latest.xlsx"
PREVIOUS_FILENAME = "previous.xlsx"

# One reentrant lock per data_dir. Reentrant (RLock, not Lock) so
# `record_new_upload` can hold the lock across its own calls to
# `promote_current_to_previous`/`save_current_upload` without
# deadlocking itself, while still serializing against a *different*
# thread trying to touch the same directory concurrently.
_registry_guard = threading.Lock()
_dir_locks: dict[str, threading.RLock] = {}


def _lock_for(data_dir: Path | str | None) -> threading.RLock:
    resolved = Path(data_dir) if data_dir is not None else DATA_DIR
    key = str(resolved)
    with _registry_guard:
        if key not in _dir_locks:
            _dir_locks[key] = threading.RLock()
        return _dir_locks[key]


def _atomic_write(path: Path, data: bytes) -> None:
    """Write `data` to `path` atomically: write to a sibling temp file,
    then rename into place. A rename is atomic on POSIX filesystems, so
    a concurrent reader always sees either the complete old file or the
    complete new one — never a partially-written file.
    """
    tmp_path = path.with_name(f".{path.name}.tmp-{uuid.uuid4().hex}")
    try:
        tmp_path.write_bytes(data)
        tmp_path.replace(path)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def _latest_path(data_dir: Path | str | None) -> Path:
    return Path(data_dir) / LATEST_FILENAME if data_dir is not None else DATA_DIR / LATEST_FILENAME


def _previous_path(data_dir: Path | str | None) -> Path:
    return Path(data_dir) / PREVIOUS_FILENAME if data_dir is not None else DATA_DIR / PREVIOUS_FILENAME


def promote_current_to_previous(data_dir: Path | str | None = None) -> None:
    """Move the current `latest.xlsx` to `previous.xlsx`, overwriting it.

    No-op if there is no `latest.xlsx` yet (first-ever upload, or the
    data dir was cleared) — that's a normal state, not an error.
    """
    with _lock_for(data_dir):
        latest_path = _latest_path(data_dir)
        if not latest_path.exists():
            return
        previous_path = _previous_path(data_dir)
        previous_path.parent.mkdir(parents=True, exist_ok=True)
        latest_path.replace(previous_path)  # rename — already atomic


def save_current_upload(file_bytes: bytes, data_dir: Path | str | None = None) -> None:
    """Write `file_bytes` to `latest.xlsx`, creating the data dir if needed.

    Writes atomically (temp file + rename — see `_atomic_write`) so a
    concurrent reader never observes a partially-written file.
    """
    with _lock_for(data_dir):
        latest_path = _latest_path(data_dir)
        latest_path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write(latest_path, file_bytes)


def load_previous_upload(data_dir: Path | str | None = None) -> bytes | None:
    """Return `previous.xlsx`'s bytes, or `None` if it doesn't exist yet."""
    with _lock_for(data_dir):
        previous_path = _previous_path(data_dir)
        if not previous_path.exists():
            return None
        return previous_path.read_bytes()


def load_latest_upload(data_dir: Path | str | None = None) -> bytes | None:
    """Return `latest.xlsx`'s bytes, or `None` if no upload exists yet.

    CURRENT USE: `backend/local/run.py`'s `generate_dashboard()` calls
    this to read "the previous run's" `latest.xlsx` *before* it gets
    rotated to `previous.xlsx`, to use as the correct delta baseline
    for the file about to replace it.

    HISTORICAL CONTEXT: added for the same reason during the original
    HTTP-server-era implementation — `GET /dashboard` needed to
    recompute from the latest upload without a new file being sent,
    and `POST /upload` needed this same "read before rotate" ordering.
    Both HTTP endpoints are gone (see `/DEVIATIONS.md`'s "Local-script
    migration" section); the ordering requirement itself carried over
    unchanged to `run.py`.
    """
    with _lock_for(data_dir):
        latest_path = _latest_path(data_dir)
        if not latest_path.exists():
            return None
        return latest_path.read_bytes()


def record_new_upload(file_bytes: bytes, data_dir: Path | str | None = None) -> None:
    """Convenience: promote-then-save, in the correct order, atomically
    with respect to any other thread touching the same `data_dir`.

    Equivalent to calling `promote_current_to_previous()` followed by
    `save_current_upload(file_bytes)`, but holds the directory's lock
    across both so no other thread's read or write can interleave
    between the two steps.
    """
    with _lock_for(data_dir):
        promote_current_to_previous(data_dir=data_dir)
        save_current_upload(file_bytes, data_dir=data_dir)
