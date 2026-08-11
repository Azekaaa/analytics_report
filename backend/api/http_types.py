"""Shared HTTP response types — supporting code for T11.

`backend/app.py` (the transport) imports from `backend/api/routes.py`
(the handlers) to get `ROUTES`. If `routes.py` needed to import a
response type from `app.py` to return something other than the default
JSON-encoded `dict`, that would be a circular import. This tiny module
sits below both, so each can import it without depending on the other.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class RawResponse:
    """A non-JSON HTTP response (e.g. CSV) a handler can return instead
    of the default `(status, dict)` -> JSON-encoded convention.
    """

    content_type: str
    body: bytes
    headers: dict[str, str] = field(default_factory=dict)
