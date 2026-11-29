"""Disposable lecturer fixture for the real staff preview's browser test.

Mirrors ``registered_stack_app.py``: an in-memory Cognito verifier is injected
into ``create_app`` so a synthetic *lecturer* and a synthetic *student* can be
exercised without live Cognito, real sessions, AWS or a paid provider. Seeding a
token pair is a test-only action; forged tokens are still rejected, so
authentication and the persisted role gate stay hard boundaries. The same seam
answers the refresh grant from the seeded refresh token, so the expired-ID-cookie
landing can be exercised without a token POST.

Seeding is idempotent and lives in the disposable SQLite workspace selected by
``disposable_stack.py`` (``CO_DESIGN_STACK_DIR``), so a second run reuses the
same synthetic cohort instead of inventing new numbers.
"""

from __future__ import annotations

import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from backend.auth_oidc import (
    CognitoAuthSession,
    CognitoIdentity,
    CognitoOIDCClient,
    CognitoOIDCError,
)
from backend.cognito_config import CognitoAuthConfig
from backend.student_store import StudentStore

# Kept in sync with frontend/staff/scripts/real-browser.mjs.
LECTURER_SUB = "staff-preview-lecturer"
LECTURER_EMAIL = "staff-preview-lecturer@example.edu"
# A second lecturer with no Home visit on record, for the first-visit state.
FRESH_LECTURER_SUB = "staff-preview-lecturer-fresh"
FRESH_LECTURER_EMAIL = "staff-preview-lecturer-fresh@example.edu"
# The role-gate probe signs in as a real seeded learner, so it never creates an
# extra roster row on a persisted workspace.
STUDENT_SUB = "staff-preview-learner-c"
STUDENT_EMAIL = "staff-preview-learner-c@example.edu"


def _require_disposable_mock() -> None:
    """Refuse to run unless mock provider and disposable temp paths are selected."""
    root = Path(os.environ.get("APP_DATA_DIR", "/invalid")).resolve()
    temporary = (Path("/tmp").resolve(), Path(tempfile.gettempdir()).resolve())
    if os.environ.get("MODEL_PROVIDER") != "mock" or not any(root.is_relative_to(p) for p in temporary):
        raise RuntimeError("Staff fixture requires an explicit temporary mock workspace")
    for key in ("APP_DATABASE_PATH", "APP_FILES_DIR", "APP_WORKSPACES_DIR", "LECTURE_NOTES_DIR"):
        if not os.environ.get(key) or not Path(os.environ[key]).resolve().is_relative_to(root):
            raise RuntimeError("All fixture workspace paths must be explicit and temporary")


class DeterministicOIDC(CognitoOIDCClient):
    """In-memory Cognito verifier used only by this browser fixture."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._identities: dict[str, CognitoIdentity] = {}
        self._refresh_tokens: dict[str, str] = {}

    def seed(self, *, sub: str, email: str, name: str) -> tuple[str, str]:
        """Register one deterministic ID/refresh token pair for a synthetic account."""
        id_token = f"id-token-{sub}"
        refresh_token = f"refresh-token-{sub}"
        self._identities[id_token] = CognitoIdentity(
            sub=sub,
            email=email,
            claims={"sub": sub, "email": email, "given_name": name},
        )
        self._refresh_tokens[refresh_token] = id_token
        return id_token, refresh_token

    def verify_id_token(self, id_token: str) -> CognitoIdentity:
        """Return the seeded identity or reject an untrusted token."""
        try:
            return self._identities[str(id_token)]
        except KeyError as error:
            raise CognitoOIDCError("Unknown test ID token") from error

    def refresh(self, refresh_token: str) -> CognitoAuthSession:
        """Reissue the seeded ID token without contacting Cognito.

        The production grant needs discovery metadata and a token POST; this
        fixture keeps the same contract so the refresh-only landing chain can be
        exercised without network access.
        """
        try:
            id_token = self._refresh_tokens[str(refresh_token)]
            identity = self._identities[id_token]
        except KeyError as error:
            raise CognitoOIDCError("Unknown test refresh token") from error
        return CognitoAuthSession(
            identity=identity, refresh_token=str(refresh_token), id_token=id_token
        )

    def revoke(self, refresh_token: str) -> bool:
        """Record revocation without contacting Cognito."""
        return True


def _config() -> CognitoAuthConfig:
    """Return an explicit non-network test-only Cognito configuration."""
    return CognitoAuthConfig(
        client_id="staff-preview-client",
        client_secret="staff-preview-secret",
        server_metadata_url="https://example.test/.well-known/openid-configuration",
        redirect_uri="http://127.0.0.1:5177/api/v1/auth/callback",
    )


def _seed_account(store: StudentStore, sub: str, *, role: str, name: str) -> dict[str, Any]:
    """Create or update one synthetic profile with the requested persisted role."""
    profile = store.upsert_cognito_user(
        cognito_sub=sub,
        identifier=f"cognito:{sub}",
        email=f"{sub}@example.edu",
        display_name=name,
    )
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        connection.execute("UPDATE users SET role=? WHERE id=?", (role, profile["id"]))
    return store.get_user_by_id(profile["id"]) or {}


def _assessment(analysis: int, inference: int) -> dict[str, Any]:
    """Return one saved structured assessment the analytics aggregate can read."""
    return {
        "facione_scores": {
            "analysis": analysis,
            "interpretation": 2,
            "inference": inference,
            "evaluation": 2,
            "explanation": 2,
            "self_regulation": 2,
        },
        "current_stage": "concept_generation",
    }


def _seed_student(
    store: StudentStore,
    *,
    sub: str,
    name: str,
    title: str,
    stage: str,
    first_turn_days_ago: int,
) -> None:
    """Persist one synthetic student notebook with saved turns at a chosen age."""
    _seed_account(store, sub, role="student", name=name)
    scoped = StudentStore(Path(store.path), identifier=f"cognito:{sub}")
    notebook = scoped.create_thread(name=title, model_id="mock", support_mode="critical-thinking")
    start = datetime.now(timezone.utc) - timedelta(days=first_turn_days_ago)
    for index in range(2):
        scoped.add_message(
            notebook,
            "user",
            f"{title}: student turn {index + 1}",
            metadata={"interaction_intent": "project_coaching"},
        )
        scoped.add_message(
            notebook,
            "assistant",
            f"{title}: coach reply {index + 1}",
            metadata={"assessment": _assessment(3, 2)},
        )
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        rows = connection.execute(
            "SELECT id FROM messages WHERE notebook_id=? ORDER BY created_at, id", (notebook,)
        ).fetchall()
        for index, row in enumerate(rows):
            stamp = (start + timedelta(minutes=index * 4)).isoformat()
            connection.execute("UPDATE messages SET created_at=? WHERE id=?", (stamp, row["id"]))
        connection.execute("UPDATE notebooks SET current_stage=? WHERE id=?", (stage, notebook))


def _seed_cohort(store: StudentStore) -> None:
    """Seed the synthetic cohort once, keyed by a marker message-free check."""
    existing = store.get_user_by_cognito_sub(LECTURER_SUB)
    if existing is not None:
        return
    _seed_account(store, LECTURER_SUB, role="lecturer", name="Dr Staff Preview")
    # One idle account (follow-up), one recent, one mid-cohort, spread over weeks.
    _seed_student(
        store,
        sub="staff-preview-learner-a",
        name="Synthetic Learner A",
        title="Synthetic campus wayfinding project",
        stage="concept_generation",
        first_turn_days_ago=21,
    )
    _seed_student(
        store,
        sub="staff-preview-learner-b",
        name="Synthetic Learner B",
        title="Synthetic reusable packaging project",
        stage="design_specification",
        first_turn_days_ago=9,
    )
    _seed_student(
        store,
        sub="staff-preview-learner-c",
        name="Synthetic Learner C",
        title="Synthetic library noise project",
        stage="problem_identification",
        first_turn_days_ago=1,
    )


def _seed_fresh_lecturer(store: StudentStore) -> None:
    """Add a second lecturer who has never read Home, for the first-visit state."""
    if store.get_user_by_cognito_sub(FRESH_LECTURER_SUB) is not None:
        return
    _seed_account(store, FRESH_LECTURER_SUB, role="lecturer", name="Dr Fresh Preview")


def _seed_previous_visit(store: StudentStore) -> None:
    """Record one older Home snapshot so the first live read is a returning visit.

    This is fixture state, not history: the stored counts are the synthetic
    cohort's own stage counts shifted by one account, so the panel proves a real
    +1/-1 from two recorded projections without claiming that anyone moved. It is
    written through the production visit boundary and only when no visit exists,
    so a repeated run compares against the same fixture.
    """
    from backend.professor_analytics.repository import ProfessorAnalyticsRepository
    from backend.professor_analytics.visits import HomeVisitState

    lecturer = store.get_user_by_cognito_sub(LECTURER_SUB)
    if lecturer is None:
        return
    repository = ProfessorAnalyticsRepository(store)
    staff_id = str(lecturer["id"])
    if repository.load_home_visit(staff_id) is not None:
        return
    seen = datetime.now(timezone.utc) - timedelta(days=3)
    repository.save_home_visit(
        staff_id,
        HomeVisitState(
            visit_started_at=(seen - timedelta(minutes=25)).isoformat(),
            last_seen_at=seen.isoformat(),
            snapshot={
                "Problem identification": 2,
                "Concept generation": 0,
                "Design specification": 1,
                "Ethics & Critical Thinking": 0,
                "Reflection": 0,
                "Not started": 0,
            },
            baseline=None,
            baseline_captured_at=None,
        ).as_dict(),
    )


def _create_staff_app() -> tuple[Any, DeterministicOIDC]:
    """Validate disposable paths, seed the synthetic cohort, then build the app."""
    _require_disposable_mock()

    from backend.http.app import create_app
    from backend.settings import settings

    store = StudentStore(Path(settings.database_path), identifier="local-student")
    _seed_cohort(store)
    _seed_fresh_lecturer(store)
    _seed_previous_visit(store)
    oidc = DeterministicOIDC(
        _config(),
        store=store,
        metadata_loader=lambda _url: {},
    )
    oidc.seed(sub=LECTURER_SUB, email=LECTURER_EMAIL, name="Dr Staff Preview")
    oidc.seed(sub=FRESH_LECTURER_SUB, email=FRESH_LECTURER_EMAIL, name="Dr Fresh Preview")
    oidc.seed(sub=STUDENT_SUB, email=STUDENT_EMAIL, name="Synthetic Student")
    return create_app(store, auto_advance_stages=False, oidc_client=oidc), oidc


app, staff_oidc = _create_staff_app()
