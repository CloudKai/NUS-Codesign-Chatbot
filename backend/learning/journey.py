"""Provider-independent Thinking Path domain and Review projection."""

from __future__ import annotations

import re
from typing import Any, Iterable

from backend.learning.stages import (
    DEFAULT_STAGE,
    STAGE_BY_ID,
    THINKING_STAGES,
    ThinkingStage,
)
from backend.specialists.review_orchestration import (
    STAGE_REVIEW_COMPLETE,
    normalize_deep_review_stage_reviews,
)

RESPONSE_DETAILS = ("short", "long")
DEFAULT_RESPONSE_DETAIL = "short"
_STAGE_DECISION = re.compile(
    r"<!--\s*stage\s*:\s*(advance|stay)\s*-->",
    re.IGNORECASE,
)
_CONTRIBUTION_RESTATEMENT = re.compile(
    r"(?m)^(?:You(?:'|’)re exploring|I understand your current contribution as|"
    r"You(?:'|’)ve made this step clearer):.*"
    r"(?:\n\n|$)"
)
_READY_NEXT_PART = re.compile(
    r"(?m)^This is ready for the next part of the thinking path\.?\s*(?:\n\n|$)"
)
_SELECTED_LECTURE_BOILERPLATE = re.compile(
    r"(?m)^I(?:'|’)ll use the selected lecture material as evidence as we continue\.?\s*"
    r"(?:\n\n|$)"
)
_IMAGE_EVIDENCE_BOILERPLATE = re.compile(
    r"(?m)^I can see \d+ selected image source\(s\) and will treat them as notebook "
    r"evidence\.?\s*(?:\n\n|$)"
)
_BEFORE_STAGE_MOVE = re.compile(
    r"(?is)\bBefore we (?:move|proceed|advance) to [^.?\n]+[.?]?\s*"
)
_STAGE_SIGNALS: dict[str, tuple[str, ...]] = {
    "problem_identification": (
        "problem",
        "need",
        "stakeholder",
        "context",
        "affected",
        "scope",
        "goal",
    ),
    "concept_generation": (
        "idea",
        "concept",
        "alternative",
        "option",
        "approach",
        "could",
        "compare",
    ),
    "design_specification": (
        "requirement",
        "constraint",
        "criteria",
        "feature",
        "function",
        "measure",
        "must",
    ),
    "deep_analysis": (
        "evidence",
        "trade-off",
        "risk",
        "limitation",
        "test",
        "feasible",
        "ethic",
        "impact",
    ),
    "reflection": (
        "reflect",
        "revised",
        "changed",
        "learned",
        "limitation",
        "uncertain",
        "next step",
    ),
}
_STAGE_GUIDANCE: dict[str, tuple[str, str, str]] = {
    "problem_identification": (
        "What problem are you addressing, for whom, and in what context?",
        "What evidence shows that this problem matters to the affected people?",
        "What is inside the scope of this design challenge, and what is outside it?",
    ),
    "concept_generation": (
        "What distinct concepts could address the problem?",
        "How does each concept respond to the needs you identified?",
        "Which concept is worth developing, and what makes it more promising?",
    ),
    "design_specification": (
        "What must the design do, and for whom?",
        "Which constraints and success criteria need to be explicit?",
        "How should the design behave in one important use scenario?",
    ),
    "deep_analysis": (
        "What evidence most strongly supports or challenges the design?",
        "Which assumption, trade-off, risk, or ethical implication matters most?",
        "What should remain, change, or be investigated further, and why?",
    ),
    "reflection": (
        "How has your design reasoning changed through this process?",
        "Which assumption or limitation most needs further attention?",
        "What would you revise next, and why?",
    ),
}


def default_journey() -> dict[str, Any]:
    """Return a Focus-stage journey with Guide coaching as the default style.

    Returns:
        A normalized learning-journey dict. ``response_detail`` is ``short``
        (student-facing Guide). Persisted Free notebooks keep ``long``.
    """
    return {
        "current_stage": DEFAULT_STAGE,
        "completed_stages": [],
        "stage_notes": {},
        "working_conclusion": "",
        "critical_reflection": "",
        "response_detail": DEFAULT_RESPONSE_DETAIL,
    }


def normalize_journey(value: Any) -> dict[str, Any]:
    """Return canonical journey metadata without changing the active focus.

    ``current_stage`` is the student's present focus, while
    ``completed_stages`` records historical progress.  They intentionally stay
    independent so selecting a completed phase for a revisit survives every
    normalization and does not discard the unlocked frontier.
    """
    raw = value if isinstance(value, dict) else {}
    journey = default_journey()
    current_stage = raw.get("current_stage")
    journey["current_stage"] = current_stage if current_stage in STAGE_BY_ID else DEFAULT_STAGE
    completed = raw.get("completed_stages")
    if isinstance(completed, list):
        journey["completed_stages"] = [
            stage.id for stage in THINKING_STAGES if stage.id in set(completed)
        ]
    notes = raw.get("stage_notes")
    if isinstance(notes, dict):
        journey["stage_notes"] = {
            stage.id: str(notes.get(stage.id, "")).strip()
            for stage in THINKING_STAGES
            if str(notes.get(stage.id, "")).strip()
        }
    journey["working_conclusion"] = str(raw.get("working_conclusion", "")).strip()
    journey["critical_reflection"] = str(raw.get("critical_reflection", "")).strip()
    detail = str(raw.get("response_detail", DEFAULT_RESPONSE_DETAIL)).lower()
    journey["response_detail"] = (
        detail if detail in RESPONSE_DETAILS else DEFAULT_RESPONSE_DETAIL
    )
    return journey


def selectable_stage_ids(journey: dict[str, Any]) -> tuple[str, ...]:
    """Return stages unlocked by the contiguous validated-completion prefix.

    A current focus is always selectable, as are canonical stages through the
    first stage after the contiguous completed prefix.  The next stage is only
    exposed when its predecessor is actually completed; current focus and
    explicitly completed stages may be revisited even in legacy non-contiguous
    records. Those records never unlock an uncompleted later stage through a
    gap. The first uncompleted stage remains reachable to repair the gap through
    new confirmed work, without inferring any historical completion.

    Args:
        journey: Raw or normalized learning-journey metadata.

    Returns:
        Ordered canonical stage ids through the unlocked frontier.  The result
        is a tuple and this helper never mutates the supplied journey.
    """
    normalized = normalize_journey(journey)
    stage_ids = [stage.id for stage in THINKING_STAGES]
    completed = set(normalized["completed_stages"])
    prefix_end = -1
    for index, stage_id in enumerate(stage_ids):
        if stage_id not in completed:
            break
        prefix_end = index

    current_id = normalized["current_stage"]
    allowed = set(completed)
    if prefix_end + 1 < len(stage_ids):
        allowed.add(stage_ids[prefix_end + 1])
    # Preserve an existing later focus without using it as completion evidence.
    allowed.add(current_id)
    return tuple(stage_id for stage_id in stage_ids if stage_id in allowed)


def mark_stage_completed(
    journey: dict[str, Any], stage_id: str, *, note: str = ""
) -> dict[str, Any]:
    """Record one validated stage completion without changing the focus.

    Args:
        journey: Raw or normalized learning-journey metadata.
        stage_id: The stage completed by the validated Coaching turn.
        note: Optional contribution summary to retain on that stage.

    Returns:
        A normalized journey with ``stage_id`` added to
        ``completed_stages``. ``current_stage`` is intentionally unchanged.

    Raises:
        ValueError: If ``stage_id`` is unknown, is not the current focus, or
            prerequisites are incomplete. Reflection may be completed
            in-place (no later stage); focus stays on Reflection.
    """
    normalized = normalize_journey(journey)
    cleaned_stage = str(stage_id or "").strip()
    if cleaned_stage not in STAGE_BY_ID:
        raise ValueError(f"Unknown thinking stage: {cleaned_stage}")
    if normalized["current_stage"] != cleaned_stage:
        raise ValueError("Only the current stage can be completed")
    stage_ids = [stage.id for stage in THINKING_STAGES]
    current_index = stage_ids.index(cleaned_stage)
    completed = set(normalized["completed_stages"])
    if any(stage_id not in completed for stage_id in stage_ids[:current_index]):
        raise ValueError("Stage prerequisites are incomplete")
    if cleaned_stage not in normalized["completed_stages"]:
        normalized["completed_stages"].append(cleaned_stage)
    cleaned_note = str(note or "").strip()
    if cleaned_note:
        normalized.setdefault("stage_notes", {})[cleaned_stage] = cleaned_note
    return normalized


def current_stage(journey: dict[str, Any]) -> ThinkingStage:
    normalized = normalize_journey(journey)
    return STAGE_BY_ID[normalized["current_stage"]]


def stage_guidance_questions(stage_id: str) -> tuple[str, str, str]:
    return _STAGE_GUIDANCE.get(stage_id, _STAGE_GUIDANCE[DEFAULT_STAGE])


def personalized_stage_questions(
    stage_id: str,
    student_contribution: str,
    *,
    has_course_sources: bool = False,
) -> tuple[str, ...]:
    """Create concise next-step prompts tied to the student's current topic.

    This helper personalizes coaching language only; it never decides whether a
    stage is complete. Provider-generated questions remain preferred when they
    are available, while this deterministic fallback keeps mock and offline
    demonstrations useful.
    """
    normalized = " ".join(student_contribution.lower().split())
    older_adult_topic = any(
        phrase in normalized
        for phrase in (
            "elderly",
            "older adult",
            "older people",
            "older pedestrian",
            "senior",
            "aged",
        )
    )
    evidence_reference = (
        "the selected lecture notes or readings"
        if has_course_sources
        else "the course materials"
    )

    if stage_id == "concept_generation":
        population_question = (
            "Which group of older adults are you focusing on—for example, people "
            "with limited mobility, slower walking speeds, visual impairments, or "
            "cognitive difficulties?"
            if older_adult_topic
            else "Which specific people, setting, or situation within your topic should "
            "you focus on first?"
        )
        return (
            population_question,
            f"What different concepts could respond to that need, using what you found in {evidence_reference}?",
        )
    if stage_id == "design_specification":
        subject = "older adults" if older_adult_topic else "the people in your chosen context"
        return (
            f"What must the design do for {subject} in one important use scenario?",
            "Which requirement, constraint, and success criterion should be made explicit?",
        )
    if stage_id == "deep_analysis":
        subject = "older adults, caregivers, and road users" if older_adult_topic else "the affected groups"
        return (
            f"Which trade-off, risk, or ethical implication could affect {subject} most?",
            f"What does {evidence_reference} support, and what important limitation remains?",
        )
    if stage_id == "reflection":
        return (
            "How has your design reasoning changed, and what prompted that change?",
            f"Which limitation in {evidence_reference} should shape your next revision?",
        )
    return stage_guidance_questions(stage_id)[:2]


def selection_pending_move_footer(next_stage_id: str) -> str:
    """Return how-to-move copy for a selection-mode pending ADVANCE.

    Args:
        next_stage_id: Canonical destination Thinking Path stage id.

    Returns:
        Markdown explaining the explicit confirmation or rejection choice,
        with current focus unchanged until confirmation.
    """
    next_stage_value = STAGE_BY_ID[next_stage_id]
    return (
        f"The stage has not changed. Confirm the recommendation in Thinking Path "
        f"to continue to **{next_stage_value.label}**, or choose Stay here. "
        "You can revisit completed stages later."
    )


def _strip_leading_stage_headings(body: str, *stage_ids: str) -> str:
    """Remove every leading stage or readiness heading the coach body repeats.

    The application adds its own single readiness line, so a model body that
    opens with one or more stage headings ("**Concept generation**",
    "**Concept generation is Ready**", a transition heading) would state the
    stage or readiness twice.

    Args:
        body: Coach reply text after ``concise_coach_response``.
        *stage_ids: Stage ids whose headings may lead the body.

    Returns:
        The body with all leading headings removed; other text is unchanged.
    """
    labels = [re.escape(STAGE_BY_ID[stage_id].label) for stage_id in stage_ids]
    stage = "|".join(labels)
    heading = re.compile(
        r"^\*\*(?:"
        rf"\[(?:{stage})\]\s*->\s*\[(?:{stage})\](?:\s+is)?\s+Ready\.?"
        rf"|(?:{stage})(?:\s+(?:is\s+Ready\.?|[\u2013\u2014-]\s*Ready))?"
        r")\*\*\s*",
        re.IGNORECASE,
    )
    previous = None
    while previous != body:
        previous = body
        body = heading.sub("", body, count=1).lstrip()
    return body


def selection_pending_ready_response(
    *,
    from_stage_id: str,
    to_stage_id: str,
    response_text: str = "",
    stay_guidance: str = "",
) -> str:
    """Format a selection-mode pending ADVANCE as Ready plus how to move.

    Keeps focus unchanged. Does not claim the stage already moved.

    Args:
        from_stage_id: Stage that just became ready to leave.
        to_stage_id: Recommended destination stage.
        response_text: Optional coach body to keep under the Ready heading.
        stay_guidance: Optional current-stage refinement to present as
            non-blocking work when the student chooses not to move yet.

    Returns:
        Markdown starting with ``**[from] -> [to] is Ready.**`` and ending
        with the selection how-to-move footer.
    """
    current_stage_value = STAGE_BY_ID[from_stage_id]
    next_stage_value = STAGE_BY_ID[to_stage_id]
    transition_heading = (
        f"**[{current_stage_value.label}] -> "
        f"[{next_stage_value.label}] is Ready.**"
    )
    footer = selection_pending_move_footer(to_stage_id)
    response_body = concise_coach_response(str(response_text or "").strip())
    # Covers the transition, legacy transition, "is Ready" and plain stage
    # headings, however many the body stacks.
    response_body = _strip_leading_stage_headings(response_body, from_stage_id, to_stage_id)
    # Drop explore-question blocks; selection mode points to Progression.
    if "**Questions to explore**" in response_body:
        response_body = response_body.split("**Questions to explore**", 1)[0].strip()
    cleaned_guidance = " ".join(str(stay_guidance or "").split()).strip()
    stay_copy = (
        f"You can also stay in **{current_stage_value.label}** and refine it "
        "further."
    )
    if cleaned_guidance:
        stay_copy += f" If you stay, focus on: {cleaned_guidance}"
    parts = [transition_heading]
    if response_body:
        parts.append(response_body)
    parts.extend((stay_copy, footer))
    return "\n\n".join(parts).strip()


def advanced_stage_response(
    response_text: str,
    current_stage_id: str,
    next_stage_id: str,
    questions: Iterable[str],
) -> str:
    """Present an automatic transition as prev -> next Ready plus questions."""
    current_stage_value = STAGE_BY_ID[current_stage_id]
    next_stage_value = STAGE_BY_ID[next_stage_id]
    response_body = concise_coach_response(response_text.strip())
    transition_heading = (
        f"**[{current_stage_value.label}] -> [{next_stage_value.label}] Ready**"
    )
    next_heading = f"**{next_stage_value.label}**"
    started_as_destination = response_body.startswith(next_heading) or response_body.startswith(
        transition_heading
    )
    response_body = _strip_leading_stage_headings(response_body, current_stage_id, next_stage_id)
    legacy_notice = (
        f"**Thinking Path:** I’ve moved you to {next_stage_value.short_label}."
    )
    response_body = response_body.replace(legacy_notice, "").strip()
    if started_as_destination:
        # Provider/promote already wrote the destination-stage reply.
        body = response_body or next_stage_value.description
        return f"{transition_heading}\n\n{body}".strip()
    normalized_questions = [question.strip() for question in questions if question.strip()]
    question_list = "\n".join(f"- {question}" for question in normalized_questions)
    body = response_body
    if not body:
        body = next_stage_value.description
    return (
        f"{transition_heading}\n\n"
        f"{body}\n\n"
        f"**Questions to explore**\n\n{question_list}"
    ).strip()


def concise_coach_response(response_text: str) -> str:
    """Hide legacy contribution restatements and readiness boilerplate."""
    cleaned = response_text
    cleaned = _CONTRIBUTION_RESTATEMENT.sub("", cleaned, count=1)
    cleaned = _READY_NEXT_PART.sub("", cleaned)
    cleaned = _SELECTED_LECTURE_BOILERPLATE.sub("", cleaned)
    cleaned = _IMAGE_EVIDENCE_BOILERPLATE.sub("", cleaned)
    cleaned = _BEFORE_STAGE_MOVE.sub("", cleaned)
    return cleaned.strip()


def set_current_stage(journey: dict[str, Any], stage_id: str) -> dict[str, Any]:
    """Set the active Thinking Path stage without marking other stages complete."""
    normalized = normalize_journey(journey)
    if stage_id not in STAGE_BY_ID:
        raise ValueError(f"Unknown thinking stage: {stage_id}")
    normalized["current_stage"] = stage_id
    return normalized


def stage_selection_enabled() -> bool:
    """Return whether Journey stage picking is enabled for this process."""
    from backend.settings import settings

    return bool(settings.student_stage_selection)


def next_stage_id(stage_id: str) -> str | None:
    """Return the id of the phase after ``stage_id``, or None at Reflection."""
    if stage_id not in STAGE_BY_ID:
        return None
    index = next(index for index, item in enumerate(THINKING_STAGES) if item.id == stage_id)
    if index >= len(THINKING_STAGES) - 1:
        return None
    return THINKING_STAGES[index + 1].id


def complete_and_advance(
    journey: dict[str, Any],
    *,
    note: str | None = None,
) -> dict[str, Any]:
    """Award first completion and move focus once, preserving historical notes.

    Reapplying a legacy recommendation for an already completed stage changes
    focus only; it cannot replace that stage's original completion note.
    """
    normalized = normalize_journey(journey)
    stage = current_stage(normalized)
    if stage.id not in normalized["completed_stages"]:
        if note is not None and note.strip():
            normalized["stage_notes"][stage.id] = note.strip()
        normalized["completed_stages"].append(stage.id)
    index = next(index for index, item in enumerate(THINKING_STAGES) if item.id == stage.id)
    if index < len(THINKING_STAGES) - 1:
        normalized["current_stage"] = THINKING_STAGES[index + 1].id
    return normalize_journey(normalized)


def contribution_supports_stage(content: str, stage_id: str) -> bool:
    """Fallback assessment when a model response omits its hidden stage decision."""
    normalized = " ".join(content.lower().split())
    words = re.findall(r"[a-z0-9']+", normalized)
    if stage_id not in STAGE_BY_ID or len(words) < 8:
        return False
    signals = _STAGE_SIGNALS[stage_id]
    signal_count = sum(1 for signal in signals if signal in normalized)
    if signal_count:
        return True
    return len(words) >= 24


def automatic_stage_update(
    journey: dict[str, Any],
    student_contribution: str,
    assistant_response: str,
    *,
    allow_advance: bool = True,
) -> tuple[dict[str, Any], str, str]:
    """Apply the coach's hidden decision and return clean assistant text."""
    normalized = normalize_journey(journey)
    stage = current_stage(normalized)
    decisions = _STAGE_DECISION.findall(assistant_response)
    clean_response = _STAGE_DECISION.sub("", assistant_response).strip()
    if not allow_advance:
        decision = "stay"
    elif decisions:
        decision = decisions[-1].lower()
    else:
        decision = (
            "advance"
            if contribution_supports_stage(student_contribution, stage.id)
            else "stay"
        )
    if decision == "advance":
        normalized = complete_and_advance(
            normalized,
            note=student_contribution,
        )
        if stage.id in {"design_specification", "deep_analysis", "reflection"}:
            normalized["working_conclusion"] = student_contribution.strip()
        if stage.id != "problem_identification":
            normalized["critical_reflection"] = (
                f"The discussion advanced from {stage.label.lower()} after the student "
                "made the reasoning for this stage explicit."
            )
    return normalize_journey(normalized), decision, clean_response


def journey_progress(journey: dict[str, Any]) -> int:
    normalized = normalize_journey(journey)
    return round(len(normalized["completed_stages"]) / len(THINKING_STAGES) * 100)


def understanding_level(journey: dict[str, Any]) -> tuple[str, str]:
    completed = len(normalize_journey(journey)["completed_stages"])
    if completed == 0:
        return "Emerging", "You are identifying the problem, people, and context for the design."
    if completed <= 2:
        return "Developing", "You are generating concepts and making the design requirements explicit."
    if completed <= 4:
        return "Connected", "You are analysing trade-offs and reflecting on how the design should change."
    return "Integrated", "You have worked through the full five-phase design reasoning cycle."


def _student_messages(messages: Iterable[dict[str, Any]]) -> list[str]:
    return [
        " ".join(str(message.get("content", "")).split())
        for message in messages
        if message.get("role") == "user" and str(message.get("content", "")).strip()
    ]


FACIONE_DIMENSIONS: tuple[tuple[str, str], ...] = (
    ("analysis", "Analysis"),
    ("interpretation", "Interpretation"),
    ("inference", "Inference"),
    ("evaluation", "Evaluation"),
    ("explanation", "Explanation"),
    ("self_regulation", "Self-Regulation"),
)

FACIONE_SCORE_LABELS: dict[int, str] = {
    0: "Not started",
    1: "Weak",
    2: "Unacceptable",
    3: "Acceptable",
    4: "Strong",
}

_EMPTY_REVIEW_SUMMARY = (
    "Your discussion will be summarized here after you start chatting."
)


def _normalize_facione_scores(raw: Any) -> dict[str, int]:
    """Clamp Facione scores to 0–4; missing legacy payloads become not-started."""
    source = raw if isinstance(raw, dict) else {}
    normalized: dict[str, int] = {}
    for key, _label in FACIONE_DIMENSIONS:
        try:
            value = int(source.get(key, 0))
        except (TypeError, ValueError):
            value = 0
        normalized[key] = max(0, min(4, value))
    return normalized


def _max_facione_scores(*maps: Any) -> dict[str, int]:
    """Return the per-dimension max across one or more Facione score maps."""
    cumulative = _normalize_facione_scores(None)
    for raw in maps:
        scores = _normalize_facione_scores(raw)
        for key, _label in FACIONE_DIMENSIONS:
            cumulative[key] = max(cumulative[key], scores[key])
    return cumulative


def _cumulative_facione_scores(
    messages: Iterable[dict[str, Any]],
) -> dict[str, int]:
    """Keep the strongest numeric Facione evidence across active assessments."""
    cumulative = _normalize_facione_scores(None)
    for assessment in _assessments(messages):
        cumulative = _max_facione_scores(
            cumulative, assessment.get("facione_scores")
        )
    return cumulative


def _facione_from_stage_checkpoints(blob: Any) -> dict[str, int]:
    """Max Facione scores across Journey Haiku stage checkpoints."""
    reviews = blob.get("reviews") if isinstance(blob, dict) else None
    if not isinstance(reviews, dict):
        return _normalize_facione_scores(None)
    cumulative = _normalize_facione_scores(None)
    for review in reviews.values():
        if not isinstance(review, dict):
            continue
        cumulative = _max_facione_scores(
            cumulative, review.get("facione_scores")
        )
    return cumulative


def _research_facione_projection(
    messages: Iterable[dict[str, Any]],
) -> tuple[dict[str, int], dict[str, Any] | None]:
    """Project student-safe Facione behavior counts and Reflection candidate.

    CLEAR and ethics research codes intentionally remain outside this payload.
    Callers supply only the active branch, so revised/superseded observations do
    not contribute.
    """
    valid_behaviors = {key for key, _label in FACIONE_DIMENSIONS}
    counts = {key: 0 for key, _label in FACIONE_DIMENSIONS}
    latest_holistic: dict[str, Any] | None = None
    latest_student_message = ""
    for message in messages:
        if message.get("role") == "user":
            latest_student_message = str(message.get("content") or "").strip()
            continue
        if message.get("role") != "assistant":
            continue
        metadata = message.get("metadata") or {}
        if not isinstance(metadata, dict):
            continue
        coding = metadata.get("research_coding")
        if not isinstance(coding, dict):
            continue
        raw_behaviors = coding.get("facione_behaviors")
        if isinstance(raw_behaviors, list):
            for behavior in set(str(item).strip() for item in raw_behaviors):
                if behavior in valid_behaviors:
                    counts[behavior] += 1
        assessment = metadata.get("assessment")
        phase_id = str(coding.get("phase_id") or "").strip()
        assessment_stage = (
            str(assessment.get("current_stage") or "").strip()
            if isinstance(assessment, dict)
            else ""
        )
        if phase_id != "reflection" and assessment_stage != "reflection":
            continue
        candidate = coding.get("holistic_candidate")
        if not isinstance(candidate, dict):
            continue
        try:
            score = int(candidate.get("score"))
        except (TypeError, ValueError):
            continue
        rationale = " ".join(str(candidate.get("rationale") or "").split()).strip()
        quotes: list[str] = []
        raw_spans = candidate.get("evidence_spans")
        if isinstance(raw_spans, list):
            for span in raw_spans[:3]:
                if not isinstance(span, dict):
                    continue
                try:
                    start = int(span.get("start_offset"))
                    end = int(span.get("end_offset"))
                except (TypeError, ValueError):
                    continue
                if 0 <= start < end <= len(latest_student_message):
                    quotes.append(latest_student_message[start:end])
        if 1 <= score <= 4 and rationale:
            latest_holistic = {
                "score": score,
                "rationale": rationale[:1_000],
                "evidence_quotes": quotes,
            }
    return counts, latest_holistic


def _review_summary(assessment: dict[str, Any] | None) -> str:
    """Prefer the model-written learning_summary; never paste student prompts."""
    if not assessment:
        return ""
    return " ".join(str(assessment.get("learning_summary") or "").split()).strip()


def _clean_feedback_items(values: Iterable[Any]) -> list[str]:
    """Normalize and dedupe short review feedback strings."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for value in values:
        item = " ".join(str(value).split()).strip()
        if not item:
            continue
        key = item.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(item)
    return cleaned


def _assessments(messages: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return persisted assessments in chronological order."""
    found: list[dict[str, Any]] = []
    for message in messages:
        if message.get("role") != "assistant":
            continue
        assessment = (message.get("metadata") or {}).get("assessment")
        if isinstance(assessment, dict) and assessment.get("recommendation"):
            found.append(assessment)
    return found


def _latest_assessment(messages: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    """Return the newest assistant assessment payload, if one was persisted."""
    assessments = _assessments(messages)
    return assessments[-1] if assessments else None


def _legacy_strengths(assessment: dict[str, Any]) -> list[str]:
    """Map older assessment fields into supportive strengths."""
    stage_assessment = " ".join(
        str(assessment.get("stage_assessment") or "").split()
    ).strip()
    if not stage_assessment:
        return []
    # Avoid echoing contribution paste patterns from older personalization.
    if "your latest contribution centered on:" in stage_assessment.lower():
        stage_assessment = stage_assessment.split("Your latest contribution centered on:")[0].strip()
    return _clean_feedback_items([stage_assessment])


def _legacy_improvements(assessment: dict[str, Any]) -> list[str]:
    """Map older assessment fields into improvement actions."""
    missing = [
        " ".join(str(item).split()).strip()
        for item in (assessment.get("missing_reasoning_elements") or [])
        if str(item).strip()
    ]
    return _clean_feedback_items(missing)


def _stage_feedback_history(
    messages: Iterable[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Aggregate strengths and improvements by Thinking Path stage.

    Stages without evidence stay empty. Feedback from each assessment is kept
    under that assessment's ``current_stage`` and deduplicated across turns.
    """
    strengths_by_stage: dict[str, list[str]] = {stage.id: [] for stage in THINKING_STAGES}
    improvements_by_stage: dict[str, list[str]] = {
        stage.id: [] for stage in THINKING_STAGES
    }
    for assessment in _assessments(messages):
        stage_id = str(assessment.get("current_stage") or "").strip()
        if stage_id not in STAGE_BY_ID:
            continue
        raw_strengths = assessment.get("review_strengths")
        if isinstance(raw_strengths, list):
            strengths = _clean_feedback_items(raw_strengths)
        else:
            strengths = _legacy_strengths(assessment)
        raw_improvements = assessment.get("review_improvements")
        if isinstance(raw_improvements, list):
            improvements = _clean_feedback_items(raw_improvements)
        else:
            improvements = _legacy_improvements(assessment)
        for item in strengths:
            if item.lower() not in {
                existing.lower() for existing in strengths_by_stage[stage_id]
            }:
                strengths_by_stage[stage_id].append(item)
        for item in improvements:
            if item.lower() not in {
                existing.lower() for existing in improvements_by_stage[stage_id]
            }:
                improvements_by_stage[stage_id].append(item)

    strength_sections = [
        {
            "stage_id": stage.id,
            "stage": stage.label,
            "items": strengths_by_stage[stage.id],
        }
        for stage in THINKING_STAGES
    ]
    improvement_sections = [
        {
            "stage_id": stage.id,
            "stage": stage.label,
            "items": improvements_by_stage[stage.id],
        }
        for stage in THINKING_STAGES
    ]
    return strength_sections, improvement_sections


def _reviewed_stage_id_from_snapshot(snapshot: dict[str, Any] | None) -> str | None:
    """Return the frozen Thinking Path stage for one Deep Review snapshot.

    Prefers ``reviewed_stage_id``, then a snapshot-local ``stage_at_start``
    alias from older job copies. Missing or unknown ids return ``None`` so
    stale feedback is never assigned to the student's current stage.

    Args:
        snapshot: Durable ``deep_review_snapshot`` mapping, if any.

    Returns:
        A valid stage id, or ``None`` when provenance is absent.
    """
    if not isinstance(snapshot, dict):
        return None
    for key in ("reviewed_stage_id", "stage_at_start"):
        stage_id = str(snapshot.get(key) or "").strip()
        if stage_id in STAGE_BY_ID:
            return stage_id
    return None


def _merge_stage_section_items(
    sections: list[dict[str, Any]],
    *,
    stage_id: str,
    extra_items: list[str],
) -> list[dict[str, Any]]:
    """Prepend *extra_items* into one stage section with case-insensitive dedupe.

    Args:
        sections: Stage-grouped feedback sections.
        stage_id: Thinking Path stage that received Deep Review.
        extra_items: Deep Review strengths or areas, already cleaned.

    Returns:
        New section list. Other stages are unchanged.
    """
    merged: list[dict[str, Any]] = []
    for section in sections:
        if str(section.get("stage_id") or "") != stage_id:
            merged.append(section)
            continue
        existing = [
            str(item) for item in (section.get("items") or []) if str(item).strip()
        ]
        merged.append(
            {
                **section,
                "items": _clean_feedback_items([*extra_items, *existing]),
            }
        )
    return merged


def complete_checkpoint_review(
    stage_id: str, blob: dict[str, Any]
) -> dict[str, Any] | None:
    """Read the saved feedback for a completed stage checkpoint."""
    job = (blob.get("jobs") or {}).get(stage_id) or {}
    if job.get("status") != STAGE_REVIEW_COMPLETE:
        return None
    review = (blob.get("reviews") or {}).get(stage_id)
    return review if isinstance(review, dict) else None


def merge_checkpoint_items_into_sections(
    sections: list[dict[str, Any]] | None,
    blob: dict[str, Any],
    *,
    field: str,
) -> list[dict[str, Any]]:
    """Prepend completed checkpoint feedback to the corresponding stage."""
    merged: list[dict[str, Any]] = []
    for section in sections or []:
        stage_id = str(section.get("stage_id") or "").strip()
        checkpoint = complete_checkpoint_review(stage_id, blob) or {}
        extra = checkpoint.get(field) or []
        existing = section.get("items") or []
        merged.append({**section, "items": _clean_feedback_items([*extra, *existing])})
    return merged


def _authoritative_stage_reviews(
    snapshot: dict[str, Any] | None,
) -> list[dict[str, Any]] | None:
    """Return validated ``stage_reviews`` when they should drive projection.

    A marked stage-aware list is authoritative, including an explicit empty
    list. Missing or unmarked ``stage_reviews`` uses the legacy frozen-stage
    lists so older snapshots keep working.

    Args:
        snapshot: Durable ``deep_review_snapshot`` mapping, if any.

    Returns:
        Ordered stage-review dicts, or ``None`` to use legacy merge.
    """
    if not isinstance(snapshot, dict):
        return None
    if snapshot.get("stage_reviews_contract") != "v1":
        return None
    raw = snapshot.get("stage_reviews")
    if not isinstance(raw, list):
        return []
    return normalize_deep_review_stage_reviews(raw)


def _merge_deep_review_feedback(
    strength_sections: list[dict[str, Any]],
    improvement_sections: list[dict[str, Any]],
    snapshot: dict[str, Any] | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Merge the latest Deep Review snapshot into Review-tab stage sections.

    When the snapshot has validated ``stage_reviews``, those lists are
    prepended onto matching stages and the holistic ``strengths`` /
    ``areas_to_develop`` lists are not also merged (no duplicate). Older
    snapshots without ``stage_reviews`` keep the legacy behaviour: prepend
    the flat lists onto ``reviewed_stage_id`` only.

    Incremental Haiku ``review_strengths`` / ``review_improvements`` stay
    under their assessment stages. Duplicate strings (case-insensitive)
    are dropped. A legacy snapshot without a valid stage id is left out of
    these sections.

    Args:
        strength_sections: History-derived strength groups.
        improvement_sections: History-derived improvement groups.
        snapshot: Latest successful Deep Review snapshot, if any.

    Returns:
        Updated ``(strength_sections, improvement_sections)``.
    """
    if not isinstance(snapshot, dict):
        return strength_sections, improvement_sections
    reviews = _authoritative_stage_reviews(snapshot)
    if reviews is not None:
        merged_strengths = strength_sections
        merged_improvements = improvement_sections
        for review in reviews:
            stage_id = str(review.get("stage_id") or "").strip()
            if stage_id not in STAGE_BY_ID:
                continue
            merged_strengths = _merge_stage_section_items(
                merged_strengths,
                stage_id=stage_id,
                extra_items=_clean_feedback_items(review.get("strengths") or []),
            )
            merged_improvements = _merge_stage_section_items(
                merged_improvements,
                stage_id=stage_id,
                extra_items=_clean_feedback_items(
                    review.get("areas_to_develop") or []
                ),
            )
        return merged_strengths, merged_improvements
    stage_id = _reviewed_stage_id_from_snapshot(snapshot)
    if stage_id is None:
        return strength_sections, improvement_sections
    raw_strengths = snapshot.get("strengths")
    raw_improvements = snapshot.get("areas_to_develop")
    deep_strengths = _clean_feedback_items(
        raw_strengths if isinstance(raw_strengths, list) else []
    )
    deep_improvements = _clean_feedback_items(
        raw_improvements if isinstance(raw_improvements, list) else []
    )
    if not deep_strengths and not deep_improvements:
        return strength_sections, improvement_sections
    return (
        _merge_stage_section_items(
            strength_sections, stage_id=stage_id, extra_items=deep_strengths
        ),
        _merge_stage_section_items(
            improvement_sections, stage_id=stage_id, extra_items=deep_improvements
        ),
    )


def learning_review(
    messages: Iterable[dict[str, Any]],
    journey: dict[str, Any],
    *,
    detail: str | None = None,
    deep_review_snapshot: dict[str, Any] | None = None,
    journey_stage_reviews: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build the Review-tab payload for the current notebook.

    Facione and working conclusion prefer the latest successful Deep Review
    snapshot when one exists. Otherwise Facione is the max of message
    assessments and optional Haiku ``journey_stage_reviews`` checkpoints.
    Strengths and areas for improvement start from Thinking Path stage history
    across the full conversation, then merge the latest snapshot's
    ``stage_reviews`` onto matching stages (or the legacy flat lists onto
    ``reviewed_stage_id``). Empty notebooks stay empty instead of showing
    generic filler.

    Returns:
        A dict consumed by ``ui.studio.render_learning_review``, including
        ``summary``, ``facione_scores``, ``strength_sections``,
        ``improvement_sections``, and ``has_personalized_assessment``.
    """
    message_list = list(messages)
    normalized = normalize_journey(journey)
    stage = current_stage(normalized)
    student_messages = _student_messages(message_list)
    selected_detail = detail if detail in RESPONSE_DETAILS else normalized["response_detail"]
    contribution_limit = 3 if selected_detail == "short" else 8
    contributions = student_messages[-contribution_limit:]
    level, level_description = understanding_level(normalized)
    assessment = _latest_assessment(message_list)
    snapshot = deep_review_snapshot if isinstance(deep_review_snapshot, dict) else None
    if snapshot:
        assessed_level = str(snapshot.get("critical_understanding_level") or "").strip()
        if assessed_level:
            level = assessed_level
        snapshot_description = " ".join(
            str(snapshot.get("synthesis") or snapshot.get("summary") or "").split()
        ).strip()
        if snapshot_description:
            level_description = snapshot_description
    elif assessment:
        assessed_level = str(
            assessment.get("critical_understanding_level") or ""
        ).strip()
        if assessed_level:
            level = assessed_level
            level_description = (
                " ".join(str(assessment.get("stage_assessment") or "").split()).strip()
                or level_description
            )
    strength_sections, improvement_sections = _stage_feedback_history(message_list)
    strength_sections, improvement_sections = _merge_deep_review_feedback(
        strength_sections,
        improvement_sections,
        snapshot,
    )
    current_strengths = next(
        (
            section["items"]
            for section in strength_sections
            if section["stage_id"] == stage.id
        ),
        [],
    )
    current_improvements = next(
        (
            section["items"]
            for section in improvement_sections
            if section["stage_id"] == stage.id
        ),
        [],
    )
    facione_scores = _max_facione_scores(
        _cumulative_facione_scores(message_list),
        _facione_from_stage_checkpoints(journey_stage_reviews),
    )
    facione_behavior_counts, facione_holistic_candidate = (
        _research_facione_projection(message_list)
    )
    summary = _review_summary(assessment)
    if snapshot:
        snapshot_summary = " ".join(
            str(snapshot.get("synthesis") or snapshot.get("summary") or "").split()
        ).strip()
        if snapshot_summary:
            summary = snapshot_summary
        raw_facione = snapshot.get("facione_scores")
        if isinstance(raw_facione, dict) and raw_facione:
            facione_scores = _normalize_facione_scores(raw_facione)
        snapshot_conclusion = " ".join(
            str(snapshot.get("working_conclusion") or "").split()
        ).strip()
        if snapshot_conclusion:
            conclusion_override = snapshot_conclusion
        else:
            conclusion_override = None
    else:
        conclusion_override = None
    completed_labels = [
        STAGE_BY_ID[stage_id].label for stage_id in normalized["completed_stages"]
    ]
    notes = [
        {
            "stage": STAGE_BY_ID[stage_id].label,
            "note": normalized["stage_notes"].get(stage_id, ""),
        }
        for stage_id in normalized["completed_stages"]
        if normalized["stage_notes"].get(stage_id)
    ]
    conclusion = (
        conclusion_override
        or (
            " ".join(str(assessment.get("working_conclusion") or "").split()).strip()
            if assessment
            else ""
        )
        or normalized["working_conclusion"]
        or ""
    )
    critical_reflection = (
        (
            " ".join(str(assessment.get("understanding_change") or "").split()).strip()
            if assessment
            else ""
        )
        or normalized["critical_reflection"]
        or ""
    )
    return {
        "detail": selected_detail,
        "current_stage": stage.label,
        "progress": journey_progress(normalized),
        "understanding_level": level,
        "understanding_description": level_description,
        "completed_stages": completed_labels,
        "contributions": contributions,
        "summary": summary or _EMPTY_REVIEW_SUMMARY,
        "saved_summary": summary,
        "facione_scores": facione_scores,
        "facione_behavior_counts": facione_behavior_counts,
        "facione_holistic_candidate": facione_holistic_candidate,
        "stage_notes": notes,
        "conclusion": conclusion,
        "critical_reflection": critical_reflection,
        "strength_sections": strength_sections,
        "improvement_sections": improvement_sections,
        "strengths": " ".join(current_strengths),
        "improvement_areas": list(current_improvements),
        "next_question": stage.reflection_prompt,
        "turn_count": len(student_messages),
        "has_personalized_assessment": assessment is not None or snapshot is not None,
    }
