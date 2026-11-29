"""RED-first contract for the four-week registered contributor projection.

All fixtures are synthetic row dictionaries shaped like
``ProfessorAnalyticsRepository.load_class_rows`` output. No live data.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json

import pytest

from backend.professor_analytics.contributors import (
    COVERAGE_NOTE,
    PROMPT_INTENT_COVERAGE,
    PROMPT_INTENT_UNIT,
    PROMPT_INTENTS,
    SG_TIMEZONE,
    UNKNOWN_PROMPT_INTENT,
    follow_up_rows,
    project_page,
    weekly_contributor_series,
)

NOW = datetime(2026, 3, 18, 4, 0, tzinfo=timezone.utc)  # Wed 12:00 Asia/Singapore


def _row(
    user_id: str = "u1",
    *,
    identifier: str = "cognito:u1",
    cognito_sub: str | None = "sub-u1",
    role: str = "student",
    display_name: str = "Row One",
    notebook_id: str = "n1",
    title: str = "Synthetic project",
    stage: str | None = "concept_generation",
    created_at: str | None = "2026-03-12T02:00:00+00:00",
    message_id: str = "m1",
    message_role: str = "user",
    is_error: int = 0,
    metadata: dict | None = None,
) -> dict:
    return {
        "user_id": user_id,
        "display_name": display_name,
        "email": f"{user_id}@example.edu",
        "role": role,
        "identifier": identifier,
        "cognito_sub": cognito_sub,
        "user_created_at": "2026-01-01T00:00:00+00:00",
        "notebook_id": notebook_id,
        "title": title,
        "current_stage": stage,
        "notebook_created_at": "2026-01-01T00:00:00+00:00",
        "notebook_updated_at": created_at,
        "message_id": message_id,
        "message_role": message_role,
        "message_is_error": is_error,
        "message_created_at": created_at,
        "message_intent_metadata": (
            json.dumps(metadata) if metadata is not None else None
        ),
    }


def test_four_complete_monday_weeks_in_singapore_include_zero_weeks():
    """Exact boundaries: the current partial week is excluded and zero weeks stay zero."""
    rows = [
        # Monday 2026-02-16 00:00 SGT belongs to that complete week.
        _row(created_at="2026-02-15T16:00:00+00:00"),
        # Sunday 2026-02-22 23:59 SGT still belongs to the same week.
        _row(user_id="u2", identifier="cognito:u2", cognito_sub="sub-u2",
             created_at="2026-02-22T15:59:00+00:00"),
        # Monday 2026-02-23 00:00 SGT starts the next week.
        _row(user_id="u3", identifier="cognito:u3", cognito_sub="sub-u3",
             created_at="2026-02-22T16:00:00+00:00"),
        # Current partial week (Mon 2026-03-16) must not be mixed in.
        _row(user_id="u4", identifier="cognito:u4", cognito_sub="sub-u4",
             created_at="2026-03-16T01:00:00+00:00"),
    ]
    series = weekly_contributor_series(rows, now=NOW)
    assert series["timezone"] == str(SG_TIMEZONE)
    assert [week["week_start"] for week in series["weeks"]] == [
        "2026-02-16", "2026-02-23", "2026-03-02", "2026-03-09",
    ]
    assert [week["week_end"] for week in series["weeks"]] == [
        "2026-02-22", "2026-03-01", "2026-03-08", "2026-03-15",
    ]
    assert [week["distinct_contributors"] for week in series["weeks"]] == [2, 1, 0, 0]
    assert [week["saved_contributions"] for week in series["weeks"]] == [2, 1, 0, 0]
    assert series["current_partial_week"] == {
        "week_start": "2026-03-16",
        "distinct_contributors": 1,
        "saved_contributions": 1,
    }
    assert series["coverage"] == COVERAGE_NOTE


def test_multiple_notebooks_and_weeks_deduplicate_within_week_not_across():
    """One account with several notebooks counts once per week, never summed."""
    rows = [
        _row(notebook_id="n1", message_id="m1", created_at="2026-03-03T02:00:00+00:00"),
        _row(notebook_id="n2", message_id="m2", created_at="2026-03-04T02:00:00+00:00"),
        _row(notebook_id="n3", message_id="m3", created_at="2026-03-10T02:00:00+00:00"),
    ]
    series = weekly_contributor_series(rows, now=NOW)
    counts = {week["week_start"]: week["distinct_contributors"] for week in series["weeks"]}
    assert counts == {"2026-02-16": 0, "2026-02-23": 0, "2026-03-02": 1, "2026-03-09": 1}
    assert sum(counts.values()) == 2  # weekly units, not a people total


def test_guests_errors_revisions_and_missing_timestamps_are_ineligible():
    """Guest workspaces, failed turns, staff roles and bad clocks never count."""
    rows = [
        _row(identifier="guest:abc", cognito_sub=None, user_id="g1"),
        _row(role="lecturer", user_id="l1"),
        _row(message_role="assistant", user_id="u5", message_id="m5"),
        _row(is_error=1, user_id="u6", message_id="m6"),
        _row(created_at=None, user_id="u7", message_id="m7"),
        _row(created_at="not-a-time", user_id="u8", message_id="m8"),
        _row(identifier="local-student", cognito_sub=None, user_id="u9"),
        _row(identifier="cognito:u10", cognito_sub="sub-u10", user_id="u10"),
    ]
    series = weekly_contributor_series(rows, now=NOW)
    assert [week["distinct_contributors"] for week in series["weeks"]] == [0, 0, 0, 1]
    assert series["contributions_without_timestamp"] == 2


def test_follow_up_names_only_previously_active_registered_accounts():
    """Reasons name the observed event; silence-only and guest accounts are omitted."""
    rows = [
        _row(user_id="u1", display_name="Active Recent",
             created_at="2026-03-17T02:00:00+00:00"),
        _row(user_id="u2", display_name="Quiet Earlier",
             created_at="2026-03-01T02:00:00+00:00"),
        _row(user_id="u3", display_name="Silent",
             created_at=None, message_id="m9"),
        _row(user_id="g1", identifier="guest:xyz", cognito_sub=None,
             display_name="Guest", created_at="2026-03-01T02:00:00+00:00"),
    ]
    result = follow_up_rows(rows, now=NOW, inactive_days=7)
    assert result["threshold_days"] == 7
    assert [(row["name"], row["days_since_saved"]) for row in result["rows"]] == [
        ("Quiet Earlier", 17)
    ]
    row = result["rows"][0]
    assert row["id"] == "u2"
    assert row["last_saved_contribution"] == "2026-03-01T02:00:00+00:00"
    assert row["reasons"] == [{
        "code": "previously_active_no_recent_contribution",
        "reason": "Last saved contribution 17 days ago; follow-up threshold is 7 days.",
    }]


def test_projects_one_row_per_notebook_with_owner_scoped_pagination():
    """One project per notebook with saved student work; links carry owner scope."""
    rows = [
        _row(notebook_id="n1", title="Ferry terminal wayfinding",
             message_id="m1", created_at="2026-03-10T02:00:00+00:00"),
        _row(notebook_id="n1", title="Ferry terminal wayfinding",
             message_id="m2", created_at="2026-03-12T02:00:00+00:00"),
        _row(notebook_id="n2", title="Clinic queue redesign", stage=None,
             message_id="m3", created_at="2026-03-11T02:00:00+00:00"),
        _row(notebook_id="n3", title="Unrelated chat", message_role="assistant",
             message_id="m4", created_at="2026-03-11T02:00:00+00:00"),
    ]
    page = project_page(rows, search="", page=1, page_size=1)
    assert page["total"] == 2
    assert page["page_count"] == 2
    first = page["rows"][0]
    assert first == {
        "notebook_id": "n1",
        "title": "Ferry terminal wayfinding",
        "current_stage": "Concept generation",
        "last_saved_contribution": "2026-03-12T02:00:00+00:00",
        "owner_student_id": "u1",
    }
    second = project_page(rows, search="", page=2, page_size=1)["rows"][0]
    assert second["current_stage"] == "Unknown"
    assert project_page(rows, search="ferry", page=1, page_size=25)["total"] == 1
    assert project_page(rows, search="no such project", page=1)["rows"] == []
    assert project_page(rows, search="", page=0, page_size=999)["page_size"] == 50
    long_title = "x" * 500
    page = project_page([_row(title=long_title)], search="", page=1)
    assert page["rows"][0]["title"] == "x" * 500


def test_projection_rejects_missing_rows_gracefully():
    """An empty snapshot yields honest zero weeks and empty tables."""
    series = weekly_contributor_series([], now=NOW)
    assert len(series["weeks"]) == 4
    assert all(week["distinct_contributors"] == 0 for week in series["weeks"])
    assert follow_up_rows([], now=NOW, inactive_days=7)["rows"] == []
    assert project_page([], search="", page=1)["total"] == 0


def test_naive_timestamps_are_treated_as_utc_not_local():
    """A timestamp without an offset is UTC, matching the rest of analytics."""
    series = weekly_contributor_series(
        [_row(created_at="2026-03-08T16:00:00")], now=NOW
    )
    assert [week["distinct_contributors"] for week in series["weeks"]] == [0, 0, 0, 1]


def test_weekly_prompt_counts_split_by_stored_intent_with_an_unknown_bucket():
    """Chart-ready counts per complete week; unrecorded intent is never guessed.

    Only saved, non-error, registered student turns on the active branch count.
    A turn with absent, unparsable or unrecognised stored intent is ``unknown``,
    and the current partial week never appears in this series.
    """
    rows = [
        _row(message_id="m1", created_at="2026-03-02T01:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(user_id="u2", identifier="cognito:u2", cognito_sub="sub-u2",
             message_id="m2", created_at="2026-03-03T01:00:00+00:00",
             metadata={"interaction_intent": "project_coaching"}),
        _row(user_id="u3", identifier="cognito:u3", cognito_sub="sub-u3",
             message_id="m3", created_at="2026-03-04T01:00:00+00:00",
             metadata={"interaction_intent": "improve_design"}),
        _row(message_id="m4", created_at="2026-03-05T01:00:00+00:00"),  # unknown
        _row(message_id="m5", created_at="2026-03-06T01:00:00+00:00",
             metadata={"interaction_intent": "opinion"}),  # unrecognised: unknown
        _row(message_id="m6", created_at="2026-03-10T01:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(user_id="u2", identifier="cognito:u2", cognito_sub="sub-u2",
             message_id="m7", created_at="2026-03-11T01:00:00+00:00",
             metadata={"interaction_intent": "project_coaching"}),
        # Assistant turns, guests and failed turns are not student prompts.
        _row(message_id="m8", message_role="assistant", created_at="2026-03-10T02:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(user_id="g1", identifier="guest:abc", cognito_sub=None,
             message_id="m9", created_at="2026-03-10T02:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(message_id="m10", is_error=1, created_at="2026-03-10T02:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        # Current partial week: counted in contributor totals, absent here.
        _row(message_id="m11", created_at="2026-03-16T01:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
    ]
    series = weekly_contributor_series(rows, now=NOW)
    prompts = series["prompt_intents"]
    assert prompts["unit"] == PROMPT_INTENT_UNIT == "saved student turns"
    assert prompts["timezone"] == str(SG_TIMEZONE) == "Asia/Singapore"
    assert prompts["intents"] == [*PROMPT_INTENTS, UNKNOWN_PROMPT_INTENT]
    assert prompts["coverage"] == PROMPT_INTENT_COVERAGE
    assert [week["week_start"] for week in prompts["weeks"]] == [
        "2026-02-16", "2026-02-23", "2026-03-02", "2026-03-09",
    ]
    assert [week["counts"] for week in prompts["weeks"]] == [
        {"lecture_help": 0, "improve_design": 0, "project_coaching": 0, "unknown": 0},
        {"lecture_help": 0, "improve_design": 0, "project_coaching": 0, "unknown": 0},
        {"lecture_help": 1, "improve_design": 1, "project_coaching": 1, "unknown": 2},
        {"lecture_help": 1, "improve_design": 0, "project_coaching": 1, "unknown": 0},
    ]
    assert [week["total"] for week in prompts["weeks"]] == [0, 0, 5, 2]
    # The same eligible turns, so the per-week totals agree with the existing unit.
    assert [week["total"] for week in prompts["weeks"]] == [
        week["saved_contributions"] for week in series["weeks"]
    ]


def test_prompt_counts_use_the_same_complete_singapore_week_boundary():
    """Sunday 23:59 and Monday 00:00 Asia/Singapore fall in different weeks."""
    rows = [
        _row(message_id="sun", created_at="2026-02-22T15:59:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(user_id="u2", identifier="cognito:u2", cognito_sub="sub-u2",
             message_id="mon", created_at="2026-02-22T16:00:00+00:00",
             metadata={"interaction_intent": "project_coaching"}),
    ]
    weeks = weekly_contributor_series(rows, now=NOW)["prompt_intents"]["weeks"]
    counts = {week["week_start"]: week["counts"] for week in weeks}
    assert counts["2026-02-16"] == {
        "lecture_help": 1, "improve_design": 0, "project_coaching": 0, "unknown": 0,
    }
    assert counts["2026-02-23"] == {
        "lecture_help": 0, "improve_design": 0, "project_coaching": 1, "unknown": 0,
    }
    assert counts["2026-03-02"]["lecture_help"] == 0
    empty = weekly_contributor_series([], now=NOW)["prompt_intents"]
    assert [week["total"] for week in empty["weeks"]] == [0, 0, 0, 0]


def test_guest_only_project_is_excluded_from_the_project_table():
    """A guest-owned notebook is not a project in v1, matching contributor rules."""
    rows = [
        _row(user_id="g1", identifier="guest:abc", cognito_sub=None,
             notebook_id="guest-n1", title="Guest scratch"),
        _row(notebook_id="p1", title="Registered project"),
    ]
    page = project_page(rows, search="", page=1)
    assert [row["notebook_id"] for row in page["rows"]] == ["p1"]
    assert page["total"] == 1


def test_general_qa_only_notebook_is_not_a_project():
    """Stored lecture-help intent never counts as project work; unlabelled stays unknown."""
    rows = [
        _row(notebook_id="qa1", message_id="m1", created_at="2026-03-12T02:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(notebook_id="qa1", message_id="m2", created_at="2026-03-13T02:00:00+00:00",
             metadata={"interaction_intent": "lecture_help"}),
        _row(notebook_id="p1", message_id="m3",
             metadata={"interaction_intent": "project_coaching"}),
        _row(notebook_id="legacy", message_id="m4"),  # no stored intent: unknown
    ]
    page = project_page(rows, search="", page=1)
    assert sorted(row["notebook_id"] for row in page["rows"]) == ["legacy", "p1"]


def test_notebook_with_any_non_qa_saved_turn_remains_a_project():
    """One design turn is enough evidence of project work in a mixed notebook."""
    rows = [
        _row(notebook_id="mixed", message_id="m1",
             metadata={"interaction_intent": "lecture_help"}),
        _row(notebook_id="mixed", message_id="m2",
             metadata={"interaction_intent": "project_coaching"}),
    ]
    assert [row["notebook_id"] for row in project_page(rows)["rows"]] == ["mixed"]


def test_repeated_message_rows_for_one_notebook_are_one_project():
    """The canonical linkage is the notebook id; extra chat rows never duplicate it."""
    rows = [
        _row(notebook_id="n1", message_id="m1"),
        _row(notebook_id="n1", message_id="m2"),
        _row(notebook_id="n1", message_id="m3", metadata={"interaction_intent": "lecture_help"}),
    ]
    page = project_page(rows, search="", page=1)
    assert page["total"] == 1
    assert page["rows"][0]["notebook_id"] == "n1"
