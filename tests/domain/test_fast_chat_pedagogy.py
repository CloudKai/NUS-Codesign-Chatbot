"""Fast-chat must include the canonical shared coaching and stage prompts."""

from __future__ import annotations

from agentcore_runtime.prompts.loader import (
    COACHING_TOPICS,
    load_shared_coaching,
    load_stage_prompt,
)
from agentcore_runtime.specialists.fast_chat import (
    fast_chat_system_prompt,
    shared_coaching_for_fast_chat,
)
from backend.domain import CoachRequest, FacioneDimensionScores
from backend.prompts.composer import compose_coach_prompt

_COACHING_IDENTITY = (
    "You are the Coaching specialist in a Socratic design-thinking coach for CDE2300."
)


def _shared_coaching_body() -> str:
    """Return canonical shared coaching after the legacy specialist identity."""
    shared = load_shared_coaching()
    if shared.startswith(_COACHING_IDENTITY):
        return shared[len(_COACHING_IDENTITY) :]
    return shared


def test_fast_chat_includes_exact_shared_coaching_and_each_stage_prompt() -> None:
    shared_body = _shared_coaching_body()
    fast_shared = shared_coaching_for_fast_chat()
    assert shared_body
    assert fast_shared.startswith("This turn is Fast Chat")
    assert not fast_shared.startswith(_COACHING_IDENTITY)
    for topic in sorted(COACHING_TOPICS):
        stage = load_stage_prompt(topic)
        assembled = fast_chat_system_prompt(topic)
        assert fast_shared in assembled
        assert shared_body in assembled
        assert stage in assembled
        assert assembled.index(fast_shared) < assembled.index(stage)
        assert not assembled.lstrip().startswith(_COACHING_IDENTITY)


def test_fast_chat_qa_runtime_rules_override_stage_pedagogy() -> None:
    """Q&A runtime rules take precedence over the Socratic prefix."""
    assembled = fast_chat_system_prompt(
        "problem_identification",
        "This turn is source Q&A: expected_response_mode=qa",
    )
    assert "take precedence over Coaching and stage-progression pedagogy" in assembled
    assert "do not replace the stage pedagogy above" not in assembled
    assert "Prior assistant messages are not course evidence" in assembled
    assert "expected_response_mode=qa" in assembled


def test_detailed_hmw_critique_is_turn_specific() -> None:
    """Fast Chat keeps basic pedagogy and adds detailed critique only as needed."""
    request = CoachRequest(
        thread_id="hmw-prompt", current_stage="problem_identification",
        student_message="Older pedestrians struggle to cross near the shops.",
        interaction_intent="project_coaching", response_detail="short",
    )
    marker = "OPTIONAL HMW CRITIQUE FOR THIS TURN"

    def instructions(**updates: object) -> str:
        return compose_coach_prompt(
            request.model_copy(update=updates), include_recent_messages=False,
            context_policy="fast_chat",
        ).runtime_instructions

    assert marker not in instructions()
    assert marker in instructions(student_message="Evaluate my HMW.")
    assert marker in instructions(student_message="Could you critique my problem statement?")
    combined = instructions(student_message="Evaluate my HMW and tell me if we can move on.")
    assert marker in combined
    assert "Give the critique and briefly say whether" in combined
    assert "Use prose or bullets" in combined
    assert "If a question would help" in combined
    named = instructions(
        student_message="Please critique my HMW: the so-that clause is vague. I am ready to move on to Concept Generation."
    )
    assert marker in named
    assert "Give the critique and briefly say whether" in named
    separate_sentence = instructions(
        student_message="Please critique my HMW: the so-that clause is vague. I am ready to move on."
    )
    assert "Give the critique and briefly say whether" in separate_sentence
    assert marker not in instructions(
        student_message="Can we move on?",
        history=[{"role": "user", "content": "Evaluate my HMW."}],
    )
    assert marker in instructions(
        student_message="I would keep the market in scope because I can observe there.",
        history=[{"role": "user", "content": "Evaluate my HMW."}],
    )
    assert marker not in instructions(
        student_message="My revised HMW: How might we improve crossings near the market?",
        history=[{"role": "user", "content": "Evaluate my HMW."}],
    )
    assert marker not in instructions(student_message="Evaluate my HMW.", expected_response_mode="qa")
    assert marker not in instructions(student_message="Evaluate my HMW.", current_stage="concept_generation")


def test_fast_chat_wrapper_does_not_replace_canonical_coaching() -> None:
    assembled = fast_chat_system_prompt("problem_identification", "Guidance mode: Guide.")
    shared_body = _shared_coaching_body()
    assert "Socratic" in shared_body
    assert shared_body in assembled
    assert "Guidance mode: Guide." in assembled
    assert assembled.index(shared_body) < assembled.index("Guidance mode: Guide.")
    assert load_shared_coaching().startswith(_COACHING_IDENTITY)


def test_fast_chat_prompt_allows_framework_structured_output() -> None:
    from agentcore_runtime.structured_coach import specialist_system_prompt
    from pathlib import Path

    text = Path("agentcore_runtime/prompts/fast_chat.md").read_text(encoding="utf-8")
    normalized = " ".join(text.split())
    assert "Do not call tools." not in text
    assert "Return JSON only" not in text
    assert "Avoid generic verdicts" in normalized
    assert "give the specific framing feedback directed by the stage prompt" in normalized
    assert "You are not locked to the Coaching specialist" in normalized
    assembled = specialist_system_prompt(
        {
            "phase": "fast_chat",
            "topic": "problem_identification",
            "output_contract": "fast_chat_turn",
        }
    )
    assert assembled.count("framework-provided structured-output") == 1
    assert "FAST CHAT OUTPUT CONTRACT" in assembled
    assert "Do not emit an intermediate conversational answer first" in assembled
    assert "not a locked Coaching specialist" in assembled


def test_facione_schema_still_has_six_dimensions() -> None:
    fields = set(FacioneDimensionScores.model_fields)
    assert fields == {
        "analysis",
        "interpretation",
        "inference",
        "evaluation",
        "explanation",
        "self_regulation",
    }
