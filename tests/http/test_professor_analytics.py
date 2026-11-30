"""Deterministic coverage for the read-only professor analytics boundary."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.api import create_app
from backend.auth_oidc import CognitoIdentity, CognitoOIDCClient, CognitoOIDCError
from backend.cognito_config import CognitoAuthConfig
from backend.persistence.factory import reset_file_storage_cache
from backend.professor_analytics.repository import ProfessorAnalyticsRepository
from backend.professor_analytics.guest_identity import guest_public_id
from backend.professor_analytics.service import ProfessorAnalyticsService
from backend.settings import settings
from backend.student_store import StudentStore
from backend.workspace_service import WorkspaceService
from backend.research.models import ResearchEvidenceSpan, ResearchObservationCreate
from backend.source_library import add_text_source
from backend.specialists.review_orchestration import JOURNEY_STAGE_REVIEWS_KEY


class FakeOIDC(CognitoOIDCClient):
    """No-network identity verifier used to exercise the real role boundary."""

    def __init__(self, store: StudentStore) -> None:
        super().__init__(
            CognitoAuthConfig(
                client_id="test", client_secret="secret",
                server_metadata_url="https://example.test/meta",
                redirect_uri="http://127.0.0.1:8000/api/v1/auth/callback",
            ),
            store=store,
        )
        self.identities: dict[str, CognitoIdentity] = {}

    def add(self, sub: str) -> str:
        token = f"token-{sub}"
        self.identities[token] = CognitoIdentity(
            sub=sub, email=f"{sub}@example.edu", claims={"sub": sub, "email": f"{sub}@example.edu", "given_name": sub},
        )
        return token

    def verify_id_token(self, token: str) -> CognitoIdentity:
        if token not in self.identities:
            raise CognitoOIDCError("invalid")
        return self.identities[token]


def _seed_user(store: StudentStore, sub: str, role: str) -> dict:
    user = store.upsert_cognito_user(
        cognito_sub=sub, identifier=f"cognito:{sub}", email=f"{sub}@example.edu", display_name=sub.title(),
    )
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        connection.execute("UPDATE users SET role=? WHERE id=?", (role, user["id"]))
    return store.get_user_by_id(user["id"]) or {}


def _assessment(**scores: int) -> dict:
    return {"facione_scores": {key: scores.get(key, 0) for key in ("analysis", "interpretation", "inference", "evaluation", "explanation", "self_regulation")}, "current_stage": "concept_generation"}


def _seed_student_activity(store: StudentStore, *, sub: str, now: datetime, messages: int = 2) -> str:
    profile = _seed_user(store, sub, "student")
    student_store = StudentStore(Path(store.path), identifier=f"cognito:{sub}")
    thread = student_store.create_thread(name=f"{sub} notebook", model_id="mock", support_mode="critical-thinking")
    for index in range(messages):
        student_store.add_message(thread, "user", f"Student idea {index + 1}")
        student_store.add_message(thread, "assistant", "Coach reply", metadata={"assessment": _assessment(analysis=3, interpretation=2, inference=3, evaluation=2)})
    # Timestamp all active messages deterministically; earlier than 30 minutes
    # keeps the fixture as one estimated activity session.
    with store._connect() as connection:  # noqa: SLF001
        for index, row in enumerate(connection.execute("SELECT id FROM messages WHERE notebook_id=? ORDER BY created_at, id", (thread,)).fetchall()):
            stamp = (now - timedelta(minutes=(messages * 2 - index))).isoformat()
            connection.execute("UPDATE messages SET created_at=? WHERE id=?", (stamp, row["id"]))
    return str(profile["id"])


_FORBIDDEN_WORKSPACE_KEYS = frozenset({
    "extractedText",
    "extracted_text",
    "path",
    "object_key",
    "local_path",
    "extracted_text_key",
})


def _assert_no_forbidden_workspace_fields(value: object, *, path: str = "workspace") -> None:
    """Recursively reject data-minimization leaks in professor workspace JSON."""
    if isinstance(value, dict):
        for key, child in value.items():
            assert key not in _FORBIDDEN_WORKSPACE_KEYS, f"{path}.{key}"
            _assert_no_forbidden_workspace_fields(child, path=f"{path}.{key}")
    elif isinstance(value, list):
        for index, child in enumerate(value):
            _assert_no_forbidden_workspace_fields(child, path=f"{path}[{index}]")


def _setup(tmp_path):
    db = tmp_path / "analytics.sqlite3"
    bootstrap = StudentStore(db, identifier="local-student")
    professor = _seed_user(bootstrap, "prof", "lecturer")
    student = _seed_student_activity(bootstrap, sub="student-a", now=datetime.now(timezone.utc), messages=2)
    oidc = FakeOIDC(bootstrap)
    return bootstrap, professor, student, oidc


def test_professor_routes_enforce_authentication_and_persisted_role(tmp_path, monkeypatch):
    """Normal students cannot retrieve class data even when calling URLs directly."""
    bootstrap, _professor, _student, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    assert client.get("/api/v1/professor/overview").status_code == 401
    student_token = oidc.add("student-a")
    assert client.get("/api/v1/professor/overview", cookies={settings.cognito_id_token_cookie_name: student_token}).status_code == 403
    professor_token = oidc.add("prof")
    response = client.get("/api/v1/professor/overview", cookies={settings.cognito_id_token_cookie_name: professor_token})
    assert response.status_code == 200
    assert response.json()["students"] == 1


def test_guest_students_use_stable_public_ids_and_resolve_drilldown(tmp_path, monkeypatch):
    """Lecturer projections hide owner IDs while preserving scoped drill-down."""
    store = StudentStore(tmp_path / "guest-analytics.sqlite3", identifier="local-student")
    lecturer = _seed_user(store, "guest-analytics-prof", "lecturer")
    owner_ids: list[str] = []
    owner_identifiers: list[str] = []
    guest_secrets: list[str] = []
    notebook_ids: list[str] = []
    source_ids: list[str] = []
    for ordinal in range(2):
        owner_id, secret = store.create_guest_session()
        owner_ids.append(owner_id)
        guest_secrets.append(secret)
        profile = store.get_user_by_id(owner_id) or {}
        owner_identifiers.append(str(profile["identifier"]))
        guest_store = StudentStore(
            Path(store.path), identifier=str(profile["identifier"])
        )
        notebook_id = guest_store.create_thread(
            name=f"Guest notebook {ordinal}",
            model_id="mock",
            support_mode="critical-thinking",
        )
        guest_store.add_message(notebook_id, "user", "A private guest idea")
        guest_store.add_message(notebook_id, "assistant", "A private coach response")
        notebook_ids.append(notebook_id)
        source_ids.append(
            WorkspaceService(guest_store).upload_sources(
                notebook_id,
                [(f"guest-{ordinal}.txt", b"Private source body", "text/plain")],
            )[0]["id"]
        )

    oidc = FakeOIDC(store)
    lecturer_cookie = oidc.add("guest-analytics-prof")
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: lecturer_cookie}
    roster_response = client.get("/api/v1/professor/students", cookies=cookies)
    assert roster_response.status_code == 200
    roster = roster_response.json()["students"]
    public_ids = {row["id"] for row in roster if row["name"].startswith("Guest ")}
    expected_ids = {guest_public_id(owner_id) for owner_id in owner_ids}
    assert public_ids == expected_ids
    assert len(public_ids) == 2
    serialized = roster_response.text
    overview_response = client.get("/api/v1/professor/overview", cookies=cookies)
    assert overview_response.status_code == 200
    for owner_id, identifier, secret in zip(owner_ids, owner_identifiers, guest_secrets):
        assert owner_id not in serialized
        assert identifier not in serialized
        assert secret not in serialized
        assert owner_id not in overview_response.text
        assert identifier not in overview_response.text
        assert secret not in overview_response.text
    assert "@" not in " ".join(row["email"] or "" for row in roster if row["id"] in public_ids)

    public_id = guest_public_id(owner_ids[0])
    detail_response = client.get(
        f"/api/v1/professor/students/{public_id}", cookies=cookies
    )
    assert detail_response.status_code == 200
    detail = detail_response.json()
    assert detail["student"]["id"] == public_id
    assert detail["student"]["name"].startswith("Guest ")
    assert detail["student"]["email"] is None
    assert owner_ids[0] not in detail_response.text
    assert owner_identifiers[0] not in detail_response.text
    assert guest_secrets[0] not in detail_response.text

    transcript = client.get(
        f"/api/v1/professor/students/{public_id}/conversations/{notebook_ids[0]}",
        cookies=cookies,
    )
    assert transcript.status_code == 200
    assert "A private guest idea" in transcript.text
    assert owner_ids[0] not in transcript.text
    assert owner_identifiers[0] not in transcript.text
    assert guest_secrets[0] not in transcript.text
    journey = client.get(
        f"/api/v1/professor/students/{public_id}/conversations/{notebook_ids[0]}/journey",
        cookies=cookies,
    )
    assert journey.status_code == 200
    source_response = client.get(
        f"/api/v1/professor/students/{public_id}/conversations/{notebook_ids[0]}/sources/{source_ids[0]}",
        cookies=cookies,
    )
    assert source_response.status_code == 200
    cross_guest_source = client.get(
        f"/api/v1/professor/students/{public_id}/conversations/{notebook_ids[1]}/sources/{source_ids[0]}",
        cookies=cookies,
    )
    assert cross_guest_source.status_code == 404
    cross_guest = client.get(
        f"/api/v1/professor/students/{public_id}/conversations/{notebook_ids[1]}",
        cookies=cookies,
    )
    assert cross_guest.status_code == 404
    raw_owner_route = client.get(
        f"/api/v1/professor/students/{owner_ids[0]}", cookies=cookies
    )
    assert raw_owner_route.status_code == 404
    guest_cookie = {settings.guest_session_cookie_name: guest_secrets[0]}
    assert client.get("/api/v1/professor/overview", cookies=guest_cookie).status_code == 401

    signed_in_id = _seed_student_activity(
        store, sub="guest-analytics-account", now=datetime.now(timezone.utc), messages=2
    )
    signed_roster = client.get("/api/v1/professor/students", cookies=cookies).json()["students"]
    signed_item = next(row for row in signed_roster if row["id"] == signed_in_id)
    assert signed_item["name"] == "Guest-Analytics-Account"
    assert signed_item["email"] == "guest-analytics-account@example.edu"

    recreated_store = StudentStore(Path(store.path), identifier="local-student")
    assert owner_ids[0] == ProfessorAnalyticsRepository(
        recreated_store
    ).resolve_public_student_id(public_id)
    assert lecturer["id"] not in roster_response.text


def test_guest_research_queue_detail_and_csv_are_pseudonymous(tmp_path, monkeypatch):
    """Research projections redact guest owner IDs and retain evidence records."""
    from backend.persistence.guest_sessions import guest_secret_digest

    store = StudentStore(tmp_path / "guest-research.sqlite3", identifier="local-student")
    _seed_user(store, "guest-research-prof", "lecturer")
    owner_id, secret = store.create_guest_session()
    guest_profile = store.get_user_by_id(owner_id) or {}
    guest_store = StudentStore(Path(store.path), identifier=str(guest_profile["identifier"]))
    notebook_id = guest_store.create_thread(
        name="Guest research notebook", model_id="mock", support_mode="critical-thinking"
    )
    thread = guest_store.get_thread(notebook_id) or {}
    stage = str((thread.get("metadata") or {}).get("thinking_stage"))
    evidence = ResearchObservationCreate(
        coding_status="coded",
        coding_version="research-v1",
        prompt_version="prompt-v1",
        provider="mock",
        model_id="mock",
        coaching_profile="quick",
        phase_id=stage,
        dominant_clear="explicit",
        evidence=[ResearchEvidenceSpan(start_offset=0, end_offset=6, rationale="Claim evidence", confidence=0.8)],
    )
    guest_store.persist_coach_turn(
        notebook_id,
        expected_stage=stage,
        expected_conversation_revision=0,
        user_content="A claim with evidence.",
        user_metadata={"thinking_stage": stage},
        assistant_content="A coaching response.",
        assistant_metadata={},
        summary_metadata={},
        research_observation=evidence,
    )

    oidc = FakeOIDC(store)
    staff_cookie = oidc.add("guest-research-prof")
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: staff_cookie}
    public_id = guest_public_id(owner_id)
    queue_response = client.get("/api/v1/professor/research/queue", cookies=cookies)
    assert queue_response.status_code == 200
    queue_item = queue_response.json()["items"][0]
    assert queue_item["student_id"] == public_id
    assert queue_item["student_name"].startswith("Guest ")
    assert queue_item["student_email"] is None
    assert owner_id not in queue_response.text
    assert secret not in queue_response.text
    assert guest_secret_digest(secret) not in queue_response.text

    detail_response = client.get(
        f"/api/v1/professor/research/notebooks/{notebook_id}", cookies=cookies
    )
    assert detail_response.status_code == 200
    detail = detail_response.json()
    assert detail["student"]["id"] == public_id
    assert detail["student"]["email"] is None
    assert "student_user_id" not in detail_response.text
    assert owner_id not in detail_response.text
    assert secret not in detail_response.text
    assert detail["observations"][0]["id"]

    csv_response = client.get(
        "/api/v1/professor/research/export.csv", cookies=cookies
    )
    assert csv_response.status_code == 200
    assert public_id in csv_response.text
    assert owner_id not in csv_response.text
    assert secret not in csv_response.text
    assert guest_secret_digest(secret) not in csv_response.text
    assert guest_profile["identifier"] not in queue_response.text
    assert guest_profile["identifier"] not in detail_response.text
    assert guest_profile["identifier"] not in csv_response.text
    with store._connect() as connection:
        audit_target = connection.execute(
            "SELECT target_user_id FROM research_access_events "
            "WHERE notebook_id=? AND action='research.detail' ORDER BY created_at DESC LIMIT 1",
            (notebook_id,),
        ).fetchone()
    assert audit_target is not None and audit_target["target_user_id"] == owner_id


def test_analytics_uses_active_branch_assessments_and_session_boundaries(tmp_path):
    """Aggregates exclude revision-superseded turns and split long message gaps."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    service = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap), now=datetime.now(timezone.utc)
    )
    detail = service.student_detail(student_id)
    assert detail is not None
    assert detail.student.facione_overall == 2.5
    assert detail.engagement["sessions"] == 1
    assert detail.engagement["estimated_active_minutes"] == 5
    assert detail.engagement["active_days"] == 1

    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    thread = student_store.list_threads()[0]["id"]
    original = student_store.get_messages(thread)[0]
    student_store.revise_conversation_from_user_message(thread, original["id"], "Revised thought")
    after_revision = service.student_detail(student_id)
    assert after_revision is not None
    transcript = service.conversation_transcript(student_id, thread)
    assert transcript is not None
    assert all(message["content"] != original["content"] for message in transcript.messages)


def test_normal_idempotency_metadata_is_not_filtered_as_internal(tmp_path):
    """Normal API turns remain visible when they carry an idempotency key."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    thread = student_store.list_threads()[0]["id"]
    student_store.add_message(
        thread, "user", "A retry-safe contribution",
        metadata={"coach_idempotency_key": "request-1"},
    )
    student_store.add_message(
        thread, "assistant", "A retry-safe response",
        metadata={
            "coach_idempotency_key": "request-1",
            "assessment": _assessment(analysis=4, evaluation=3),
        },
    )
    detail = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap), now=datetime.now(timezone.utc)
    ).student_detail(student_id)
    assert detail is not None
    assert detail.student.student_messages == 3
    assert detail.student.facione_overall == 3.5


def test_conversations_sessions_primary_assessment_and_not_started_are_truthful(tmp_path):
    """Multi-notebook metrics keep notebook scopes separate and count starts."""
    now = datetime.now(timezone.utc)
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    newer = student_store.create_thread(
        name="New discussion", model_id="mock", support_mode="critical-thinking"
    )
    student_store.add_message(newer, "user", "New problem framing")
    student_store.add_message(
        newer, "assistant", "New coaching",
        metadata={"assessment": _assessment(analysis=1, evaluation=1)},
    )
    with bootstrap._connect() as connection:  # noqa: SLF001
        connection.execute(
            "UPDATE messages SET created_at=? WHERE notebook_id<>?",
            ((now - timedelta(hours=1)).isoformat(), newer),
        )
        newer_rows = connection.execute(
            "SELECT id, role FROM messages WHERE notebook_id=? ORDER BY created_at, id",
            (newer,),
        ).fetchall()
        for index, row in enumerate(newer_rows):
            connection.execute(
                "UPDATE messages SET created_at=? WHERE id=?",
                ((now - timedelta(minutes=2 - index)).isoformat(), row["id"]),
            )
    unstarted = _seed_user(bootstrap, "no-work", "student")
    service = ProfessorAnalyticsService(ProfessorAnalyticsRepository(bootstrap), now=now)
    overview = service.overview()
    detail = service.student_detail(student_id)
    assert detail is not None
    assert overview.total_conversations == 2
    assert detail.student.facione_overall == 1.0
    assert detail.engagement["sessions"] == 2
    assert sum(item.count for item in overview.stage_distribution) == overview.students
    assert service.student_detail(str(unstarted["id"])).student.current_stage is None


def test_no_activity_waits_for_inactivity_window(tmp_path):
    """A newly provisioned student is not immediately marked for follow-up."""
    now = datetime.now(timezone.utc)
    bootstrap, _professor, _student, _oidc = _setup(tmp_path)
    profile = _seed_user(bootstrap, "new-student", "student")
    service = ProfessorAnalyticsService(ProfessorAnalyticsRepository(bootstrap), now=now)
    row = next(item for item in service.students().students if item.id == profile["id"])
    assert not any(signal.code == "inactive" for signal in row.needs_attention)
    with bootstrap._connect() as connection:  # noqa: SLF001
        connection.execute(
            "UPDATE users SET created_at=? WHERE id=?",
            ((now - timedelta(days=8)).isoformat(), profile["id"]),
        )
    row = next(item for item in service.students().students if item.id == profile["id"])
    assert any(signal.code == "inactive" for signal in row.needs_attention)


def test_overview_handles_missing_assessments_and_uses_one_batch_query(tmp_path):
    """No assessment becomes null, and roster size does not cause N+1 reads."""
    bootstrap, _professor, _student, _oidc = _setup(tmp_path)
    _seed_user(bootstrap, "unassessed", "student")

    class TrackingStore(StudentStore):
        connections = 0

        def _connect(self):
            type(self).connections += 1
            return super()._connect()

    tracking = TrackingStore(Path(bootstrap.path), identifier="local-student")
    TrackingStore.connections = 0
    result = ProfessorAnalyticsService(ProfessorAnalyticsRepository(tracking)).overview()
    assert result.median_facione.value == 2.5
    assert result.facione_profile["Self-Regulation"].value is None
    assert TrackingStore.connections == 1


def test_professor_endpoints_are_read_only(tmp_path, monkeypatch):
    """Analytics requests create no notebook, message, or learning-state rows."""
    bootstrap, _professor, _student, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    with bootstrap._connect() as connection:  # noqa: SLF001
        before = {
            table: connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("notebooks", "messages", "sources")
        }
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    token = oidc.add("prof")
    for path in ("overview", "students", "critical-thinking", "engagement"):
        assert client.get(f"/api/v1/professor/{path}", cookies={settings.cognito_id_token_cookie_name: token}).status_code == 200
    with bootstrap._connect() as connection:  # noqa: SLF001
        after = {
            table: connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("notebooks", "messages", "sources")
        }
    assert after == before
    reset_file_storage_cache()


def test_identifiable_professor_reads_audit_before_returning_data(tmp_path, monkeypatch):
    """Each ordinary identifiable analytics read writes an attributable event."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    headers = {"x-request-id": "analytics-read-1"}

    requests = (
        ("/api/v1/professor/overview", "professor.overview"),
        ("/api/v1/professor/students?search=student", "professor.students"),
        (f"/api/v1/professor/students/{student_id}", "professor.student_detail"),
        (
            f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}",
            "professor.transcript",
        ),
        ("/api/v1/professor/engagement", "professor.engagement"),
    )
    for path, _action in requests:
        assert client.get(path, cookies=cookies, headers=headers).status_code == 200

    with bootstrap._connect() as connection:  # noqa: SLF001 - audit assertion
        rows = connection.execute(
            "SELECT action, actor_user_id, request_id, target_user_id, notebook_id, filters_text "
            "FROM research_access_events ORDER BY created_at, id"
        ).fetchall()
    assert [row["action"] for row in rows] == [action for _, action in requests]
    assert all(row["actor_user_id"] for row in rows)
    assert all(row["request_id"] == "analytics-read-1" for row in rows)
    assert rows[1]["filters_text"] and "student" in rows[1]["filters_text"]
    assert rows[2]["target_user_id"] == student_id
    assert rows[3]["target_user_id"] == student_id
    assert rows[3]["notebook_id"] == notebook_id


def test_professor_read_fails_closed_when_access_audit_fails(tmp_path, monkeypatch):
    """An audit persistence error prevents the identifiable query."""
    bootstrap, _professor, _student_id, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)

    def fail_audit(_value):
        raise RuntimeError("audit database unavailable")

    monkeypatch.setattr(StudentStore, "record_research_access_event", fail_audit)
    monkeypatch.setattr(
        ProfessorAnalyticsRepository,
        "load_class_rows",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("analytics read occurred before audit")
        ),
    )
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    response = client.get(
        "/api/v1/professor/overview",
        cookies={settings.cognito_id_token_cookie_name: oidc.add("prof")},
    )
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Professor analytics is temporarily unavailable"
    }


def test_published_aggregate_reads_audit_before_returning_and_stay_uncached(tmp_path, monkeypatch):
    """Both remaining published reads write an attributable audit and no-store."""
    bootstrap, _professor, _student_id, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    headers = {"x-request-id": "published-read-1"}
    requests = (
        (
            "/api/v1/professor/critical-thinking",
            "professor.critical_thinking",
            "aggregate_critical_thinking",
        ),
        (
            "/api/v1/professor/research/summary",
            "professor.research_summary",
            "aggregate_research",
        ),
    )
    for path, _action, _scope in requests:
        response = client.get(path, cookies=cookies, headers=headers)
        assert response.status_code == 200, path
        assert response.headers["cache-control"] == "no-store", path

    with bootstrap._connect() as connection:  # noqa: SLF001 - audit assertion
        rows = connection.execute(
            "SELECT action, scope, actor_user_id, request_id "
            "FROM research_access_events ORDER BY created_at, id"
        ).fetchall()
    assert [(row["action"], row["scope"]) for row in rows] == [
        (action, scope) for _path, action, scope in requests
    ]
    assert all(row["actor_user_id"] for row in rows)
    assert all(row["request_id"] == "published-read-1" for row in rows)


def test_published_aggregate_reads_fail_closed_without_their_audit(tmp_path, monkeypatch):
    """An audit insert failure stops both routes before any aggregate is loaded."""
    from backend.professor_analytics.research import ProfessorResearchService

    bootstrap, _professor, _student_id, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)

    def fail_audit(_value):
        raise RuntimeError("audit database unavailable")

    def forbidden_read(*_args, **_kwargs):
        raise AssertionError("published aggregate read occurred before audit")

    monkeypatch.setattr(StudentStore, "record_research_access_event", fail_audit)
    monkeypatch.setattr(ProfessorAnalyticsRepository, "load_class_rows", forbidden_read)
    monkeypatch.setattr(ProfessorResearchService, "summary", forbidden_read)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}

    for path in (
        "/api/v1/professor/critical-thinking",
        "/api/v1/professor/research/summary",
    ):
        response = client.get(path, cookies=cookies)
        assert response.status_code == 503, path
        assert response.json() == {
            "detail": "Professor analytics is temporarily unavailable"
        }, path
        assert response.headers["cache-control"] == "no-store", path


def test_selected_student_detail_uses_scoped_rows_and_compact_benchmark(tmp_path):
    """Detail does not rebuild detailed notebook rows for the whole class."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)

    class TrackingRepository(ProfessorAnalyticsRepository):
        calls: list[tuple[str, dict]] = []

        def load_student_roster_row(self, selected_id):
            self.calls.append(("profile", {"student_id": selected_id}))
            return super().load_student_roster_row(selected_id)

        def load_student_notebook_summaries(self, selected_id):
            self.calls.append(("notebooks", {"student_id": selected_id}))
            return super().load_student_notebook_summaries(selected_id)

        def load_student_activity_rows(self, selected_id):
            self.calls.append(("activity", {"student_id": selected_id}))
            return super().load_student_activity_rows(selected_id)

        def load_class_benchmark_rows(self):
            self.calls.append(("benchmark", {}))
            return super().load_class_benchmark_rows()

    repository = TrackingRepository(bootstrap)
    detail = ProfessorAnalyticsService(repository).student_detail(student_id)
    assert detail is not None
    assert repository.calls[0] == ("profile", {"student_id": student_id})
    assert ("notebooks", {"student_id": student_id}) in repository.calls
    assert ("activity", {"student_id": student_id}) in repository.calls
    assert ("benchmark", {}) in repository.calls


def test_multiple_notebooks_detail_lists_all_but_transcript_scopes_one(tmp_path):
    """Selecting notebook B never hydrates notebook A's transcript content."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_a = student_store.list_threads()[0]["id"]
    notebook_b = student_store.create_thread(
        name="Notebook B", model_id="mock", support_mode="critical-thinking"
    )
    student_store.add_message(notebook_b, "user", "Only notebook B")
    detail = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).student_detail(student_id)
    assert detail is not None
    assert {item["id"] for item in detail.notebooks} == {notebook_a, notebook_b}
    transcript = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).conversation_transcript(student_id, notebook_b)
    assert transcript is not None
    assert any(message["content"] == "Only notebook B" for message in transcript.messages)
    assert all(message["content"] != "Student idea 1" for message in transcript.messages)


def test_transcript_projection_includes_safe_message_attachment_metadata(tmp_path):
    """Transcript attachment descriptors stay message-associated and path-free."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    attachment = WorkspaceService(student_store).upload_attachments(
        notebook_id, [("private.txt", b"private", "text/plain")]
    )[0]
    student_store.add_message(
        notebook_id,
        "user",
        "Here is my private file.",
        metadata={"attachments": [attachment], "attachment_source_ids": [attachment["id"]]},
    )
    transcript = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).conversation_transcript(student_id, notebook_id)
    assert transcript is not None
    descriptor = transcript.messages[-1]["attachments"][0]
    assert descriptor["title"] == "private.txt"
    assert "path" not in descriptor
    assert "object_key" not in descriptor


def test_transcript_normalizes_and_authorizes_current_citation_refs(tmp_path):
    """Current dict source refs and legacy ids are safe, notebook-scoped citations."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    source = add_text_source(student_store, notebook_id, "Lecture source", "Evidence")
    with bootstrap._connect() as connection:  # noqa: SLF001
        assistant = connection.execute(
            "SELECT id FROM messages WHERE notebook_id=? AND role='assistant' ORDER BY created_at DESC LIMIT 1",
            (notebook_id,),
        ).fetchone()
        connection.execute(
            "UPDATE messages SET cited_source_ids_text=? WHERE id=?",
            (
                json.dumps([
                    {"id": source["id"], "label": "S1", "title": "Lecture source"},
                    {"id": "foreign-source", "label": "S9", "title": "Private"},
                    "legacy-source",
                ]),
                assistant["id"],
            ),
        )
    transcript = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).conversation_transcript(student_id, notebook_id)
    assert transcript is not None
    citations = transcript.messages[-1]["citations"]
    assert citations == [{"id": source["id"], "label": "S1", "title": "Lecture source"}]


def test_professor_attachment_route_requires_message_association(tmp_path, monkeypatch):
    """Lecturers can open only the selected student's message attachment."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    attachment = WorkspaceService(student_store).upload_attachments(
        notebook_id, [("private.txt", b"private", "text/plain")]
    )[0]
    student_store.add_message(
        notebook_id,
        "user",
        "Attached.",
        metadata={"attachments": [attachment]},
    )
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    token = oidc.add("prof")
    cookies = {settings.cognito_id_token_cookie_name: token}
    response = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/attachments/{attachment['id']}",
        cookies=cookies,
    )
    assert response.status_code == 200
    assert response.content == b"private"
    with bootstrap._connect() as connection:  # noqa: SLF001 - audit assertion
        audit = connection.execute(
            "SELECT action, target_user_id, notebook_id, metadata_text FROM research_access_events "
            "ORDER BY created_at DESC, id DESC LIMIT 1"
        ).fetchone()
    assert audit["action"] == "professor.attachment"
    assert audit["target_user_id"] == student_id
    assert audit["notebook_id"] == notebook_id
    assert attachment["id"] in audit["metadata_text"]
    ordinary = add_text_source(student_store, notebook_id, "Reusable source", "Not an attachment")
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/attachments/{ordinary['id']}",
        cookies=cookies,
    ).status_code == 404
    other_student_id = _seed_student_activity(
        bootstrap, sub="student-b", now=datetime.now(timezone.utc), messages=1
    )
    other_notebook_id = StudentStore(
        Path(bootstrap.path), identifier="cognito:student-b"
    ).list_threads()[0]["id"]
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{other_notebook_id}/attachments/{attachment['id']}",
        cookies=cookies,
    ).status_code == 404
    assert client.get(
        f"/api/v1/professor/students/{other_student_id}/conversations/{notebook_id}/attachments/{attachment['id']}",
        cookies=cookies,
    ).status_code == 404
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/attachments/not-related",
        cookies=cookies,
    ).status_code == 404


def test_professor_workspace_returns_read_only_payload(tmp_path, monkeypatch):
    """Workspace bundles transcript, library sources, and learning projections."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    library_source = WorkspaceService(student_store).upload_sources(
        notebook_id, [("lecture.txt", b"Evidence", "text/plain")]
    )[0]
    attachment = WorkspaceService(student_store).upload_attachments(
        notebook_id, [("private.txt", b"private", "text/plain")]
    )[0]
    student_store.add_message(
        notebook_id,
        "user",
        "Attached.",
        metadata={"attachments": [attachment]},
    )
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    token = oidc.add("prof")
    cookies = {settings.cognito_id_token_cookie_name: token}
    response = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/workspace",
        cookies=cookies,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["notebook"]["id"] == notebook_id
    assert payload["transcript"]["messages"]
    source_ids = {item["id"] for item in payload["sources"]}
    assert library_source["id"] in source_ids
    assert attachment["id"] not in source_ids
    for source in payload["sources"]:
        assert set(source) <= {
            "id",
            "title",
            "kind",
            "mime",
            "size",
            "group",
            "selected",
            "origin",
            "locked",
            "has_file",
        }
    assert "journey" in payload["learning"]
    assert "hmw_scaffold" in payload["learning"]
    assert "review" in payload["learning"]
    _assert_no_forbidden_workspace_fields(payload)
    with bootstrap._connect() as connection:  # noqa: SLF001
        audit = connection.execute(
            "SELECT action FROM research_access_events ORDER BY created_at DESC, id DESC LIMIT 1"
        ).fetchone()
    assert audit["action"] == "professor.workspace"


def test_professor_review_projects_settings_checkpoints_on_both_routes(
    tmp_path, monkeypatch
):
    """Dedicated Review and legacy workspace expose the same safe checkpoint evidence."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    student_store.update_thread(
        notebook_id,
        metadata={
            JOURNEY_STAGE_REVIEWS_KEY: {
                "jobs": {
                    "problem_identification": {
                        "status": "complete",
                        "job_id": "worker-secret",
                        "lease_token": "lease-secret",
                    }
                },
                "reviews": {
                    "problem_identification": {
                        "stage": "problem_identification",
                        "summary": "Checkpoint summary.",
                        "strengths": ["Names the affected people."],
                        "areas_to_revisit": ["Clarify the success outcome."],
                        "reasoning_progress": "The focus is becoming testable.",
                        "important_message_ids": ["message-secret"],
                        "facione_scores": {"analysis": 4},
                        "conversation_revision": 9,
                    }
                },
                "unread": True,
                "revisit_dirty": {"problem_identification": {"token": "dirty-secret"}},
            }
        },
    )
    service = ProfessorAnalyticsService(ProfessorAnalyticsRepository(bootstrap))
    direct = service.notebook_review(student_id, notebook_id)
    assert direct is not None
    assert direct.summary == "Checkpoint summary."
    assert direct.facione_scores["analysis"] == 4
    assert direct.has_personalized_assessment is True
    assert direct.stage_reviews["problem_identification"].strengths == [
        "Names the affected people."
    ]
    assert not hasattr(
        direct.stage_reviews["problem_identification"], "conversation_revision"
    )
    problem_strengths = next(
        section["items"]
        for section in direct.strength_sections
        if section["stage_id"] == "problem_identification"
    )
    assert problem_strengths == ["Names the affected people."]

    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    base = f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}"
    review_response = client.get(f"{base}/review", cookies=cookies)
    workspace_response = client.get(f"{base}/workspace", cookies=cookies)
    assert review_response.status_code == 200
    assert workspace_response.status_code == 200
    dedicated = review_response.json()
    legacy = workspace_response.json()["learning"]["review"]
    assert dedicated["summary"] == legacy["summary"] == "Checkpoint summary."
    assert dedicated["strength_sections"] == legacy["strength_sections"]
    assert dedicated["improvement_sections"] == legacy["improvement_sections"]
    assert dedicated["stage_reviews"] == legacy["stage_reviews"]
    assert {
        "detail",
        "current_stage",
        "progress",
        "understanding_level",
        "understanding_description",
        "completed_stages",
        "contributions",
        "summary",
        "facione_scores",
        "facione_behavior_counts",
        "facione_holistic_candidate",
        "stage_notes",
        "conclusion",
        "critical_reflection",
        "strength_sections",
        "improvement_sections",
        "strengths",
        "improvement_areas",
        "next_question",
        "turn_count",
        "has_personalized_assessment",
        "stage_reviews",
    } <= set(legacy)
    assert "notebook" not in legacy
    checkpoint = dedicated["stage_reviews"]["problem_identification"]
    assert "conversation_revision" not in checkpoint
    assert "important_message_ids" not in checkpoint
    assert "jobs" not in dedicated["stage_reviews"]


@pytest.mark.parametrize("job_status", ["queued", "running", "failed", "missing"])
def test_professor_review_ignores_unfinished_or_unmatched_checkpoints(
    tmp_path, monkeypatch, job_status
):
    """Only a matching completed stage-review job can feed lecturer Review."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    jobs = {} if job_status == "missing" else {
        "problem_identification": {"status": job_status}
    }
    student_store.update_thread(
        notebook_id,
        metadata={
            JOURNEY_STAGE_REVIEWS_KEY: {
                "jobs": jobs,
                "reviews": {
                    "problem_identification": {
                        "stage": "problem_identification",
                        "summary": "Stale checkpoint summary.",
                        "strengths": ["Stale checkpoint strength."],
                        "areas_to_revisit": ["Stale checkpoint improvement."],
                        "facione_scores": {"analysis": 4},
                        "conversation_revision": 9,
                    }
                },
            }
        },
    )
    service = ProfessorAnalyticsService(ProfessorAnalyticsRepository(bootstrap))
    direct = service.notebook_review(student_id, notebook_id)
    assert direct is not None
    assert direct.stage_reviews == {}
    assert direct.has_personalized_assessment is False
    assert direct.facione_scores["analysis"] == 0
    assert direct.summary != "Stale checkpoint summary."
    assert all(not section["items"] for section in direct.strength_sections)
    assert all(not section["items"] for section in direct.improvement_sections)

    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    base = f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}"
    dedicated = client.get(f"{base}/review", cookies=cookies)
    legacy = client.get(f"{base}/workspace", cookies=cookies)
    assert dedicated.status_code == 200
    assert legacy.status_code == 200
    assert dedicated.json()["stage_reviews"] == {}
    assert legacy.json()["learning"]["review"]["stage_reviews"] == {}


def test_professor_review_summary_prefers_latest_coaching_summary(
    tmp_path,
):
    """A meaningful persisted coaching summary wins over checkpoint fallback copy."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    assessment = _assessment(analysis=2)
    assessment.update(
        {
            "recommendation": "stay",
            "learning_summary": "Latest coaching summary.",
            "review_strengths": ["Incremental coaching strength."],
        }
    )
    student_store.add_message(
        notebook_id,
        "assistant",
        "Keep refining the focus.",
        metadata={"assessment": assessment},
    )
    student_store.update_thread(
        notebook_id,
        metadata={
            JOURNEY_STAGE_REVIEWS_KEY: {
                "jobs": {"problem_identification": {"status": "complete"}},
                "reviews": {
                    "problem_identification": {
                        "stage": "problem_identification",
                        "summary": "Newer checkpoint summary.",
                        "strengths": ["Completed checkpoint strength."],
                        "areas_to_revisit": [],
                        "conversation_revision": 11,
                    }
                },
            }
        },
    )
    review = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).notebook_review(student_id, notebook_id)
    assert review is not None
    assert review.summary == "Latest coaching summary."
    assert review.strength_sections[0]["items"] == [
        "Completed checkpoint strength."
    ]
    assert review.strength_sections[1]["items"] == [
        "Incremental coaching strength."
    ]


def test_professor_workspace_enforces_ownership_and_role(tmp_path, monkeypatch):
    """Workspace and library source routes reject cross-student and student callers."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    library_source = WorkspaceService(student_store).upload_sources(
        notebook_id, [("lecture.txt", b"Evidence", "text/plain")]
    )[0]
    other_student_id = _seed_student_activity(
        bootstrap, sub="student-b", now=datetime.now(timezone.utc), messages=1
    )
    other_notebook_id = StudentStore(
        Path(bootstrap.path), identifier="cognito:student-b"
    ).list_threads()[0]["id"]
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    professor_token = oidc.add("prof")
    student_token = oidc.add("student-a")
    professor_cookies = {settings.cognito_id_token_cookie_name: professor_token}
    student_cookies = {settings.cognito_id_token_cookie_name: student_token}
    workspace_url = (
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/workspace"
    )
    source_url = (
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}"
        f"/sources/{library_source['id']}"
    )
    assert client.get(workspace_url, cookies=student_cookies).status_code == 403
    assert client.get(source_url, cookies=student_cookies).status_code == 403
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{other_notebook_id}/workspace",
        cookies=professor_cookies,
    ).status_code == 404
    assert client.get(
        f"/api/v1/professor/students/{other_student_id}/conversations/{notebook_id}/workspace",
        cookies=professor_cookies,
    ).status_code == 404
    source_response = client.get(source_url, cookies=professor_cookies)
    assert source_response.status_code == 200
    assert source_response.content
    attachment = WorkspaceService(student_store).upload_attachments(
        notebook_id, [("private.txt", b"private", "text/plain")]
    )[0]
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources/{attachment['id']}",
        cookies=professor_cookies,
    ).status_code == 404


def test_student_roster_sql_is_dsql_portable():
    """Roster SQL must not use SQLite-only NOT-integer predicates."""
    from backend.persistence.dsql_connection import adapt_sqlite_sql
    from backend.professor_analytics.repository import _STUDENT_ROSTER_SQL

    sql = _STUDENT_ROSTER_SQL.lower()
    assert "not message_is_error" not in sql
    assert "not am.message_is_error" not in sql
    assert "coalesce(message_is_error, 0) = 0" in sql
    adapted = adapt_sqlite_sql(_STUDENT_ROSTER_SQL)
    assert adapted.count("%s") == 0


def test_student_detail_sql_is_dsql_portable():
    """Selected-student SQL must stay parameterized and avoid ORDER BY aliases."""
    from backend.persistence.dsql_connection import adapt_sqlite_sql
    from backend.professor_analytics.repository import (
        _STUDENT_NOTEBOOK_SUMMARIES_SQL,
        _STUDENT_ROSTER_ROW_SQL,
    )

    summaries = _STUDENT_NOTEBOOK_SUMMARIES_SQL.lower()
    assert "order by coalesce(last_active" not in summaries
    assert "not m.is_error" not in summaries
    assert "coalesce(m.is_error, 0) = 0" in summaries
    assert adapt_sqlite_sql(_STUDENT_NOTEBOOK_SUMMARIES_SQL).count("%s") == 1
    assert "where u.id = ?" in _STUDENT_ROSTER_ROW_SQL.lower()
    assert adapt_sqlite_sql(_STUDENT_ROSTER_ROW_SQL).count("%s") == 1


def test_student_roster_projection_is_one_row_per_student(tmp_path):
    """Roster SQL returns compact student aggregates without message bodies."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    rows = ProfessorAnalyticsRepository(bootstrap).load_student_roster()
    assert rows
    for row in rows:
        assert "message_content" not in row
        assert "messages" not in row
    assert sum(1 for row in rows if str(row["user_id"]) == student_id) == 1
    service_rows = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).students().students
    assert len(service_rows) == len(rows)


def test_professor_workspace_chat_reflects_active_branch_revision(tmp_path, monkeypatch):
    """Workspace chat includes revised user turns and drops superseded suffixes."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    original = student_store.get_messages(notebook_id)[0]
    student_store.revise_conversation_from_user_message(
        notebook_id, original["id"], "Revised workspace thought"
    )
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    payload = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/workspace",
        cookies=cookies,
    ).json()
    contents = [message["content"] for message in payload["transcript"]["messages"]]
    assert "Revised workspace thought" in contents
    assert original["content"] not in contents


def test_professor_library_source_rejects_other_notebook_scope(tmp_path, monkeypatch):
    """A library source uploaded to notebook B cannot be read via notebook A."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_a = student_store.list_threads()[0]["id"]
    notebook_b = student_store.create_thread(
        name="Notebook B", model_id="mock", support_mode="critical-thinking"
    )
    library_source = WorkspaceService(student_store).upload_sources(
        notebook_b, [("other.txt", b"scoped", "text/plain")]
    )[0]
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_a}"
        f"/sources/{library_source['id']}",
        cookies=cookies,
    ).status_code == 404


def test_professor_attachment_route_rejects_superseded_only_association(tmp_path, monkeypatch):
    """Attachments referenced only on superseded turns stay unavailable."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    attachment = WorkspaceService(student_store).upload_attachments(
        notebook_id, [("private.txt", b"private", "text/plain")]
    )[0]
    student_store.add_message(
        notebook_id,
        "user",
        "Attached on superseded turn.",
        metadata={"attachments": [attachment]},
    )
    original = student_store.get_messages(notebook_id)[0]
    student_store.revise_conversation_from_user_message(
        notebook_id, original["id"], "Revision without attachment"
    )
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    assert client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}"
        f"/attachments/{attachment['id']}",
        cookies=cookies,
    ).status_code == 404


def test_professor_workspace_includes_virtual_course_source(tmp_path, monkeypatch):
    """Virtual course sources appear in workspace lists and can be opened."""
    from backend.source_library import virtual_course_source_id

    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    object_key = "course/lectureNotes/week1.pdf"
    virtual_id = virtual_course_source_id(object_key)
    virtual_source = {
        "id": virtual_id,
        "title": "Week 1 lecture",
        "kind": "file",
        "mime": "application/pdf",
        "size": 1200,
        "selected": True,
        "path": "/secret/local.pdf",
        "extractedText": "secret",
        "metadata": {
            "virtual_course_source": True,
            "course_material_group": "Lecture Notes",
            "shared_course_object": True,
            "origin": "lecture_notes_folder",
            "locked_source": True,
            "object_key": object_key,
        },
    }

    uploaded = WorkspaceService(student_store).upload_sources(
        notebook_id, [("lecture.txt", b"Evidence", "text/plain")]
    )
    library_sources = uploaded

    def _visible_sources(_store, _notebook_id, *, include_extracted_text=False):
        return [*library_sources, virtual_source]

    monkeypatch.setattr(
        "backend.sources.library.list_visible_sources",
        _visible_sources,
    )
    monkeypatch.setattr(
        "backend.professor_analytics.repository.get_visible_source",
        lambda _store, _notebook_id, source_id, **kwargs: virtual_source
        if source_id == virtual_id
        else next((item for item in library_sources if item["id"] == source_id), None),
    )

    def _read_bytes(source):
        if str(source.get("id")) == virtual_id:
            return b"virtual-bytes"
        from backend.source_library import read_source_bytes as original_read

        return original_read(source)

    monkeypatch.setattr("backend.http.app.read_source_bytes", _read_bytes)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    workspace = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/workspace",
        cookies=cookies,
    )
    assert workspace.status_code == 200
    payload = workspace.json()
    virtual = next(item for item in payload["sources"] if item["id"] == virtual_id)
    assert virtual["group"] == "Lecture Notes"
    assert virtual["locked"] is True
    _assert_no_forbidden_workspace_fields(payload)
    source_response = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources/{virtual_id}",
        cookies=cookies,
    )
    assert source_response.status_code == 200
    assert source_response.content == b"virtual-bytes"


def test_professor_student_store_preserves_pathless_provider(
    tmp_path, monkeypatch
) -> None:
    """Lecturer reads must not force SQLite via Path(None) on DSQL-shaped stores."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    captured: dict[str, object] = {}

    class PathlessAnalyticsStore:
        """Analytics repository view with ``path is None`` like production DSQL."""

        path = None

        def __init__(self, inner: StudentStore) -> None:
            self._inner = inner

        def get_user_by_id(self, user_id: str):
            return self._inner.get_user_by_id(user_id)

    def _create_student_store(*, path=None, identifier="local-student", **kwargs):
        captured["path"] = path
        captured["identifier"] = identifier
        captured["ensure_owner"] = kwargs.get("ensure_owner")
        captured["ensure_user_called"] = False
        store = StudentStore(
            tmp_path / "owner.sqlite3",
            identifier=identifier,
            ensure_owner=bool(kwargs.get("ensure_owner", True)),
        )
        store.path = None

        def _tracked_ensure_user() -> str:
            captured["ensure_user_called"] = True
            raise AssertionError("_ensure_user must not run for lecturer reads")

        store._ensure_user = _tracked_ensure_user  # noqa: SLF001
        return store

    monkeypatch.setattr(
        "backend.professor_analytics.repository.create_student_store",
        _create_student_store,
    )
    repository = ProfessorAnalyticsRepository(PathlessAnalyticsStore(bootstrap))
    store = repository.student_store(student_id)
    assert captured["path"] is None
    assert captured["ensure_owner"] is False
    assert captured["ensure_user_called"] is False
    assert store is not None
    assert getattr(store, "path", "missing") is None
    assert store.owner_id == student_id


def test_professor_workspace_keeps_virtual_course_citations(tmp_path, monkeypatch):
    """Shared Lecture Notes citations stay visible in lecturer workspace chat."""
    from backend.source_library import virtual_course_source_id

    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    object_key = "course/lectureNotes/week1.pdf"
    virtual_id = virtual_course_source_id(object_key)
    virtual_source = {
        "id": virtual_id,
        "title": "Week 1 lecture",
        "kind": "file",
        "mime": "application/pdf",
        "size": 1200,
        "selected": True,
        "metadata": {
            "virtual_course_source": True,
            "course_material_group": "Lecture Notes",
            "shared_course_object": True,
            "origin": "lecture_notes_folder",
            "locked_source": True,
            "object_key": object_key,
        },
    }
    student_store.add_message(
        notebook_id,
        "assistant",
        "Coach cites the lecture.",
        metadata={
            "source_refs": [
                {"id": virtual_id, "label": "S1", "title": "Week 1 lecture"},
                {"id": "random-virtual-looking-id", "label": "S9", "title": "Foreign"},
            ]
        },
    )

    def _visible_sources(_store, _notebook_id, *, include_extracted_text=False):
        return [virtual_source]

    monkeypatch.setattr("backend.sources.library.list_visible_sources", _visible_sources)
    service = ProfessorAnalyticsService(ProfessorAnalyticsRepository(bootstrap))
    workspace = service.notebook_workspace(student_id, notebook_id)
    assert workspace is not None
    coach_messages = [
        message
        for message in workspace.transcript.messages
        if message.get("role") == "assistant"
    ]
    citations = coach_messages[-1]["citations"]
    assert citations == [
        {"id": virtual_id, "label": "S1", "title": "Week 1 lecture"}
    ]


def test_professor_citation_auth_rejects_other_notebook_source(tmp_path):
    """Personal sources from another notebook are not authorized citations."""
    bootstrap, _professor, student_id, _oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_a = student_store.list_threads()[0]["id"]
    notebook_b = student_store.create_thread(
        name="Notebook B", model_id="mock", support_mode="critical-thinking"
    )
    foreign_source = add_text_source(student_store, notebook_b, "Other notebook", "Evidence")
    student_store.add_message(
        notebook_a,
        "assistant",
        "Coach reply",
        metadata={
            "source_refs": [
                {"id": foreign_source["id"], "label": "S2", "title": "Other notebook"}
            ]
        },
    )
    workspace = ProfessorAnalyticsService(
        ProfessorAnalyticsRepository(bootstrap)
    ).notebook_workspace(student_id, notebook_a)
    assert workspace is not None
    citations = workspace.transcript.messages[-1]["citations"]
    assert citations == []


def test_professor_tab_routes_enforce_auth_and_ownership(tmp_path, monkeypatch):
    """New tab-scoped routes reject students, foreign notebooks, and unauthenticated callers."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    other_student_id = _seed_student_activity(
        bootstrap, sub="student-b", now=datetime.now(timezone.utc), messages=1
    )
    other_notebook_id = StudentStore(
        Path(bootstrap.path), identifier="cognito:student-b"
    ).list_threads()[0]["id"]
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    professor_cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    student_cookies = {settings.cognito_id_token_cookie_name: oidc.add("student-a")}
    routes = (
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages",
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources",
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/journey",
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review",
    )
    for route in routes:
        assert client.get(route).status_code == 401
        assert client.get(route, cookies=student_cookies).status_code == 403
        assert client.get(route, cookies=professor_cookies).status_code == 200
        assert client.get(
            route.replace(student_id, other_student_id),
            cookies=professor_cookies,
        ).status_code == 404
        assert client.get(
            route.replace(notebook_id, other_notebook_id),
            cookies=professor_cookies,
        ).status_code == 404


def test_professor_messages_pagination_and_cursor(tmp_path, monkeypatch):
    """Messages endpoint paginates newest-first and rejects malformed cursors."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    for index in range(40):
        student_store.add_message(notebook_id, "user", f"Turn {index}")
    messages = student_store.get_messages(notebook_id)
    last = messages[-1]
    original_content = str(last["content"])
    student_store.revise_conversation_from_user_message(
        notebook_id, last["id"], "Revised last turn"
    )
    assert len(student_store.get_messages(notebook_id)) > 30
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    base = f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages"
    first = client.get(base, cookies=cookies)
    assert first.status_code == 200
    payload = first.json()
    assert len(payload["messages"]) <= 30
    assert payload["next_cursor"]
    assert all("extracted_text" not in message for message in payload["messages"])
    assert all(message["content"] != original_content for message in payload["messages"])
    first_ids = {message["id"] for message in payload["messages"]}
    first_oldest = payload["messages"][0]["created_at"]
    second = client.get(
        base, cookies=cookies, params={"cursor": payload["next_cursor"]}
    )
    assert second.status_code == 200
    older_page = second.json()["messages"]
    assert older_page
    assert not first_ids & {message["id"] for message in older_page}
    assert older_page[-1]["created_at"] <= first_oldest
    assert all(message["content"] != original_content for message in older_page)
    clamped = client.get(base, cookies=cookies, params={"limit": 1_000_000}).json()
    assert len(clamped["messages"]) <= 50
    assert client.get(base, cookies=cookies, params={"cursor": "not-valid"}).status_code == 400


def test_professor_sources_list_has_no_forbidden_fields(tmp_path, monkeypatch):
    """Source list responses remain allow-listed and path-free."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    WorkspaceService(student_store).upload_sources(
        notebook_id, [("lecture.txt", b"Evidence", "text/plain")]
    )
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    response = client.get(
        f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources",
        cookies=cookies,
    )
    assert response.status_code == 200
    _assert_no_forbidden_workspace_fields(response.json())


def test_professor_tab_routes_record_audit_actions(tmp_path, monkeypatch):
    """Tab-scoped reads write attributable audit events."""
    bootstrap, _professor, student_id, oidc = _setup(tmp_path)
    student_store = StudentStore(Path(bootstrap.path), identifier="cognito:student-a")
    notebook_id = student_store.list_threads()[0]["id"]
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    requests = (
        (f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/messages", "professor.transcript"),
        (f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/sources", "professor.sources"),
        (f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/journey", "professor.journey"),
        (f"/api/v1/professor/students/{student_id}/conversations/{notebook_id}/review", "professor.review"),
    )
    for path, _action in requests:
        assert client.get(path, cookies=cookies).status_code == 200
    with bootstrap._connect() as connection:  # noqa: SLF001
        rows = connection.execute(
            "SELECT action FROM research_access_events ORDER BY created_at, id"
        ).fetchall()
    assert [row["action"] for row in rows][-4:] == [action for _, action in requests]


def _assert_home_visit_comparison(value: object) -> None:
    """Reject identity or transcript fields in the Home visit comparison."""
    from backend.professor_analytics.visits import HOME_VISIT_UNIT

    assert isinstance(value, dict)
    assert set(value) == {"unit", "first_visit", "previous_captured_at", "changes"}
    assert value["unit"] == HOME_VISIT_UNIT == "workspace accounts"
    assert isinstance(value["first_visit"], bool)
    assert isinstance(value["changes"], list)


PILOT_SURFACE = {"X-Staff-Surface": "lecturer"}


def test_overview_outside_the_pilot_surface_writes_no_visit(tmp_path, monkeypatch):
    """A Streamlit or direct read returns aggregates and never records a visit."""
    from backend.professor_analytics.visits import home_visit_key

    bootstrap, professor, _student, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}

    # No header (Streamlit's loopback call) and a viewer-supplied value both
    # take the ordinary read; only the trusted edge value below records a visit.
    for headers in ({}, {"X-Staff-Surface": "streamlit"}):
        response = client.get("/api/v1/professor/overview", cookies=cookies, headers=headers)
        assert response.status_code == 200
        assert response.json()["visit_comparison"] is None
        assert response.json()["since_last_visit"] is None
        assert response.json()["populations"] is not None
    assert bootstrap.get_system_metadata(home_visit_key(professor["id"])) is None


def test_home_visit_first_read_has_no_invented_baseline(tmp_path, monkeypatch):
    """A staff member's first Home read reports the current counts only.

    Refresh in the same visit must reuse that visit's boundary rather than
    inventing a previous snapshot from the request that just happened.
    """
    bootstrap, _professor, _student, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}

    response = client.get("/api/v1/professor/overview", cookies=cookies, headers=PILOT_SURFACE)
    assert response.status_code == 200
    comparison = response.json()["visit_comparison"]
    _assert_home_visit_comparison(comparison)
    assert comparison["first_visit"] is True
    assert comparison["previous_captured_at"] is None
    assert comparison["changes"] == []

    refreshed = client.get("/api/v1/professor/overview", cookies=cookies, headers=PILOT_SURFACE)
    assert refreshed.status_code == 200
    assert refreshed.json()["visit_comparison"] == comparison

    restarted = TestClient(create_app(bootstrap, oidc_client=oidc))
    after_restart = restarted.get(
        "/api/v1/professor/overview", cookies=cookies, headers=PILOT_SURFACE
    )
    assert after_restart.status_code == 200
    assert after_restart.json()["visit_comparison"] == comparison


def test_home_visit_compares_with_previous_visit_already_on_record(tmp_path, monkeypatch):
    """A returning staff read reports exact account-count deltas, not transitions."""
    from backend.professor_analytics.visits import home_visit_key

    bootstrap, professor, _student, oidc = _setup(tmp_path)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}

    first = client.get(
        "/api/v1/professor/overview", cookies=cookies, headers=PILOT_SURFACE
    ).json()
    assert first["visit_comparison"]["first_visit"] is True
    recorded = {row["stage"]: row["count"] for row in first["stage_distribution"]}

    # The store says the previous visit ended two days ago. Backdating the
    # persisted boundary is fixture setup, not a client-supplied time.
    key = home_visit_key(professor["id"])
    stored = bootstrap.get_system_metadata(key)
    assert stored is not None
    previous_seen = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    bootstrap.set_system_metadata(key, {**stored, "last_seen_at": previous_seen})
    _seed_student_activity(bootstrap, sub="student-b", now=datetime.now(timezone.utc), messages=1)

    response = client.get(
        "/api/v1/professor/overview", cookies=cookies, headers=PILOT_SURFACE
    )
    assert response.status_code == 200
    body = response.json()
    comparison = body["visit_comparison"]
    _assert_home_visit_comparison(comparison)
    assert comparison["first_visit"] is False
    assert comparison["previous_captured_at"] == previous_seen

    now_counts = {row["stage"]: row["count"] for row in body["stage_distribution"]}
    assert now_counts["Problem identification"] == recorded["Problem identification"] + 1
    assert [(row["stage"], row["previous"], row["current"], row["delta"]) for row in comparison["changes"]] == [
        (
            stage,
            recorded[stage],
            now_counts[stage],
            now_counts[stage] - recorded[stage],
        )
        for stage in now_counts
    ]
    # Same unit on both sides: workspace accounts, so the rows still sum to
    # the roster size rather than to a project or notebook count.
    assert sum(row["current"] for row in comparison["changes"]) == body["students"]


def test_home_visit_baseline_is_scoped_to_the_staff_account(tmp_path, monkeypatch):
    """One staff member's visit history never becomes another's baseline."""
    bootstrap, professor, _student, oidc = _setup(tmp_path)
    other = _seed_user(bootstrap, "prof-two", "lecturer")
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(bootstrap, oidc_client=oidc))

    first_cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof")}
    assert client.get(
        "/api/v1/professor/overview", cookies=first_cookies, headers=PILOT_SURFACE
    ).json()["visit_comparison"]["first_visit"] is True

    from backend.professor_analytics.visits import home_visit_key

    assert bootstrap.get_system_metadata(home_visit_key(professor["id"])) is not None
    assert bootstrap.get_system_metadata(home_visit_key(other["id"])) is None

    second_cookies = {settings.cognito_id_token_cookie_name: oidc.add("prof-two")}
    other_response = client.get(
        "/api/v1/professor/overview", cookies=second_cookies, headers=PILOT_SURFACE
    )
    assert other_response.status_code == 200
    assert other_response.json()["visit_comparison"]["first_visit"] is True
    assert bootstrap.get_system_metadata(home_visit_key(other["id"])) is not None


def _seed_project_notebook(
    store: StudentStore,
    *,
    identifier: str,
    name: str,
    created_at: str,
    intent: str | None = None,
) -> str:
    """Create one owned notebook with a single saved student turn."""
    owner_store = StudentStore(Path(store.path), identifier=identifier)
    thread = owner_store.create_thread(
        name=name, model_id="mock", support_mode="critical-thinking"
    )
    owner_store.add_message(
        thread,
        "user",
        f"Idea for {name}",
        metadata=({"interaction_intent": intent} if intent else None),
    )
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        connection.execute(
            "UPDATE messages SET created_at=? WHERE notebook_id=?",
            (created_at, thread),
        )
    return thread


def test_student_project_counts_and_projects_owner_filter_agree(tmp_path, monkeypatch):
    """Roster counts, owner identity and the filtered project page are one contract."""
    store = StudentStore(tmp_path / "drilldown.sqlite3", identifier="local-student")
    _seed_user(store, "drilldown-prof", "lecturer")
    student_a = _seed_user(store, "project-student-a", "student")
    student_b = _seed_user(store, "project-student-b", "student")
    student_c = _seed_user(store, "project-student-c", "student")
    owner_id, guest_secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    guest_identifier = str(guest["identifier"])
    assert guest_identifier.startswith("guest:")

    _seed_project_notebook(store, identifier=student_a["identifier"],
                           name="A first project", created_at="2026-03-01T02:00:00+00:00")
    second_project = _seed_project_notebook(
        store, identifier=student_a["identifier"],
        name="A second project", created_at="2026-03-05T02:00:00+00:00")
    _seed_project_notebook(store, identifier=student_a["identifier"],
                           name="A lecture question", created_at="2026-03-09T02:00:00+00:00",
                           intent="lecture_help")
    _seed_project_notebook(store, identifier=student_b["identifier"],
                           name="B project", created_at="2026-03-07T02:00:00+00:00")
    _seed_project_notebook(store, identifier=student_c["identifier"],
                           name="C lecture question", created_at="2026-03-08T02:00:00+00:00",
                           intent="lecture_help")
    _seed_project_notebook(store, identifier=guest_identifier,
                           name="Guest project", created_at="2026-03-03T02:00:00+00:00")

    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("drilldown-prof")}
    guest_public = guest_public_id(owner_id)

    roster_response = client.get("/api/v1/professor/students", cookies=cookies)
    assert roster_response.status_code == 200
    roster = {row["id"]: row for row in roster_response.json()["students"]}
    assert roster[student_a["id"]]["owner_type"] == "student"
    assert roster[student_a["id"]]["project_count"] == 2
    assert roster[student_b["id"]]["project_count"] == 1
    assert roster[student_c["id"]]["project_count"] == 0
    assert roster[guest_public]["owner_type"] == "guest"
    assert roster[guest_public]["project_count"] == 1
    assert all("project_count" in row and "owner_type" in row for row in roster.values())

    filtered = client.get(
        "/api/v1/professor/projects",
        params={"owner_id": student_a["id"], "page_size": 1},
        cookies=cookies,
    )
    assert filtered.status_code == 200
    body = filtered.json()
    assert body["total"] == roster[student_a["id"]]["project_count"] == 2
    assert body["page"] == 1
    assert body["page_count"] == 2
    assert len(body["rows"]) == 1
    assert body["rows"][0]["notebook_id"] == second_project
    assert body["rows"][0]["title"] == "A second project"
    assert body["rows"][0]["owner_name"] == student_a["display_name"]
    assert body["rows"][0]["owner_type"] == "student"
    assert body["rows"][0]["owner_student_id"] == student_a["id"]

    guest_page = client.get(
        "/api/v1/professor/projects",
        params={"owner_id": guest_public},
        cookies=cookies,
    )
    assert guest_page.status_code == 200
    guest_body = guest_page.json()
    assert guest_body["total"] == 1
    assert guest_body["rows"][0]["owner_type"] == "guest"
    assert guest_body["rows"][0]["owner_name"].startswith("Guest ")
    for text in (guest_page.text, filtered.text):
        assert guest_identifier not in text
        assert guest_secret not in text
    assert owner_id not in guest_page.text

    unknown = client.get(
        "/api/v1/professor/projects",
        params={"owner_id": "unknown-owner"},
        cookies=cookies,
    )
    assert unknown.status_code == 200
    assert unknown.json() == {
        "rows": [],
        "total": 0,
        "page": 1,
        "page_size": 25,
        "page_count": 1,
    }

    unfiltered = client.get("/api/v1/professor/projects", cookies=cookies)
    assert unfiltered.status_code == 200
    assert unfiltered.json()["total"] == 4

    with store._connect() as connection:  # noqa: SLF001 - audit assertion
        audits = connection.execute(
            "SELECT filters_text FROM research_access_events "
            "WHERE action='professor.projects' ORDER BY created_at, id"
        ).fetchall()
    assert audits
    assert any(guest_public in (row["filters_text"] or "") for row in audits)
    for row in audits:
        assert guest_identifier not in (row["filters_text"] or "")
        assert guest_secret not in (row["filters_text"] or "")

    student_cookies = {settings.cognito_id_token_cookie_name: oidc.add("project-student-a")}
    for path in ("/api/v1/professor/projects", "/api/v1/professor/students"):
        assert client.get(path).status_code == 401
        assert client.get(path, cookies=student_cookies).status_code == 403


def test_home_project_population_matches_projects_and_keeps_people_counts(tmp_path, monkeypatch):
    """Home's saved project total is the Projects total; guests are not people."""
    store = StudentStore(tmp_path / "home-populations.sqlite3", identifier="local-student")
    _seed_user(store, "home-prof", "lecturer")
    student = _seed_user(store, "home-student", "student")
    _seed_user(store, "home-quiet-student", "student")
    owner_id, _secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    _seed_project_notebook(store, identifier=student["identifier"],
                           name="Home project", created_at="2026-03-05T02:00:00+00:00")
    _seed_project_notebook(store, identifier=str(guest["identifier"]),
                           name="Home guest project", created_at="2026-03-06T02:00:00+00:00")

    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("home-prof")}

    overview = client.get("/api/v1/professor/overview", cookies=cookies)
    assert overview.status_code == 200
    populations = overview.json()["populations"]
    projects_total = client.get("/api/v1/professor/projects", cookies=cookies).json()["total"]
    assert projects_total == 2
    assert populations["saved_project_notebooks"] == projects_total
    assert populations["registered_accounts"] == 2
    assert populations["guest_workspaces"] == 1
    coverage = populations["coverage"].lower()
    assert "guest" in coverage and "not a total" in coverage and "unknown" in coverage


def test_raw_guest_owner_filter_never_reaches_the_audit_row(tmp_path, monkeypatch):
    """A raw guest identifier, internal id, cookie secret or malformed id is dropped."""
    store = StudentStore(tmp_path / "audit-filter.sqlite3", identifier="local-student")
    _seed_user(store, "audit-prof", "lecturer")
    registered = _seed_user(store, "audit-student", "student")
    owner_id, secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    raw_identifier = str(guest["identifier"])
    assert raw_identifier.startswith("guest:")

    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("audit-prof")}

    for raw in (raw_identifier, owner_id, secret, "Guest ABCDEF123456", "not-an-identity"):
        response = client.get(
            "/api/v1/professor/projects", params={"owner_id": raw}, cookies=cookies
        )
        assert response.status_code == 200
        assert response.json()["total"] == 0

    # A public registered identity is still attributable in the audit.
    assert client.get(
        "/api/v1/professor/projects",
        params={"owner_id": registered["id"]},
        cookies=cookies,
    ).status_code == 200

    with store._connect() as connection:  # noqa: SLF001 - audit assertion
        rows = connection.execute(
            "SELECT filters_text FROM research_access_events "
            "WHERE action='professor.projects' ORDER BY created_at, id"
        ).fetchall()
    assert len(rows) == 6
    recorded = [json.loads(row["filters_text"] or "{}")["owner_id"] for row in rows]
    assert recorded.count(None) == 5
    assert registered["id"] in recorded
    for row in rows:
        filters_text = row["filters_text"] or ""
        assert raw_identifier not in filters_text
        assert owner_id not in filters_text
        assert secret not in filters_text


def _seed_catalog_thread(
    store: StudentStore,
    *,
    identifier: str,
    name: str,
    kind: str = "chat",
    parent: str | None = None,
    learner_turns: int = 1,
    coach_turns: int = 1,
    learner_text: str = "Learner idea",
    coach_text: str = "Coach reply",
    intent: str | None = None,
    stamp: str | None = "2026-03-10T02:00:00+00:00",
    stage: str | None = None,
) -> str:
    """Create one owned reader notebook, chat or unmarked legacy conversation.

    ``kind`` is ``notebook`` (reader folder), ``chat`` (quick chat, optionally
    under ``parent``) or ``legacy`` (no stored marker at all). Only counts and
    timestamps are deterministic; content strings are synthetic.
    """
    owner_store = StudentStore(Path(store.path), identifier=identifier)
    if kind == "notebook":
        thread = owner_store.create_thread(
            name=name, model_id="mock", support_mode="critical-thinking",
            reader_notebook=True,
        )
    elif kind == "legacy":
        thread = owner_store.create_thread(
            name=name, model_id="mock", support_mode="critical-thinking",
        )
    else:
        thread = owner_store.create_thread(
            name=name, model_id="mock", support_mode="critical-thinking",
            quick_chat=True, parent_notebook_id=parent,
        )
    for index in range(learner_turns):
        owner_store.add_message(
            thread,
            "user",
            f"{learner_text} {index + 1}",
            metadata=({"interaction_intent": intent} if intent else None),
        )
    for index in range(coach_turns):
        owner_store.add_message(thread, "assistant", f"{coach_text} {index + 1}")
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        if stamp is not None:
            connection.execute(
                "UPDATE messages SET created_at=? WHERE notebook_id=?", (stamp, thread)
            )
        if stage is not None:
            connection.execute(
                "UPDATE notebooks SET current_stage=? WHERE id=?", (stage, thread)
            )
    return thread


def _lecturer_client(store: StudentStore, monkeypatch, sub: str) -> tuple[TestClient, dict]:
    """Return a staff test client and its cookie jar over the seeded store."""
    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    return client, {settings.cognito_id_token_cookie_name: oidc.add(sub)}


def test_professor_chat_catalog_uses_active_rows_and_guest_identity(tmp_path, monkeypatch):
    """Catalog rows classify persisted threads, not drafts, internals or text."""
    store = StudentStore(tmp_path / "chat-catalog.sqlite3", identifier="local-student")
    _seed_user(store, "catalog-prof", "lecturer")
    student = _seed_user(store, "catalog-student", "student")
    owner_id, guest_secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    guest_identifier = str(guest["identifier"])

    notebook = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Field notes", kind="notebook",
        stamp="2026-03-05T02:00:00+00:00", stage="concept_generation",
    )
    child = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Bus route", kind="chat",
        parent=notebook, stamp="2026-03-08T02:00:00+00:00", stage="ideation",
    )
    # Coach-only linked draft: saved activity, but no learner prompt.
    _seed_catalog_thread(
        store, identifier=student["identifier"], name="Coach only draft", kind="chat",
        parent=notebook, learner_turns=0, coach_turns=2,
        stamp="2026-03-09T02:00:00+00:00",
    )
    # Unmarked legacy conversation with no readable stage.
    legacy = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Loose thought", kind="legacy",
        stamp="2026-03-06T02:00:00+00:00", stage="",
    )
    # A general lecture question with a learner prompt and no reply is selectable.
    lecture_help = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Lecture question", kind="chat",
        coach_turns=0, intent="lecture_help", stamp="2026-03-04T02:00:00+00:00",
    )
    # Only learner prompt is superseded: not on the active branch any more.
    superseded = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Revised away", kind="chat",
        learner_turns=1, coach_turns=0, stamp="2026-03-07T02:00:00+00:00",
    )
    with store._connect() as connection:  # noqa: SLF001 - persisted revision state
        connection.execute(
            "UPDATE messages SET superseded_at_revision=1 WHERE notebook_id=?",
            (superseded,),
        )
        connection.execute(
            "UPDATE notebooks SET conversation_revision=1 WHERE id=?", (superseded,)
        )
    # Internal idempotency record is not a learner prompt.
    internal = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Internal receipt", kind="chat",
        learner_turns=0, coach_turns=0, stamp=None,
    )
    StudentStore(Path(store.path), identifier=student["identifier"]).add_message(
        internal, "user", "Internal event", metadata={"_internal_type": "coach_idempotency"}
    )
    guest_chat = _seed_catalog_thread(
        store, identifier=guest_identifier, name="Guest scratch", kind="chat",
        stamp="2026-03-10T02:00:00+00:00",
    )

    client, cookies = _lecturer_client(store, monkeypatch, "catalog-prof")
    response = client.get("/api/v1/professor/chat-catalog", cookies=cookies)
    assert response.status_code == 200
    body = response.json()
    rows = {row["id"]: row for row in body["rows"]}
    assert body["total"] == 4
    assert body["page"] == 1 and body["page_size"] == 25 and body["page_count"] == 1
    assert set(rows) == {notebook, legacy, lecture_help, guest_chat}
    assert rows[notebook]["kind"] == "notebook"
    assert rows[notebook]["chat_count"] == 2
    assert rows[notebook]["title"] == "Field notes"
    assert rows[notebook]["owner_id"] == student["id"]
    assert rows[notebook]["owner_type"] == "student"
    assert rows[notebook]["current_stage"] is None
    assert rows[legacy]["kind"] == "standalone"
    assert rows[legacy]["chat_count"] == 1
    assert rows[legacy]["current_stage"] is None  # missing stage is not "Unknown"
    assert rows[lecture_help]["kind"] == "standalone"
    assert rows[lecture_help]["chat_count"] == 1
    assert rows[guest_chat]["kind"] == "standalone"
    assert rows[guest_chat]["owner_id"] == guest_public_id(owner_id)
    assert rows[guest_chat]["owner_type"] == "guest"
    assert rows[guest_chat]["owner_name"].startswith("Guest ")

    children = client.get(
        f"/api/v1/professor/students/{student['id']}/notebooks/{notebook}/chats",
        cookies=cookies,
    )
    assert children.status_code == 200
    child_rows = children.json()["rows"]
    assert [row["id"] for row in child_rows] == [child, notebook]
    assert [row["title"] for row in child_rows] == ["Bus route", "Original chat"]
    assert [row["current_stage"] for row in child_rows] == ["Ideation", "Concept generation"]
    assert [row["is_original"] for row in child_rows] == [False, True]

    loader_rows = ProfessorAnalyticsRepository(store).load_chat_catalog_rows()
    assert len(loader_rows) == 8
    for row in loader_rows:
        assert "message_content" not in row
        assert "notebook_settings_text" in row  # classification input only

    serialized = response.text + children.text
    for forbidden in (
        "Learner idea", "Coach reply", "Internal event", "reader_notebook",
        "quick_chat", "reader_parent_notebook_id", "selected_model", "support_mode",
        guest_identifier, guest_secret, owner_id, "Revised away", "Coach only draft",
    ):
        assert forbidden not in serialized, forbidden


def test_professor_roster_chat_count_matches_catalog(tmp_path, monkeypatch):
    """Roster chat_count equals that owner's catalog chats, with real zeros."""
    store = StudentStore(tmp_path / "catalog-counts.sqlite3", identifier="local-student")
    _seed_user(store, "counts-prof", "lecturer")
    student_a = _seed_user(store, "counts-student-a", "student")
    student_b = _seed_user(store, "counts-student-b", "student")
    student_a2 = _seed_user(store, "counts-student-a2", "student")
    owner_id, _secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    with store._connect() as connection:  # noqa: SLF001 - duplicate display names
        connection.execute(
            "UPDATE users SET display_name='Ada Lovelace' WHERE id IN (?, ?)",
            (student_a["id"], student_a2["id"]),
        )

    notebook = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Counted notebook",
        kind="notebook", stamp="2026-03-05T02:00:00+00:00",
    )
    child = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Counted child", kind="chat",
        parent=notebook, stamp="2026-03-06T02:00:00+00:00",
    )
    # A real empty notebook is a visible folder with no selectable chat.
    empty = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Empty notebook",
        kind="notebook", learner_turns=0, coach_turns=0, stamp=None,
    )
    a2_chat = _seed_catalog_thread(
        store, identifier=student_a2["identifier"], name="Same name other owner",
        kind="chat", stamp="2026-03-07T02:00:00+00:00",
    )
    guest_chat = _seed_catalog_thread(
        store, identifier=str(guest["identifier"]), name="Guest chat", kind="chat",
        stamp="2026-03-08T02:00:00+00:00",
    )

    client, cookies = _lecturer_client(store, monkeypatch, "counts-prof")
    roster_response = client.get("/api/v1/professor/students", cookies=cookies)
    assert roster_response.status_code == 200
    roster = {row["id"]: row for row in roster_response.json()["students"]}
    guest_public = guest_public_id(owner_id)
    assert roster[student_a["id"]]["chat_count"] == 2
    assert roster[student_b["id"]]["chat_count"] == 0
    assert roster[student_a2["id"]]["chat_count"] == 1
    assert roster[guest_public]["chat_count"] == 1
    assert all("chat_count" in row and "project_count" in row for row in roster.values())

    def catalog_chats(owner_public_id: str) -> int:
        page = client.get(
            "/api/v1/professor/chat-catalog",
            params={"owner_id": owner_public_id},
            cookies=cookies,
        )
        assert page.status_code == 200
        payload = page.json()
        assert all(row["owner_id"] == owner_public_id for row in payload["rows"])
        return sum(row["chat_count"] for row in payload["rows"])

    assert catalog_chats(student_a["id"]) == roster[student_a["id"]]["chat_count"] == 2
    assert catalog_chats(student_b["id"]) == roster[student_b["id"]]["chat_count"] == 0
    assert catalog_chats(student_a2["id"]) == roster[student_a2["id"]]["chat_count"] == 1
    assert catalog_chats(guest_public) == roster[guest_public]["chat_count"] == 1

    # Duplicate display names are not identity matches.
    filtered = client.get(
        "/api/v1/professor/chat-catalog",
        params={"owner_id": student_a["id"]},
        cookies=cookies,
    ).json()
    assert [row["id"] for row in filtered["rows"]] == [notebook, empty]
    assert a2_chat not in {row["id"] for row in filtered["rows"]}
    assert all(row["owner_id"] == student_a["id"] for row in filtered["rows"])
    by_name = client.get(
        "/api/v1/professor/chat-catalog",
        params={"owner_id": "Ada Lovelace"},
        cookies=cookies,
    )
    assert by_name.status_code == 200
    assert by_name.json()["total"] == 0

    # The folder expansion is the same count and exposes the child once.
    children = client.get(
        f"/api/v1/professor/students/{student_a['id']}/notebooks/{notebook}/chats",
        cookies=cookies,
    ).json()
    assert children["total"] == sum(
        row["chat_count"] for row in filtered["rows"] if row["id"] == notebook
    ) == 2
    assert [row["id"] for row in children["rows"]] == [child, notebook]
    empty_children = client.get(
        f"/api/v1/professor/students/{student_a['id']}/notebooks/{empty}/chats",
        cookies=cookies,
    ).json()
    assert empty_children["total"] == 0 and empty_children["rows"] == []
    assert guest_chat not in {row["id"] for row in children["rows"]}


def _seed_stage_review(
    store: StudentStore, *, identifier: str, thread: str, summary: str
) -> None:
    """Persist one completed stage-review checkpoint with safe lecturer copy."""
    owner_store = StudentStore(Path(store.path), identifier=identifier)
    owner_store.update_thread(
        thread,
        metadata={
            JOURNEY_STAGE_REVIEWS_KEY: {
                "jobs": {"problem_identification": {"status": "complete"}},
                "reviews": {
                    "problem_identification": {
                        "stage": "problem_identification",
                        "summary": summary,
                        "strengths": ["Saved strength"],
                        "areas_to_revisit": ["Saved gap"],
                        "reasoning_progress": "Saved progress",
                        "facione_scores": {"analysis": 3},
                        "conversation_revision": 1,
                    }
                },
            }
        },
    )


def test_professor_chat_catalog_filters_and_pages_groups(tmp_path, monkeypatch):
    """Owner filter and child-title search run before paging; duplicates differ."""
    store = StudentStore(tmp_path / "catalog-filters.sqlite3", identifier="local-student")
    _seed_user(store, "filters-prof", "lecturer")
    student_a = _seed_user(store, "filters-ada-a", "student")
    student_a2 = _seed_user(store, "filters-ada-b", "student")
    with store._connect() as connection:  # noqa: SLF001 - duplicate display names
        connection.execute(
            "UPDATE users SET display_name='Ada Lovelace' WHERE id IN (?, ?)",
            (student_a["id"], student_a2["id"]),
        )

    bus_stop = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Bus stop", kind="notebook",
        stamp="2026-03-05T02:00:00+00:00",
    )
    bus_route = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Bus route", kind="chat",
        parent=bus_stop, stamp="2026-03-06T02:00:00+00:00",
    )
    clinic = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Clinic queue", kind="notebook",
        stamp="2026-03-07T02:00:00+00:00",
    )
    empty = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Empty place", kind="notebook",
        learner_turns=0, coach_turns=0, stamp=None,
    )
    other_chat = _seed_catalog_thread(
        store, identifier=student_a2["identifier"], name="Bus lane", kind="chat",
        stamp="2026-03-08T02:00:00+00:00",
    )
    owner_id, guest_secret = store.create_guest_session()
    guest = store.get_user_by_id(owner_id) or {}
    guest_chat = _seed_catalog_thread(
        store, identifier=str(guest["identifier"]), name="Guest bus chat", kind="chat",
        stamp="2026-03-09T02:00:00+00:00",
    )

    client, cookies = _lecturer_client(store, monkeypatch, "filters-prof")
    base = "/api/v1/professor/chat-catalog"

    def get(**params):
        response = client.get(base, params=params, cookies=cookies)
        assert response.status_code == 200, params
        assert response.headers["cache-control"] == "no-store"
        return response.json()

    assert get()["total"] == 5
    by_child_title = get(search="bus route")
    assert by_child_title["total"] == 1
    assert by_child_title["rows"][0]["id"] == bus_stop
    # A matching folder keeps all of its children when expanded.
    children = client.get(
        f"/api/v1/professor/students/{student_a['id']}/notebooks/{bus_stop}/chats",
        cookies=cookies,
    ).json()
    assert {row["id"] for row in children["rows"]} == {bus_stop, bus_route}
    by_title = get(search="bus")
    assert {row["id"] for row in by_title["rows"]} == {bus_stop, other_chat, guest_chat}
    combined = get(search="bus", owner_id=student_a["id"])
    assert [row["id"] for row in combined["rows"]] == [bus_stop]
    assert combined["total"] == 1

    first = get(owner_id=student_a["id"], page=1, page_size=1)
    assert first["total"] == 3
    assert first["page_count"] == 3
    assert [row["id"] for row in first["rows"]] == [clinic]
    assert get(owner_id=student_a["id"], page=2, page_size=1)["rows"][0]["id"] == bus_stop
    assert get(owner_id=student_a["id"], page=3, page_size=1)["rows"][0]["id"] == empty
    clamped = get(owner_id=student_a["id"], page=99, page_size=1)
    assert clamped["page"] == 3 and clamped["page_count"] == 3
    assert clamped["rows"][0]["id"] == empty
    normalized = get(owner_id=student_a["id"], page=0, page_size=1000)
    assert normalized["page"] == 1
    assert normalized["page_size"] == 50
    missing = get(owner_id="unknown-owner")
    assert missing == {
        "rows": [], "total": 0, "page": 1, "page_size": 25, "page_count": 1,
    }
    # Duplicate display names are not identity matches.
    assert get(owner_id="Ada Lovelace")["total"] == 0
    a2_page = get(owner_id=student_a2["id"])
    assert [row["id"] for row in a2_page["rows"]] == [other_chat]

    # A raw guest identifier or internal owner id never matches or gets audited.
    raw_identifier = str(guest["identifier"])
    for raw in (raw_identifier, owner_id, guest_secret):
        response = client.get(base, params={"owner_id": raw}, cookies=cookies)
        assert response.status_code == 200
        assert response.json()["total"] == 0
        assert raw not in response.text
    guest_public = guest_public_id(owner_id)
    guest_page = get(owner_id=guest_public)
    assert [row["id"] for row in guest_page["rows"]] == [guest_chat]

    with store._connect() as connection:  # noqa: SLF001 - audit assertion
        audits = connection.execute(
            "SELECT filters_text FROM research_access_events "
            "WHERE action='professor.chat_catalog' ORDER BY created_at, id"
        ).fetchall()
    recorded = [json.loads(row["filters_text"] or "{}")["owner_id"] for row in audits]
    assert None in recorded
    assert student_a["id"] in recorded and student_a2["id"] in recorded
    assert guest_public in recorded
    for row in audits:
        filters_text = row["filters_text"] or ""
        assert raw_identifier not in filters_text
        assert owner_id not in filters_text
        assert guest_secret not in filters_text


def test_professor_notebook_chats_checks_owner_and_pages_children(
    tmp_path, monkeypatch
):
    """Children load lazily by immutable folder ID and fail closed otherwise."""
    store = StudentStore(tmp_path / "catalog-children.sqlite3", identifier="local-student")
    _seed_user(store, "children-prof", "lecturer")
    student_a = _seed_user(store, "children-a", "student")
    student_b = _seed_user(store, "children-b", "student")
    notebook = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Bus stop", kind="notebook",
        stamp="2026-03-01T02:00:00+00:00",
    )
    first = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Alpha seat", kind="chat",
        parent=notebook, stamp="2026-03-02T02:00:00+00:00",
    )
    second = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Beta shelter", kind="chat",
        parent=notebook, stamp="2026-03-03T02:00:00+00:00",
    )
    third = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Gamma timetable", kind="chat",
        parent=notebook, stamp="2026-03-04T02:00:00+00:00",
    )
    standalone = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Loose chat", kind="chat",
        stamp="2026-03-05T02:00:00+00:00",
    )
    foreign_notebook = _seed_catalog_thread(
        store, identifier=student_b["identifier"], name="Foreign folder", kind="notebook",
        stamp="2026-03-06T02:00:00+00:00",
    )
    other_folder = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Other folder", kind="notebook",
        stamp="2026-03-07T02:00:00+00:00",
    )
    other_child = _seed_catalog_thread(
        store, identifier=student_a["identifier"], name="Other child", kind="chat",
        parent=other_folder, stamp="2026-03-08T02:00:00+00:00",
    )

    client, cookies = _lecturer_client(store, monkeypatch, "children-prof")

    def children(student_id: str, folder_id: str, **params):
        return client.get(
            f"/api/v1/professor/students/{student_id}/notebooks/{folder_id}/chats",
            params=params,
            cookies=cookies,
        )

    page_one = children(student_a["id"], notebook, page_size=2)
    assert page_one.status_code == 200
    assert page_one.headers["cache-control"] == "no-store"
    payload = page_one.json()
    assert payload["total"] == 4  # three linked chats plus Original chat
    assert payload["page_count"] == 2
    assert [row["id"] for row in payload["rows"]] == [third, second]
    page_two = children(student_a["id"], notebook, page=2, page_size=2).json()
    assert [row["id"] for row in page_two["rows"]] == [first, notebook]
    assert page_two["rows"][-1]["is_original"] is True
    assert [row["is_original"] for row in page_two["rows"]] == [False, True]
    assert children(student_a["id"], notebook, page=99, page_size=2).json()["page"] == 2
    assert other_child not in {row["id"] for row in payload["rows"]}

    for student_id, folder_id in (
        (student_a["id"], standalone),        # a chat is not a folder
        (student_a["id"], "missing-folder"),  # unknown ID
        (student_a["id"], foreign_notebook),  # another owner's folder
        (student_b["id"], notebook),          # another owner asking for A's folder
        ("unknown-public-id", notebook),
    ):
        response = children(student_id, folder_id)
        assert response.status_code == 404, (student_id, folder_id)
        assert response.headers["cache-control"] == "no-store"
        assert "detail" in response.json()
    assert children(student_b["id"], foreign_notebook).status_code == 200
    # Another folder of the same owner is a legitimate, separately scoped read.
    other_page = children(student_a["id"], other_folder).json()
    assert {row["id"] for row in other_page["rows"]} == {other_folder, other_child}

    with store._connect() as connection:  # noqa: SLF001 - audit assertion
        audits = connection.execute(
            "SELECT action, target_user_id, notebook_id, metadata_text "
            "FROM research_access_events WHERE action='professor.notebook_chats' "
            "ORDER BY created_at, id"
        ).fetchall()
    assert [row["notebook_id"] for row in audits[:2]] == [notebook, notebook]
    assert all(row["target_user_id"] == student_a["id"] for row in audits[:2])
    assert all("Alpha seat" not in (row["metadata_text"] or "") for row in audits)


def test_professor_chat_catalog_denies_nonstaff_and_fails_closed_on_audit_error(
    tmp_path, monkeypatch
):
    """Only staff read the catalog, and an audit failure never returns data."""
    store = StudentStore(tmp_path / "catalog-auth.sqlite3", identifier="local-student")
    _seed_user(store, "catalog-lecturer", "lecturer")
    _seed_user(store, "catalog-admin", "admin")
    student = _seed_user(store, "catalog-caller-student", "student")
    notebook = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Auth folder", kind="notebook",
    )
    owner_id, guest_secret = store.create_guest_session()

    oidc = FakeOIDC(store)
    monkeypatch.setattr(settings, "auth_cookie_secure", False)
    client = TestClient(create_app(store, oidc_client=oidc))
    student_cookies = {settings.cognito_id_token_cookie_name: oidc.add("catalog-caller-student")}
    guest_cookies = {settings.guest_session_cookie_name: guest_secret}
    base = "/api/v1/professor/chat-catalog"

    anonymous = client.get(base)
    assert anonymous.status_code == 401
    assert anonymous.headers["cache-control"] == "no-store"
    assert "Auth folder" not in anonymous.text
    for cookies in (student_cookies, guest_cookies):
        denied = client.get(base, cookies=cookies)
        assert denied.status_code in {401, 403}
        if denied.status_code == 403:
            assert denied.json() == {"detail": "Professor access required"}
        else:
            assert denied.json() == {"detail": "Not authenticated"}
        assert denied.headers["cache-control"] == "no-store"
        assert "Auth folder" not in denied.text
    for sub in ("catalog-lecturer", "catalog-admin"):
        allowed = client.get(
            base, cookies={settings.cognito_id_token_cookie_name: oidc.add(sub)}
        )
        assert allowed.status_code == 200
        assert allowed.headers["cache-control"] == "no-store"

    def fail_audit(_value):
        raise RuntimeError("audit database unavailable")

    def forbidden_read(*_args, **_kwargs):
        raise AssertionError("catalog read occurred before its audit")

    monkeypatch.setattr(StudentStore, "record_research_access_event", fail_audit)
    monkeypatch.setattr(ProfessorAnalyticsRepository, "load_chat_catalog_rows", forbidden_read)
    cookies = {settings.cognito_id_token_cookie_name: oidc.add("catalog-lecturer")}
    for path in (
        base,
        f"/api/v1/professor/students/{student['id']}/notebooks/{notebook}/chats",
        f"/api/v1/professor/students/{student['id']}/notebooks/{notebook}/review",
    ):
        response = client.get(path, cookies=cookies)
        assert response.status_code == 503, path
        assert response.headers["cache-control"] == "no-store", path
        assert response.json() == {
            "detail": "Professor analytics is temporarily unavailable"
        }, path
        assert "Auth folder" not in response.text
    assert owner_id not in response.text


def test_professor_notebook_review_is_scoped_to_the_notebook_folder(
    tmp_path, monkeypatch
):
    """Folder Review reads only the folder's saved review, never a child's."""
    store = StudentStore(tmp_path / "folder-review.sqlite3", identifier="local-student")
    _seed_user(store, "folder-prof", "lecturer")
    student = _seed_user(store, "folder-student", "student")
    other = _seed_user(store, "folder-other", "student")
    notebook = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Bus stop", kind="notebook",
        stamp="2026-03-01T02:00:00+00:00",
    )
    child = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Bus route", kind="chat",
        parent=notebook, stamp="2026-03-02T02:00:00+00:00",
    )
    empty_folder = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Empty place", kind="notebook",
        learner_turns=0, coach_turns=0, stamp=None,
    )
    standalone = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Loose chat", kind="chat",
        stamp="2026-03-03T02:00:00+00:00",
    )
    foreign_notebook = _seed_catalog_thread(
        store, identifier=other["identifier"], name="Foreign folder", kind="notebook",
        stamp="2026-03-04T02:00:00+00:00",
    )
    _seed_stage_review(
        store, identifier=student["identifier"], thread=notebook, summary="Folder summary."
    )
    _seed_stage_review(
        store, identifier=student["identifier"], thread=child, summary="Child summary."
    )

    client, cookies = _lecturer_client(store, monkeypatch, "folder-prof")

    def folder_review(student_id: str, folder_id: str):
        return client.get(
            f"/api/v1/professor/students/{student_id}/notebooks/{folder_id}/review",
            cookies=cookies,
        )

    response = folder_review(student["id"], notebook)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert payload["notebook"]["id"] == notebook
    assert payload["notebook"]["title"] == "Bus stop"
    assert payload["summary"] == "Folder summary."
    assert payload["has_personalized_assessment"] is True
    assert payload["stage_reviews"]["problem_identification"]["stage"] == (
        "Problem identification"
    )
    assert "Child summary." not in response.text

    # The linked chat keeps its own scoped review and never inherits the folder's.
    child_review = client.get(
        f"/api/v1/professor/students/{student['id']}/conversations/{child}/review",
        cookies=cookies,
    )
    assert child_review.status_code == 200
    assert child_review.json()["summary"] == "Child summary."
    assert "Folder summary." not in child_review.text

    # A folder with no saved review returns an honest empty projection.
    empty = folder_review(student["id"], empty_folder)
    assert empty.status_code == 200
    assert empty.json()["summary"] == ""
    assert empty.json()["has_personalized_assessment"] is False
    assert empty.json()["stage_reviews"] == {}
    empty_chat = client.get(
        f"/api/v1/professor/students/{student['id']}/conversations/{standalone}/review",
        cookies=cookies,
    )
    assert empty_chat.status_code == 200
    assert empty_chat.json()["summary"] == ""

    # A standalone chat, unknown folder, foreign owner and foreign folder fail closed.
    for student_id, folder_id in (
        (student["id"], standalone),
        (student["id"], "missing-folder"),
        (other["id"], notebook),
        (student["id"], foreign_notebook),
        ("unknown-public-id", notebook),
    ):
        denied = folder_review(student_id, folder_id)
        assert denied.status_code == 404, (student_id, folder_id)
        assert denied.headers["cache-control"] == "no-store"
        assert "summary" not in denied.text

    with store._connect() as connection:  # noqa: SLF001 - audit assertion
        audits = connection.execute(
            "SELECT action, target_user_id, notebook_id FROM research_access_events "
            "WHERE action='professor.notebook_review' ORDER BY created_at, id"
        ).fetchall()
    assert audits
    assert audits[0]["target_user_id"] == student["id"]
    assert audits[0]["notebook_id"] == notebook


def test_professor_original_chat_shares_the_folder_thread_without_sibling_fallback(
    tmp_path, monkeypatch
):
    """The Original chat reuses its notebook thread; siblings never leak in."""
    store = StudentStore(tmp_path / "original-chat.sqlite3", identifier="local-student")
    _seed_user(store, "original-prof", "lecturer")
    student = _seed_user(store, "original-student", "student")
    other = _seed_user(store, "original-other", "student")
    notebook = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Bus stop", kind="notebook",
        learner_text="Original learner note", coach_turns=0,
        stamp="2026-03-01T02:00:00+00:00",
    )
    child = _seed_catalog_thread(
        store, identifier=student["identifier"], name="Bus route", kind="chat",
        parent=notebook, learner_text="Child learner note", coach_turns=0,
        stamp="2026-03-02T02:00:00+00:00",
    )
    _seed_stage_review(
        store, identifier=student["identifier"], thread=notebook, summary="Folder summary."
    )
    _seed_stage_review(
        store, identifier=student["identifier"], thread=child, summary="Child summary."
    )

    client, cookies = _lecturer_client(store, monkeypatch, "original-prof")

    messages = client.get(
        f"/api/v1/professor/students/{student['id']}/conversations/{notebook}/messages",
        cookies=cookies,
    )
    assert messages.status_code == 200
    assert messages.headers["cache-control"] == "no-store"
    original_contents = [row["content"] for row in messages.json()["messages"]]
    assert original_contents == ["Original learner note 1"]

    child_messages = client.get(
        f"/api/v1/professor/students/{student['id']}/conversations/{child}/messages",
        cookies=cookies,
    )
    assert child_messages.status_code == 200
    assert child_messages.headers["cache-control"] == "no-store"
    assert [row["content"] for row in child_messages.json()["messages"]] == [
        "Child learner note 1"
    ]
    # Same persisted source per selected thread: neither read falls back sideways.
    assert child_messages.json()["notebook"]["id"] == child
    assert messages.json()["notebook"]["id"] == notebook

    original_review = client.get(
        f"/api/v1/professor/students/{student['id']}/conversations/{notebook}/review",
        cookies=cookies,
    )
    assert original_review.status_code == 200
    assert original_review.json()["summary"] == "Folder summary."

    for path in (
        f"/api/v1/professor/students/{student['id']}/conversations/{child}/messages",
        f"/api/v1/professor/students/{student['id']}/conversations/{child}/review",
    ):
        denied = client.get(
            path.replace(student["id"], other["id"]), cookies=cookies
        )
        assert denied.status_code == 404
        assert denied.headers["cache-control"] == "no-store"
        assert "Child summary." not in denied.text and "Child coach reply" not in denied.text


def test_chat_catalog_sql_is_dsql_portable_and_parameterized():
    """Catalog SQL keeps portable predicates and a single owner placeholder."""
    from backend.persistence.dsql_connection import adapt_sqlite_sql
    from backend.professor_analytics.repository import (
        _STUDENT_CHAT_CATALOG_OWNER_SQL,
        _STUDENT_CHAT_CATALOG_SQL,
    )

    sql = _STUDENT_CHAT_CATALOG_SQL.lower()
    assert "coalesce(m.is_error, 0) = 0" in sql
    assert "not m.is_error" not in sql
    assert "reader_parent_notebook_id" not in sql  # classification is in one pure module
    assert adapt_sqlite_sql(_STUDENT_CHAT_CATALOG_SQL).count("%s") == 0
    assert adapt_sqlite_sql(_STUDENT_CHAT_CATALOG_OWNER_SQL).count("%s") == 1
