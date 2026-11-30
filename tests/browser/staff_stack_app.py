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
same synthetic cohort instead of inventing new numbers. The cohort includes the
shapes the lecturer project drill-down needs: a guest owner with two saved
projects, one registered owner with two notebooks, and a lecture-help-only
learner whose project count is a verified zero.

It also includes the shapes the Chats and notebooks surface needs: one real
notebook folder with a saved Original chat and two linked chats at distinct
stages, an empty real notebook, a standalone question with no saved reply, a
guest-owned chat, saved summaries and reviews for one chat and for the folder,
metadata-only attachment descriptors, and unsent drafts that must never count
as chats. Every value here is synthetic; nothing is copied from real learner
data.
"""

from __future__ import annotations

import json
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
# Learner B owns a second notebook, so one owner has two distinct projects.
LEARNER_B_SUB = "staff-preview-learner-b"
# A registered learner whose saved turns are all stored lecture help: a verified
# zero project count on the roster rather than a blank or an inferred one.
ZERO_PROJECT_SUB = "staff-preview-learner-d"
ZERO_PROJECT_NAME = "Synthetic Learner D"
# An unclaimed guest owner with saved project work. The owner id and guest
# identifier are fixed so a rerun reuses the same opaque pseudonym; the
# pseudonym itself stays derived from the id, never chosen here.
GUEST_OWNER_ID = "8c1d6f2a-4b70-4f4e-9a1d-3f5c2e7b6a91"
GUEST_IDENTIFIER = f"guest:{GUEST_OWNER_ID}"

# Chats and notebooks fixture copy. Kept byte-for-byte in sync with
# frontend/staff/scripts/pilot-browser.mjs so the browser test can assert the
# exact saved titles, summaries and metadata it expects without reading ids.
NOTEBOOK_FOLDER_TITLE = "Synthetic interchange notebook"
CONCEPT_CHAT_TITLE = "Interchange concept shortlist"
SPEC_CHAT_TITLE = "Interchange specification draft"
EMPTY_NOTEBOOK_TITLE = "Synthetic empty notebook"
STANDALONE_QUESTION_TITLE = "Synthetic unanswered signage question"
GUEST_CHAT_TITLE = "Guest shuttle bay question"
UNSENT_DRAFT_TITLE = "Synthetic unsent draft"
CHAT_SUMMARY = (
    "Saved chat summary: three interchange concepts were compared and two were "
    "kept for testing."
)
CHAT_STRENGTH = "Framed the night-shift commuter need clearly"
CHAT_IMPROVEMENT = "Name the shelter safety constraint explicitly"
SPEC_SUMMARY = "Saved spec summary: clearance and drainage were tested against the shelter brief."
NOTEBOOK_SUMMARY = (
    "Saved notebook summary: the interchange problem is framed around lit, "
    "sheltered waiting."
)
NOTEBOOK_STRENGTH = "Kept the problem statement tied to observed queues"
ATTACHMENT_ID = "staff-preview-attachment-1"
ATTACHMENT_NAME = "interchange-shelter.pdf"
ATTACHMENT_MIME = "application/pdf"
ATTACHMENT_SIZE = 2048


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


def _seed_notebook(
    store: StudentStore,
    scoped: StudentStore,
    *,
    title: str,
    stage: str,
    first_turn_days_ago: int,
    intent: str,
) -> str | None:
    """Persist one synthetic notebook with saved turns at a chosen age.

    Args:
        store: Root store used only for deterministic timestamp rewrites.
        scoped: Owner-scoped store that creates the notebook and its messages.
        title: Notebook title, also the idempotency key for one owner.
        stage: Authoritative stage id to record on the notebook.
        first_turn_days_ago: Age of the first saved turn.
        intent: Stored ``interaction_intent`` for every student turn.

    Returns:
        The new notebook id, or ``None`` when this owner already holds a
        notebook with that title, so a rerun on a persisted workspace never
        duplicates a project.
    """
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        existing = connection.execute(
            "SELECT id FROM notebooks WHERE user_id=? AND title=?",
            (scoped.owner_id, title),
        ).fetchone()
    if existing is not None:
        return None
    notebook = scoped.create_thread(name=title, model_id="mock", support_mode="critical-thinking")
    start = datetime.now(timezone.utc) - timedelta(days=first_turn_days_ago)
    for index in range(2):
        scoped.add_message(
            notebook,
            "user",
            f"{title}: student turn {index + 1}",
            metadata={"interaction_intent": intent},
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
    return notebook


def _seed_student(
    store: StudentStore,
    *,
    sub: str,
    name: str,
    title: str,
    stage: str,
    first_turn_days_ago: int,
    intent: str = "project_coaching",
) -> str | None:
    """Persist one synthetic registered student notebook with saved turns."""
    _seed_account(store, sub, role="student", name=name)
    scoped = StudentStore(Path(store.path), identifier=f"cognito:{sub}")
    return _seed_notebook(
        store,
        scoped,
        title=title,
        stage=stage,
        first_turn_days_ago=first_turn_days_ago,
        intent=intent,
    )


def _seed_thread(
    store: StudentStore,
    scoped: StudentStore,
    *,
    title: str,
    stage: str,
    turns: list[tuple[str, str, dict[str, Any] | None]],
    age_days: int,
    reader_notebook: bool = False,
    parent_notebook_id: str | None = None,
) -> str | None:
    """Persist one synthetic notebook folder or chat with explicit turns.

    Args:
        store: Root store used only for deterministic timestamp rewrites.
        scoped: Owner-scoped store that creates the thread and its messages.
        title: Stored title, also the per-owner idempotency key.
        stage: Authoritative stage id to record on the thread.
        turns: ``(role, content, metadata)`` in saved order. An empty list is a
            draft with no learner prompt, which the catalog must not list.
        age_days: Age of the first saved turn.
        reader_notebook: Write the React notebook folder marker.
        parent_notebook_id: Stored parent for a linked chat; ignored for a
            folder because the reader marker wins over the parent key.

    Returns:
        The new thread id, or ``None`` when this owner already holds a thread
        with that title, so a rerun never duplicates a fixture row.
    """
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        existing = connection.execute(
            "SELECT id FROM notebooks WHERE user_id=? AND title=?",
            (scoped.owner_id, title),
        ).fetchone()
    if existing is not None:
        return None
    thread = scoped.create_thread(
        name=title,
        model_id="mock",
        support_mode="critical-thinking",
        quick_chat=not reader_notebook,
        reader_notebook=reader_notebook,
        parent_notebook_id=None if reader_notebook else parent_notebook_id,
    )
    for role, content, metadata in turns:
        scoped.add_message(thread, role, content, metadata=metadata or {})
    start = datetime.now(timezone.utc) - timedelta(days=age_days)
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        rows = connection.execute(
            "SELECT id FROM messages WHERE notebook_id=? ORDER BY created_at, id", (thread,)
        ).fetchall()
        for index, row in enumerate(rows):
            stamp = (start + timedelta(minutes=index * 4)).isoformat()
            connection.execute("UPDATE messages SET created_at=? WHERE id=?", (stamp, row["id"]))
        connection.execute("UPDATE notebooks SET current_stage=? WHERE id=?", (stage, thread))
    return thread


def _thread_id(store: StudentStore, owner_id: str, title: str) -> str | None:
    """Return one owned thread id by stored title, or ``None`` when absent."""
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        row = connection.execute(
            "SELECT id FROM notebooks WHERE user_id=? AND title=?", (owner_id, title)
        ).fetchone()
    return str(row["id"]) if row else None


def _review_assessment(
    *,
    stage: str,
    summary: str,
    strengths: list[str],
    improvements: list[str],
) -> dict[str, Any]:
    """Return one saved coach assessment the persisted Review projection reads."""
    return {
        "assessment": {
            "facione_scores": {
                "analysis": 3,
                "interpretation": 2,
                "inference": 3,
                "evaluation": 2,
                "explanation": 2,
                "self_regulation": 2,
            },
            "current_stage": stage,
            "recommendation": "stay",
            "learning_summary": summary,
            "review_strengths": strengths,
            "review_improvements": improvements,
        }
    }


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
        sub=LEARNER_B_SUB,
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


def _seed_guest_owner(store: StudentStore) -> StudentStore:
    """Create or reuse the synthetic unclaimed guest owner.

    The guest is written with the production owner shape — a ``guest:``
    identifier, no Cognito subject and no email — so the lecturer projection,
    not this fixture, decides its opaque pseudonym. No guest session or cookie
    is minted: analytics reads do not depend on one.

    Returns:
        An owner-scoped store for the guest, whether it was just created or
        already present, so a rerun adds only the notebooks it is missing.
    """
    with store._connect() as connection:  # noqa: SLF001 - deterministic fixture setup
        row = connection.execute(
            "SELECT id FROM users WHERE identifier=?", (GUEST_IDENTIFIER,)
        ).fetchone()
        if row is None:
            connection.execute(
                "INSERT INTO users (id, identifier, display_name, role, "
                "preferences_text, created_at) VALUES (?, ?, ?, 'student', ?, ?)",
                (
                    GUEST_OWNER_ID,
                    GUEST_IDENTIFIER,
                    "Guest workspace",
                    json.dumps({"role": "student", "auth": "guest"}),
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
    return StudentStore(Path(store.path), identifier=GUEST_IDENTIFIER)


def _seed_project_fixture(store: StudentStore) -> None:
    """Seed the project drill-down shapes (#38–#40), idempotently.

    The base cohort gives every registered learner one project. This adds the
    shapes the drill-down must prove and still runs on a workspace seeded by an
    older fixture:

    * a guest owner with two qualifying notebooks, so guest work appears in the
      project list under an opaque pseudonym;
    * a second notebook for Learner B, so one owner spans two distinct projects;
    * a lecture-help-only learner, whose roster count is a verified zero.

    Saved times are older than Learner C's newest notebook (one day) and newer
    than Learner A's (three weeks), so newest-first ordering is observable.
    """
    guest = _seed_guest_owner(store)
    _seed_notebook(
        store,
        guest,
        title="Guest shared bike scheme project",
        stage="problem_identification",
        first_turn_days_ago=3,
        intent="project_coaching",
    )
    _seed_notebook(
        store,
        guest,
        title="Guest hostel waste sorting project",
        stage="concept_generation",
        first_turn_days_ago=5,
        intent="project_coaching",
    )

    if store.get_user_by_cognito_sub(LEARNER_B_SUB) is not None:
        _seed_notebook(
            store,
            StudentStore(Path(store.path), identifier=f"cognito:{LEARNER_B_SUB}"),
            title="Synthetic reusable packaging follow-up",
            stage="design_specification",
            first_turn_days_ago=6,
            intent="project_coaching",
        )

    if store.get_user_by_cognito_sub(ZERO_PROJECT_SUB) is None:
        _seed_student(
            store,
            sub=ZERO_PROJECT_SUB,
            name=ZERO_PROJECT_NAME,
            title="Synthetic lecture help notes",
            stage="problem_identification",
            first_turn_days_ago=2,
            intent="lecture_help",
        )


def _seed_chat_fixture(store: StudentStore) -> None:
    """Seed the Chats and notebooks shapes, idempotently.

    Builds one registered owner's real notebook with its own saved Original
    chat plus two linked chats at different stages, an empty real notebook, a
    standalone question with no saved reply, a guest-owned chat, metadata-only
    attachment descriptors, and unsent drafts. Saved summaries and review
    sections differ per chat and per notebook so the browser test can prove the
    three scopes never substitute one another.
    """
    learner_sub = "staff-preview-learner-a"
    if store.get_user_by_cognito_sub(learner_sub) is None:
        return
    scoped = StudentStore(Path(store.path), identifier=f"cognito:{learner_sub}")
    owner_id = scoped.owner_id

    folder = _seed_thread(
        store,
        scoped,
        title=NOTEBOOK_FOLDER_TITLE,
        stage="problem_identification",
        age_days=8,
        reader_notebook=True,
        turns=[
            (
                "user",
                "Original chat note: the night-shift queue forms before the first bus.",
                {"interaction_intent": "project_coaching"},
            ),
            (
                "assistant",
                "Original coach note: anchor the notebook on observed queue times.",
                _review_assessment(
                    stage="problem_identification",
                    summary=NOTEBOOK_SUMMARY,
                    strengths=[NOTEBOOK_STRENGTH],
                    improvements=["Add the platform lighting observation"],
                ),
            ),
        ],
    )
    folder_id = folder or _thread_id(store, owner_id, NOTEBOOK_FOLDER_TITLE)
    if folder_id is None:
        return

    _seed_thread(
        store,
        scoped,
        title=CONCEPT_CHAT_TITLE,
        stage="concept_generation",
        age_days=1,
        parent_notebook_id=folder_id,
        turns=[
            (
                "user",
                "Concept chat note: we tested a sheltered island stop.",
                {
                    "interaction_intent": "project_coaching",
                    "attachments": [
                        {
                            "id": ATTACHMENT_ID,
                            "title": ATTACHMENT_NAME,
                            "mime": ATTACHMENT_MIME,
                            "kind": "file",
                            "size": ATTACHMENT_SIZE,
                        }
                    ],
                },
            ),
            (
                "assistant",
                "Concept coach note: compare shelter and kerbside bay.",
                _review_assessment(
                    stage="concept_generation",
                    summary=CHAT_SUMMARY,
                    strengths=[CHAT_STRENGTH],
                    improvements=[CHAT_IMPROVEMENT],
                ),
            ),
            (
                "user",
                "Concept chat note: the kerbside bay costs less.",
                {"interaction_intent": "project_coaching"},
            ),
            (
                "assistant",
                "Concept coach note: test both before choosing one.",
                _review_assessment(
                    stage="concept_generation",
                    summary=CHAT_SUMMARY,
                    strengths=[CHAT_STRENGTH],
                    improvements=[CHAT_IMPROVEMENT],
                ),
            ),
        ],
    )
    _seed_thread(
        store,
        scoped,
        title=SPEC_CHAT_TITLE,
        stage="design_specification",
        age_days=4,
        parent_notebook_id=folder_id,
        turns=[
            (
                "user",
                "Spec chat note: the shelter needs 2.4 m clearance.",
                {"interaction_intent": "project_coaching"},
            ),
            (
                "assistant",
                "Spec coach note: check drainage before the clearance figure.",
                _review_assessment(
                    stage="design_specification",
                    summary=SPEC_SUMMARY,
                    strengths=["Named a measurable clearance figure"],
                    improvements=["Check the drainage fall"],
                ),
            ),
        ],
    )
    # Two real notebooks with no selectable chat: one empty folder stays
    # visible with zero chats; the draft never becomes a chat at all.
    _seed_thread(
        store,
        scoped,
        title=EMPTY_NOTEBOOK_TITLE,
        stage="problem_identification",
        age_days=12,
        reader_notebook=True,
        turns=[],
    )
    _seed_thread(
        store,
        scoped,
        title=UNSENT_DRAFT_TITLE,
        stage="concept_generation",
        age_days=6,
        parent_notebook_id=folder_id,
        turns=[],
    )
    _seed_thread(
        store,
        scoped,
        title=STANDALONE_QUESTION_TITLE,
        stage="reflection",
        age_days=2,
        turns=[
            (
                "user",
                "Signage chat note: is the wayfinding font legible from the far platform?",
                {"interaction_intent": "lecture_help"},
            )
        ],
    )

    # A guest-owned chat proves guest work is readable without a guest session.
    guest = _seed_guest_owner(store)
    _seed_thread(
        store,
        guest,
        title=GUEST_CHAT_TITLE,
        stage="concept_generation",
        age_days=1,
        turns=[
            (
                "user",
                "Guest chat note: which shuttle bay serves the hostel?",
                {"interaction_intent": "lecture_help"},
            ),
            (
                "assistant",
                "Guest coach note: bay three serves the hostel.",
                {"assessment": _assessment(2, 2)},
            ),
        ],
    )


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
    _seed_project_fixture(store)
    _seed_chat_fixture(store)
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
