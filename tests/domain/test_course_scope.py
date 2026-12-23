"""Module-neutral course wording with CDE2300-compatible defaults.

The shared AgentCore runtime and the FastAPI app both resolve a course label
from server-controlled module settings. Only canonical prompt text and authored
fallback copy are rewritten: student messages, retrieved material and the
persisted workflow marker keep their original text. Mock only; no model calls.
"""

from __future__ import annotations

import pytest

from agentcore_runtime.course_scope import (
    DEFAULT_COURSE_LABEL,
    course_label_from_payload,
    label_from_parts,
    localise_course_text,
)
from agentcore_runtime.structured_coach import (
    agent_system_prompt,
    specialist_system_prompt,
)
from agentcore_runtime.system_prompt_budget import fast_chat_system_prompt_for_estimate
from backend.agentcore_provider import (
    _attachment_scope_response,
    _course_scope_response,
)
from backend.prompts.composer import _SOURCE_NEED_INSTRUCTION, source_need_instruction
from backend.settings import Settings, settings

_LEGACY_SCOPE = (
    "This companion is only for CDE2300 course content and materials relevant "
    "to your CDE2300 design project. Please ask a CDE2300 question or attach "
    "material connected to your project."
)
_LEGACY_ATTACHMENT_SCOPE = (
    "This file appears to be outside the scope of CDE2300 and your current "
    "design project, so I won't use it for the coaching session. If you meant "
    "to attach a design/project-related file, upload that instead."
)


def test_settings_defaults_keep_cde2300_wording() -> None:
    """Unset module settings reproduce the legacy CDE2300 label."""
    fresh = Settings()
    assert fresh.course_label == "CDE2300"
    assert label_from_parts("", "") == DEFAULT_COURSE_LABEL


def test_course_label_prefers_title_then_upper_key() -> None:
    """A module title wins; otherwise the module key is upper-cased."""
    assert label_from_parts("cde5311", "CDE5311") == "CDE5311"
    assert label_from_parts("cde5311", "") == "CDE5311"
    assert label_from_parts("", "CDE5311 Design for community health") == (
        "CDE5311 Design for community health"
    )
    assert label_from_parts("  ", "  ") == "CDE2300"


def test_runtime_label_resolution_order() -> None:
    """Payload scope wins over runtime env, which wins over the CDE2300 default."""
    env = {"CO_DESIGN_MODULE_KEY": "cde2300", "CO_DESIGN_MODULE_TITLE": "CDE2300"}
    assert course_label_from_payload({}, env) == "CDE2300"
    assert course_label_from_payload({}, {"CO_DESIGN_MODULE_KEY": "cde5311"}) == "CDE5311"
    assert course_label_from_payload({"module_key": "cde2300"}, {"CO_DESIGN_MODULE_KEY": "cde5311"}) == "CDE2300"
    assert course_label_from_payload(
        {"module_key": "cde5311", "module_title": "CDE5311"}, env
    ) == "CDE5311"
    assert course_label_from_payload({"course_label": "CDE5311"}, env) == "CDE5311"
    assert course_label_from_payload(None, {}) == "CDE2300"


def test_localise_only_replaces_the_canonical_token() -> None:
    """Localisation swaps the course token and leaves everything else alone."""
    assert localise_course_text("Ask a CDE2300 question.", "CDE2300") == (
        "Ask a CDE2300 question."
    )
    assert localise_course_text("Ask a CDE2300 question.", "CDE5311") == (
        "Ask a CDE5311 question."
    )
    assert localise_course_text("Students write CDE2300 and other codes.", "") == (
        "Students write CDE2300 and other codes."
    )


def test_authored_scope_copy_follows_the_module_label(monkeypatch: pytest.MonkeyPatch) -> None:
    """Out-of-scope replies use the active module label; default stays identical."""
    assert _course_scope_response("CDE2300") == _LEGACY_SCOPE
    assert _attachment_scope_response("CDE2300") == _LEGACY_ATTACHMENT_SCOPE
    assert _course_scope_response("CDE5311") == _LEGACY_SCOPE.replace("CDE2300", "CDE5311")
    assert _attachment_scope_response("CDE5311") == (
        _LEGACY_ATTACHMENT_SCOPE.replace("CDE2300", "CDE5311")
    )
    monkeypatch.setattr(settings, "course_module_title", "CDE5311")
    assert settings.course_label == "CDE5311"
    assert "CDE5311" in _course_scope_response(settings.course_label)
    assert "CDE2300" not in _course_scope_response(settings.course_label)


def test_source_check_runtime_rule_follows_the_module_label() -> None:
    """The authored SOURCE CHECK rule keeps legacy text by default and adapts."""
    assert _SOURCE_NEED_INSTRUCTION == source_need_instruction("CDE2300")
    assert "CDE2300 course material" in _SOURCE_NEED_INSTRUCTION
    custom = source_need_instruction("CDE5311")
    assert "CDE5311 course material" in custom
    assert "CDE2300" not in custom


def test_provider_payload_carries_server_controlled_course_label(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The real invoke payload names the module so a shared runtime can adapt."""
    from backend.agentcore_provider import AgentCoreCoachProvider
    from backend.domain import CoachRequest

    provider = AgentCoreCoachProvider(
        "arn:aws:bedrock-agentcore:us-west-2:123456789012:runtime/test",
        region="us-west-2",
        qualifier="DEFAULT",
        timeout_seconds=110.0,
        max_retries=0,
        client=object(),
    )
    request = CoachRequest(
        thread_id="t1",
        student_message="Older residents need more time to cross.",
        current_stage="problem_identification",
        response_detail="short",
    )
    payload, _plan = provider._invoke_payload(request, "fast_chat")
    assert payload["course_label"] == "CDE2300"

    monkeypatch.setattr(settings, "course_module_title", "CDE5311")
    payload, _plan = provider._invoke_payload(request, "fast_chat")
    assert payload["course_label"] == "CDE5311"
    # Student text stays untouched in the user message.
    user_text = payload["messages"][-1]["content"][0]["text"]
    assert "Older residents need more time to cross." in user_text


@pytest.mark.parametrize(
    "payload",
    [
        {"phase": "fast_chat", "topic": "problem_identification", "output_contract": "fast_chat_turn"},
        {"phase": "coaching", "topic": "problem_identification", "output_contract": "coach_turn"},
        {"phase": "qa", "topic": "problem_identification", "output_contract": "qa_turn"},
        {"phase": "review", "topic": "problem_identification", "output_contract": "review_turn",
         "review_mode": "incremental"},
    ],
)
def test_shared_runtime_uses_per_request_course_label(payload: dict[str, object]) -> None:
    """Each runtime prompt path names the request's module and keeps CDE2300 default."""
    legacy = specialist_system_prompt({**payload})
    assert "CDE2300" in legacy
    scoped = specialist_system_prompt({**payload, "course_label": "CDE5311"})
    assert "CDE2300" not in scoped
    assert "CDE5311" in scoped
    # Same shape, only the course token changes.
    assert scoped == legacy.replace("CDE2300", "CDE5311")


def test_runtime_label_does_not_touch_student_message_content() -> None:
    """Localisation applies to the system prompt, never to supplied messages."""
    payload = {
        "phase": "fast_chat",
        "topic": "problem_identification",
        "output_contract": "fast_chat_turn",
        "course_label": "CDE5311",
        "messages": [
            {"role": "user", "content": [{"text": "Our CDE2300 class project is about crossings."}]}
        ],
    }
    system = specialist_system_prompt(payload)
    assert "CDE5311" in system and "CDE2300" not in system
    assert payload["messages"][0]["content"][0]["text"] == (
        "Our CDE2300 class project is about crossings."
    )


def test_fast_chat_cache_split_and_token_estimate_use_the_same_label() -> None:
    """Prompt-cache prefix splitting and the app-side estimate agree for a module."""
    payload = {
        "phase": "fast_chat",
        "topic": "problem_identification",
        "output_contract": "fast_chat_turn",
        "course_label": "CDE5311",
        "trusted_instructions": "Runtime rule text.",
    }
    system = agent_system_prompt(payload)
    assembled = specialist_system_prompt(payload)
    joined = "".join(block["text"] for block in system) if isinstance(system, list) else system
    assert joined == assembled
    estimate = fast_chat_system_prompt_for_estimate(
        topic="problem_identification",
        trusted_runtime_rules="Runtime rule text.",
        course_label="CDE5311",
    )
    assert estimate == assembled
    assert "CDE2300" not in joined


def test_course_code_reference_pattern_accepts_any_module_code() -> None:
    """A CDE5311 mention still counts as a course reference in mode routing."""
    from backend.coaching.mode_policy import is_private_attachment_question

    assert is_private_attachment_question(
        "How does the CDE5311 reading compare?", attachment_count=1
    ) is False
    assert is_private_attachment_question(
        "How does the CDE2300 reading compare?", attachment_count=1
    ) is False
