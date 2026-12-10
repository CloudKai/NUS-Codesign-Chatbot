"""Scope-before-loading for selected image bytes in the authoritative turn.

Image bytes are storage reads. These tests prove that an image the turn's own
rules already drop (a cleared stage/metadata scope, or attachment-only
narrowing) never reaches the byte loader, while retained images, missing-image
evidence gaps, the five-image limit and stage progression keep their existing
behavior. Everything runs against the deterministic provider and a temporary
store; no AWS, no paid calls.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from backend.application import CoachApplicationService
from backend.coaching import execution
from backend.domain import CoachRequest
from backend.learning_service import LearningProgressService
from backend.mock_provider import DeterministicCoachProvider
from backend.repositories import (
    SQLiteNotebookRepository,
    SQLitePhaseTransitionRepository,
)
from backend.source_library import CHAT_ATTACHMENT_ORIGIN, add_file_sources
from backend.student_store import StudentStore
from backend.workflow import CoachWorkflow

_IMAGE = ("Sketch.png", b"\x89PNG\r\n\x1a\nnot-a-real-image", "image/png")
_ATTACHMENT = ("Persona.txt", b"The persona is a commuter.", "text/plain")


class _LoadedImages:
    """Record every source id the byte loader is asked to read."""

    def __init__(self) -> None:
        self.message_ids: list[list[str]] = []

    @property
    def loaded_ids(self) -> list[str]:
        """Return every id the loader was asked for, in call order."""
        return [source_id for call in self.message_ids for source_id in call]

    def wrap(self, real: Any) -> Any:
        """Return a loader that records ids and then delegates to ``real``."""

        def loader(sources: Any) -> Any:
            recorded = [str(source.get("id") or "") for source in sources]
            self.message_ids.append(recorded)
            return real(sources)

        return loader


def _service(store: StudentStore) -> CoachApplicationService:
    """Build the real application service with the deterministic provider."""
    notebooks = SQLiteNotebookRepository(store)
    transitions = SQLitePhaseTransitionRepository(store)
    return CoachApplicationService(
        store,
        notebooks,
        CoachWorkflow(DeterministicCoachProvider(), transitions),
        LearningProgressService(store, notebooks, transitions),
        auto_advance_stages=False,
    )


def _new_thread(store: StudentStore) -> str:
    """Create one notebook and return its id."""
    return store.create_thread(model_id="mock", support_mode="critical-thinking")


def _prepare(
    store: StudentStore,
    thread_id: str,
    message: str,
    *,
    attachment_ids: list[str] | None = None,
    force_retrieval: bool = False,
) -> Any:
    """Run the real authoritative preparation step for one turn."""
    return _service(store)._prepare_authoritative_turn(
        CoachRequest(
            thread_id=thread_id,
            student_message=message,
            current_stage="problem_identification",
            response_detail="short",
            attachment_source_ids=list(attachment_ids or []),
            idempotency_key="image-load-scope",
        ),
        force_retrieval=force_retrieval,
    )


def test_cleared_scope_never_reads_selected_image_bytes(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stage-status turn does not fetch an image its scope clears."""
    store = StudentStore(tmp_path / "cleared-scope.sqlite3")
    thread_id = _new_thread(store)
    add_file_sources(store, thread_id, [_IMAGE])
    loaded = _LoadedImages()
    monkeypatch.setattr(
        execution,
        "image_inputs_for_sources",
        loaded.wrap(execution.image_inputs_for_sources),
    )

    prepared, _snapshot = _prepare(store, thread_id, "what stage am I on?")

    assert loaded.message_ids == []
    assert prepared.image_inputs == []
    assert prepared.source_ids == []


def test_progression_request_never_reads_selected_image_bytes(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Stage navigation keeps its own scope and loads no image bytes."""
    store = StudentStore(tmp_path / "progression-scope.sqlite3")
    thread_id = _new_thread(store)
    add_file_sources(store, thread_id, [_IMAGE])
    loaded = _LoadedImages()
    monkeypatch.setattr(
        execution,
        "image_inputs_for_sources",
        loaded.wrap(execution.image_inputs_for_sources),
    )

    prepared, _snapshot = _prepare(store, thread_id, "move to concept generation")

    assert loaded.message_ids == []
    assert prepared.image_inputs == []
    assert prepared.source_ids == []


def test_attachment_only_question_never_reads_a_separately_selected_image(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Narrowing to a private attachment never fetches another selected image."""
    store = StudentStore(tmp_path / "attachment-scope.sqlite3")
    thread_id = _new_thread(store)
    image = add_file_sources(store, thread_id, [_IMAGE])[0]
    attachment = add_file_sources(
        store,
        thread_id,
        [_ATTACHMENT],
        origin=CHAT_ATTACHMENT_ORIGIN,
        selected=False,
    )[0]
    loaded = _LoadedImages()
    monkeypatch.setattr(
        execution,
        "image_inputs_for_sources",
        loaded.wrap(execution.image_inputs_for_sources),
    )

    prepared, _snapshot = _prepare(
        store,
        thread_id,
        "summarise the uploaded file",
        attachment_ids=[attachment["id"]],
    )

    assert image["id"] not in loaded.loaded_ids
    assert prepared.image_inputs == []
    assert prepared.attachment_titles == ["Persona.txt"]
    assert prepared.source_ids == [attachment["id"]]


def test_retained_image_is_still_loaded_and_reaches_the_turn(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An image the turn keeps is read exactly as before."""
    store = StudentStore(tmp_path / "retained-image.sqlite3")
    thread_id = _new_thread(store)
    image = add_file_sources(store, thread_id, [_IMAGE])[0]
    loaded = _LoadedImages()
    monkeypatch.setattr(
        execution,
        "image_inputs_for_sources",
        loaded.wrap(execution.image_inputs_for_sources),
    )

    prepared, _snapshot = _prepare(store, thread_id, "What is this image about?")

    assert loaded.loaded_ids == [image["id"]]
    assert [str(item.source_id) for item in prepared.image_inputs] == [image["id"]]
    assert prepared.image_inputs[0].mime == "image/png"
    assert prepared.expected_response_mode == "coaching"
    assert prepared.allow_model_knowledge is False
    assert prepared.source_ids == [image["id"]]


def test_normal_text_turn_runs_one_scope_pass_without_the_image_loader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Text-only turns do no extra policy pass or image-loading work."""
    store = StudentStore(tmp_path / "text-scope.sqlite3")
    thread_id = _new_thread(store)
    calls = []
    decide = execution.decide_first_pass_scope

    def record_scope(*args: Any, **kwargs: Any) -> Any:
        calls.append(True)
        return decide(*args, **kwargs)

    loaded = _LoadedImages()
    monkeypatch.setattr(execution, "decide_first_pass_scope", record_scope)
    monkeypatch.setattr(
        execution, "image_inputs_for_sources", loaded.wrap(execution.image_inputs_for_sources)
    )

    prepared, _snapshot = _prepare(store, thread_id, "I want to improve the crossing.")

    assert len(calls) == 1
    assert loaded.message_ids == []
    assert prepared.image_inputs == []


def test_missing_image_keeps_the_evidence_gap_after_an_eligible_load(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Eligible images are still attempted; unreadable bytes stay an evidence gap."""
    store = StudentStore(tmp_path / "missing-image.sqlite3")
    thread_id = _new_thread(store)
    image = add_file_sources(store, thread_id, [_IMAGE])[0]
    loaded = _LoadedImages()

    def unreadable(sources: Any) -> list[dict[str, str]]:
        """Record the attempted sources and report no readable bytes."""
        loaded.message_ids.append([str(source.get("id") or "") for source in sources])
        return []

    monkeypatch.setattr(execution, "image_inputs_for_sources", unreadable)

    prepared, _snapshot = _prepare(store, thread_id, "What is this image about?")

    assert loaded.loaded_ids == [image["id"]]
    assert prepared.image_inputs == []
    assert prepared.source_ids == [image["id"]]
    assert prepared.expected_response_mode == "qa"
    assert prepared.allow_model_knowledge is False


def test_six_selected_images_still_exceed_the_limit(tmp_path: Any) -> None:
    """The five-image turn limit is unchanged by scope-before-loading."""
    store = StudentStore(tmp_path / "image-limit.sqlite3")
    thread_id = _new_thread(store)
    add_file_sources(
        store,
        thread_id,
        [(f"Sketch {index}.png", _IMAGE[1], "image/png") for index in range(5)],
    )
    add_file_sources(store, thread_id, [("Sketch 5.png", _IMAGE[1], "image/png")])

    with pytest.raises(ValueError, match="Select at most 5 image sources"):
        _prepare(store, thread_id, "What is this image about?")


def test_unreadable_disk_bytes_keep_the_evidence_gap(tmp_path: Any) -> None:
    """A real missing file is still attempted once and still fails closed."""
    store = StudentStore(tmp_path / "unreadable-image.sqlite3")
    thread_id = _new_thread(store)
    image = add_file_sources(store, thread_id, [_IMAGE])[0]
    stored = store.get_source(thread_id, image["id"], include_extracted_text=False)
    Path(str(stored["path"])).unlink()

    prepared, _snapshot = _prepare(store, thread_id, "What is this image about?")

    assert prepared.image_inputs == []
    assert prepared.source_ids == [image["id"]]
    assert prepared.expected_response_mode == "qa"
    assert prepared.allow_model_knowledge is False
