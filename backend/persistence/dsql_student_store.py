"""Aurora DSQL-backed StudentStore for production structured state.

Reuses the SQLite ``StudentStore`` public API so FastAPI, auth, and workspace
services stay provider-agnostic. Runtime connections use the ``co_design_app``
DbConnect role and never issue CREATE/ALTER/INDEX DDL — schema bootstrap is
``scripts/init_dsql.py`` only.
"""

from __future__ import annotations

import json
import logging
import threading
from typing import Any, Callable

from backend.student_store import (
    NOTEBOOK_CHILD_DELETE_PLAN,
    RESEARCH_WORKFLOW_CONTRACT_KEY,
    RESEARCH_WORKFLOW_CONTRACT_VERSION,
    StudentStore,
)

from .dsql_connection import (
    DsqlConnectionProxy,
    connect_dsql,
    run_dsql_transaction,
)
from .dsql_schema import RUNTIME_ROLE_NAME, WORKSPACE_RUNTIME_COLUMNS

logger = logging.getLogger(__name__)

# Provider exception class names mapped to stable readiness labels. The raw
# provider message is never copied into a readiness error or log: it can carry
# SQL, identifiers or values.
_SCHEMA_FAILURE_CATEGORIES = (
    ("undefinedtable", "undefined-table"),
    ("undefinedcolumn", "undefined-column"),
    ("insufficientprivilege", "insufficient-privilege"),
)


class RuntimeSchemaNotReady(RuntimeError):
    """Readiness failure naming only an allowlisted relation and a category.

    The original provider exception is retained as ``__cause__`` for a local
    traceback; it is deliberately absent from the message so logs and readiness
    responses cannot echo provider text.
    """

    def __init__(self, table: str, category: str):
        """Bind one allowlisted table and one bounded failure category."""
        self.table = table
        self.category = category
        super().__init__(f"Runtime schema is not ready: {table} ({category})")

    @property
    def readiness_detail(self) -> str:
        """Return the bounded operator detail used by the readiness log."""
        return f"{self.table} ({self.category})"


def schema_failure_category(error: Exception) -> str:
    """Map a provider exception to a bounded label without copying its text."""
    name = type(error).__name__.lower()
    for marker, category in _SCHEMA_FAILURE_CATEGORIES:
        if marker in name:
            return category
    return "unavailable"


# StudentStore write methods re-executed as a whole on SQLSTATE 40001.
# delete_source / delete_thread are overridden so object-storage cleanup runs
# only after a successful DB commit (never inside the OCC retry callback).
_OCC_WRITE_METHODS = (
    "upsert_cognito_user",
    "create_guest_session",
    "renew_guest_session",
    "revoke_guest_session",
    "create_guest_claim_preview",
    "begin_guest_claim",
    "release_guest_claim",
    "guest_claim_transfer",
    "save_oauth_login_state",
    "consume_oauth_login_state",
    "update_user_preferences",
    "create_thread",
    "create_artifact",
    "update_artifact",
    "restore_artifact",
    "delete_artifact",
    "create_canvas",
    "update_canvas",
    "restore_canvas",
    "delete_canvas",
    "ensure_library_thread",
    "set_reader_source_link",
    "update_thread",
    "add_message",
    "claim_coach_request",
    "complete_coach_request",
    "fail_coach_request",
    "persist_coach_turn",
    "update_message",
    "record_learning_signal",
    "set_message_star",
    "revise_user_message",
    "revise_conversation_from_user_message",
    "select_learning_stage",
    "start_or_get_deep_review_job",
    "mark_deep_review_job_running",
    "heartbeat_deep_review_job",
    "mark_deep_review_job_invoked",
    "request_deep_review_cancellation",
    "cancel_deep_review_job",
    "mark_deep_review_job_ambiguous",
    "complete_deep_review_job",
    "fail_deep_review_job",
    "start_or_get_stage_review_job",
    "mark_stage_review_running",
    "complete_stage_review_job",
    "fail_stage_review_job",
    "requeue_stage_review_job",
    "flush_stage_review_revisit",
    "mark_journey_stage_reviews_read",
    "create_phase_transition",
    "resolve_phase_transition",
    "apply_phase_transition_decision",
    "add_source",
    "set_source_selected",
    "set_all_sources_selected",
    "rename_source",
    "append_research_review",
    "append_research_adjudication",
    "record_research_access_event",
    "set_system_metadata",
)


class DsqlStudentStore(StudentStore):
    """StudentStore implementation that persists to Aurora DSQL."""

    def __init__(
        self,
        identifier: str = "local-student",
        *,
        connection_factory: Callable[[], DsqlConnectionProxy] | None = None,
        endpoint: str | None = None,
        region: str | None = None,
        database: str | None = None,
        user: str | None = None,
        ensure_owner: bool = True,
    ):
        """Create a DSQL-backed store for *identifier*.

        Does not create or alter schema. Run ``scripts/init_dsql.py`` as admin
        before starting the application.

        Args:
            identifier: Logical owner key (for example ``cognito:<sub>``).
            connection_factory: Optional injectable factory for tests.
            endpoint: DSQL cluster endpoint hostname.
            region: AWS region (default from settings).
            database: Database name (DSQL currently exposes one).
            user: Runtime DB role (default ``co_design_app``; never ``admin``).
            ensure_owner: When False, skip creating a user row (auth bootstrap).
        """
        from backend.settings import settings

        self.identifier = identifier
        self.path = None  # type: ignore[assignment]
        self._lock = threading.RLock()
        self._endpoint = (endpoint or settings.dsql_endpoint).strip()
        self._region = (region or settings.aws_region).strip()
        self._database = (database or settings.dsql_database).strip() or "postgres"
        configured_user = (user if user is not None else settings.dsql_user).strip()
        self._user = configured_user or RUNTIME_ROLE_NAME
        self._connection_factory = connection_factory
        if self._connection_factory is None and not self._endpoint:
            raise ValueError(
                "DSQL_ENDPOINT is required when DATABASE_PROVIDER=dsql"
            )
        if self._user.lower() == "admin":
            raise ValueError(
                "DsqlStudentStore must not connect as admin; "
                f"use {RUNTIME_ROLE_NAME}"
            )
        self._install_occ_wrappers()
        self.owner_id = (
            run_dsql_transaction(self._ensure_user) if ensure_owner else ""
        )

    def ping(self) -> None:
        """Verify connectivity plus all required runtime tables and columns."""

        def _ping() -> None:
            with self._connect() as connection:
                for table in (
                    "users",
                    "oauth_login_states",
                    "notebooks",
                    "messages",
                    "sources",
                    "research_observations",
                    "research_reviews",
                    "research_adjudications",
                    "research_access_events",
                    "system_metadata",
                ):
                    connection.execute(f"SELECT * FROM {table} LIMIT 0").fetchall()
                # Authoring tables also need their exact runtime columns: a
                # relation created before a post-rollout column exists passes
                # ``SELECT *`` and then fails on the first save. Probing the
                # names keeps readiness fail-closed (and names the table) when
                # the deployed schema drifts behind the image.
                for table, columns in WORKSPACE_RUNTIME_COLUMNS.items():
                    try:
                        connection.execute(
                            f"SELECT {', '.join(columns)} FROM {table} LIMIT 0"
                        ).fetchall()
                    except Exception as error:
                        # Name the table and a bounded category only; the raw
                        # provider message stays in the exception chain.
                        raise RuntimeSchemaNotReady(
                            table, schema_failure_category(error)
                        ) from error
                marker = connection.execute(
                    "SELECT value_text FROM system_metadata WHERE key=?",
                    (RESEARCH_WORKFLOW_CONTRACT_KEY,),
                ).fetchone()
                if not marker:
                    raise RuntimeError("Research workflow contract is not ready")
                try:
                    payload = json.loads(str(marker["value_text"] or "{}"))
                except (TypeError, ValueError):
                    payload = {}
                if payload.get("version") != RESEARCH_WORKFLOW_CONTRACT_VERSION:
                    raise RuntimeError("Research workflow contract is not ready")

        run_dsql_transaction(_ping)

    def _install_occ_wrappers(self) -> None:
        """Wrap inherited write methods so OCC conflicts retry the whole unit."""
        for name in _OCC_WRITE_METHODS:
            unbound = getattr(StudentStore, name)

            def _make(method: Callable[..., Any], method_name: str) -> Callable[..., Any]:
                def wrapped(*args: Any, **kwargs: Any) -> Any:
                    return run_dsql_transaction(
                        lambda: method(self, *args, **kwargs)
                    )

                wrapped.__name__ = method_name
                wrapped.__doc__ = unbound.__doc__
                return wrapped

            setattr(self, name, _make(unbound, name))

    def _connect(self) -> DsqlConnectionProxy:
        """Open one DSQL connection (or the injected test factory)."""
        if self._connection_factory is not None:
            return self._connection_factory()
        return connect_dsql(
            endpoint=self._endpoint,
            region=self._region,
            database=self._database,
            user=self._user,
        )

    def delete_thread(self, thread_id: str) -> None:
        """Delete a notebook and all child rows, then purge stored files.

        Object-prefix cleanup always runs after the DB unit (or when the
        notebook row is already absent on retry). It is never inside the OCC
        callback.
        """
        if self.get_thread(thread_id):

            def _delete() -> None:
                with self._lock, self._connect() as connection:
                    for table, predicate in NOTEBOOK_CHILD_DELETE_PLAN:
                        connection.execute(
                            f"DELETE FROM {table} WHERE {predicate}",
                            (thread_id,),
                        )
                    connection.execute(
                        "DELETE FROM notebooks WHERE id = ? AND user_id = ?",
                        (thread_id, self.owner_id),
                    )

            run_dsql_transaction(_delete)
        self._cleanup_notebook_files(thread_id)

    def delete_source(
        self,
        thread_id: str,
        source_id: str,
        *,
        force: bool = False,
    ) -> None:
        """Delete owned source metadata, then purge the source object prefix.

        While metadata exists, ownership and locked-course checks apply and the
        DB delete stays inside ``run_dsql_transaction``. After commit — or when
        the row is already absent on retry — delete the deterministic
        authenticated-owner source prefix outside the OCC callback. Never uses
        metadata-supplied keys for that cleanup.
        """
        source = self.get_source(thread_id, source_id)
        if source:
            metadata = source.get("metadata") or {}
            if metadata.get("locked_source") and not force:
                raise ValueError("Course materials cannot be removed from the app.")

            def _delete() -> None:
                with self._lock, self._connect() as connection:
                    connection.execute(
                        """
                        DELETE FROM sources
                        WHERE id = ? AND notebook_id = ?
                          AND notebook_id IN (
                            SELECT id FROM notebooks WHERE id = ? AND user_id = ?
                          )
                        """,
                        (source_id, thread_id, thread_id, self.owner_id),
                    )

            run_dsql_transaction(_delete)
            self._cleanup_source_local_file(source, thread_id=thread_id)
        self._cleanup_source_object_prefix(thread_id, source_id)

    def _cleanup_notebook_files(self, notebook_id: str) -> None:
        """Remove persisted upload objects for a deleted notebook.

        Runs after the DB transaction commits (or on absent-row retry) so S3
        deletes are not retried as part of OCC.
        """
        from backend.persistence.factory import get_file_storage
        from backend.persistence.object_keys import notebook_prefix
        from backend.sources.chunk_cache import invalidate_cached_chunks_for_prefix

        prefix = notebook_prefix(user_id=self.owner_id, notebook_id=notebook_id)
        storage = get_file_storage()
        try:
            storage.delete_prefix(prefix)
        finally:
            invalidate_cached_chunks_for_prefix(prefix)
