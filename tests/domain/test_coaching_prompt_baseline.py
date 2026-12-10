"""Canonical Coaching prompt hash lock. Updating hashes requires pedagogical review."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

_FIXTURE = Path("tests/fixtures/coaching_prompt_baseline.json")


def test_canonical_coaching_prompts_match_pedagogical_baseline() -> None:
    """Fail if shared coaching or stage files change without explicit review.

    Hashes were generated from commit a6d163668902beae4938fe552cced7ba92b15e88.
    This test reads local files only. It does not shell out to Git or the network.
    """
    payload = json.loads(_FIXTURE.read_text(encoding="utf-8"))
    assert "explicit pedagogical review" in str(payload.get("note") or "").lower()
    files = payload["files"]
    assert len(files) == 7
    for item in files:
        path = Path(item["path"])
        digest = hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        assert digest == item["sha256"], path.as_posix()

def test_both_shared_prompt_paths_carry_friendly_uncertainty_rules() -> None:
    """The two runtime paths share the same tone and evidence-discipline instructions."""
    for relative in (
        "agentcore_runtime/prompts/shared_coaching.md",
        "backend/prompts/shared/coaching.md",
    ):
        text = Path(relative).read_text(encoding="utf-8")
        assert "TONE AND UNCERTAINTY" in text
        assert "contractions where natural" in text
        assert "em dashes or en dashes as sentence punctuation" in text
        assert "what the student observed" in text
        assert "what you infer" in text
        assert "You noticed people hurrying." in text
        assert "Keep that check optional" in text
        assert "Vary how replies open." in text
        assert 'Never open with "You\'ve" followed by a verb' in text
        assert "Make the first sentence carry substance" in text
        assert "Skip the acknowledgement rather than inventing one." in text
        assert "Answer what they asked before anything else." in text


def test_progression_requests_do_not_replace_a_workable_hmw() -> None:
    """Asking to skip or move on is never itself readiness in either PI copy."""
    for relative in (
        "agentcore_runtime/prompts/stages/problem_identification.md",
        "backend/prompts/stages/problem_identification.md",
    ):
        text = " ".join(Path(relative).read_text(encoding="utf-8").split())
        assert "A request to skip, continue, move on" in text
        assert "is not evidence of readiness" in text
        assert "If no workable student-authored HMW exists yet: recommendation=stay." in text
        assert "name which part is still missing (who, what problem, or what outcome)" in text
        assert "not as a gate" in text
        assert '"To move forward, we first need"' in text


def test_source_qa_answers_first_and_allows_one_optional_thinking_prompt() -> None:
    """Q&A stays a direct grounded answer, with at most one short optional prompt."""
    from backend.coaching.mode_policy import RUNTIME_HINT_QA

    fast_chat = " ".join(
        Path("agentcore_runtime/prompts/fast_chat.md").read_text(encoding="utf-8").split()
    )
    assert "Answer the question first, directly and clearly" in fast_chat
    assert "one short, optional prompt that helps the student think with the idea" in fast_chat
    assert "Skip it for a purely factual lookup" in fast_chat
    assert "Do not recommend stay or advance." in fast_chat
    assert "Do not connect the answer to the student's project unless they asked." not in fast_chat
    assert "Lead with the answer." in RUNTIME_HINT_QA
    assert "Do not recommend stay or advance." in RUNTIME_HINT_QA
