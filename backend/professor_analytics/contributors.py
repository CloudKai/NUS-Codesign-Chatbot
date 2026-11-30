"""Pure projections for the v1 lecturer research dashboard.

The module reads only bounded row metadata already produced by
``ProfessorAnalyticsRepository.load_class_rows`` (active conversation branch,
no message text). It never opens a database, never calls a model, and never
joins guest identities to people.

Definitions used here, and disclosed in the UI and API payload:

* A contributor is an eligible, registered account with at least one saved,
  non-error, student-authored turn on an active conversation branch.
* Weeks are complete Monday-start weeks in ``Asia/Singapore``. An account is
  counted once per week, across all of its notebooks. Weekly counts are never
  summed into a people total.
* Guest-only workspaces are excluded from v1 and said so; unknown is not zero.
* Follow-up names only previously active registered accounts whose last saved
  contribution is at least the configured inactivity threshold old. Silence
  with no saved work on record is unknown, not a follow-up reason.
* A project is one notebook owned by a registered account or an unclaimed
  guest owner with at least one saved eligible student turn that is not stored
  as general lecture-help Q&A. Notebook id is the canonical linkage: extra chat
  rows never duplicate a project, and notebooks without stored intent metadata
  stay counted as unknown rather than being reclassified from message text.
"""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from .guest_identity import is_guest_identity, project_student_identity

SG_TIMEZONE = ZoneInfo("Asia/Singapore")
COMPLETE_WEEKS = 4
MAX_PROJECT_PAGE_SIZE = 50
COVERAGE_NOTE = (
    "Registered accounts only. A contributor has at least one saved, non-error "
    "student turn on an active branch in that complete Singapore week. Guest "
    "workspaces and accounts with no saved work are excluded; missing data is "
    "unknown, not zero. Weeks are not summed into a people total."
)
_PROJECT_PAGE_DEFAULT = 25
_INELIGIBLE_ROLES = frozenset({"lecturer", "admin"})
PROJECT_INTENTS = frozenset({"improve_design", "project_coaching"})
"""Stored client intents that count as declared project work."""

PROMPT_INTENTS = ("lecture_help", "improve_design", "project_coaching")
"""Stored intents that classify a saved student turn, in chart order."""

UNKNOWN_PROMPT_INTENT = "unknown"
"""Bucket for a saved student turn whose stored intent is absent or unrecognised."""

PROMPT_INTENT_UNIT = "saved student turns"
PROMPT_INTENT_COVERAGE = (
    "Registered accounts only. Each count is a saved, non-error, student-authored "
    "turn on an active conversation branch, grouped by its stored intent for that "
    "complete Monday-start Asia/Singapore week. Turns with no stored or recognised "
    "intent stay in 'unknown' and are never inferred from prompt text. Weeks with "
    "no saved turns are zero; the current partial week is excluded."
)


def _parse_time(value: Any) -> datetime | None:
    """Parse a persisted ISO timestamp defensively, treating naive values as UTC."""
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _stage_label(stage: Any) -> str:
    """Render an authoritative stage id, or ``Unknown`` when none is recorded."""
    raw = str(stage or "").strip()
    if not raw:
        return "Unknown"
    from backend.learning.stages import STAGE_BY_ID

    spec = STAGE_BY_ID.get(raw)
    return spec.label if spec is not None else raw.replace("_", " ").title()


def _is_registered(row: dict[str, Any]) -> bool:
    """Return whether the owner row is a claimed registered account in v1."""
    if str(row.get("role") or "student").strip().lower() in _INELIGIBLE_ROLES:
        return False
    if str(row.get("cognito_sub") or "").strip():
        return True
    identifier = str(row.get("identifier") or "").strip()
    if not identifier or identifier == "local-student":
        return False
    return not identifier.startswith("guest:")


def is_registered_account(row: dict[str, Any]) -> bool:
    """Return whether one class row belongs to a registered student account.

    Args:
        row: One row from ``load_class_rows``, carrying owner role, identifier
            and cognito subject.

    Returns:
        ``True`` for a claimed registered student account; ``False`` for staff,
        the local demo owner and unclaimed guest owners.
    """
    return _is_registered(row)


def _eligible_turn(row: dict[str, Any]) -> bool:
    """Return whether one row is a saved, non-error, student-authored turn."""
    if str(row.get("message_id") or "").strip() == "":
        return False
    if str(row.get("message_role") or "").strip().lower() != "user":
        return False
    if bool(row.get("message_is_error")):
        return False
    return str(row.get("notebook_id") or "").strip() != ""


def _stored_intent(row: dict[str, Any]) -> str | None:
    """Return one saved turn's stored intent string, or ``None`` when unknown.

    Absent, empty, unparsable or non-object metadata is unknown, never guessed
    from message text.
    """
    raw = row.get("message_intent_metadata")
    if not raw:
        return None
    try:
        metadata = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return None
    if not isinstance(metadata, dict):
        return None
    return str(metadata.get("interaction_intent") or "").strip() or None


def _is_project_owner(row: dict[str, Any]) -> bool:
    """Return whether one row's owner may hold project work.

    Registered student accounts and unclaimed guest owners both qualify, because
    learners may use the pilot without an account. Staff roles and the local
    demo owner stay excluded.
    """
    if str(row.get("role") or "student").strip().lower() in _INELIGIBLE_ROLES:
        return False
    return _is_registered(row) or is_guest_identity(
        row.get("identifier"), row.get("cognito_sub")
    )


def _project_turn(row: dict[str, Any]) -> bool:
    """Return whether a row is saved project work rather than general Q&A.

    Only stored turn metadata is read. A row with no readable intent is
    unknown, not inferred from message text, so it stays project work.
    """
    if not _eligible_turn(row) or not _is_project_owner(row):
        return False
    return _stored_intent(row) != "lecture_help"


def is_verified_project_turn(row: dict[str, Any]) -> bool:
    """Return whether a row is saved work with a readable project intent.

    Unlike the all-time project projection, an absent or unreadable intent is
    unknown and therefore not a verified claim; only a stored intent in
    :data:`PROJECT_INTENTS` qualifies.

    Args:
        row: One row from ``load_class_rows(include_intent_metadata=True)``.

    Returns:
        ``True`` for a saved, non-error student turn on an active branch whose
        stored intent is a known project intent; ``False`` otherwise.
    """
    return _eligible_turn(row) and _stored_intent(row) in PROJECT_INTENTS


def _intent_bucket(row: dict[str, Any]) -> str:
    """Return the stored intent for one saved student turn, or ``unknown``.

    Only exact stored values in :data:`PROMPT_INTENTS` are reported. Absent,
    malformed or unrecognised values are unknown and never guessed from text.
    """
    stored = _stored_intent(row)
    return stored if stored in PROMPT_INTENTS else UNKNOWN_PROMPT_INTENT


def _local_date(value: datetime) -> date:
    """Return the Asia/Singapore calendar date for one instant."""
    return value.astimezone(SG_TIMEZONE).date()


def _week_start(today: date) -> date:
    """Return the Monday that starts ``today``'s Monday-start week."""
    return today - timedelta(days=today.weekday())


def _complete_week_starts(now: datetime, weeks: int = COMPLETE_WEEKS) -> list[date]:
    """Return the last ``weeks`` complete Monday-start weeks, oldest first."""
    current = _week_start(_local_date(now))
    return [current - timedelta(days=7 * offset) for offset in range(weeks, 0, -1)]


def weekly_contributor_series(
    rows: Iterable[dict[str, Any]],
    *,
    now: datetime,
    weeks: int = COMPLETE_WEEKS,
) -> dict[str, Any]:
    """Count distinct registered contributors and prompt intents per complete week.

    Zero weeks are emitted explicitly. The current partial week is reported
    separately so it can never be mixed into completed-week totals. Prompt
    intent counts use the same eligible turns, so they always reconcile with
    each week's ``saved_contributions``.
    """
    starts = _complete_week_starts(now, weeks)
    buckets = (*PROMPT_INTENTS, UNKNOWN_PROMPT_INTENT)
    windows = {
        start: {"week_start": start.isoformat(), "week_end": (start + timedelta(days=6)).isoformat(),
                "accounts": set(), "saved_contributions": 0,
                "prompts": dict.fromkeys(buckets, 0)}
        for start in starts
    }
    current_start = starts[0] + timedelta(days=7 * len(starts))
    current = {"week_start": current_start.isoformat(), "accounts": set(), "saved_contributions": 0}
    without_timestamp = 0
    for row in rows:
        if not _eligible_turn(row) or not _is_registered(row):
            continue
        occurred = _parse_time(row.get("message_created_at"))
        if occurred is None:
            without_timestamp += 1
            continue
        day = _local_date(occurred)
        start = _week_start(day)
        if start in windows:
            entry = windows[start]
        elif start == current_start:
            entry = current
        else:
            continue
        entry["accounts"].add(str(row.get("user_id") or ""))
        entry["saved_contributions"] += 1
        # Prompt counts reuse the exact same eligible-turn predicate and week
        # window, so a week's prompt total always equals its saved contributions.
        if start in windows:
            entry["prompts"][_intent_bucket(row)] += 1
    return {
        "generated_at": now.isoformat(),
        "timezone": str(SG_TIMEZONE),
        "weeks": [
            {
                "week_start": entry["week_start"],
                "week_end": entry["week_end"],
                "distinct_contributors": len(entry["accounts"]),
                "saved_contributions": entry["saved_contributions"],
            }
            for entry in windows.values()
        ],
        "current_partial_week": {
            "week_start": current["week_start"],
            "distinct_contributors": len(current["accounts"]),
            "saved_contributions": current["saved_contributions"],
        },
        "contributions_without_timestamp": without_timestamp,
        "prompt_intents": {
            "unit": PROMPT_INTENT_UNIT,
            "timezone": str(SG_TIMEZONE),
            "intents": list(buckets),
            "weeks": [
                {
                    "week_start": entry["week_start"],
                    "week_end": entry["week_end"],
                    "counts": dict(entry["prompts"]),
                    "total": sum(entry["prompts"].values()),
                }
                for entry in windows.values()
            ],
            "coverage": PROMPT_INTENT_COVERAGE,
        },
        "coverage": COVERAGE_NOTE,
    }


def follow_up_rows(
    rows: Iterable[dict[str, Any]], *, now: datetime, inactive_days: int
) -> dict[str, Any]:
    """Return previously active registered accounts past the inactivity threshold.

    Only the observed last-saved-contribution event is named. The wording is
    factual and does not assert disengagement, risk, or ability.
    """
    seen: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not _eligible_turn(row) or not _is_registered(row):
            continue
        occurred = _parse_time(row.get("message_created_at"))
        if occurred is None:
            continue
        user_id = str(row.get("user_id") or "")
        entry = seen.setdefault(
            user_id,
            {"id": user_id, "name": str(row.get("display_name") or "Student"),
             "last": occurred,
             "latest_project": str(row.get("title") or "").strip() or None},
        )
        if occurred > entry["last"]:
            entry["last"] = occurred
            entry["latest_project"] = str(row.get("title") or "").strip() or None
    result = []
    threshold = timedelta(days=max(int(inactive_days), 0))
    for entry in seen.values():
        elapsed = now - entry["last"]
        if elapsed < threshold:
            continue
        days = max(elapsed.days, 0)
        result.append({
            "id": entry["id"],
            "name": entry["name"],
            "last_saved_contribution": entry["last"].isoformat(),
            "days_since_saved": days,
            "latest_project": entry.get("latest_project"),
            "reasons": [{
                "code": "previously_active_no_recent_contribution",
                "reason": (
                    f"Last saved contribution {days} days ago; "
                    f"follow-up threshold is {int(inactive_days)} days."
                ),
            }],
        })
    result.sort(key=lambda item: (-item["days_since_saved"], item["name"].lower(), item["id"]))
    return {
        "generated_at": now.isoformat(),
        "threshold_days": int(inactive_days),
        "rows": result,
    }


def _project_rows(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return one public row per notebook with saved eligible project work.

    Notebook id is the canonical unit, so extra chats never duplicate a row.
    Each row carries the lecturer-safe owner projection: registered owners keep
    their current id and display name, and guests keep their opaque pseudonym.
    """
    projects: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not _project_turn(row):
            continue
        occurred = _parse_time(row.get("message_created_at"))
        notebook_id = str(row.get("notebook_id") or "")
        entry = projects.get(notebook_id)
        if entry is None:
            identity = project_student_identity(
                owner_id=str(row.get("user_id") or ""),
                identifier=row.get("identifier"),
                cognito_sub=row.get("cognito_sub"),
                display_name=row.get("display_name"),
                email=row.get("email"),
            )
            projects[notebook_id] = {
                "notebook_id": notebook_id,
                "title": str(row.get("title") or "").strip() or "Untitled project",
                "current_stage": _stage_label(row.get("current_stage")),
                "last_saved_contribution": None,
                "owner_student_id": identity.id,
                "owner_name": identity.name,
                "owner_type": "guest" if identity.is_guest else "student",
                "_last": occurred,
            }
            entry = projects[notebook_id]
        if occurred is not None and (entry["_last"] is None or occurred > entry["_last"]):
            entry["_last"] = occurred
    for entry in projects.values():
        last = entry.pop("_last")
        entry["last_saved_contribution"] = last.isoformat() if last else None
    return list(projects.values())


def project_page(
    rows: Iterable[dict[str, Any]],
    *,
    search: str = "",
    page: int = 1,
    page_size: int = _PROJECT_PAGE_DEFAULT,
    owner_id: str | None = None,
) -> dict[str, Any]:
    """Return one page of distinct projects, filterable by owner and searchable.

    The owner filter is exact equality against the projected public owner id and
    runs before ordering and slicing, so ``total`` is the whole filtered set.
    An unknown or empty owner is an empty page, not an error.
    """
    selected = _project_rows(rows)
    owner = str(owner_id or "").strip()
    if owner:
        selected = [
            entry for entry in selected if entry["owner_student_id"] == owner
        ]
    needle = str(search or "").strip().lower()
    selected = [
        entry for entry in selected
        if not needle or needle in entry["title"].lower()
    ]
    selected.sort(key=lambda item: (
        item["last_saved_contribution"] is None,
        -(datetime.fromisoformat(item["last_saved_contribution"]).timestamp()
          if item["last_saved_contribution"] else 0.0),
        item["title"].lower(),
        item["notebook_id"],
    ))
    size = min(max(int(page_size or _PROJECT_PAGE_DEFAULT), 1), MAX_PROJECT_PAGE_SIZE)
    number = max(int(page or 1), 1)
    start = (number - 1) * size
    return {
        "rows": selected[start:start + size],
        "total": len(selected),
        "page": number,
        "page_size": size,
        "page_count": max((len(selected) + size - 1) // size, 1),
    }


def project_owner_counts(rows: Iterable[dict[str, Any]]) -> dict[str, int]:
    """Count distinct qualifying notebooks per public owner identity.

    Grouping the same projection :func:`project_page` uses guarantees each
    owner's count equals the ``total`` of their filtered project page. Owners
    with no qualifying notebook are absent; callers read them as zero.
    """
    counts: dict[str, int] = {}
    for entry in _project_rows(rows):
        owner = entry["owner_student_id"]
        counts[owner] = counts.get(owner, 0) + 1
    return counts
