"""Owner-scoped coach-turn recovery status through the reader API.

A dropped stream leaves the browser unable to tell an active turn from an absent
one. The status route reports pending, saved, or terminal absence without
reserving a key, invoking a provider, or writing history, while the legacy
saved-turn/null lookup keeps its contract for prior callers. Deterministic mock
provider only; no network, AWS, or paid calls.
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient
from pytest import MonkeyPatch

from backend.api import create_app
from backend.settings import settings
from backend.student_store import StudentStore
from test_professor_analytics import FakeOIDC, _seed_user


def _reader(
    tmp_path: Path, monkeypatch: MonkeyPatch, name: str = "status.sqlite3"
) -> tuple[TestClient, StudentStore, str, str]:
    """Return an authenticated reader client, its store, owner thread and path.

    Returns:
        The test client, the root store, one notebook id, and the reader URL.
    """
    monkeypatch.setattr(settings, "public_api_base_url", "https://testserver")
    root = StudentStore(tmp_path / name)
    _seed_user(root, "student", "student")
    student = StudentStore(root.path, identifier="cognito:student")
    thread = student.create_thread(
        name="Recovery", model_id="mock", support_mode="critical-thinking"
    )
    oidc = FakeOIDC(root)
    client = TestClient(create_app(root, oidc_client=oidc), base_url="https://testserver")
    client.cookies.set(settings.cognito_id_token_cookie_name, oidc.add("student"))
    return client, root, thread, f"/api/v1/reader/threads/{thread}"


def _status(client: TestClient, path: str, key: str) -> dict[str, object]:
    """Read the status seam for one exact request identity."""
    response = client.get(f"{path}/coach-turn/status", params={"idempotency_key": key})
    assert response.status_code == 200, response.text
    return response.json()


def _send(client: TestClient, path: str, key: str, text: str = "What is analogy?") -> dict[str, object]:
    """Send one reader turn and return its terminal ``done`` turn."""
    response = client.post(
        f"{path}/lecture/stream",
        json={"student_message": text, "idempotency_key": key},
        headers={"Origin": "https://testserver"},
    )
    assert response.status_code == 200, response.text
    events = [json.loads(line) for line in response.text.splitlines()]
    return next(event["turn"] for event in events if event["event"] == "done")


def test_unknown_identity_is_terminal_absence(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """A key the reader never sent is absent, not pending."""
    client, _root, _thread, path = _reader(tmp_path, monkeypatch)

    body = _status(client, path, "never-sent")

    assert body == {"status": "absent", "retry_after_seconds": None}


def test_saved_turn_reports_saved_and_keeps_the_legacy_lookup(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A durable turn is saved on the status seam and unchanged on the legacy route."""
    client, _root, _thread, path = _reader(tmp_path, monkeypatch)
    turn = _send(client, path, "durable-key")

    body = _status(client, path, "durable-key")

    assert body["status"] == "saved"
    assert body["retry_after_seconds"] is None
    # Legacy compatibility: prior callers still receive the exact saved turn.
    assert client.get(f"{path}/coach-turn", params={"idempotency_key": "durable-key"}).json() == turn
    assert client.get(f"{path}/coach-turn", params={"idempotency_key": "other"}).json() is None


def test_pending_status_is_read_only_and_adds_no_turn(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A live reservation reports pending without a provider call or any write."""
    client, root, thread, path = _reader(tmp_path, monkeypatch)
    store = StudentStore(root.path, identifier="cognito:student")
    claimed = store.claim_coach_request(
        thread,
        idempotency_key="inflight-key",
        request_fingerprint="a" * 64,
        lease_seconds=120,
    )
    assert claimed.state == "claimed"
    before = store.get_messages(thread)

    first = _status(client, path, "inflight-key")
    second = _status(client, path, "inflight-key")

    assert first["status"] == "pending"
    assert first["retry_after_seconds"] is not None
    assert second["status"] == "pending"
    assert store.get_messages(thread) == before
    # The legacy lookup still reports null while the turn is only reserved.
    assert client.get(f"{path}/coach-turn", params={"idempotency_key": "inflight-key"}).json() is None
    page = client.get(f"{path}/messages/page").json()
    assert page["total_count"] == 0


def test_status_after_an_explicit_stop_is_terminal_absence(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A failed reservation can never produce a reply, so the receipt is freeable."""
    client, root, thread, path = _reader(tmp_path, monkeypatch)
    store = StudentStore(root.path, identifier="cognito:student")
    claimed = store.claim_coach_request(
        thread,
        idempotency_key="failed-key",
        request_fingerprint="b" * 64,
        lease_seconds=120,
    )
    store.fail_coach_request(
        thread,
        marker_id=claimed.marker_id,
        request_fingerprint="b" * 64,
        lease_token=str(claimed.lease_token),
    )

    assert _status(client, path, "failed-key")["status"] == "absent"


def test_cross_owner_status_cannot_see_or_probe_another_students_turn(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """A second student gets 404 for the notebook and never a status from it."""
    client, root, thread, path = _reader(tmp_path, monkeypatch)
    _send(client, path, "owner-key")
    _seed_user(root, "intruder", "student")
    oidc = FakeOIDC(root)
    intruder = TestClient(create_app(root, oidc_client=oidc), base_url="https://testserver")
    intruder.cookies.set(settings.cognito_id_token_cookie_name, oidc.add("intruder"))

    response = intruder.get(
        f"/api/v1/reader/threads/{thread}/coach-turn/status",
        params={"idempotency_key": "owner-key"},
    )

    assert response.status_code == 404
    response_legacy = intruder.get(
        f"/api/v1/reader/threads/{thread}/coach-turn", params={"idempotency_key": "owner-key"}
    )
    assert response_legacy.status_code == 404


def test_status_requires_the_exact_identity_and_a_session(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """The route rejects a missing key, a missing session, and a foreign origin."""
    client, root, _thread, path = _reader(tmp_path, monkeypatch)
    assert client.get(f"{path}/coach-turn/status").status_code == 422

    anonymous = TestClient(create_app(root), base_url="https://testserver")
    assert anonymous.get(
        f"{path}/coach-turn/status", params={"idempotency_key": "k"}
    ).status_code == 401

    cross_site = client.get(
        f"{path}/coach-turn/status",
        params={"idempotency_key": "k"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert cross_site.status_code == 403


def test_status_polling_never_generates_a_second_turn(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """Repeated polling after a save keeps one user row and one provider turn."""
    client, root, thread, path = _reader(tmp_path, monkeypatch)
    _send(client, path, "single-key")

    for _ in range(3):
        assert _status(client, path, "single-key")["status"] == "saved"

    store = StudentStore(root.path, identifier="cognito:student")
    messages = store.get_messages(thread)
    assert [row["role"] for row in messages] == ["user", "assistant"]
    page = client.get(f"{path}/messages/page").json()
    assert page["total_count"] == 2


def test_blank_identity_is_rejected_by_validation(
    tmp_path: Path, monkeypatch: MonkeyPatch
) -> None:
    """An empty identity is a validation error, never a lookup."""
    client, _root, _thread, path = _reader(tmp_path, monkeypatch)

    assert client.get(f"{path}/coach-turn/status", params={"idempotency_key": ""}).status_code == 422


def test_whitespace_identity_reports_absence(tmp_path: Path, monkeypatch: MonkeyPatch) -> None:
    """A whitespace identity strips to nothing and reports absence, not a turn."""
    client, _root, _thread, path = _reader(tmp_path, monkeypatch)

    assert _status(client, path, " ")["status"] == "absent"
