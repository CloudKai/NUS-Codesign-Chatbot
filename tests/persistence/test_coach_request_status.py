"""Read-only recovery status for one durable coach request key.

The status seam distinguishes a live reservation from a durable turn and from
terminal absence. Polling must never reserve, promote, complete, or write, so
the original worker keeps its own lease and identity. Deterministic store-level
tests; no provider, network, or AWS.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from backend.persistence.store.contracts import COACH_IDEMPOTENCY_MARKER
from backend.student_store import StudentStore

_ASSESSMENT: dict[str, Any] = {
    "current_stage": "problem_identification",
    "response_mode": "coaching",
    "recommendation": "stay",
    "contribution_summary": "Summary",
    "learning_summary": "Learning",
    "working_conclusion": "Conclusion",
    "understanding_change": "Change",
    "critical_understanding_level": "developing",
    "guidance_questions": ["What next?"],
    "citations": [],
}


def _store(tmp_path: Path, name: str = "status.sqlite3", identifier: str = "local-student") -> StudentStore:
    """Return one owner-scoped store in a temporary SQLite file."""
    return StudentStore(tmp_path / name, identifier=identifier)


def _thread(store: StudentStore) -> str:
    """Create one notebook and return its id."""
    return store.create_thread(model_id="mock", support_mode="critical-thinking")


def _marker_metadata(store: StudentStore, thread_id: str, key: str) -> dict[str, Any]:
    """Read the raw internal marker row without going through any store API."""
    marker_id = store._coach_marker_id(thread_id, key)
    with sqlite3.connect(store.path) as connection:
        row = connection.execute(
            "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
            (marker_id, thread_id),
        ).fetchone()
    assert row is not None
    return json.loads(row[0])


def _persist_turn(store: StudentStore, thread_id: str, key: str, token: str, marker_id: str) -> None:
    """Commit the durable user/assistant pair and leave the marker unpromoted."""
    store.persist_coach_turn(
        thread_id,
        expected_stage="problem_identification",
        expected_conversation_revision=0,
        user_content="Assess this claim.",
        user_metadata={"coach_idempotency_key": key},
        assistant_content="A durable assistant reply.",
        assistant_metadata={
            "assessment": _ASSESSMENT,
            "coach_idempotency_key": key,
            "from_stage": "problem_identification",
        },
        summary_metadata={},
        idempotency_marker_id=marker_id,
        idempotency_key=key,
        idempotency_lease_token=token,
        idempotency_fingerprint="f" * 64,
    )


def test_unknown_key_is_absent(tmp_path: Path) -> None:
    """A key that was never claimed reports terminal absence."""
    store = _store(tmp_path)
    thread_id = _thread(store)

    status = store.lookup_coach_request_status(thread_id, idempotency_key="never-sent")

    assert status.state == "absent"
    assert status.turn_payload is None
    assert status.lease_expires_at is None


def test_claimed_key_is_pending_with_its_lease(tmp_path: Path) -> None:
    """A live reservation reports pending and keeps its lease for the client."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    claimed = store.claim_coach_request(
        thread_id, idempotency_key="live", request_fingerprint="f" * 64, lease_seconds=120
    )

    status = store.lookup_coach_request_status(thread_id, idempotency_key="live")

    assert status.state == "pending"
    assert status.turn_payload is None
    assert status.lease_expires_at
    parsed = datetime.fromisoformat(str(status.lease_expires_at))
    assert parsed > datetime.now(timezone.utc)
    assert claimed.lease_token


def test_status_polling_does_not_promote_or_write(tmp_path: Path) -> None:
    """A committed turn is reported saved without taking the promotion write."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "persisted-not-promoted"
    claimed = store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
    )
    _persist_turn(store, thread_id, key, claimed.lease_token, claimed.marker_id)
    before = _marker_metadata(store, thread_id, key)
    assert before["status"] == "pending"

    status = store.lookup_coach_request_status(thread_id, idempotency_key=key)
    again = store.lookup_coach_request_status(thread_id, idempotency_key=key)

    assert status.state == "saved"
    assert again.state == "saved"
    assert isinstance(status.turn_payload, dict)
    assert status.turn_payload["response_text"] == "A durable assistant reply."
    after = _marker_metadata(store, thread_id, key)
    assert after == before
    assert after["status"] == "pending"
    assert after["lease_token"] == claimed.lease_token


def test_completed_key_reports_the_saved_turn(tmp_path: Path) -> None:
    """A completed reservation reports saved with its validated payload."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "completed"
    claimed = store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
    )
    payload = {
        "response_text": "Saved reply.",
        "assessment": _ASSESSMENT,
        "pending_transition": None,
        "auto_advanced_to": None,
    }
    _persist_turn(store, thread_id, key, str(claimed.lease_token), claimed.marker_id)
    store.complete_coach_request(
        thread_id,
        marker_id=claimed.marker_id,
        idempotency_key=key,
        request_fingerprint="f" * 64,
        lease_token=str(claimed.lease_token),
        turn_payload=payload,
    )

    status = store.lookup_coach_request_status(thread_id, idempotency_key=key)

    assert status.state == "saved"
    # The status seam reports the active-branch rows, not a detached marker copy.
    assert status.turn_payload is not None
    assert status.turn_payload["response_text"] == "A durable assistant reply."


def test_failed_key_is_terminal_absence(tmp_path: Path) -> None:
    """A failed reservation can never produce a reply, so it reads absent."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "failed"
    claimed = store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
    )
    store.fail_coach_request(
        thread_id,
        marker_id=claimed.marker_id,
        request_fingerprint="f" * 64,
        lease_token=str(claimed.lease_token),
    )

    status = store.lookup_coach_request_status(thread_id, idempotency_key=key)

    assert status.state == "absent"
    assert status.turn_payload is None


def test_expired_lease_within_grace_stays_pending(tmp_path: Path) -> None:
    """A reservation that just expired may still be finishing, so it stays pending."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "expiring"
    claimed = store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=1
    )
    metadata = _marker_metadata(store, thread_id, key)
    recently = (datetime.now(timezone.utc) - timedelta(seconds=2)).isoformat()
    metadata["lease_expires_at"] = recently
    marker_id = store._coach_marker_id(thread_id, key)
    with sqlite3.connect(store.path) as connection:
        connection.execute(
            "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
            (json.dumps(metadata), marker_id, thread_id),
        )

    status = store.lookup_coach_request_status(thread_id, idempotency_key=key)

    assert status.state == "pending"
    assert status.lease_expires_at == recently
    assert claimed.lease_token


def test_stranded_lease_becomes_terminal_absence(tmp_path: Path) -> None:
    """A long-expired reservation nobody owns frees the receipt instead of stranding it."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "stranded"
    store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=1
    )
    metadata = _marker_metadata(store, thread_id, key)
    metadata["lease_expires_at"] = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    marker_id = store._coach_marker_id(thread_id, key)
    with sqlite3.connect(store.path) as connection:
        connection.execute(
            "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
            (json.dumps(metadata), marker_id, thread_id),
        )

    assert store.lookup_coach_request_status(thread_id, idempotency_key=key).state == "absent"
    # The original key is still recoverable through the saved-turn lookup once a
    # late worker commits, so absence never discards durable work.
    assert store.lookup_completed_coach_request(thread_id, idempotency_key=key) is None


def test_unreadable_lease_is_terminal_absence(tmp_path: Path) -> None:
    """A reservation with no readable expiry cannot be owned, so it is absent."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "no-expiry"
    store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
    )
    metadata = _marker_metadata(store, thread_id, key)
    metadata.pop("lease_expires_at", None)
    marker_id = store._coach_marker_id(thread_id, key)
    with sqlite3.connect(store.path) as connection:
        connection.execute(
            "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
            (json.dumps(metadata), marker_id, thread_id),
        )

    assert store.lookup_coach_request_status(thread_id, idempotency_key=key).state == "absent"


def test_revoked_key_is_absent(tmp_path: Path) -> None:
    """A superseded edit identity reports absence rather than a stale reply."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    store.update_thread(
        thread_id,
        metadata={"revoked_coach_idempotency_keys": ["revoked-key"]},
    )

    status = store.lookup_coach_request_status(thread_id, idempotency_key="revoked-key")

    assert status.state == "absent"


def test_another_owner_never_sees_the_status(tmp_path: Path) -> None:
    """The same thread id under a different owner reports absence, not a turn."""
    owner = _store(tmp_path, "owners.sqlite3")
    thread_id = _thread(owner)
    owner.claim_coach_request(
        thread_id, idempotency_key="private", request_fingerprint="f" * 64, lease_seconds=60
    )

    other = StudentStore(tmp_path / "owners.sqlite3", identifier="guest:other")

    assert other.lookup_coach_request_status(thread_id, idempotency_key="private").state == "absent"


def test_blank_key_is_absent_without_touching_storage(tmp_path: Path) -> None:
    """An empty identity is refused cheaply instead of resolving a marker."""
    store = _store(tmp_path)
    thread_id = _thread(store)

    assert store.lookup_coach_request_status(thread_id, idempotency_key="  ").state == "absent"


def test_marker_type_guard_keeps_a_plain_message_row_absent(tmp_path: Path) -> None:
    """A colliding non-marker row can never be reported as a saved turn."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "collision"
    marker_id = store._coach_marker_id(thread_id, key)
    with sqlite3.connect(store.path) as connection:
        connection.execute(
            "INSERT INTO messages (id, notebook_id, role, content, metadata_text, created_at) VALUES (?,?,?,?,?,?)",
            (marker_id, thread_id, "user", "Not a reservation.", json.dumps({"_internal_type": "other"}),
             datetime.now(timezone.utc).isoformat()),
        )

    assert COACH_IDEMPOTENCY_MARKER == "coach_idempotency"
    assert store.lookup_coach_request_status(thread_id, idempotency_key=key).state == "absent"


def test_completed_marker_without_active_row_is_absent(tmp_path: Path) -> None:
    """A reply revised away from the active branch is not adoptable as saved."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = "superseded"
    claimed = store.claim_coach_request(
        thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
    )
    _persist_turn(store, thread_id, key, str(claimed.lease_token), claimed.marker_id)
    payload = {
        "response_text": "Saved reply.",
        "assessment": _ASSESSMENT,
        "pending_transition": None,
        "auto_advanced_to": None,
    }
    store.complete_coach_request(
        thread_id,
        marker_id=claimed.marker_id,
        idempotency_key=key,
        request_fingerprint="f" * 64,
        lease_token=str(claimed.lease_token),
        turn_payload=payload,
    )
    assert store.lookup_coach_request_status(thread_id, idempotency_key=key).state == "saved"

    # A later edit supersedes the branch that held the reply.
    with sqlite3.connect(store.path) as connection:
        revision = connection.execute(
            "SELECT conversation_revision FROM notebooks WHERE id=?", (thread_id,)
        ).fetchone()[0]
        connection.execute(
            "UPDATE notebooks SET conversation_revision=? WHERE id=?",
            (int(revision) + 1, thread_id),
        )
        connection.execute(
            "UPDATE messages SET superseded_at_revision=? WHERE notebook_id=? AND role='assistant'",
            (int(revision) + 1, thread_id),
        )

    assert store.lookup_coach_request_status(thread_id, idempotency_key=key).state == "absent"


@pytest.mark.parametrize("state", ["pending", "saved", "absent"])
def test_status_never_errors_on_repeated_polls(tmp_path: Path, state: str) -> None:
    """Repeated polling for any state is stable and side-effect free."""
    store = _store(tmp_path)
    thread_id = _thread(store)
    key = f"poll-{state}"
    if state != "absent":
        claimed = store.claim_coach_request(
            thread_id, idempotency_key=key, request_fingerprint="f" * 64, lease_seconds=60
        )
        if state == "saved":
            _persist_turn(store, thread_id, key, claimed.lease_token, claimed.marker_id)

    results = [store.lookup_coach_request_status(thread_id, idempotency_key=key) for _ in range(3)]

    assert {result.state for result in results} == {state}
    assert store.get_messages(thread_id) == [] if state == "pending" else True
