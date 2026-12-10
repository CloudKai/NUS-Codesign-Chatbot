"""Unit tests for deterministic stage-move enter/revisit briefings."""

from __future__ import annotations

from backend.learning.stage_briefing import compose_stage_move_briefing
from backend.student_journey import default_journey, normalize_journey


def test_already_selected_returns_none() -> None:
    assert (
        compose_stage_move_briefing(
            target_stage="concept_generation",
            journey=default_journey(),
            already_selected=True,
        )
        is None
    )


def test_enter_briefing_includes_heading_purpose_and_how_commands() -> None:
    journey = normalize_journey(
        {
            **default_journey(),
            "working_conclusion": "Older pedestrians need more crossing time at night.",
            "completed_stages": ["problem_identification"],
            "current_stage": "problem_identification",
        }
    )
    text = compose_stage_move_briefing(
        target_stage="concept_generation",
        journey=journey,
        messages=[
            {
                "role": "user",
                "content": "Crossing times feel too short for older adults.",
            }
        ],
    )
    assert text is not None
    assert text.startswith("Moved to Stage: Concept generation.")
    assert "Generate and compare plausible concepts" in text
    assert "Older pedestrians need more crossing time at night." in text
    assert "What to work on next:" in text
    assert "1." in text and "2." in text
    assert "What to improve:" not in text


def test_revisit_briefing_uses_areas_and_working_conclusion() -> None:
    journey = normalize_journey(
        {
            **default_journey(),
            "working_conclusion": "Night crossing remains the core risk.",
            "completed_stages": ["problem_identification", "concept_generation"],
            "current_stage": "concept_generation",
        }
    )
    reviews = {
        "jobs": {},
        "reviews": {
            "problem_identification": {
                "stage": "problem_identification",
                "summary": "Solid framing.",
                "strengths": ["Named the users."],
                "areas_to_revisit": [
                    "Make the night-time constraint explicit.",
                    "Name who is most affected.",
                ],
                "reasoning_progress": "",
                "important_message_ids": [],
                "important_artifacts": {},
                "facione_scores": {},
                "conversation_revision": 1,
            }
        },
        "unread": False,
    }
    text = compose_stage_move_briefing(
        target_stage="problem_identification",
        journey=journey,
        journey_stage_reviews=reviews,
        deep_review_snapshot={
            "working_conclusion": "Night crossing remains the core risk.",
        },
    )
    assert text is not None
    assert text.startswith("Moved to Stage: Problem identification.")
    assert "Night crossing remains the core risk." in text
    assert "What to improve:" in text
    assert "Make the night-time constraint explicit." in text
    assert "How to improve:" in text
    assert "Revise your work so that you address:" in text


def test_revisit_without_areas_falls_back_to_stage_how() -> None:
    journey = normalize_journey(
        {
            **default_journey(),
            "completed_stages": ["problem_identification"],
            "current_stage": "concept_generation",
        }
    )
    text = compose_stage_move_briefing(
        target_stage="problem_identification",
        journey=journey,
        messages=[],
    )
    assert text is not None
    assert text.startswith("Moved to Stage: Problem identification.")
    assert "Revisit Problem identification" in text
    assert "How to improve:" in text
    assert "1." in text and "2." in text


_REFLECTION_JOURNEY = {
    "current_stage": "ethics_critical",
    "completed_stages": [
        "problem_identification", "concept_generation",
        "design_specification", "ethics_critical",
    ],
}


def _user(content: str, stage: str, **meta: object) -> dict[str, object]:
    return {"role": "user", "content": content, "metadata": {"thinking_stage": stage, **meta}}


def test_reflection_opening_quotes_the_students_own_hmw() -> None:
    """Entering Reflection quotes the student's HMW and asks what changed."""
    hmw = "How might we help older residents cross the market road so they reach shops without rushing?"
    text = compose_stage_move_briefing(
        target_stage="reflection",
        journey=normalize_journey(_REFLECTION_JOURNEY),
        messages=[
            _user("Older residents struggle at the market crossing.", "problem_identification"),
            _user(hmw, "problem_identification"),
            _user("We chose a refuge island.", "concept_generation"),
        ],
    )
    assert text is not None
    assert f"You wrote earlier: \"{hmw}\"" in text
    assert "What changed in your thinking since then" in text


def test_reflection_opening_ignores_lecture_help_and_evaluation_requests() -> None:
    """Only the student's own project work is quoted; otherwise the usual copy stays."""
    text = compose_stage_move_briefing(
        target_stage="reflection",
        journey=normalize_journey(_REFLECTION_JOURNEY),
        messages=[
            _user("What is the double diamond?", "problem_identification", interaction_intent="lecture_help"),
            _user("Evaluate my HMW.", "problem_identification"),
        ],
    )
    assert text is not None
    assert "You wrote earlier" not in text
    assert text.startswith("Moved to Stage: Reflection.")


def test_reflection_opening_prefers_latest_problem_work_without_an_hmw() -> None:
    """Without an HMW the newest substantive Problem Identification message is quoted."""
    text = compose_stage_move_briefing(
        target_stage="reflection",
        journey=normalize_journey(_REFLECTION_JOURNEY),
        messages=[
            _user("Crossing is hard.", "problem_identification"),
            _user("Older residents cannot finish crossing before the signal changes.", "problem_identification"),
        ],
    )
    assert text is not None
    assert 'You wrote earlier: "Older residents cannot finish crossing before the signal changes."' in text


def test_reflection_opening_bounds_the_quote() -> None:
    """A long contribution is trimmed so the opening stays short."""
    long_text = "How might we " + "help older residents cross safely " * 20
    text = compose_stage_move_briefing(
        target_stage="reflection",
        journey=normalize_journey(_REFLECTION_JOURNEY),
        messages=[_user(long_text, "problem_identification")],
    )
    assert text is not None
    quoted = text.split('You wrote earlier: "', 1)[1].split('"', 1)[0]
    assert len(quoted) <= 200
    assert quoted.endswith("…")


def test_other_stage_openings_do_not_quote_earlier_work() -> None:
    """The quoted opening is specific to Reflection."""
    text = compose_stage_move_briefing(
        target_stage="concept_generation",
        journey=normalize_journey({"current_stage": "problem_identification", "completed_stages": ["problem_identification"]}),
        messages=[_user("How might we help older residents cross safely so they feel calm?", "problem_identification")],
    )
    assert text is not None
    assert "You wrote earlier" not in text
