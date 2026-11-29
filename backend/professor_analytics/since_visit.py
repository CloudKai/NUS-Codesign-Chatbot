"""Event-window Home counts anchored to one staff member's previous visit.

The lecturer Home screen already compares stage counts with the projection
recorded during the same staff member's previous visit. This module answers the
complementary question: what appeared *after* that visit's recorded cutoff?

Four distinct counts, each with its own unit and never added together:

* new registered accounts: registered student accounts created after the cutoff.
* new guest workspaces: guest owners that own at least one notebook and were
  created after the cutoff. A guest cookie is not a person.
* registered project contributors: distinct registered accounts with at least
  one saved, non-error student turn on an active branch, created after the
  cutoff, whose stored intent is a readable project intent.
* guest project contributors: the same rule for guest workspaces.

Only stored metadata is read. A turn whose intent metadata is missing,
unparsable, or outside the known project intents is not claimed as verified
project work. A guest owner is never linked to a registered account: the two
sets are counted separately from the persisted identity columns.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Iterable

from .contributors import is_registered_account, is_verified_project_turn
from .guest_identity import is_guest_identity

COVERAGE = (
    "Counts of saved events observed after this staff member's previous Home "
    "read, up to this read. New registered accounts and guest workspaces use the "
    "persisted account creation time; a guest workspace is not a person. A "
    "project contributor is a distinct owner with at least one saved, non-error "
    "student turn on an active branch whose stored intent is a readable project "
    "intent; turns with absent or unreadable intent are excluded and never "
    "claimed as project work. Guest owners are never linked to registered "
    "accounts, and the counts are never added together."
)


def _parse_time(value: Any) -> datetime | None:
    """Parse one persisted ISO timestamp, treating naive values as UTC."""
    if isinstance(value, datetime):
        parsed = value
    else:
        raw = str(value or "").strip()
        if not raw:
            return None
        try:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _stamp(value: datetime) -> str:
    """Return one instant as a UTC ISO-8601 string."""
    return value.astimezone(timezone.utc).isoformat()


def _in_window(value: Any, start: datetime, end: datetime) -> bool:
    """Return whether a stored timestamp falls in the half-open window."""
    occurred = _parse_time(value)
    return occurred is not None and start < occurred <= end


def since_visit_counts(
    rows: Iterable[dict[str, Any]],
    *,
    since: str | datetime,
    until: str | datetime,
) -> dict[str, Any] | None:
    """Count the Home event window from one active-branch row snapshot.

    Args:
        rows: Rows from ``load_class_rows(include_intent_metadata=True)``. Each
            row carries owner identity metadata, optional notebook metadata and
            at most one saved active-branch message.
        since: The previous visit's recorded cutoff (server time only).
        until: The response's own generated timestamp.

    Returns:
        The four counts plus ``since``, ``until``, ``project_turns_without_timestamp``
        and ``coverage``. Returns ``None`` when either bound is unusable or the
        cutoff is not strictly before the response time, so a clock skew or a
        damaged record can never produce negative or invented counts.

    Side effects:
        None. The projection is pure and deterministic for a given row set.
    """
    start = _parse_time(since)
    end = _parse_time(until)
    if start is None or end is None or end <= start:
        return None
    registered_accounts: set[str] = set()
    guest_workspaces: set[str] = set()
    registered_contributors: set[str] = set()
    guest_contributors: set[str] = set()
    without_timestamp = 0
    for row in rows:
        user_id = str(row.get("user_id") or "").strip()
        if not user_id:
            continue
        registered = is_registered_account(row)
        guest = not registered and is_guest_identity(
            row.get("identifier"), row.get("cognito_sub")
        )
        if registered and _in_window(row.get("user_created_at"), start, end):
            registered_accounts.add(user_id)
        if (
            guest
            and str(row.get("notebook_id") or "").strip()
            and _in_window(row.get("user_created_at"), start, end)
        ):
            guest_workspaces.add(user_id)
        if not is_verified_project_turn(row):
            continue
        occurred = _parse_time(row.get("message_created_at"))
        if occurred is None:
            without_timestamp += 1
            continue
        if not start < occurred <= end:
            continue
        if registered:
            registered_contributors.add(user_id)
        elif guest:
            guest_contributors.add(user_id)
    return {
        "since": _stamp(start),
        "until": _stamp(end),
        "new_registered_accounts": len(registered_accounts),
        "new_guest_workspaces": len(guest_workspaces),
        "registered_project_contributors": len(registered_contributors),
        "guest_project_contributors": len(guest_contributors),
        "project_turns_without_timestamp": without_timestamp,
        "coverage": COVERAGE,
    }
