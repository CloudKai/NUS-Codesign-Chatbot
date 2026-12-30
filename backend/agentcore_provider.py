"""Amazon Bedrock AgentCore Runtime adapter for one structured specialist turn.

Normal student chat makes exactly one ``InvokeAgentRuntime`` call:

``phase=fast_chat`` / Claude Haiku 4.5

That call both classifies Coaching vs Q&A and generates the student reply.
Incremental Review and the Haiku router are not on the active path.
Deep Sonnet Review remains an explicit ``specialist=review`` operation.

The published runtime still dispatches leftover ``phase`` values for any
principal with ``bedrock-agentcore:InvokeAgentRuntime``. This adapter must
not send those phases. FastAPI authorization does not apply to that IAM
call. See ``docs/SECURITY_BOUNDARIES.md``.

The adapter does not own phase progression, citations, persistence,
retrieval, or IAM. Tests inject a fake client so automated runs never
contact AWS. Planner output is request-local so one cached provider
instance may coach two notebooks for the same owner without cross-notebook
memory contamination.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import logging
import re
import time
import uuid
from collections.abc import Mapping
from typing import Any

from pydantic import ValidationError

from backend.agentcore_stream import read_runtime_reply_stream
from backend.coaching.progress import emit_coach_reply_delta, emit_coach_reply_discard, reply_delta_sink_bound

from agentcore_runtime.model import HAIKU_4_5_MODEL_ID, SONNET_4_6_MODEL_ID
from agentcore_runtime.models import (
    DeepReviewTurnOutput,
    FastChatContractError,
    ReviewTurnOutput,
    RouterOutput,
    adapt_fast_chat_turn_payload,
    fast_chat_payload_shape_log,
    parse_review_turn_output,
)

from .artifact_feedback import bounded_artifact_feedback
from .canvas_suggestions import bounded_canvas_suggestions
from .coaching.mode_policy import enforce_model_mode, policy_from_request
from .context_planner import (
    CONTEXT_POLICY_FAST_CHAT,
    CONTEXT_POLICY_FULL_HISTORY,
    ContextBudget,
    ContextBudgetError,
    HistoryContextPlanner,
    ModelContextPlan,
    estimate_tokens,
    memory_from_metadata,
)
from .domain import (
    CitationReference,
    CoachImageInput,
    CoachRequest,
    EducationalAssessment,
    FacioneDimensionScores,
    ProviderAssessmentResult,
    ProviderCoachOutput,
    StageDecision,
)
from .prompts import MEMORY_CONTEXT_RUNTIME_RULE, compose_coach_prompt
from .providers import ProviderUnavailableError
from .settings import FAST_CHAT_MAX_PROVIDER_INVOCATIONS_PER_TURN, settings
from .rate_limit import RateLimitExceeded
from .usage import GenerationUsage, copy_usage, generation_call, safe_identifier
from .turn_perf import (
    begin_coach_turn_perf,
    current_perf,
    elapsed_ms,
    emit_coach_turn_perf,
    record_failure,
    record_field,
    record_success,
)
from .specialists.review_orchestration import (
    REVIEW_DEPTH_DEEP,
    REVIEW_DEPTH_INCREMENTAL,
)
from .specialists.routing import (
    ALLOWED_SPECIALISTS,
    SPECIALIST_COACHING,
    SPECIALIST_QA,
    SPECIALIST_REVIEW,
    apply_semantic_route,
    bound_router_min_confidence,
    select_specialist,
)

logger = logging.getLogger(__name__)

_GENERIC_FAILURE = "AgentCore could not create a structured coaching turn"
_TRUNCATED_FAILURE = "AgentCore truncated the coaching turn"
_MALFORMED_FAILURE = "The coach reply could not be completed"
_BLOCKED_FAILURE = "AgentCore blocked this turn"
_IMAGE_FAILURE = "AgentCore does not support this image type"
def _course_scope_response(course_label: str) -> str:
    """Return the authored out-of-scope reply for the active course module."""
    course = str(course_label or "").strip() or "CDE2300"
    return (
        f"This companion is only for {course} course content and materials relevant "
        f"to your {course} design project. Please ask a {course} question or attach "
        "material connected to your project."
    )


def _attachment_scope_response(course_label: str) -> str:
    """Return the authored out-of-scope reply for an off-scope attachment."""
    course = str(course_label or "").strip() or "CDE2300"
    return (
        f"This file appears to be outside the scope of {course} and your current "
        "design project, so I won't use it for the coaching session. If you meant "
        "to attach a design/project-related file, upload that instead."
    )
_OUTPUT_CONTRACT = "coach_turn"
_FAST_CHAT_CONTRACT = "fast_chat_turn"
_FAST_CHAT_PHASE = "fast_chat"
_CONTRACT_BY_SPECIALIST = {
    SPECIALIST_QA: "qa_turn",
    SPECIALIST_COACHING: "coach_turn",
    SPECIALIST_REVIEW: "review_turn",
}
_TRUSTED_INSTRUCTIONS_FIELD = "trusted_instructions"
_BLOCKED_STOP_REASONS = frozenset({"guardrail_intervened", "content_filtered"})
_DATA_URL = re.compile(r"^data:([^;,]+);base64,(.+)$", re.DOTALL | re.IGNORECASE)
_IMAGE_FORMATS = {
    "image/png": "png",
    "image/jpeg": "jpeg",
    "image/jpg": "jpeg",
    "image/gif": "gif",
    "image/webp": "webp",
}
_TOPIC_BY_STAGE = {
    "problem_identification": "problem_identification",
    "concept_generation": "concept_generation",
    "design_specification": "design_specification",
    "deep_analysis": "ethics_critical",
    "reflection": "reflection",
}
_THROTTLED_CODES = frozenset(
    {
        "ThrottlingException",
        "TooManyRequestsException",
        "ServiceQuotaExceededException",
    }
)
_TIMEOUT_CODES = frozenset(
    {
        "ModelTimeoutException",
        "ReadTimeoutError",
        "ConnectTimeoutError",
        "EndpointConnectionError",
        "TimeoutError",
    }
)
_ACCESS_DENIED_CODES = frozenset(
    {
        "AccessDeniedException",
        "UnrecognizedClientException",
        "ExpiredTokenException",
        "AuthFailure",
        "InvalidSignatureException",
    }
)
_RUNTIME_UNAVAILABLE_CODES = frozenset(
    {
        "ResourceNotFoundException",
        "RuntimeClientError",
        "ServiceException",
        "InternalServerException",
    }
)


def agentcore_topic_for_stage(stage_id: str) -> str:
    """Map a Thinking Path stage id onto the AgentCore coaching topic key.

    Args:
        stage_id: Persisted five-phase stage id from this application.

    Returns:
        The POC runtime topic string. ``deep_analysis`` maps to
        ``ethics_critical`` only at this boundary.
    """
    return _TOPIC_BY_STAGE.get(str(stage_id or "").strip(), "problem_identification")


def _error_code(error: BaseException) -> str:
    """Return a boto/botocore error code without copying AWS message bodies."""
    response = getattr(error, "response", None)
    if isinstance(response, Mapping):
        payload = response.get("Error")
        if isinstance(payload, Mapping):
            code = str(payload.get("Code") or "").strip()
            if code:
                return code
    return type(error).__name__


def _translate_agentcore_error(error: BaseException) -> ProviderUnavailableError:
    """Map SDK/runtime failures to a category-only provider error.

    Args:
        error: The original SDK, timeout, or validation exception.

    Returns:
        A ``ProviderUnavailableError`` whose message never includes AWS bodies,
        credentials, prompts, or student content.
    """
    if isinstance(error, ProviderUnavailableError):
        return error
    code = _error_code(error)
    if code in _THROTTLED_CODES:
        return ProviderUnavailableError(
            "AgentCore is temporarily throttled", category="throttled"
        )
    if code in _TIMEOUT_CODES or isinstance(error, TimeoutError):
        return ProviderUnavailableError("AgentCore timed out", category="timeout")
    if code in _ACCESS_DENIED_CODES:
        return ProviderUnavailableError(
            "AgentCore access was denied", category="access_denied"
        )
    if code in _RUNTIME_UNAVAILABLE_CODES:
        return ProviderUnavailableError(
            "AgentCore runtime is unavailable", category="unavailable"
        )
    if isinstance(error, json.JSONDecodeError) or type(error).__name__ == "JSONDecodeError":
        return ProviderUnavailableError(
            _MALFORMED_FAILURE, category="structured_output_failure"
        )
    return ProviderUnavailableError(_GENERIC_FAILURE, category="unavailable")


def _bytes_from_data_url(data_url: str) -> bytes:
    """Decode one ``data:`` URL into raw image bytes."""
    match = _DATA_URL.match(str(data_url or "").strip())
    if not match:
        raise ProviderUnavailableError(_IMAGE_FAILURE)
    try:
        return base64.b64decode(match.group(2), validate=True)
    except (ValueError, binascii.Error) as error:
        raise ProviderUnavailableError(_IMAGE_FAILURE) from error


def _payload_image_block(image: CoachImageInput) -> dict[str, Any]:
    """Map one coach image onto a JSON-safe Converse image content block.

    Args:
        image: A selected notebook image already resolved by the application.

    Returns:
        A content block with base64 image bytes for the runtime JSON payload.

    Raises:
        ProviderUnavailableError: When the MIME type or payload is unsupported.
            Images are never dropped silently.
    """
    mime = str(image.mime or "").strip().lower()
    fmt = _IMAGE_FORMATS.get(mime)
    if fmt is None:
        data_match = _DATA_URL.match(str(image.data_url or "").strip())
        if data_match:
            fmt = _IMAGE_FORMATS.get(str(data_match.group(1) or "").strip().lower())
    if fmt is None:
        raise ProviderUnavailableError(_IMAGE_FAILURE)
    raw = _bytes_from_data_url(image.data_url)
    return {
        "image": {
            "format": fmt,
            "source": {"bytes": base64.b64encode(raw).decode("ascii")},
        }
    }


def _blocked_error() -> ProviderUnavailableError:
    """Return a category-only guardrail-block failure with no refusal text."""
    return ProviderUnavailableError(_BLOCKED_FAILURE, category="safety_blocked")


class _TransientStructuredOutputError(ProviderUnavailableError):
    """Mark one runtime harness envelope as eligible for one fresh retry."""


def _malformed_error(*, transient: bool = False) -> ProviderUnavailableError:
    """Return a category-only structured-output failure.

    Args:
        transient: Whether the failure came from a runtime harness envelope
            that may be recovered by one fresh stateless invoke. Strict
            contract validation keeps the default ``False`` so deterministic
            malformed model output is never retried.
    """
    error_type = (
        _TransientStructuredOutputError if transient else ProviderUnavailableError
    )
    return error_type(
        _MALFORMED_FAILURE,
        category="structured_output_failure",
    )


def _is_transient_structured_output_failure(
    error: ProviderUnavailableError,
) -> bool:
    """Return whether *error* is eligible for one Fast Chat recovery invoke.

    The transient marker is assigned only while decoding AgentCore's harness
    envelope. Contract validation and provider/authorization failures use the
    same student-safe category but remain non-retryable.
    """
    return isinstance(error, _TransientStructuredOutputError)


def _fast_chat_retry_budget_available() -> bool:
    """Return whether this turn has one outer AgentCore invoke slot left.

    ``agentcore_call_count`` is request-local and incremented by
    :meth:`AgentCoreCoachProvider._call_runtime`. Keeping the recovery within
    that same two-invoke budget prevents a later application RAG fallback from
    extending one claimed idempotency execution to a third invoke.
    """
    perf = current_perf()
    if perf is None:
        return True
    try:
        consumed = int(perf.fields.get("agentcore_call_count") or 0)
    except (TypeError, ValueError):
        return False
    return consumed < FAST_CHAT_MAX_PROVIDER_INVOCATIONS_PER_TURN


def _mapping_indicates_runtime_block(obj: Any, *, depth: int = 0) -> bool:
    """Return True when a runtime event reports a blocked guardrail assessment."""
    if depth > 10 or not isinstance(obj, Mapping):
        return False
    stop = obj.get("messageStop")
    if isinstance(stop, Mapping):
        if str(stop.get("stopReason") or "") in _BLOCKED_STOP_REASONS:
            return True
    if str(obj.get("stopReason") or "") in _BLOCKED_STOP_REASONS:
        return True
    if str(obj.get("action") or "").upper() == "BLOCKED":
        return True
    for value in obj.values():
        if isinstance(value, Mapping) and _mapping_indicates_runtime_block(
            value, depth=depth + 1
        ):
            return True
        if isinstance(value, list):
            for item in value:
                if isinstance(item, Mapping) and _mapping_indicates_runtime_block(
                    item, depth=depth + 1
                ):
                    return True
    return False


def _raise_if_runtime_blocked(events: list[Any]) -> None:
    """Fail closed on guardrail intervention before parsing model text.

    Args:
        events: Parsed SSE or Converse-style runtime events.

    Raises:
        ProviderUnavailableError: When the runtime blocked the turn. The error
            never includes refusal text, prompt text, or AWS trace bodies.
    """
    for event in events:
        if isinstance(event, Mapping) and _mapping_indicates_runtime_block(event):
            logger.warning(
                "agentcore_turn_blocked source=runtime_event %s",
                fast_chat_payload_shape_log(event),
            )
            raise _blocked_error()


def _raise_if_harness_error_envelope(payload: Mapping[str, Any]) -> None:
    """Map a harness category-only error envelope before coach_turn validation.

    The production harness returns ``{"ok": false, "error": true, "category": ...}``
    instead of raising JSONDecodeError on an empty ``str(AgentResult)``.
    """
    if payload.get("error") is not True and payload.get("ok") is not False:
        return
    if "response_text" in payload and "assessment" in payload:
        return
    category = str(payload.get("category") or "").strip()
    logger.warning(
        "agentcore_turn_blocked source=envelope category=%s %s",
        category or "-",
        fast_chat_payload_shape_log(payload),
    )
    if category == "safety_blocked":
        raise _blocked_error()
    if category == "timeout":
        raise ProviderUnavailableError(_TRUNCATED_FAILURE, category="timeout")
    if category == "throttled":
        raise ProviderUnavailableError(
            "AgentCore is temporarily throttled", category="throttled"
        )
    if category in {"structured_output_failure", "malformed"}:
        raise _malformed_error(transient=True)
    raise ProviderUnavailableError(_GENERIC_FAILURE, category="unavailable")


def _parse_json_object(value: Any) -> dict[str, Any]:
    """Parse a runtime payload into a JSON object without fence fallbacks."""
    if isinstance(value, dict):
        return value
    raw = str(value or "").strip()
    if not raw:
        raise _malformed_error()
    if raw.startswith("```"):
        raise _malformed_error()
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as error:
        raise _malformed_error() from error
    if not isinstance(parsed, dict):
        raise _malformed_error()
    return parsed


def _unwrap_runtime_object(payload: dict[str, Any]) -> dict[str, Any]:
    """Unwrap common AgentCore envelopes until a coach_turn object remains."""
    current = payload
    for _ in range(4):
        if "response_text" in current and (
            "assessment" in current or "mode" in current
        ):
            return current
        nested = current.get("result")
        if nested is None:
            nested = current.get("output")
        if nested is None:
            nested = current.get("coach_turn")
        if isinstance(nested, dict):
            current = nested
            continue
        if isinstance(nested, str):
            current = _parse_json_object(nested)
            continue
        break
    return current


def _final_coach_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Unwrap envelopes, then fail closed on a harness error object."""
    unwrapped = _unwrap_runtime_object(payload)
    _raise_if_harness_error_envelope(unwrapped)
    return unwrapped


def _text_from_stream_events(events: list[Any]) -> str:
    """Concatenate assistant text and tool-input deltas from runtime events.

    Guardrail intervention is detected across the whole event list before any
    refusal text is assembled or parsed as ``coach_turn`` JSON.
    """
    _raise_if_runtime_blocked(events)
    text_parts: list[str] = []
    tool_parts: list[str] = []
    for event in events:
        if not isinstance(event, Mapping):
            continue
        inner = event.get("event") if isinstance(event.get("event"), Mapping) else event
        if not isinstance(inner, Mapping):
            continue
        stop = inner.get("messageStop")
        if isinstance(stop, Mapping):
            stop_reason = str(stop.get("stopReason") or "")
            if stop_reason == "max_tokens":
                raise ProviderUnavailableError(
                    _TRUNCATED_FAILURE, category="structured_output_failure"
                )
            if stop_reason == "timeout_exceeded":
                raise ProviderUnavailableError(_TRUNCATED_FAILURE, category="timeout")
        delta = inner.get("contentBlockDelta")
        if isinstance(delta, Mapping):
            payload = delta.get("delta") if isinstance(delta.get("delta"), Mapping) else delta
            if isinstance(payload, Mapping):
                if isinstance(payload.get("text"), str):
                    text_parts.append(payload["text"])
                tool = payload.get("toolUse")
                if isinstance(tool, Mapping) and "input" in tool:
                    tool_parts.append(str(tool.get("input") or ""))
        if isinstance(inner.get("data"), str):
            text_parts.append(inner["data"])
    if tool_parts:
        return "".join(tool_parts)
    return "".join(text_parts)


def _read_response_bytes(response: Mapping[str, Any]) -> bytes:
    """Read the InvokeAgentRuntime body without copying AWS error messages."""
    body = response.get("response")
    if body is None:
        body = response.get("body")
    if isinstance(body, (bytes, bytearray)):
        return bytes(body)
    if isinstance(body, str):
        return body.encode("utf-8")
    read = getattr(body, "read", None)
    if callable(read):
        payload = read()
        if isinstance(payload, (bytes, bytearray)):
            return bytes(payload)
        if isinstance(payload, str):
            return payload.encode("utf-8")
    if isinstance(body, list):
        chunks: list[bytes] = []
        for chunk in body:
            if isinstance(chunk, (bytes, bytearray)):
                chunks.append(bytes(chunk))
            elif isinstance(chunk, str):
                chunks.append(chunk.encode("utf-8"))
        if chunks:
            return b"".join(chunks)
    iter_lines = getattr(body, "iter_lines", None)
    if callable(iter_lines):
        lines: list[bytes] = []
        for line in iter_lines():
            if isinstance(line, (bytes, bytearray)):
                lines.append(bytes(line))
            elif isinstance(line, str):
                lines.append(line.encode("utf-8"))
        return b"\n".join(lines)
    raise _malformed_error()


def _events_from_sse(raw: str) -> list[Any]:
    """Parse SSE ``data:`` lines into JSON values when present."""
    events: list[Any] = []
    for line in raw.splitlines():
        stripped = line.strip()
        if stripped.startswith("data:"):
            stripped = stripped[5:].strip()
        if not stripped:
            continue
        try:
            events.append(json.loads(stripped))
        except json.JSONDecodeError:
            events.append(stripped)
    return events


def _payload_from_runtime_response(response: Mapping[str, Any], meter: GenerationUsage | None = None) -> dict[str, Any]:
    """Extract the structured coach_turn object from one runtime response."""
    def metered_payload(value: Any) -> dict[str, Any]:
        """Retain numeric usage even when a harness error rejects the response."""
        if meter is not None and isinstance(value, dict):
            # Supported result/output/coach_turn envelopes may carry their meters inside.
            outer = value
            value = _unwrap_runtime_object(value)
            copy_usage(meter, outer, {
                "model_input_tokens": "input_tokens", "model_output_tokens": "output_tokens",
                "cache_read_input_tokens": "cache_read_tokens", "cache_write_input_tokens": "cache_write_tokens",
                "model_call_count": "model_calls",
            })
            copy_usage(meter, value, {
                "model_input_tokens": "input_tokens", "model_output_tokens": "output_tokens",
                "cache_read_input_tokens": "cache_read_tokens", "cache_write_input_tokens": "cache_write_tokens",
                "model_call_count": "model_calls",
            })
            if isinstance(value.get("runtime_model_id"), str):
                meter.model = safe_identifier(value["runtime_model_id"])
            if isinstance(value.get("runtime_model_region"), str):
                meter.region = safe_identifier(value["runtime_model_region"])
        return _final_coach_payload(value)

    content_type = str(response.get("contentType") or response.get("content_type") or "")
    raw_bytes = _read_response_bytes(response)
    raw = raw_bytes.decode("utf-8", errors="replace").strip()
    if not raw:
        raise _malformed_error()
    if raw.startswith("```"):
        raise _malformed_error()

    parsed: Any
    if "text/event-stream" in content_type or raw.startswith("data:"):
        events = _events_from_sse(raw)
        mappings = [item for item in events if isinstance(item, Mapping)]
        _raise_if_runtime_blocked(mappings)
        assembled = _text_from_stream_events(mappings)
        if assembled:
            return metered_payload(_parse_json_object(assembled))
        if len(events) == 1 and isinstance(events[0], dict):
            parsed = events[0]
        else:
            raise _malformed_error()
    else:
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as error:
            raise _malformed_error() from error

    if isinstance(parsed, list):
        _raise_if_runtime_blocked(parsed)
        assembled = _text_from_stream_events(parsed)
        if assembled:
            return metered_payload(_parse_json_object(assembled))
        raise _malformed_error()
    if not isinstance(parsed, dict):
        raise _malformed_error()
    _raise_if_runtime_blocked([parsed])
    if "event" in parsed or "contentBlockDelta" in parsed:
        assembled = _text_from_stream_events([parsed])
        if assembled:
            return metered_payload(_parse_json_object(assembled))
    return metered_payload(parsed)


def _request_specialist(request: CoachRequest) -> str:
    """Return the specialist already stamped on a routed request.

    Args:
        request: Coach request whose ``specialist`` must already be
            server-resolved. This helper does not call the Haiku router.

    Returns:
        ``qa``, ``coaching``, or ``review``.
    """
    return select_specialist(
        request.student_message,
        requested=request.specialist,
    )


def _runtime_context(
    request: CoachRequest,
    specialist: str,
    *,
    review_mode: str | None = None,
    review_trigger: str | None = None,
) -> dict[str, Any]:
    """Return application-owned runtime constraints for the AgentCore specialist.

    Fast Chat stamps ``specialist=fast_chat`` plus an optional
    ``expected_response_mode``. It must not claim ``specialist=coaching``
    while asking Haiku to choose Coaching versus Q&A.
    """
    labels = sorted(
        {
            str(chunk.label).strip()
            for chunk in request.retrieved_chunks
            if str(chunk.label or "").strip()
        }
    )
    cleaned = str(specialist or "").strip().lower()
    context: dict[str, Any] = {
        **(
            {"interaction_intent": "improve_design"}
            if request.interaction_intent == "improve_design"
            else {"current_stage": request.current_stage,
                  "agentcore_topic": agentcore_topic_for_stage(request.current_stage)}
        ),
        "response_detail": "guide" if request.response_detail == "short" else "free",
        "language": request.response_language,
        "allowed_citations": labels,
        "allow_model_knowledge": bool(request.allow_model_knowledge),
        "conversation_revision": request.conversation_revision,
    }
    if cleaned == _FAST_CHAT_PHASE:
        context["specialist"] = _FAST_CHAT_PHASE
        expected = str(request.expected_response_mode or "").strip().lower()
        if expected in {"qa", "coaching"}:
            context["expected_response_mode"] = expected
    elif cleaned in ALLOWED_SPECIALISTS:
        context["specialist"] = cleaned
    else:
        context["specialist"] = SPECIALIST_COACHING
    if review_mode in {REVIEW_DEPTH_INCREMENTAL, REVIEW_DEPTH_DEEP}:
        context["review_mode"] = review_mode
    if review_trigger:
        context["review_trigger"] = str(review_trigger)
    mode = str(getattr(request, "deep_review_context_mode", "") or "").strip().lower()
    if review_mode == REVIEW_DEPTH_DEEP and mode in {
        "full_history",
        "checkpoint_delta",
    }:
        context["deep_review_context_mode"] = mode
    return context


def _citations_from_items(items: Any) -> list[CitationReference]:
    """Map specialist citation objects onto application citation references."""
    citations: list[CitationReference] = []
    if not isinstance(items, list):
        return citations
    for item in items:
        if not isinstance(item, Mapping):
            continue
        label = str(item.get("label") or "").strip()
        if not label:
            continue
        citations.append(
            CitationReference(
                source_id=str(item.get("source_id") or "").strip(),
                label=label,
                title=str(item.get("title") or "").strip(),
                excerpt=str(item.get("excerpt") or "").strip(),
            )
        )
    return citations


def _fast_chat_assessment(
    request: CoachRequest,
    *,
    mode: str,
    recommendation: StageDecision | None,
    recommendation_rationale: str,
    citations: list[CitationReference] | None = None,
    hmw_scaffold_ready: bool = False,
) -> EducationalAssessment:
    """Build the slim persisted assessment for one Fast Chat turn.

    Facione, review lists, and research coding are omitted. Historical rows
    may still contain those fields; new turns do not invent them. Q&A never
    persists How Might We readiness.
    """
    ready = bool(hmw_scaffold_ready) if mode == "coaching" else False
    return EducationalAssessment(
        current_stage=request.current_stage,
        recommendation=recommendation,
        recommendation_rationale=str(recommendation_rationale or ""),
        citations=citations or [],
        response_mode=mode,
        readiness_candidate=recommendation is StageDecision.ADVANCE,
        hmw_scaffold_ready=ready,
    )


def _stay_assessment(
    request: CoachRequest,
    *,
    contribution_summary: str,
    stage_assessment: str,
    recommendation_rationale: str,
    learning_summary: str,
    citations: list[CitationReference] | None = None,
    review_strengths: list[str] | None = None,
    review_improvements: list[str] | None = None,
    facione_scores: FacioneDimensionScores | None = None,
) -> EducationalAssessment:
    """Build a non-transitioning assessment for Q&A or Review specialists."""
    summary = " ".join(str(contribution_summary or request.student_message).split())[:500]
    return EducationalAssessment(
        current_stage=request.current_stage,
        contribution_summary=summary or "Student asked a course or review question.",
        stage_assessment=stage_assessment,
        critical_understanding_level="Not assessed",
        confidence=0.5,
        recommendation=StageDecision.STAY,
        recommendation_rationale=recommendation_rationale,
        guidance_questions=[],
        learning_summary=learning_summary,
        citations=citations or [],
        facione_scores=facione_scores or FacioneDimensionScores(),
        review_strengths=review_strengths or [],
        review_improvements=review_improvements or [],
    )


def _validated_result(
    payload: dict[str, Any], request: CoachRequest
) -> ProviderAssessmentResult:
    """Validate structured specialist output and force the persisted phase.

    Q&A never persists a stage transition. Coaching ADVANCE is treated as a
    readiness candidate only. Incremental Review cannot advance. Deep Review
    may record readiness information; FastAPI does not execute a stage
    transition from that recommendation.
    """
    specialist = _request_specialist(request)
    if specialist == SPECIALIST_QA:
        if isinstance(payload.get("assessment"), Mapping):
            try:
                turn = ProviderCoachOutput.model_validate(payload)
            except Exception as error:
                raise _malformed_error() from error
            assessment = turn.assessment.model_copy(
                update={
                    "current_stage": request.current_stage,
                    "recommendation": StageDecision.STAY,
                    "recommendation_rationale": (
                        "Q&A specialist does not recommend Thinking Path changes."
                    ),
                }
            )
            return ProviderAssessmentResult(
                response_text=turn.response_text,
                assessment=assessment,
                research_coding=None,
            )
        text = str(payload.get("response_text") or "").strip()
        if not text:
            raise _malformed_error()
        return ProviderAssessmentResult(
            response_text=text,
            assessment=_stay_assessment(
                request,
                contribution_summary=request.student_message,
                stage_assessment="Course-information question; Thinking Path stage unchanged.",
                recommendation_rationale="Q&A specialist does not recommend Thinking Path changes.",
                learning_summary="The student asked a course-information question.",
                citations=_citations_from_items(payload.get("citations")),
            ),
            research_coding=None,
        )
    if specialist == SPECIALIST_REVIEW:
        if isinstance(payload.get("assessment"), Mapping):
            try:
                turn = ProviderCoachOutput.model_validate(payload)
            except Exception as error:
                raise _malformed_error() from error
            assessment = turn.assessment.model_copy(
                update={
                    "current_stage": request.current_stage,
                    "recommendation": StageDecision.STAY,
                    "recommendation_rationale": (
                        "Formative Review does not recommend Thinking Path changes."
                    ),
                }
            )
            return ProviderAssessmentResult(
                response_text=turn.response_text,
                assessment=assessment,
                research_coding=None,
            )
        text = str(payload.get("response_text") or "").strip()
        synthesis = str(payload.get("synthesis") or "").strip()
        if not text:
            raise _malformed_error()
        strengths = [
            str(item).strip()
            for item in (payload.get("strengths") or [])
            if str(item).strip()
        ]
        improvements = [
            str(item).strip()
            for item in (payload.get("areas_to_develop") or [])
            if str(item).strip()
        ]
        facione = None
        profile = payload.get("facione_profile")
        if isinstance(profile, Mapping):
            try:
                facione = FacioneDimensionScores.model_validate(profile)
            except Exception:
                facione = None
        return ProviderAssessmentResult(
            response_text=text,
            assessment=_stay_assessment(
                request,
                contribution_summary=request.student_message,
                stage_assessment=synthesis or "Formative review of progress so far.",
                recommendation_rationale="Formative Review does not recommend Thinking Path changes.",
                learning_summary=synthesis or "Formative review of the student's reasoning.",
                citations=_citations_from_items(payload.get("citations")),
                review_strengths=strengths[:4],
                review_improvements=improvements[:4],
                facione_scores=facione,
            ),
            research_coding=None,
        )
    try:
        turn = ProviderCoachOutput.model_validate(payload)
    except Exception as error:
        raise _malformed_error() from error
    assessment = turn.assessment.model_copy(
        update={"current_stage": request.current_stage}
    )
    return ProviderAssessmentResult(
        response_text=turn.response_text,
        assessment=assessment,
        research_coding=turn.research_coding,
    )


def _allowed_citation_labels(request: CoachRequest) -> set[str]:
    """Return FastAPI-supplied [S#] labels that Haiku may cite."""
    return {
        str(chunk.label).strip()
        for chunk in request.retrieved_chunks
        if str(chunk.label or "").strip()
    }


def _record_runtime_cache_metrics(payload: dict[str, Any]) -> None:
    """Copy safe cache telemetry from the runtime JSON onto coach_turn_perf.

    Missing keys are left unset. A cache hit is recorded only when the runtime
    supplied a non-negative ``cache_read_input_tokens`` integer.
    """
    if "prompt_cache_enabled" in payload:
        record_field("prompt_cache_enabled", bool(payload.get("prompt_cache_enabled")))
    read_raw = payload.get("cache_read_input_tokens")
    write_raw = payload.get("cache_write_input_tokens")
    if not isinstance(read_raw, bool) and isinstance(read_raw, (int, float)):
        read_tokens = int(read_raw)
        record_field("cache_read_input_tokens", read_tokens)
        record_field("prompt_cache_hit", read_tokens > 0)
    if not isinstance(write_raw, bool) and isinstance(write_raw, (int, float)):
        record_field("cache_write_input_tokens", int(write_raw))
    cycle_raw = payload.get("event_loop_cycle_count")
    if not isinstance(cycle_raw, bool) and isinstance(cycle_raw, int) and cycle_raw >= 0:
        record_field("event_loop_cycle_count", cycle_raw)
    if "structured_output_recovery_used" in payload:
        record_field(
            "structured_output_recovery_used",
            bool(payload.get("structured_output_recovery_used")),
        )
    recovery_category = payload.get("structured_output_failure_category")
    if isinstance(recovery_category, str) and recovery_category.strip():
        cleaned_category = recovery_category.strip()[:80]
        if cleaned_category.replace("_", "").isalnum():
            record_field("structured_output_failure_category", cleaned_category)
    first_stop = payload.get("first_cycle_stop_reason")
    if isinstance(first_stop, str) and first_stop.strip():
        cleaned_stop = first_stop.strip()[:40]
        if cleaned_stop.replace("_", "").isalnum():
            record_field("first_cycle_stop_reason", cleaned_stop)
    if "first_cycle_tool_choice_installed" in payload:
        record_field(
            "first_cycle_tool_choice_installed",
            bool(payload.get("first_cycle_tool_choice_installed")),
        )
    if "first_cycle_tool_choice_applied" in payload:
        record_field(
            "first_cycle_tool_choice_applied",
            bool(payload.get("first_cycle_tool_choice_applied")),
        )
    applied_decision = payload.get("first_cycle_tool_choice_decision")
    if isinstance(applied_decision, str) and applied_decision.strip() in {
        "applied",
        "existing_choice",
        "no_tools",
        "unexpected_tool_count",
        "role_not_fast_chat",
        "middleware_unavailable",
        "apply_failed",
    }:
        record_field("first_cycle_tool_choice_decision", applied_decision.strip())
    for source, dest in (
        ("inputTokens", "model_input_tokens"),
        ("outputTokens", "model_output_tokens"),
        ("model_input_tokens", "model_input_tokens"),
        ("model_output_tokens", "model_output_tokens"),
        ("model_call_count", "model_call_count"),
        ("time_to_first_token_ms", "agentcore_ttft_ms"),
        ("model_first_content_ms", "model_first_content_ms"),
        ("model_first_reply_text_ms", "model_first_reply_text_ms"),
        ("server_request_duration_ms", "agentcore_model_duration_ms"),
    ):
        raw = payload.get(source)
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            continue
        record_field(dest, int(raw) if dest.endswith("tokens") or dest.endswith("count") else round(float(raw), 1))


_RUNTIME_PROVENANCE_MAX_LEN = 80
_RUNTIME_PROVENANCE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:+/=-]{0,79}$")
_RUNTIME_PROVENANCE_FIELDS = (
    "runtime_model_role",
    "runtime_model_provider",
    "runtime_model_id",
    "runtime_model_region",
    "runtime_strands_agents",
)


def _safe_runtime_identifier(value: Any) -> str | None:
    """Return a short plain identifier, or None when the value is unsafe.

    Args:
        value: Runtime-supplied provenance candidate.

    Returns:
        The stripped identifier, or ``None`` when missing, non-string,
        oversized, or not a short plain token.
    """
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    if not cleaned or len(cleaned) > _RUNTIME_PROVENANCE_MAX_LEN:
        return None
    if _RUNTIME_PROVENANCE_RE.fullmatch(cleaned) is None:
        return None
    return cleaned


def _record_runtime_model_provenance(payload: dict[str, Any]) -> None:
    """Copy safe runtime-loaded model identifiers onto coach_turn_perf.

    Missing, malformed, oversized, or non-string values are omitted. This
    never falls back to the FastAPI-configured model fields.
    """
    for key in _RUNTIME_PROVENANCE_FIELDS:
        identifier = _safe_runtime_identifier(payload.get(key))
        if identifier is not None:
            record_field(key, identifier)


def _validated_fast_chat(
    payload: dict[str, Any], request: CoachRequest
) -> ProviderAssessmentResult:
    """Validate one-call fast-chat output and fail closed on a bad contract.

    Accepts the current slim ``fast_chat_turn_v1`` object. The immediately
    previous nested ``CoachTurnOutput`` is mapped only when
    ``assessment.recommendation`` is stay or advance. A previous Q&A object
    (response_text, no recommendation) maps to mode=qa. Conflicting or
    malformed shapes fail closed with a key-only log line.
    """
    _record_runtime_cache_metrics(payload)
    try:
        output = adapt_fast_chat_turn_payload(payload)
    except FastChatContractError as error:
        logger.warning(
            "fast_chat_contract_mismatch reason=%s %s",
            error.reason,
            fast_chat_payload_shape_log(payload),
        )
        raise _malformed_error() from error
    except (ValidationError, TypeError, ValueError) as error:
        logger.warning(
            "fast_chat_contract_mismatch reason=slim_invalid %s",
            fast_chat_payload_shape_log(payload),
        )
        raise _malformed_error() from error
    if output.out_of_scope:
        record_field("fast_chat_out_of_scope", True)
        record_field("mode_returned", SPECIALIST_QA)
        record_field("hmw_scaffold_ready_model", False)
        return ProviderAssessmentResult(
            response_text=(
                _attachment_scope_response(settings.course_label)
                if request.attachment_source_ids
                else _course_scope_response(settings.course_label)
            ),
            assessment=_fast_chat_assessment(
                request,
                mode="qa",
                recommendation=None,
                recommendation_rationale="",
                citations=[],
                hmw_scaffold_ready=False,
            ),
            research_coding=None,
            specialist=SPECIALIST_QA,
            qualifying_coaching_turn=False,
            deep_review_succeeded=False,
            review_trigger=None,
            needs_source_retrieval=False,
        )
    allowed = _allowed_citation_labels(request)
    citations = [
        item
        for item in _citations_from_items(
            [item.model_dump(mode="json") for item in output.citations]
        )
        if item.label in allowed
    ]
    if output.needs_source_retrieval:
        record_field("fast_chat_needs_source_retrieval", True)
    record_field("mode_returned", output.mode)
    policy = policy_from_request(request)
    enforcement = enforce_model_mode(policy.expected_mode, output.mode)
    record_field("mode_policy_intent", policy.intent)
    record_field("mode_policy_enforced", enforcement.overridden)
    logger.info(
        "mode_policy intent=%s expected=%s returned=%s enforced=%s",
        policy.intent,
        policy.expected_mode or "none",
        output.mode,
        str(enforcement.overridden).lower(),
    )
    if enforcement.effective_mode == SPECIALIST_QA:
        record_field("hmw_scaffold_ready_model", False)
        # Honour needs_sources only when FastAPI asked for the check this
        # turn, so a model that volunteers the flag (or student text that
        # induces it) cannot start a second call on its own. Coaching turns
        # never honour it (see the coaching branch below).
        needs_sources = bool(output.needs_sources) and bool(
            request.source_need_check
        )
        if needs_sources:
            record_field("fast_chat_needs_sources", True)
        return ProviderAssessmentResult(
            response_text=output.response_text,
            assessment=_fast_chat_assessment(
                request,
                mode="qa",
                recommendation=None,
                recommendation_rationale="",
                citations=citations,
                hmw_scaffold_ready=False,
            ),
            research_coding=None,
            specialist=SPECIALIST_QA,
            qualifying_coaching_turn=False,
            deep_review_succeeded=False,
            review_trigger=None,
            needs_source_retrieval=bool(output.needs_source_retrieval),
            needs_sources=needs_sources,
        )
    if output.recommendation not in {StageDecision.STAY.value, StageDecision.ADVANCE.value}:
        raise _malformed_error()
    defaulted = bool(
        output.recommendation_defaulted
        or payload.get("recommendation_defaulted") is True
    )
    if defaulted:
        # The model sent no recommendation on a coaching reply and ``stay``
        # was recorded. Rate of this field = rate of defaulted replies.
        record_field("fast_chat_recommendation_defaulted", True)
    if output.needs_sources and request.source_need_check:
        # A coaching turn is never retried for course evidence: the retry
        # would rewrite it into a fail-closed course turn and discard the
        # first assessment and recommendation. Recorded for the canary.
        record_field("fast_chat_needs_sources_ignored_coaching", True)
    record_field("hmw_scaffold_ready_model", bool(output.hmw_scaffold_ready))
    assessment = _fast_chat_assessment(
        request,
        mode="coaching",
        recommendation=StageDecision(output.recommendation),
        recommendation_rationale=str(output.recommendation_rationale or ""),
        citations=citations,
        hmw_scaffold_ready=bool(output.hmw_scaffold_ready),
    )
    if assessment.recommendation is StageDecision.ADVANCE:
        assessment = assessment.model_copy(update={"readiness_candidate": True})
    elif defaulted:
        assessment = assessment.with_recommendation_defaulted()
    return ProviderAssessmentResult(
        response_text=output.response_text,
        assessment=assessment,
        research_coding=None,
        specialist=SPECIALIST_COACHING,
        qualifying_coaching_turn=True,
        deep_review_succeeded=False,
        review_trigger=None,
        needs_source_retrieval=bool(output.needs_source_retrieval),
        canvas_suggestions=_model_canvas_suggestions(request, output),
        artifact_feedback=_model_artifact_feedback(request, output),
    )


def _model_canvas_suggestions(request: CoachRequest, output: Any) -> list[Any]:
    """Validate model canvas proposals against the server-resolved origin.

    Model proposals are untrusted: malformed or hostile entries drop silently,
    at most five survive, and the base revision is always the server-resolved
    snapshot, never a model-claimed value. Without a resolved canvas origin no
    proposal survives at all.
    """
    origin = request.canvas_context_origin
    if origin is None:
        return []
    raw = getattr(output, "canvas_suggestions", None)
    if not isinstance(raw, list) or not raw:
        return []
    return bounded_canvas_suggestions(
        [
            item.model_dump(mode="json") if hasattr(item, "model_dump") else item
            for item in raw
        ],
        origin_canvas_id=origin.canvas_id,
        origin_revision=int(origin.revision),
    )


def _model_artifact_feedback(request: CoachRequest, output: Any) -> list[Any]:
    """Validate model artifact feedback against the server-resolved origin.

    Without a resolved artifact origin nothing survives; the base revision,
    paragraph and original text always come from the server-resolved snapshot.
    """
    origin = request.artifact_feedback_origin
    if origin is None:
        return []
    raw = getattr(output, "artifact_feedback", None)
    if raw is None:
        return []
    if hasattr(raw, "model_dump"):
        raw = raw.model_dump(mode="json")
    return bounded_artifact_feedback(
        [raw],
        origin_artifact_id=origin.artifact_id,
        origin_revision=int(origin.revision),
        origin_paragraph=origin.paragraph,
        origin_original_text=origin.original_text,
    )


def _stateless_session_id() -> str:
    """Return a unique runtime session id that is never notebook-derived.

    AgentCore requires 33+ characters. A fresh id per invoke keeps DSQL as the
    only durable transcript.
    """
    return f"stateless-{uuid.uuid4().hex}"


_SESSION_AFFINITY_PREFIX = "codesign-"
_SESSION_AFFINITY_ROLES = frozenset({"fast_chat", "review_deep"})


def _collapsed_identity(value: Any) -> str:
    """Return a stripped identity string with collapsed whitespace."""
    return " ".join(str(value or "").split()).strip()


def _affinity_session_id(
    owner_id: str, notebook_id: str, role: str, generation: str
) -> str:
    """Return an opaque AgentCore session id for one owner, notebook, and role.

    Args:
        owner_id: Server-authoritative store identifier. Never logged.
        notebook_id: Server-authoritative notebook/thread id. Never logged.
        role: ``fast_chat`` or ``review_deep``.
        generation: Operator-controlled deployment salt.

    Returns:
        ``codesign-`` plus a SHA-256 hex digest (73 characters). The digest
        does not contain owner, notebook, email, or student text.
    """
    # Length-prefix each field so a separator byte inside one value cannot be
    # re-read as a field boundary and alias a different (owner, notebook, role)
    # tuple onto the same compute session.
    parts = (owner_id, notebook_id, role, generation)
    material = "\0".join(f"{len(part)}:{part}" for part in parts)
    digest = hashlib.sha256(material.encode("utf-8")).hexdigest()
    return _SESSION_AFFINITY_PREFIX + digest


def _runtime_session_id(request: CoachRequest, role: str) -> str:
    """Return a compute-affinity session id or a fresh stateless id.

    Affinity is optional and FastAPI-owned. Disabled, missing owner or
    notebook identity, or an unsupported role fail open to a unique
    ``stateless-`` id. The returned value is never logged.

    Args:
        request: Server-built coaching input with ``student_id`` and
            ``thread_id``.
        role: Invoke role used for session isolation.

    Returns:
        An AgentCore ``runtimeSessionId`` of at least 33 characters.
    """
    if not bool(getattr(settings, "agentcore_session_affinity_enabled", False)):
        return _stateless_session_id()
    owner_id = _collapsed_identity(request.student_id)
    notebook_id = _collapsed_identity(request.thread_id)
    cleaned_role = str(role or "").strip().lower()
    if (
        not owner_id
        or not notebook_id
        or cleaned_role not in _SESSION_AFFINITY_ROLES
    ):
        return _stateless_session_id()
    generation = (
        str(getattr(settings, "agentcore_session_generation", "") or "").strip()
        or "1"
    )
    role_material = cleaned_role
    if cleaned_role == "review_deep":
        review_id = _collapsed_identity(getattr(request, "review_id", None))
        if review_id:
            role_material = f"{cleaned_role}:{review_id}"
    return _affinity_session_id(owner_id, notebook_id, role_material, generation)


def _current_turn_content(
    prompt: str, images: list[CoachImageInput]
) -> list[dict[str, Any]]:
    """Build the current-turn Converse content blocks, including images."""
    content: list[dict[str, Any]] = [{"text": prompt}]
    for image in images:
        content.append(_payload_image_block(image))
    return content


def _deep_review_planner_from_settings() -> HistoryContextPlanner:
    """Build the broader Deep Review planner from configured token budgets."""
    return HistoryContextPlanner(
        ContextBudget(
            model_context_limit_tokens=int(settings.model_context_limit_tokens),
            max_input_tokens=int(
                getattr(
                    settings,
                    "deep_review_max_input_tokens",
                    settings.model_max_input_tokens,
                )
            ),
            output_reserve_tokens=int(settings.model_output_reserve_tokens),
            safety_margin_tokens=int(settings.model_context_safety_margin_tokens),
            recent_verbatim_messages=int(
                getattr(
                    settings,
                    "deep_review_recent_verbatim_messages",
                    settings.history_recent_verbatim_messages,
                )
            ),
        ),
        policy=CONTEXT_POLICY_FULL_HISTORY,
    )


def _fast_chat_planner_from_settings() -> HistoryContextPlanner:
    """Build the latency-oriented fast-chat planner."""
    return HistoryContextPlanner(
        ContextBudget(
            model_context_limit_tokens=int(settings.model_context_limit_tokens),
            max_input_tokens=int(settings.fast_chat_max_input_tokens),
            output_reserve_tokens=4_000,
            safety_margin_tokens=1_000,
            recent_verbatim_messages=int(settings.fast_chat_recent_verbatim_messages),
            recent_history_max_tokens=int(settings.fast_chat_recent_history_max_tokens),
            history_message_max_tokens=int(settings.fast_chat_history_message_max_tokens),
            soft_input_tokens=int(settings.fast_chat_soft_input_tokens),
        ),
        policy=CONTEXT_POLICY_FAST_CHAT,
    )


def _planner_from_settings() -> HistoryContextPlanner:
    """Compatibility alias for the fast-chat planner used by injected tests."""
    return _fast_chat_planner_from_settings()


def _compact_text(value: Any, limit: int) -> str:
    """Return whitespace-normalized text truncated to ``limit`` characters."""
    return " ".join(str(value or "").split())[:limit]


def _compact_string_list(values: Any, *, item_limit: int, max_items: int) -> list[str]:
    """Return unique non-empty strings for bounded Stage Judge context."""
    items: list[str] = []
    seen: set[str] = set()
    if not isinstance(values, list):
        return items
    for value in values:
        text = _compact_text(value, item_limit)
        if text and text not in seen:
            seen.add(text)
            items.append(text)
        if len(items) >= max_items:
            break
    return items


def _router_payload(request: CoachRequest) -> dict[str, Any]:
    """Build a small Haiku router payload. Never includes RAG or pedagogy.

    ``assess()`` does not call this. Kept for the retired
    :meth:`AgentCoreCoachProvider._resolve_specialist` helper.
    """
    return {
        "phase": "router",
        "output_contract": "router_turn",
        "runtime_context": {"current_stage": request.current_stage},
        "messages": [
            {
                "role": "user",
                "content": [{"text": str(request.student_message)}],
            }
        ],
    }


def _merge_unique_strings(*groups: list[str], limit: int = 8) -> list[str]:
    """Merge assessment bullet lists without duplicates or empty items."""
    merged: list[str] = []
    seen: set[str] = set()
    for group in groups:
        for item in group:
            text = _compact_text(item, 400)
            if text and text not in seen:
                seen.add(text)
                merged.append(text)
            if len(merged) >= limit:
                return merged
    return merged


def _stay_after_deep_review_failure(
    result: ProviderAssessmentResult,
    extra_missing: list[str] | None = None,
) -> ProviderAssessmentResult:
    """Fail closed to STAY while keeping the coaching or review response text."""
    missing = _merge_unique_strings(
        list(result.assessment.missing_reasoning_elements),
        extra_missing or [],
    )
    assessment = result.assessment.model_copy(
        update={
            "recommendation": StageDecision.STAY,
            "missing_reasoning_elements": missing,
        }
    )
    return result.model_copy(update={"assessment": assessment, "deep_review_succeeded": False})


def _coaching_without_advancement(
    result: ProviderAssessmentResult,
) -> tuple[ProviderAssessmentResult, bool]:
    """Force Coaching STAY and surface ADVANCE as a readiness candidate."""
    assessment = result.assessment
    candidate = bool(assessment.readiness_candidate) or (
        assessment.recommendation is StageDecision.ADVANCE
    )
    if assessment.recommendation is StageDecision.ADVANCE or candidate:
        assessment = assessment.model_copy(
            update={
                "recommendation": StageDecision.STAY,
                "readiness_candidate": True if candidate else False,
            }
        )
        result = result.model_copy(update={"assessment": assessment})
    return result, bool(result.assessment.readiness_candidate)


def _overlay_review_fields(
    result: ProviderAssessmentResult,
    review: ReviewTurnOutput,
    *,
    review_depth: str,
    review_model: str,
    review_trigger: str,
    force_stay: bool,
) -> ProviderAssessmentResult:
    """Copy Review projection fields onto the current assessment."""
    strengths = _merge_unique_strings(
        list(review.strengths), list(result.assessment.review_strengths), limit=4
    )
    improvements = _merge_unique_strings(
        list(review.areas_to_develop),
        list(result.assessment.review_improvements),
        limit=4,
    )
    facione = result.assessment.facione_scores
    if review.facione_profile is not None:
        try:
            facione = FacioneDimensionScores.model_validate(
                review.facione_profile.model_dump(mode="json")
            )
        except (ValidationError, TypeError, ValueError):
            facione = result.assessment.facione_scores
    synthesis = _compact_text(review.synthesis, 4_000)
    working = _compact_text(review.working_conclusion, 4_000) or (
        result.assessment.working_conclusion
    )
    learning = synthesis or result.assessment.learning_summary
    update: dict[str, Any] = {
        "review_strengths": strengths,
        "review_improvements": improvements,
        "facione_scores": facione,
        "learning_summary": learning,
        "working_conclusion": working,
        "review_depth": review_depth,
        "review_model": review_model,
        "review_trigger": review_trigger,
        "readiness_candidate": bool(
            result.assessment.readiness_candidate or review.readiness_candidate
        ),
    }
    if review.project_brief is not None:
        from backend.domain import ProjectBrief
        update["project_brief"] = ProjectBrief.model_validate(review.project_brief.model_dump(mode="json"))
    stage_feedback = []
    raw_reviews = getattr(review, "stage_reviews", None) or []
    for item in raw_reviews:
        if hasattr(item, "model_dump"):
            stage_feedback.append(item.model_dump(mode="json"))
        elif isinstance(item, dict):
            stage_feedback.append(dict(item))
    if stage_feedback:
        update["review_stage_feedback"] = stage_feedback
    if isinstance(review, DeepReviewTurnOutput):
        # Preserve the distinction between a new explicit [] and a legacy
        # flat Review payload that never had stage-aware arrays.
        update["review_stage_contract"] = "v1"
    if review_depth == REVIEW_DEPTH_DEEP and synthesis:
        update["stage_assessment"] = synthesis
    if force_stay:
        update["recommendation"] = StageDecision.STAY
    assessment = result.assessment.model_copy(update=update)
    return result.model_copy(update={"assessment": assessment})


def _merge_deep_review(
    request: CoachRequest,
    result: ProviderAssessmentResult,
    review: ReviewTurnOutput,
    *,
    review_model: str,
    review_trigger: str,
) -> tuple[ProviderAssessmentResult, bool]:
    """Combine prior output with Deep Review. Wrong stage fails closed to STAY."""
    merged = _overlay_review_fields(
        result,
        review,
        review_depth=REVIEW_DEPTH_DEEP,
        review_model=review_model,
        review_trigger=review_trigger,
        force_stay=True,
    )
    judged_stage = str(review.current_stage or "").strip()
    if judged_stage and judged_stage != str(request.current_stage).strip():
        logger.info(
            "agentcore_invoke role=review review_depth=deep success=false "
            "failure_category=wrong_stage"
        )
        return _stay_after_deep_review_failure(
            merged, list(review.missing_requirements)
        ), False
    missing = _merge_unique_strings(
        list(merged.assessment.missing_reasoning_elements),
        list(review.missing_requirements),
    )
    rationale = _compact_text(review.rationale_summary, 4_000) or (
        merged.assessment.recommendation_rationale
    )
    evidence = _merge_unique_strings(
        list(merged.assessment.evidence_identified),
        list(review.readiness_evidence),
    )
    review_ready = bool(getattr(review, "readiness_candidate", False)) or (
        str(review.recommendation or "").strip().lower() == "advance"
    )
    assessment = merged.assessment.model_copy(
        update={
            "recommendation": StageDecision.STAY,
            "recommendation_rationale": rationale,
            "missing_reasoning_elements": missing,
            "evidence_identified": evidence,
            "readiness_candidate": review_ready
            or merged.assessment.readiness_candidate,
        }
    )
    return merged.model_copy(
        update={"assessment": assessment, "deep_review_succeeded": True}
    ), True


class AgentCoreCoachProvider:
    """Call Bedrock AgentCore Runtime for one validated structured coaching turn."""

    provider_id = "agentcore"

    def __init__(
        self,
        runtime_arn: str,
        *,
        region: str = "us-west-2",
        qualifier: str = "DEFAULT",
        timeout_seconds: float = 110.0,
        deep_review_timeout_seconds: float = 200.0,
        max_retries: int = 0,
        client: Any | None = None,
        planner: HistoryContextPlanner | None = None,
        deep_planner: HistoryContextPlanner | None = None,
    ) -> None:
        """Create the adapter with an injected or lazily constructed client.

        Args:
            runtime_arn: AgentCore runtime ARN (non-secret).
            region: AWS region for the data-plane client, typically ``us-west-2``.
            qualifier: Runtime endpoint qualifier, normally ``DEFAULT``.
            timeout_seconds: boto read timeout; retries stay application-owned.
            deep_review_timeout_seconds: Deep Review-only boto read timeout.
            max_retries: Extra SDK attempts after the first call (0 disables).
            client: Optional injected ``bedrock-agentcore`` client for tests.
            planner: Optional fast-chat history planner.
            deep_planner: Optional Deep Review history planner.

        Raises:
            ProviderUnavailableError: When ``AGENTCORE_RUNTIME_ARN`` is empty.
        """
        cleaned_arn = str(runtime_arn or "").strip()
        if not cleaned_arn:
            raise ProviderUnavailableError("AGENTCORE_RUNTIME_ARN is not configured")
        self._runtime_arn = cleaned_arn
        self._region = str(region or "").strip() or "us-west-2"
        self._qualifier = str(qualifier or "").strip() or "DEFAULT"
        self._timeout_seconds = float(timeout_seconds)
        self._deep_review_timeout_seconds = float(deep_review_timeout_seconds)
        self._max_retries = int(max_retries)
        self._injected_client = client is not None
        self._client = client
        self._deep_review_client = client
        self._planner = planner or _fast_chat_planner_from_settings()
        self._deep_planner = deep_planner or _deep_review_planner_from_settings()

    def model_id_for(self, request: CoachRequest) -> str:
        """Return the configured AgentCore runtime ARN."""
        del request
        return self._runtime_arn

    def _runtime_client(self, role: str = "fast_chat") -> Any:
        """Return the injected or cached client for the resolved invoke role."""
        cleaned_role = str(role or "fast_chat").strip().lower()
        if self._injected_client:
            return self._client
        if cleaned_role == "review_deep" and self._deep_review_client is not None:
            return self._deep_review_client
        if cleaned_role != "review_deep" and self._client is not None:
            return self._client
        try:
            import boto3
            from botocore.config import Config
        except ImportError as error:
            raise ProviderUnavailableError(_GENERIC_FAILURE) from error
        attempts = max(1, self._max_retries + 1)
        # ``total_max_attempts`` includes the initial call. The legacy
        # ``max_attempts`` key is normalised by botocore to ``value + 1``,
        # which would silently double the configured invoke budget.
        timeout_seconds = (
            self._deep_review_timeout_seconds
            if cleaned_role == "review_deep"
            else self._timeout_seconds
        )
        config = Config(
            retries={"total_max_attempts": attempts, "mode": "standard"},
            read_timeout=timeout_seconds,
            connect_timeout=min(10.0, timeout_seconds),
        )
        client = boto3.client(
            "bedrock-agentcore",
            region_name=self._region,
            config=config,
        )
        if cleaned_role == "review_deep":
            self._deep_review_client = client
        else:
            self._client = client
        return client

    def _invoke_payload(
        self,
        request: CoachRequest,
        specialist: str,
        *,
        review_mode: str | None = None,
        review_trigger: str | None = None,
        context_policy: str = CONTEXT_POLICY_FAST_CHAT,
        phase: str | None = None,
        output_contract: str | None = None,
    ) -> tuple[dict[str, Any], ModelContextPlan]:
        """Build the JSON payload and request-local context plan for one invoke.

        Fast chat sends bounded recent Converse ``messages`` plus compact
        untrusted turn text. Deep Review may use the broader history policy.
        Canonical pedagogy lives in the AgentCore runtime.
        """
        existing = memory_from_metadata(
            {"conversation_memory": request.conversation_memory},
            conversation_revision=int(request.conversation_revision or 0),
        )
        seed_request = request.model_copy(update={"conversation_memory": None})
        compose_policy = (
            "fast_chat"
            if context_policy == CONTEXT_POLICY_FAST_CHAT
            else "deep_review"
        )
        planner = (
            self._planner
            if context_policy == CONTEXT_POLICY_FAST_CHAT
            else self._deep_planner
        )
        compose_started = time.perf_counter()
        preliminary = compose_coach_prompt(
            seed_request,
            include_recent_messages=False,
            context_policy=compose_policy,
        )
        record_field("prompt_compose_ms", elapsed_ms(compose_started))
        system_prompt_tokens = 0
        prompt_text = preliminary.composed_text
        if context_policy == CONTEXT_POLICY_FAST_CHAT:
            try:
                from agentcore_runtime.system_prompt_budget import (
                    fast_chat_system_prompt_for_estimate,
                )
            except ImportError:
                from agentcore_runtime.structured_coach import specialist_system_prompt

                def fast_chat_system_prompt_for_estimate(
                    *,
                    topic: str,
                    trusted_runtime_rules: str = "",
                    runtime_context: dict[str, Any] | None = None,
                ) -> str:
                    payload: dict[str, Any] = {
                        "phase": "fast_chat",
                        "topic": topic,
                        "output_contract": "fast_chat_turn",
                        "trusted_instructions": trusted_runtime_rules,
                    }
                    if runtime_context:
                        payload["runtime_context"] = runtime_context
                    return specialist_system_prompt(payload)

            estimate_specialist = str(specialist or "").strip().lower()
            if (
                estimate_specialist not in ALLOWED_SPECIALISTS
                and estimate_specialist != _FAST_CHAT_PHASE
            ):
                estimate_specialist = SPECIALIST_COACHING
            system_text = fast_chat_system_prompt_for_estimate(
                topic=("improve_design" if request.interaction_intent == "improve_design"
                       else agentcore_topic_for_stage(request.current_stage)),
                trusted_runtime_rules=preliminary.runtime_instructions,
                runtime_context=_runtime_context(
                    request,
                    estimate_specialist,
                    review_mode=review_mode,
                    review_trigger=review_trigger,
                ),
                course_label=settings.course_label,
            )
            system_prompt_tokens = estimate_tokens(system_text)
            # The planner sees a memory-free seed. Reserve the one runtime rule
            # the composer adds when either existing or newly compressed memory
            # reaches the wire. Over-reserving a no-memory turn is safe and
            # avoids a third full composition.
            system_prompt_tokens += estimate_tokens(MEMORY_CONTEXT_RUNTIME_RULE)
            prompt_text = preliminary.untrusted_turn_text
        plan_started = time.perf_counter()
        try:
            plan = planner.plan(
                seed_request,
                prompt_text=prompt_text,
                existing_memory=existing,
                policy=context_policy,
                system_prompt_tokens=system_prompt_tokens,
            )
        except ContextBudgetError as error:
            raise ProviderUnavailableError(
                "AgentCore context exceeds the safe token budget"
            ) from error
        deep_review_full_history = (
            context_policy != CONTEXT_POLICY_FAST_CHAT
            and str(specialist or "").strip().lower() == SPECIALIST_REVIEW
            and str(getattr(request, "deep_review_context_mode", "") or "")
            .strip()
            .lower()
            in {"", "full_history"}
        )
        if deep_review_full_history and (
            plan.compression_used
            or not plan.full_history_used
            or plan.compression_failed
        ):
            # Deep Review must not silently replace an oversized frozen
            # transcript with an incomplete recent window. Fail before the
            # Sonnet invoke so the application cannot persist a review built
            # from partial data.
            record_field("deep_review_context_compression_failed", True)
            raise ProviderUnavailableError(
                "Deep Review full history exceeds the safe context budget",
                category="context_budget",
            )
        record_field("context_planner_ms", elapsed_ms(plan_started))
        record_field("estimated_input_tokens", int(plan.estimated_input_tokens))
        record_field("estimated_system_prompt_tokens", int(plan.estimated_system_prompt_tokens))
        record_field(
            "estimated_dynamic_input_tokens", int(plan.estimated_dynamic_input_tokens)
        )
        record_field(
            "estimated_total_model_input_tokens", int(plan.estimated_input_tokens)
        )
        record_field("history_tokens", int(plan.history_tokens))
        record_field("evidence_tokens", int(plan.evidence_tokens))
        record_field("estimated_rag_tokens", int(plan.evidence_tokens))
        record_field("estimated_memory_tokens", int(plan.estimated_memory_tokens))
        record_field(
            "estimated_current_message_tokens",
            int(plan.estimated_current_message_tokens),
        )
        record_field("prompt_tokens", int(plan.prompt_tokens))
        record_field("original_message_count", int(plan.original_message_count))
        record_field("verbatim_message_count", int(plan.verbatim_message_count))
        if context_policy == CONTEXT_POLICY_FAST_CHAT:
            record_field(
                "fast_chat_recent_message_count", int(plan.verbatim_message_count)
            )
            record_field(
                "estimated_recent_history_tokens",
                int(plan.estimated_recent_history_tokens),
            )
            record_field(
                "recent_history_budget_tokens", int(plan.recent_history_budget_tokens)
            )
            record_field(
                "largest_historical_message_tokens",
                int(plan.largest_historical_message_tokens),
            )
            record_field(
                "historical_messages_trimmed", int(plan.historical_messages_trimmed)
            )
            record_field(
                "historical_message_tokens_trimmed",
                int(plan.historical_message_tokens_trimmed),
            )
            record_field(
                "fast_chat_soft_input_tokens",
                int(settings.fast_chat_soft_input_tokens),
            )
            record_field(
                "fast_chat_hard_input_tokens",
                int(settings.fast_chat_max_input_tokens),
            )
        is_review = str(specialist or "").strip().lower() == SPECIALIST_REVIEW
        record_field("deep_review_invoked", is_review)
        if is_review:
            record_field("deep_review_model_role", "review_deep")
            metrics = getattr(request, "deep_review_context_metrics", None) or {}
            if isinstance(metrics, dict):
                for key, value in metrics.items():
                    record_field(str(key), value)
            mode = str(getattr(request, "deep_review_context_mode", "") or "").strip()
            if mode:
                record_field("deep_review_context_mode", mode)
        record_field("compressed_message_count", int(plan.compressed_message_count))
        record_field("compression_used", bool(plan.compression_used))
        record_field("context_policy", context_policy)
        soft_ceiling = int(getattr(settings, "fast_chat_soft_input_tokens", 12_000))
        if (
            context_policy == CONTEXT_POLICY_FAST_CHAT
            and int(plan.estimated_input_tokens) > soft_ceiling
        ):
            record_field("input_over_soft_budget", True)
            logger.info(
                "fast_chat_input_over_soft_budget estimated_input_tokens=%s "
                "soft_ceiling=%s verbatim_messages=%s",
                int(plan.estimated_input_tokens),
                soft_ceiling,
                int(plan.verbatim_message_count),
            )
        planned_request = seed_request
        if plan.compressed_memory is not None:
            planned_request = seed_request.model_copy(
                update={
                    "conversation_memory": plan.compressed_memory.model_dump(mode="json")
                }
            )
        prepared = compose_coach_prompt(
            planned_request,
            include_recent_messages=False,
            context_policy=compose_policy,
        )
        messages = list(plan.messages)
        messages.append(
            {
                "role": "user",
                "content": _current_turn_content(
                    prepared.untrusted_turn_text, list(request.image_inputs)
                ),
            }
        )
        specialist = str(specialist or "").strip().lower()
        if specialist not in ALLOWED_SPECIALISTS and specialist != _FAST_CHAT_PHASE:
            specialist = SPECIALIST_COACHING
        resolved_phase = str(phase or specialist).strip().lower()
        resolved_contract = str(
            output_contract
            or _CONTRACT_BY_SPECIALIST.get(specialist, _OUTPUT_CONTRACT)
        ).strip()
        runtime_specialist = specialist
        trusted_instructions = prepared.runtime_instructions
        if (
            settings.course_label.strip().upper() == "CDE2300"
            and specialist == SPECIALIST_REVIEW
            and resolved_phase == SPECIALIST_REVIEW
            and resolved_contract == _CONTRACT_BY_SPECIALIST[SPECIALIST_REVIEW]
            and review_mode in {REVIEW_DEPTH_INCREMENTAL, REVIEW_DEPTH_DEEP}
        ):
            # Application-owned wording travels through the existing runtime
            # trust boundary so a course-only release needs no runtime rollout.
            trusted_instructions += (
                "\n\nAddress the student in second person and point to concrete student "
                "evidence for each strength. Start each improvement with a specific "
                "imperative action that addresses the actual gap. When an assumption "
                "needs checking, name the assumption and how to check it. "
                "Do not invent evidence or personal names, and do not add salutations "
                "(the UI personalizes feedback)."
            )
        payload: dict[str, Any] = {
            "phase": resolved_phase,
            "topic": ("improve_design" if request.interaction_intent == "improve_design"
                      else agentcore_topic_for_stage(request.current_stage)),
            "output_contract": resolved_contract,
            "runtime_context": _runtime_context(
                request,
                runtime_specialist,
                review_mode=review_mode,
                review_trigger=review_trigger,
            ),
            _TRUSTED_INSTRUCTIONS_FIELD: trusted_instructions,
            "messages": messages,
            # Server-controlled module scope for the shared AgentCore runtime's
            # authored prompt wording; older runtimes ignore the extra key.
            "course_label": settings.course_label,
        }
        if review_mode in {REVIEW_DEPTH_INCREMENTAL, REVIEW_DEPTH_DEEP}:
            payload["review_mode"] = review_mode
        student_id = " ".join(str(request.student_id or "").split()).strip()
        if student_id and student_id != str(request.thread_id or "").strip():
            payload["student_id"] = student_id[:128]
        return payload, plan

    usage_metered = True

    def _call_runtime(
        self, payload: dict[str, Any], *, request: CoachRequest, role: str,
        fresh_stateless_session: bool = False,
    ) -> dict[str, Any]:
        """Meter every outer runtime invoke, including failed/recovery calls."""
        with generation_call("agentcore", self._role_provider_model(role)[1], role, region=self._region) as meter:
            return self._call_runtime_body(
                payload, request=request, role=role,
                fresh_stateless_session=fresh_stateless_session, meter=meter,
            )

    def _call_runtime_body(
        self,
        payload: dict[str, Any],
        meter: GenerationUsage,
        *,
        request: CoachRequest,
        role: str,
        fresh_stateless_session: bool = False,
    ) -> dict[str, Any]:
        """Invoke AgentCore once and return the parsed JSON object.

        Args:
            payload: Companion InvokeAgentRuntime JSON.
            request: Server-built coaching input used only for optional
                session affinity. Identity values are never logged.
            role: ``fast_chat`` or ``review_deep`` for affinity isolation.
            fresh_stateless_session: Use a new non-affinity session for a
                narrowly scoped recovery invoke.

        Returns:
            Unwrapped runtime JSON. Harness error envelopes raise.

        Raises:
            ProviderUnavailableError: When the runtime is blocked, malformed,
                timed out, or otherwise unavailable.
        """
        configured_timeout = (
            self._deep_review_timeout_seconds
            if str(role or "").strip().lower() == "review_deep"
            else self._timeout_seconds
        )
        record_field(
            "agentcore_configured_timeout_seconds",
            round(float(configured_timeout), 1),
        )
        stream_reply = role == "fast_chat" and reply_delta_sink_bound()
        if stream_reply:
            payload = {**payload, "stream_reply": True}
        encoded = json.dumps(payload).encode("utf-8")
        runtime_session_id = (
            _stateless_session_id()
            if fresh_stateless_session
            else _runtime_session_id(request, role)
        )
        response = self._runtime_client(role).invoke_agent_runtime(
            agentRuntimeArn=self._runtime_arn,
            qualifier=self._qualifier,
            runtimeSessionId=runtime_session_id,
            payload=encoded,
            contentType="application/json",
            accept="text/event-stream" if stream_reply else "application/json",
        )
        perf = current_perf()
        if perf is not None:
            current = int(perf.fields.get("agentcore_call_count") or 0)
            perf.set("agentcore_call_count", current + 1)
        if not isinstance(response, Mapping):
            raise _malformed_error()
        if stream_reply and "text/event-stream" in str(response.get("contentType") or response.get("content_type") or ""):
            try:
                final = read_runtime_reply_stream(response.get("response") or response.get("body"), emit_coach_reply_delta)
            except (ValueError, TypeError, AttributeError) as error:
                raise _malformed_error() from error
            parsed = _payload_from_runtime_response({"response": json.dumps(final)}, meter)
        else:
            parsed = _payload_from_runtime_response(response, meter)
        _record_runtime_model_provenance(parsed)
        # Recorded here so Deep Review reports cycle/cache telemetry too; the
        # Fast Chat validator repeats it with the same payload, which is a
        # no-op rewrite of identical values.
        _record_runtime_cache_metrics(parsed)
        copy_usage(meter, dict(response.get("ResponseMetadata") or {}), {"RetryAttempts": "sdk_retries"})
        return parsed

    def _role_provider_model(self, role: str) -> tuple[str, str]:
        """Return configured provider/model ids for one role without secrets."""
        mapping = {
            "router": (settings.router_model_provider, settings.router_model_id),
            "qa": (settings.qa_model_provider, settings.qa_model_id),
            "coaching": (
                settings.coaching_model_provider,
                settings.coaching_model_id,
            ),
            "fast_chat": (
                settings.coaching_model_provider,
                settings.coaching_model_id,
            ),
            "review": (
                settings.review_deep_model_provider or settings.review_model_provider,
                settings.review_deep_model_id or settings.review_model_id,
            ),
            "review_incremental": (
                settings.review_incremental_model_provider,
                settings.review_incremental_model_id,
            ),
            "review_deep": (
                settings.review_deep_model_provider,
                settings.review_deep_model_id,
            ),
        }
        provider, model_id = mapping.get(role, ("", ""))
        if provider and model_id:
            return provider, model_id
        return settings.agentcore_model_provider, settings.agentcore_model_id

    def _log_role_precise(
        self,
        *,
        role: str,
        started: float,
        success: bool,
        failure_category: str = "",
        extra: str = "",
        model_role: str | None = None,
    ) -> None:
        """Log role provenance using per-role settings when present."""
        provider, model_id = self._role_provider_model(model_role or role)
        logger.info(
            "agentcore_invoke role=%s provider=%s model_id=%s latency_ms=%s "
            "success=%s failure_category=%s guardrail_configured=%s%s",
            role,
            provider or "unknown",
            model_id or "unknown",
            max(0, int((time.monotonic() - started) * 1000)),
            "true" if success else "false",
            failure_category or ("ok" if success else "unavailable"),
            "true" if (settings.guardrail_id and settings.guardrail_version) else "false",
            extra,
        )

    def _resolve_specialist(self, request: CoachRequest) -> str:
        """Return a non-review specialist for the retired Haiku router path.

        ``assess()`` does not call this. If it is reattached, ``review`` is
        never honored here so a browser or router hint cannot select Sonnet.
        Explicit Deep Review uses ``_assess_explicit_review``.
        """
        requested = str(request.specialist or "").strip().lower()
        if requested == SPECIALIST_REVIEW:
            requested = SPECIALIST_COACHING
        if requested in ALLOWED_SPECIALISTS:
            logger.info(
                "agentcore_invoke role=router router_fallback=false "
                "router_skipped=true router_specialist=%s",
                requested,
            )
            return requested
        started = time.monotonic()
        min_confidence = bound_router_min_confidence(settings.router_min_confidence)
        try:
            parsed = self._call_runtime(
                _router_payload(request), request=request, role="router"
            )
            routed = RouterOutput.model_validate(parsed)
            specialist = apply_semantic_route(
                routed.specialist,
                routed.confidence,
                min_confidence=min_confidence,
            )
            if specialist == SPECIALIST_REVIEW:
                specialist = SPECIALIST_COACHING
            fallback = (
                routed.confidence < min_confidence
                or specialist != routed.specialist
            )
            self._log_role_precise(
                role="router",
                started=started,
                success=True,
                extra=(
                    f" router_specialist={specialist} router_confidence="
                    f"{routed.confidence:.2f} router_fallback="
                    f"{'true' if fallback else 'false'}"
                ),
            )
            return specialist
        except ProviderUnavailableError as error:
            if error.category == "safety_blocked":
                self._log_role_precise(
                    role="router",
                    started=started,
                    success=False,
                    failure_category="safety_blocked",
                    extra=" router_fallback=false",
                )
                raise
            self._log_role_precise(
                role="router",
                started=started,
                success=False,
                failure_category=error.category,
                extra=" router_fallback=true router_specialist=coaching",
            )
            return SPECIALIST_COACHING
        except (ValidationError, TypeError, ValueError):
            self._log_role_precise(
                role="router",
                started=started,
                success=False,
                failure_category="structured_output_failure",
                extra=" router_fallback=true router_specialist=coaching",
            )
            return SPECIALIST_COACHING
        except RateLimitExceeded:
            raise
        except Exception as error:
            translated = _translate_agentcore_error(error)
            if translated.category == "safety_blocked":
                self._log_role_precise(
                    role="router",
                    started=started,
                    success=False,
                    failure_category="safety_blocked",
                    extra=" router_fallback=false",
                )
                raise translated from error
            self._log_role_precise(
                role="router",
                started=started,
                success=False,
                failure_category=translated.category,
                extra=" router_fallback=true router_specialist=coaching",
            )
            return SPECIALIST_COACHING

    def _parse_review_turn(self, parsed: dict[str, Any]) -> ReviewTurnOutput:
        """Validate Review structured output or raise."""
        # The app boundary may still consume v24 Deep Review payloads that
        # predate stage-aware arrays. The new runtime path remains strict.
        return parse_review_turn_output(parsed, allow_legacy=True)

    def _with_memory(
        self,
        request: CoachRequest,
        result: ProviderAssessmentResult,
        plan: ModelContextPlan | None,
    ) -> ProviderAssessmentResult:
        """Attach only valid durable or planner-approved memory.

        A wire omission is not a memory deletion. When the planner evicts a
        still-valid projection, keep the original durable payload so the next
        turn can reuse it. A wrong-revision or schema-invalid payload is not
        promoted back into durable state.
        """
        existing = memory_from_metadata(
            {"conversation_memory": request.conversation_memory},
            conversation_revision=int(request.conversation_revision or 0),
        )
        memory_payload = (
            existing.model_dump(mode="json") if existing is not None else None
        )
        if plan is not None and plan.compressed_memory is not None:
            memory_payload = plan.compressed_memory.model_dump(mode="json")
        return result.model_copy(update={"conversation_memory": memory_payload})

    def assess(self, request: CoachRequest) -> ProviderAssessmentResult:
        """Request one structured coaching turn from AgentCore Runtime.

        Normal chat is one Haiku ``fast_chat`` invoke. Explicit Review remains
        a separate Deep Review operation. The Haiku router and Incremental
        Review are not invoked on this path.

        Args:
            request: Server-built coaching input, including the persisted phase.

        Returns:
            Validated coaching text, assessment, and optional research coding.

        Raises:
            ProviderUnavailableError: When AgentCore cannot produce a valid turn.
        """
        for image in request.image_inputs:
            _payload_image_block(image)
        requested = str(request.specialist or "").strip().lower()
        if requested == SPECIALIST_REVIEW:
            return self._assess_explicit_review(request)
        return self._assess_fast_chat(request)

    def _assess_fast_chat(self, request: CoachRequest) -> ProviderAssessmentResult:
        """Run one Haiku fast-chat invoke and validate Coaching or Q&A output."""
        owns_perf = current_perf() is None
        if owns_perf:
            begin_coach_turn_perf()
        record_field("model_role", "fast_chat")
        record_field("model_id", self._role_provider_model("fast_chat")[1] or HAIKU_4_5_MODEL_ID)
        payload, plan = self._invoke_payload(
            request,
            _FAST_CHAT_PHASE,
            context_policy=CONTEXT_POLICY_FAST_CHAT,
            phase=_FAST_CHAT_PHASE,
            output_contract=_FAST_CHAT_CONTRACT,
        )
        started = time.monotonic()
        recovery_attempted = False
        try:
            try:
                parsed = self._call_runtime(
                    payload, request=request, role="fast_chat"
                )
            except ProviderUnavailableError as error:
                if not _is_transient_structured_output_failure(error):
                    raise
                if not _fast_chat_retry_budget_available():
                    record_field(
                        "agentcore_structured_output_retry_skipped_budget", True
                    )
                    logger.warning(
                        "agentcore_structured_output_retry role=fast_chat "
                        "outcome=skipped reason=turn_invoke_budget_exhausted"
                    )
                    raise
                emit_coach_reply_discard()
                recovery_attempted = True
                record_field("agentcore_structured_output_retry_attempted", True)
                logger.warning(
                    "agentcore_structured_output_retry role=fast_chat "
                    "reason=transient_runtime_shape session=stateless"
                )
                parsed = self._call_runtime(
                    payload,
                    request=request,
                    role="fast_chat",
                    fresh_stateless_session=True,
                )
            result = _validated_fast_chat(parsed, request)
            if recovery_attempted:
                record_field("agentcore_structured_output_retry_succeeded", True)
                logger.info(
                    "agentcore_structured_output_retry role=fast_chat outcome=success"
                )
            self._log_role_precise(
                role="fast_chat",
                started=started,
                success=True,
                model_role="fast_chat",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
            record_success()
            return self._with_memory(request, result, plan)
        except ProviderUnavailableError as error:
            if recovery_attempted:
                record_field("agentcore_structured_output_retry_succeeded", False)
                logger.warning(
                    "agentcore_structured_output_retry role=fast_chat outcome=failed"
                )
            self._log_role_precise(
                role="fast_chat",
                started=started,
                success=False,
                failure_category=error.category,
                model_role="fast_chat",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
            record_failure(error.category)
            raise
        except RateLimitExceeded:
            raise
        except Exception as error:
            if recovery_attempted:
                record_field("agentcore_structured_output_retry_succeeded", False)
                logger.warning(
                    "agentcore_structured_output_retry role=fast_chat outcome=failed"
                )
            translated = _translate_agentcore_error(error)
            self._log_role_precise(
                role="fast_chat",
                started=started,
                success=False,
                failure_category=translated.category,
                model_role="fast_chat",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
            record_failure(translated.category)
            raise translated from error
        finally:
            if owns_perf:
                emit_coach_turn_perf()

    def assess_stage_checkpoint(
        self, request: CoachRequest
    ) -> ProviderAssessmentResult:
        """Run one Haiku incremental checkpoint for a completed Journey stage.

        Separate from explicit Deep Review (Sonnet). Failures raise and are
        handled by the stage-review job executor without affecting coaching.
        """
        owns_perf = current_perf() is None
        if owns_perf:
            begin_coach_turn_perf()
        routed = request.model_copy(update={"specialist": SPECIALIST_REVIEW})
        started = time.monotonic()
        try:
            payload, plan = self._invoke_payload(
                routed,
                SPECIALIST_REVIEW,
                review_mode=REVIEW_DEPTH_INCREMENTAL,
                review_trigger="stage_checkpoint",
            )
            parsed = self._call_runtime(
                payload, request=routed, role="review_incremental"
            )
            result = _validated_result(parsed, routed)
            self._log_role_precise(
                role="review",
                started=started,
                success=True,
                extra=" review_depth=incremental review_trigger=stage_checkpoint",
                model_role="review_incremental",
            )
            record_field(
                "agentcore_invoke_ms",
                max(0, int((time.monotonic() - started) * 1000)),
            )
        except ProviderUnavailableError as error:
            self._log_role_precise(
                role="review",
                started=started,
                success=False,
                failure_category=error.category,
                extra=" review_depth=incremental review_trigger=stage_checkpoint",
                model_role="review_incremental",
            )
            record_field(
                "agentcore_invoke_ms",
                max(0, int((time.monotonic() - started) * 1000)),
            )
            record_failure(error.category)
            raise
        except RateLimitExceeded:
            raise
        except Exception as error:
            translated = _translate_agentcore_error(error)
            self._log_role_precise(
                role="review",
                started=started,
                success=False,
                failure_category=translated.category,
                extra=" review_depth=incremental review_trigger=stage_checkpoint",
                model_role="review_incremental",
            )
            record_field(
                "agentcore_invoke_ms",
                max(0, int((time.monotonic() - started) * 1000)),
            )
            record_failure(translated.category)
            raise translated from error
        review = self._parse_review_turn(parsed)
        model_id = self._role_provider_model("review_incremental")[1]
        strengths = list(getattr(review, "strengths", None) or [])
        areas = list(getattr(review, "areas_to_develop", None) or [])
        synthesis = str(getattr(review, "synthesis", "") or "").strip()
        working = str(getattr(review, "working_conclusion", "") or "").strip()
        text = str(getattr(review, "response_text", "") or "").strip()
        assessment = result.assessment.model_copy(
            update={
                "recommendation": StageDecision.STAY,
                "learning_summary": synthesis
                or text
                or result.assessment.learning_summary,
                "understanding_change": working
                or result.assessment.understanding_change,
                "review_strengths": strengths
                or list(result.assessment.review_strengths or []),
                "review_improvements": areas
                or list(result.assessment.review_improvements or []),
                "review_depth": REVIEW_DEPTH_INCREMENTAL,
                "review_model": model_id or "",
                "review_trigger": "stage_checkpoint",
            }
        )
        merged = self._with_memory(
            request,
            result.model_copy(
                update={
                    "assessment": assessment,
                    "specialist": SPECIALIST_REVIEW,
                    "qualifying_coaching_turn": False,
                    "deep_review_succeeded": False,
                    "review_trigger": "stage_checkpoint",
                }
            ),
            plan,
        )
        if owns_perf:
            record_success()
            emit_coach_turn_perf()
        return merged

    def _assess_explicit_review(self, request: CoachRequest) -> ProviderAssessmentResult:
        """Run one explicit Deep Review invoke. Never used for normal chat."""
        owns_perf = current_perf() is None
        if owns_perf:
            begin_coach_turn_perf()
        routed = request.model_copy(update={"specialist": SPECIALIST_REVIEW})
        started = time.monotonic()
        try:
            payload, plan = self._invoke_payload(
                routed,
                SPECIALIST_REVIEW,
                review_mode=REVIEW_DEPTH_DEEP,
                review_trigger="explicit",
                context_policy=CONTEXT_POLICY_FULL_HISTORY,
            )
            parsed = self._call_runtime(
                payload, request=routed, role="review_deep"
            )
            result = _validated_result(parsed, routed)
            self._log_role_precise(
                role="review",
                started=started,
                success=True,
                extra=" review_depth=deep review_trigger=explicit",
                model_role="review_deep",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
        except ProviderUnavailableError as error:
            self._log_role_precise(
                role="review",
                started=started,
                success=False,
                failure_category=error.category,
                extra=" review_depth=deep review_trigger=explicit",
                model_role="review_deep",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
            record_failure(error.category)
            raise
        except RateLimitExceeded:
            raise
        except Exception as error:
            translated = _translate_agentcore_error(error)
            self._log_role_precise(
                role="review",
                started=started,
                success=False,
                failure_category=translated.category,
                extra=" review_depth=deep review_trigger=explicit",
                model_role="review_deep",
            )
            record_field("agentcore_invoke_ms", max(0, int((time.monotonic() - started) * 1000)))
            record_failure(translated.category)
            raise translated from error
        review = self._parse_review_turn(parsed)
        model_id = self._role_provider_model("review_deep")[1]
        merged, succeeded = _merge_deep_review(
            routed,
            result,
            review,
            review_model=model_id or SONNET_4_6_MODEL_ID,
            review_trigger="explicit",
        )
        if not succeeded:
            merged = _stay_after_deep_review_failure(merged)
        text = str(review.response_text or "").strip()
        if text:
            merged = merged.model_copy(update={"response_text": text})
        merged_result = self._with_memory(
            request,
            merged.model_copy(
                update={
                    "specialist": SPECIALIST_REVIEW,
                    "qualifying_coaching_turn": False,
                    "deep_review_succeeded": succeeded,
                    "review_trigger": "explicit",
                }
            ),
            plan,
        )
        if owns_perf:
            record_success()
            emit_coach_turn_perf()
        return merged_result

    def _invoke_specialist(
        self, request: CoachRequest, specialist: str
    ) -> tuple[ProviderAssessmentResult, ModelContextPlan]:
        """Invoke one Q&A or Coaching specialist and validate the result.

        ``assess()`` does not call this. Normal chat uses ``_assess_fast_chat``;
        explicit Deep Review uses ``_assess_explicit_review``.
        """
        payload, plan = self._invoke_payload(request, specialist)
        started = time.monotonic()
        try:
            affinity_role = (
                "review_deep" if specialist == SPECIALIST_REVIEW else specialist
            )
            parsed = self._call_runtime(
                payload, request=request, role=affinity_role
            )
            result = _validated_result(parsed, request)
            self._log_role_precise(role=specialist, started=started, success=True)
            return result, plan
        except ProviderUnavailableError as error:
            self._log_role_precise(
                role=specialist,
                started=started,
                success=False,
                failure_category=error.category,
            )
            raise
        except RateLimitExceeded:
            raise
        except Exception as error:
            translated = _translate_agentcore_error(error)
            self._log_role_precise(
                role=specialist,
                started=started,
                success=False,
                failure_category=translated.category,
            )
            raise translated from error
