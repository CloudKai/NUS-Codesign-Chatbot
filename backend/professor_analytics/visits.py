"""Server-side memory of one staff member's previous lecturer Home visit.

The lecturer Home screen compares today's stage counts with the counts recorded
during that staff member's previous visit. A visit is a run of successful Home
reads by one authenticated staff account separated by less than
``HOME_VISIT_IDLE``. Refreshing the page or opening a second tab inside that
window continues the same visit, so the baseline cannot drift just because the
browser re-read the endpoint; only a new visit moves it forward.

Only the class stage counts cross the boundary. Names, account identifiers,
notebook titles, transcripts and storage keys are never stored here, and the
stored value is scoped by the authenticated staff account id. Nothing is
inferred about individual students: the comparison is a difference between two
recorded projections of the same "one latest notebook per account" unit.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from .models import HomeVisitComparison, StageCountDelta, StageDistributionItem

HOME_VISIT_UNIT = "workspace accounts"
"""The unit of ``stage_distribution``: eligible accounts, one latest notebook."""

HOME_VISIT_IDLE = timedelta(minutes=30)
"""Gap after which the next Home read starts a new visit."""

HOME_VISIT_KEY_PREFIX = "professor.home.visit:"
"""Prefix for the per-staff ``system_metadata`` record."""


@dataclass(frozen=True)
class HomeVisitState:
    """Durable visit boundary plus the last snapshot recorded inside it."""

    visit_started_at: str
    last_seen_at: str
    snapshot: dict[str, int]
    baseline: dict[str, int] | None
    baseline_captured_at: str | None

    def as_dict(self) -> dict[str, Any]:
        """Serialise the record for ``system_metadata`` storage."""
        return {
            "visit_started_at": self.visit_started_at,
            "last_seen_at": self.last_seen_at,
            "snapshot": dict(self.snapshot),
            "baseline": dict(self.baseline) if self.baseline is not None else None,
            "baseline_captured_at": self.baseline_captured_at,
        }


def home_visit_key(staff_user_id: str) -> str:
    """Return the storage key for one authenticated staff account.

    Args:
        staff_user_id: Internal id of the staff account that read Home.

    Returns:
        A key no longer than the store's 160 character limit.

    Raises:
        ValueError: When the staff id is missing.
    """
    cleaned = str(staff_user_id or "").strip()
    if not cleaned:
        raise ValueError("Invalid staff id")
    return f"{HOME_VISIT_KEY_PREFIX}{cleaned}"


def stage_counts(distribution: Iterable[StageDistributionItem]) -> dict[str, int]:
    """Return ordered ``stage label -> count`` pairs from the stage projection.

    Args:
        distribution: The same rows the Home response renders.

    Returns:
        Counts keyed by the student-facing stage label, in response order.
    """
    return {item.stage: int(item.count) for item in distribution}


def _stamp(now: datetime) -> str:
    """Return an ISO-8601 UTC timestamp for a stored visit boundary."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc).isoformat()


def _parse_stamp(value: Any) -> datetime | None:
    """Parse one stored ISO timestamp, or return ``None`` when unusable."""
    raw = str(value or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _clean_counts(value: Any) -> dict[str, int] | None:
    """Return a validated count mapping, or ``None`` when it is not usable.

    Untrusted stored values are treated as absent rather than coerced, so a
    damaged record can never produce a fabricated comparison.
    """
    if not isinstance(value, dict) or not value:
        return None
    counts: dict[str, int] = {}
    for stage, count in value.items():
        if not isinstance(stage, str) or not stage:
            return None
        if isinstance(count, bool) or not isinstance(count, int) or count < 0:
            return None
        counts[stage] = count
    return counts


def load_state(value: dict[str, Any] | None) -> HomeVisitState | None:
    """Validate one stored record, returning ``None`` when it is unusable."""
    if not isinstance(value, dict):
        return None
    started = value.get("visit_started_at")
    seen = value.get("last_seen_at")
    snapshot = _clean_counts(value.get("snapshot"))
    baseline = value.get("baseline")
    baseline_captured = value.get("baseline_captured_at")
    if not isinstance(started, str) or not started:
        return None
    if not isinstance(seen, str) or not seen:
        return None
    if snapshot is None:
        return None
    if baseline is not None:
        baseline = _clean_counts(baseline)
        if baseline is None or not isinstance(baseline_captured, str):
            return None
    elif baseline_captured is not None:
        return None
    if _parse_stamp(started) is None or _parse_stamp(seen) is None:
        return None
    return HomeVisitState(
        visit_started_at=started,
        last_seen_at=seen,
        snapshot=snapshot,
        baseline=dict(baseline) if baseline is not None else None,
        baseline_captured_at=baseline_captured,
    )


def compare_counts(
    previous: dict[str, int] | None,
    current: dict[str, int],
    *,
    previous_captured_at: str | None,
) -> HomeVisitComparison:
    """Describe current counts against an earlier snapshot, without inference.

    Rows follow the current projection order; a stage that only exists in the
    previous snapshot is appended so its loss stays visible.
    """
    if previous is None:
        return HomeVisitComparison(unit=HOME_VISIT_UNIT, first_visit=True)
    stages = list(current) + [stage for stage in previous if stage not in current]
    changes = [
        StageCountDelta(
            stage=stage,
            previous=previous.get(stage, 0),
            current=current.get(stage, 0),
            delta=current.get(stage, 0) - previous.get(stage, 0),
        )
        for stage in stages
    ]
    return HomeVisitComparison(
        unit=HOME_VISIT_UNIT,
        first_visit=False,
        previous_captured_at=previous_captured_at,
        changes=changes,
    )


def advance_home_visit(
    stored: dict[str, Any] | None,
    current: dict[str, int],
    *,
    now: datetime,
) -> tuple[HomeVisitState, HomeVisitComparison]:
    """Record one successful Home read and return its comparison.

    Args:
        stored: The raw ``system_metadata`` value, or ``None`` on a first read.
        current: Stage counts from the response being returned now.
        now: Server time for this read; callers never accept client time.

    Returns:
        The state to persist and the comparison to return to the browser. An
        absent or damaged record yields ``first_visit=True`` with no changes.
    """
    stamp = _stamp(now)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    state = load_state(stored)
    if state is None:
        state = HomeVisitState(
            visit_started_at=stamp,
            last_seen_at=stamp,
            snapshot=dict(current),
            baseline=None,
            baseline_captured_at=None,
        )
        return state, compare_counts(None, current, previous_captured_at=None)
    last_seen = _parse_stamp(state.last_seen_at)
    idle = now - last_seen if last_seen is not None else None
    if idle is None or idle > HOME_VISIT_IDLE:
        # A new visit: the previous visit's last recorded projection becomes
        # the baseline, and it stays fixed for every read in this visit.
        rolled = HomeVisitState(
            visit_started_at=stamp,
            last_seen_at=stamp,
            snapshot=dict(current),
            baseline=dict(state.snapshot),
            baseline_captured_at=state.last_seen_at,
        )
        return rolled, compare_counts(
            rolled.baseline, current, previous_captured_at=rolled.baseline_captured_at
        )
    state = HomeVisitState(
        visit_started_at=state.visit_started_at,
        last_seen_at=stamp,
        snapshot=dict(current),
        baseline=state.baseline,
        baseline_captured_at=state.baseline_captured_at,
    )
    return state, compare_counts(
        state.baseline, current, previous_captured_at=state.baseline_captured_at
    )
