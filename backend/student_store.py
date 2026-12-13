"""Student persistence shared by FastAPI, Streamlit, and DSQL.

Logical production schema (Cognito owns the browser session; no app_sessions):

    users
     └── notebooks
          ├── messages
          ├── sources → S3 object keys
          └── research_observations
               ├── research_reviews
               └── research_adjudications

    oauth_login_states  (pre-auth, transient)
    research_access_events  (append-only attributable audit)
    system_metadata  (workflow-contract readiness)

Public method names such as ``create_thread`` / ``thread_id`` remain as
compatibility wrappers over ``notebooks`` so API and UI churn stays limited.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import shutil
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .persistence.store.contracts import (
    AtomicAutoAdvance,
    COACH_IDEMPOTENCY_MARKER as _COACH_IDEMPOTENCY_MARKER,
    CoachIdempotencyConflictError,
    CoachingStyleConflictError,
    CoachRequestInProgressError,  # noqa: F401 - re-exported by HTTP and coaching
    CoachRequestLeaseLostError,
    CoachRequestReservation,
    CoachRequestStatus,
    ConversationRevisionConflictError,
    ConversationRevisionResult,
    PROGRESS_KEYS as _PROGRESS_KEYS,
    SETTINGS_KEYS as _SETTINGS_KEYS,
    dump_json as _dump,
    load_json as _load,
    utc_now,
    utc_now_after,
)
from .persistence.store.sqlite_schema import (
    NOTEBOOK_CHILD_DELETE_PLAN,
    SQLITE_SCHEMA as SCHEMA,
)
from .persistence.store.operations import StoreOperations, bind_store_operations
from .persistence.store.migrations import (
    migrate_message_revisions,
    migrate_guest_claim_columns,
    migrate_notebook_revision,
    migrate_oauth_login_states,
    migrate_student_artifacts,
    migrate_artifact_reference_columns,
    migrate_student_artifact_kind,
    migrate_student_artifact_request_id,
    migrate_student_artifact_versions,
    migrate_student_canvases,
    migrate_student_canvas_versions,
    migrate_users_table,
    repair_misbound_notebook_foreign_key,
)
from .persistence.guest_sessions import (
    GUEST_SESSION_TTL,
    guest_secret_digest,
    guest_time_text,
    new_guest_owner_identifier,
    new_guest_secret,
    normalize_guest_time,
)
from .settings import settings
from .student_journey import DEFAULT_RESPONSE_DETAIL, DEFAULT_STAGE, normalize_journey
from . import workflow_contract as _workflow_contract
from .workflow_contract import workflow_contract_is_ready, workflow_contract_payload

if TYPE_CHECKING:
    from .research.models import ResearchObservationCreate


RESEARCH_WORKFLOW_CONTRACT_KEY = _workflow_contract.WORKFLOW_CONTRACT_KEY
RESEARCH_WORKFLOW_CONTRACT_VERSION = _workflow_contract.WORKFLOW_CONTRACT_VERSION

#: Extra time after a pending reservation's lease before a status read calls
#: the request terminal. It keeps a finishing worker from being reported absent
#: at the exact boundary while still freeing a receipt that nothing owns.
_PENDING_LEASE_GRACE_SECONDS = 30
_MESSAGE_PAGE_DEFAULT_LIMIT = 6
_MESSAGE_PAGE_MAX_LIMIT = 100
_MESSAGE_PAGE_CURSOR_VERSION = 1


class MessagePageCursorError(ValueError):
    """Raised when a history-page cursor is malformed or not notebook-bound."""

    status_code = 400


class MessagePageRevisionConflictError(MessagePageCursorError):
    """Raised when a history-page cursor belongs to an older revision."""

    status_code = 409


def _encode_message_page_cursor(
    *,
    thread_id: str,
    revision: int,
    created_at: str,
    message_id: str,
) -> str:
    """Encode a private keyset position bound to one notebook revision."""
    payload = {
        "v": _MESSAGE_PAGE_CURSOR_VERSION,
        "thread_id": str(thread_id),
        "revision": int(revision),
        "created_at": str(created_at),
        "message_id": str(message_id),
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _decode_message_page_cursor(value: str) -> dict[str, Any]:
    """Decode and minimally validate an opaque message-page cursor."""
    text = str(value or "").strip()
    if not text:
        raise ValueError("Invalid message cursor")
    try:
        padded = text + "=" * (-len(text) % 4)
        decoded = json.loads(base64.urlsafe_b64decode(padded.encode()).decode())
    except (ValueError, TypeError, UnicodeDecodeError, binascii.Error) as error:
        raise ValueError("Invalid message cursor") from error
    if not isinstance(decoded, dict) or decoded.get("v") != _MESSAGE_PAGE_CURSOR_VERSION:
        raise ValueError("Invalid message cursor")
    thread_id = str(decoded.get("thread_id") or "").strip()
    created_at = str(decoded.get("created_at") or "")
    message_id = str(decoded.get("message_id") or "").strip()
    try:
        revision = int(decoded.get("revision"))
    except (TypeError, ValueError) as error:
        raise ValueError("Invalid message cursor") from error
    if not thread_id or revision < 0 or not created_at or not message_id:
        raise ValueError("Invalid message cursor")
    return {
        "thread_id": thread_id,
        "revision": revision,
        "created_at": created_at,
        "message_id": message_id,
    }


def _utc_now_datetime() -> datetime:
    """Return timezone-aware UTC now for lease expiry.

    Tests monkeypatch this function to control reclaim timing without sleeps.
    Message ``created_at`` stamps still use :func:`utc_now`.
    """
    return datetime.now(timezone.utc)


class StudentStore:
    """Framework-neutral store for notebooks, messages, sources, and auth users."""

    def __init__(
        self,
        path: Path | None = None,
        identifier: str = "local-student",
        *,
        ensure_owner: bool = True,
    ):
        """Open (or create) the local SQLite database for *identifier*.

        When ``ensure_owner`` is False the store can run auth/OAuth helpers
        without inserting a user row (used for production DSQL bootstrap).
        """
        self.path = (path or settings.database_path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.identifier = identifier
        self._lock = threading.RLock()
        self._operations: StoreOperations = bind_store_operations(self)
        with self._connect() as connection:
            connection.executescript(SCHEMA)
            migrate_student_artifacts(connection)
            migrate_student_artifact_kind(connection)
            migrate_student_artifact_versions(connection)
            migrate_artifact_reference_columns(connection)
            migrate_student_artifact_request_id(connection)
            migrate_student_canvases(connection)
            migrate_student_canvas_versions(connection)
            migrate_guest_claim_columns(connection)
            self._migrate_oauth_login_states(connection)
            self._migrate_users_table(connection)
            self._migrate_notebooks_conversation_revision(connection)
            self._migrate_messages_revision_columns(connection)
            self._repair_misbound_local_foreign_keys(connection)
            self._migrate_legacy_workspace(connection)
            # Index after users migration so legacy camelCase DBs can rebuild first.
            connection.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_cognito_sub "
                "ON users(cognito_sub)"
            )
            notebook_count = int(
                connection.execute("SELECT COUNT(*) AS total FROM notebooks").fetchone()[
                    "total"
                ]
            )
            if notebook_count == 0:
                connection.execute(
                    """
                    INSERT INTO system_metadata (key, value_text, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT (key) DO NOTHING
                    """,
                    (
                        RESEARCH_WORKFLOW_CONTRACT_KEY,
                        _dump(workflow_contract_payload()),
                        utc_now(),
                    ),
                )
        self.owner_id = self._ensure_user() if ensure_owner else ""

    def ping(self) -> None:
        """Verify connectivity and the required research workflow contract."""
        with self._connect() as connection:
            connection.execute("SELECT 1").fetchone()
            row = connection.execute(
                "SELECT value_text FROM system_metadata WHERE key=?",
                (RESEARCH_WORKFLOW_CONTRACT_KEY,),
            ).fetchone()
        marker = _load(row["value_text"] if row else None, {})
        if not workflow_contract_is_ready(marker):
            raise RuntimeError(
                "Research workflow contract is not ready; use explicit reset/bootstrap"
            )

    def create_guest_session(
        self, *, now: datetime | None = None
    ) -> tuple[str, str]:
        """Create a guest owner and return its owner id and one-time secret.

        The raw secret is returned only to the caller and is never stored. The
        owner identifier and 400-day expiry are generated by the server.
        """
        moment = normalize_guest_time(now)
        created_at = guest_time_text(moment)
        expires_at = guest_time_text(moment + GUEST_SESSION_TTL)
        secret = new_guest_secret()
        digest = guest_secret_digest(secret)
        identifier = new_guest_owner_identifier()
        owner_id = str(uuid.uuid4())
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO users (id, identifier, display_name, role, "
                "preferences_text, created_at) VALUES (?, ?, ?, 'student', ?, ?)",
                (
                    owner_id,
                    identifier,
                    "Guest workspace",
                    _dump({"role": "student", "auth": "guest"}),
                    created_at,
                ),
            )
            connection.execute(
                "INSERT INTO guest_sessions "
                "(token_digest, owner_user_id, created_at, expires_at) "
                "VALUES (?, ?, ?, ?)",
                (digest, owner_id, created_at, expires_at),
            )
        return owner_id, secret

    def validate_guest_session(
        self, secret: str, *, now: datetime | None = None
    ) -> str | None:
        """Resolve a valid, non-revoked guest secret to its persisted owner."""
        if not isinstance(secret, str) or not secret:
            return None
        now_text = guest_time_text(normalize_guest_time(now))
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT owner_user_id FROM guest_sessions "
                "WHERE token_digest=? AND revoked_at IS NULL AND claim_operation_id IS NULL "
                "AND expires_at>?",
                (guest_secret_digest(secret), now_text),
            ).fetchone()
        return str(row["owner_user_id"]) if row else None

    def renew_guest_session(
        self, secret: str, *, now: datetime | None = None
    ) -> bool:
        """Slide a valid guest session expiry by 400 days; return success."""
        if not isinstance(secret, str) or not secret:
            return False
        moment = normalize_guest_time(now)
        now_text = guest_time_text(moment)
        expires_at = guest_time_text(moment + GUEST_SESSION_TTL)
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "UPDATE guest_sessions SET expires_at="
                "CASE WHEN expires_at < ? THEN ? ELSE expires_at END "
                "WHERE token_digest=? AND revoked_at IS NULL AND expires_at>?",
                (
                    expires_at,
                    expires_at,
                    guest_secret_digest(secret),
                    now_text,
                ),
            )
        return cursor.rowcount == 1

    def revoke_guest_session(
        self, secret: str, *, now: datetime | None = None
    ) -> bool:
        """Revoke a guest secret without deleting its owner or workspace."""
        if not isinstance(secret, str) or not secret:
            return False
        revoked_at = guest_time_text(normalize_guest_time(now))
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "UPDATE guest_sessions SET revoked_at=? "
                "WHERE token_digest=? AND revoked_at IS NULL",
                (revoked_at, guest_secret_digest(secret)),
            )
        return cursor.rowcount == 1

    def _guest_claim_inventory(self, connection: Any, guest_user_id: str) -> dict[str, Any]:
        """Read the transferable notebook/source inventory inside one transaction."""
        notebooks = connection.execute(
            "SELECT id, title, updated_at, conversation_revision FROM notebooks "
            "WHERE user_id=? ORDER BY id", (guest_user_id,),
        ).fetchall()
        sources = connection.execute(
            "SELECT id, notebook_id, kind, title, content_type, byte_size, object_key, "
            "extracted_text_key, metadata_text, updated_at FROM sources WHERE notebook_id IN "
            "(SELECT id FROM notebooks WHERE user_id=?) ORDER BY id", (guest_user_id,),
        ).fetchall()
        notebook_snapshot = [
            (str(row["id"]), str(row["updated_at"]), int(row["conversation_revision"] or 0))
            for row in notebooks
        ]
        source_snapshot = [
            (str(row["id"]), row["object_key"], row["extracted_text_key"])
            for row in sources
        ]
        preview_notebooks: list[dict[str, Any]] = []
        sources_by_notebook: dict[str, list[Any]] = {}
        for source in sources:
            sources_by_notebook.setdefault(str(source["notebook_id"]), []).append(source)
        for notebook in notebooks:
            notebook_sources = sources_by_notebook.get(str(notebook["id"]), [])
            preview_notebooks.append({
                "notebook_id": str(notebook["id"]),
                "title": str(notebook["title"] or "Untitled notebook"),
                "files": [str(row["title"] or "Untitled file") for row in notebook_sources
                          if str(row["kind"] or "") == "file"],
            })
        fingerprint_data = {
            "notebooks": [dict(row) for row in notebooks],
            "sources": [dict(row) for row in sources],
        }
        fingerprint = hashlib.sha256(
            json.dumps(fingerprint_data, ensure_ascii=False, sort_keys=True, default=str,
                       separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        return {
            "notebook_snapshot": notebook_snapshot,
            "source_snapshot": source_snapshot,
            "fingerprint": fingerprint,
            "preview": {
                "notebooks": preview_notebooks,
                "notebook_count": len(preview_notebooks),
                "file_count": sum(len(item["files"]) for item in preview_notebooks),
            },
        }

    def create_guest_claim_preview(
        self, *, secret: str, target_user_id: str
    ) -> dict[str, Any] | None:
        """Persist an expiring, account-bound preview without fencing guest access."""
        if not secret:
            return None
        digest = guest_secret_digest(secret)
        moment = normalize_guest_time()
        now_text = guest_time_text(moment)
        expires_at = guest_time_text(moment + timedelta(minutes=10))
        with self._lock, self._connect() as connection:
            session = connection.execute(
                "SELECT * FROM guest_sessions WHERE token_digest=?",
                (digest,),
            ).fetchone()
            if not session:
                return None
            if session["revoked_at"]:
                if (str(session["claim_user_id"] or "") != target_user_id
                    or str(session["claim_expires_at"] or "") <= now_text):
                    return None
                completed = _load(session["claim_result_text"], {})
                return {
                    "operation_id": str(session["claim_operation_id"] or ""),
                    "already_claimed": True,
                    **(completed if isinstance(completed, dict) else {}),
                }
            if str(session["expires_at"] or "") <= now_text:
                return None
            pending_user = str(session["claim_user_id"] or "")
            pending_operation = str(session["claim_operation_id"] or "")
            if pending_operation and pending_user != target_user_id:
                return None
            inventory = self._guest_claim_inventory(connection, str(session["owner_user_id"]))
            operation_id = pending_operation or str(uuid.uuid4())
            connection.execute(
                "UPDATE guest_sessions SET preview_user_id=?, preview_operation_id=?, "
                "preview_fingerprint=?, preview_expires_at=? WHERE token_digest=?",
                (target_user_id, operation_id, inventory["fingerprint"], expires_at, digest),
            )
        return {"operation_id": operation_id, **inventory["preview"]}

    def begin_guest_claim(
        self, *, secret: str, target_user_id: str, operation_id: str
    ) -> dict[str, Any] | None:
        """Fence guest workspace writes and return the transfer inventory snapshot."""
        digest = guest_secret_digest(secret)
        now_text = guest_time_text(normalize_guest_time())
        with self._lock, self._connect() as connection:
            session = connection.execute(
                "SELECT * FROM guest_sessions WHERE token_digest=?", (digest,)
            ).fetchone()
            if not session or session["revoked_at"] or str(session["expires_at"]) <= now_text:
                return None
            existing_user = str(session["claim_user_id"] or "")
            existing_op = str(session["claim_operation_id"] or "")
            if existing_op and existing_user != target_user_id:
                return None
            pending_same_operation = existing_user == target_user_id and existing_op == operation_id
            if (str(session["preview_user_id"] or "") != target_user_id
                or str(session["preview_operation_id"] or "") != operation_id
                or (str(session["preview_expires_at"] or "") <= now_text
                    and not pending_same_operation)):
                return None
            inventory = self._guest_claim_inventory(connection, str(session["owner_user_id"]))
            if str(session["preview_fingerprint"] or "") != inventory["fingerprint"]:
                return {"preview_changed": True}
            # New claim operations set the fence. Existing same-account retries
            # retain their fence across process restarts.
            connection.execute(
                "UPDATE guest_sessions SET claim_user_id=?, claim_operation_id=? "
                "WHERE token_digest=? AND revoked_at IS NULL",
                (target_user_id, operation_id, digest),
            )
            guest_user_id = str(session["owner_user_id"])
        return {
            "guest_user_id": guest_user_id,
            "notebooks": inventory["notebook_snapshot"],
            "sources": inventory["source_snapshot"],
            "fingerprint": inventory["fingerprint"],
            "expires_at": str(session["expires_at"]),
        }

    def release_guest_claim(
        self, *, secret: str, target_user_id: str, operation_id: str
    ) -> bool:
        """Release a pending fence only for its Cognito owner and guest credential."""
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "UPDATE guest_sessions SET claim_user_id=NULL, claim_operation_id=NULL "
                "WHERE token_digest=? AND revoked_at IS NULL AND claim_user_id=? "
                "AND claim_operation_id=?",
                (guest_secret_digest(secret), target_user_id, operation_id),
            )
        return cursor.rowcount == 1

    def guest_claim_cleanup_info(
        self, *, secret: str, target_user_id: str, operation_id: str
    ) -> tuple[str, list[str]] | None:
        """Return cleanup identifiers only for this owner's claim tombstone."""
        with self._connect() as connection:
            session = connection.execute(
                "SELECT owner_user_id, claim_result_text FROM guest_sessions "
                "WHERE token_digest=? AND revoked_at IS NOT NULL "
                "AND claim_user_id=? AND claim_operation_id=?",
                (guest_secret_digest(secret), target_user_id, operation_id),
            ).fetchone()
        if not session:
            return None
        result = _load(session["claim_result_text"], {})
        notebook_ids = result.get("notebook_ids", []) if isinstance(result, dict) else []
        return str(session["owner_user_id"]), [str(value) for value in notebook_ids]

    def guest_claim_transfer(
        self, *, secret: str, target_user_id: str, operation_id: str,
        expected_sources: list[tuple[str, str | None, str | None]],
        expected_notebooks: list[tuple[str, str, int]],
        expected_fingerprint: str,
        key_map: dict[str, str],
    ) -> dict[str, Any] | None:
        """Atomically transfer notebooks, source references, and claim fence.

        Copies are performed and verified by the application before this method.
        A source snapshot mismatch aborts without changing ownership so the
        request can be retried with a fresh copy plan. A valid guest active
        notebook becomes the account's active notebook in that same commit.
        """
        digest = guest_secret_digest(secret)
        now_text = guest_time_text(normalize_guest_time())
        with self._lock, self._connect() as connection:
            session = connection.execute(
                "SELECT * FROM guest_sessions WHERE token_digest=?", (digest,)
            ).fetchone()
            if not session:
                return None
            if session["revoked_at"]:
                if (str(session["claim_user_id"] or "") == target_user_id
                    and str(session["claim_operation_id"] or "") == operation_id
                    and str(session["claim_expires_at"] or "") > now_text):
                    return _load(session["claim_result_text"], {})
                return None
            if str(session["expires_at"] or "") <= now_text:
                return None
            if (str(session["claim_user_id"] or "") != target_user_id
                or str(session["claim_operation_id"] or "") != operation_id):
                return None
            guest_user_id = str(session["owner_user_id"])
            sources = connection.execute(
                "SELECT id, notebook_id, object_key, extracted_text_key "
                "FROM sources WHERE notebook_id IN "
                "(SELECT id FROM notebooks WHERE user_id=?) ORDER BY id",
                (guest_user_id,),
            ).fetchall()
            actual = sorted((str(row["id"]), row["object_key"], row["extracted_text_key"]) for row in sources)
            if actual != sorted(expected_sources):
                raise ValueError("Guest workspace changed during claim; retry preview")
            notebook_rows = connection.execute(
                "SELECT id, updated_at, conversation_revision FROM notebooks "
                "WHERE user_id=? ORDER BY id", (guest_user_id,)
            ).fetchall()
            actual_notebooks = [(str(r["id"]), str(r["updated_at"]), int(r["conversation_revision"] or 0)) for r in notebook_rows]
            if actual_notebooks != sorted(expected_notebooks):
                raise ValueError("Guest workspace changed during claim; retry preview")
            if self._guest_claim_inventory(connection, guest_user_id)["fingerprint"] != expected_fingerprint:
                raise ValueError("Guest workspace changed during claim; retry preview")
            for row in sources:
                source_id = str(row["id"])
                object_key = row["object_key"]
                extracted_key = row["extracted_text_key"]
                new_object = key_map.get(str(object_key), object_key) if object_key else None
                new_extracted = key_map.get(str(extracted_key), extracted_key) if extracted_key else None
                metadata = connection.execute(
                    "SELECT metadata_text FROM sources WHERE id=?", (source_id,)
                ).fetchone()
                payload = _load(metadata["metadata_text"] if metadata else None, {})
                if isinstance(payload, dict):
                    for field in ("object_key", "extracted_text_key"):
                        value = payload.get(field)
                        if value and str(value) in key_map:
                            payload[field] = key_map[str(value)]
                connection.execute(
                    "UPDATE sources SET object_key=?, extracted_text_key=?, metadata_text=? "
                    "WHERE id=?", (new_object, new_extracted, _dump(payload), source_id)
                )
            notebooks = connection.execute(
                "SELECT id FROM notebooks WHERE user_id=? ORDER BY id", (guest_user_id,)
            ).fetchall()
            notebook_ids = [str(row["id"]) for row in notebooks]
            guest_preferences_row = connection.execute(
                "SELECT preferences_text FROM users WHERE id=?", (guest_user_id,)
            ).fetchone()
            guest_preferences = _load(
                guest_preferences_row["preferences_text"] if guest_preferences_row else None,
                {},
            )
            active_guest_notebook = (
                str(guest_preferences.get("active_thread_id") or "").strip()
                if isinstance(guest_preferences, dict) else ""
            )
            for notebook_id in notebook_ids:
                # Saved authoring resources carry their own owner fence, as do
                # checkpoints. Transfer them with the parent in this transaction.
                for table in (
                    "student_artifacts", "student_artifact_versions",
                    "student_canvases", "student_canvas_versions",
                ):
                    connection.execute(
                        f"UPDATE {table} SET user_id=? WHERE notebook_id=? AND user_id=?",
                        (target_user_id, notebook_id, guest_user_id),
                    )
                connection.execute("UPDATE notebooks SET user_id=? WHERE id=? AND user_id=?",
                                   (target_user_id, notebook_id, guest_user_id))
            if active_guest_notebook in notebook_ids:
                account_preferences_row = connection.execute(
                    "SELECT preferences_text FROM users WHERE id=?", (target_user_id,)
                ).fetchone()
                account_preferences = _load(
                    account_preferences_row["preferences_text"]
                    if account_preferences_row else None,
                    {},
                )
                if not isinstance(account_preferences, dict):
                    account_preferences = {}
                connection.execute(
                    "UPDATE users SET preferences_text=?, updated_at=? WHERE id=?",
                    (
                        _dump({**account_preferences, "active_thread_id": active_guest_notebook}),
                        utc_now(),
                        target_user_id,
                    ),
                )
            result = {"notebook_ids": notebook_ids, "notebook_count": len(notebook_ids)}
            connection.execute(
                "UPDATE guest_sessions SET revoked_at=?, claim_user_id=?, "
                "claim_operation_id=?, claim_result_text=?, claim_expires_at=expires_at "
                "WHERE token_digest=? AND revoked_at IS NULL",
                (now_text, target_user_id, operation_id, _dump(result), digest),
            )
        return result

    def _bound_operations(self) -> StoreOperations:
        """Return operation groups, binding lazily for legacy test constructors."""
        operations = getattr(self, "_operations", None)
        if operations is None:
            operations = bind_store_operations(self)
            self._operations = operations
        return operations

    @staticmethod
    def _migrate_oauth_login_states(connection: sqlite3.Connection) -> None:
        """Rebuild legacy camelCase ``oauth_login_states`` to snake_case columns."""
        migrate_oauth_login_states(connection)

    @staticmethod
    def _migrate_users_table(connection: sqlite3.Connection) -> None:
        """Extend legacy camelCase ``users`` rows for the five-table schema."""
        migrate_users_table(connection)

    @staticmethod
    def _migrate_notebooks_conversation_revision(
        connection: sqlite3.Connection,
    ) -> None:
        """Add/repair ``conversation_revision`` for edit/revise CAS on existing DBs."""
        migrate_notebook_revision(connection)

    @staticmethod
    def _migrate_messages_revision_columns(
        connection: sqlite3.Connection,
    ) -> None:
        """Add/repair append-only message revision columns on existing local DBs."""
        migrate_message_revisions(connection)

    @staticmethod
    def _notebook_revision_value(row: Any) -> int:
        """Return a notebook ``conversation_revision``, treating NULL as 0."""
        try:
            return int(row["conversation_revision"] or 0)
        except (KeyError, IndexError, TypeError, ValueError):
            return 0

    @staticmethod
    def _message_revision_value(row: Any) -> int:
        """Return a message ``conversation_revision``, treating NULL as 0."""
        try:
            return int(row["conversation_revision"] or 0)
        except (KeyError, IndexError, TypeError, ValueError):
            return 0

    @staticmethod
    def _message_superseded_at(row: Any) -> int | None:
        """Return ``superseded_at_revision`` or ``None`` when unset/invalid."""
        try:
            value = row["superseded_at_revision"]
        except (KeyError, IndexError, TypeError):
            return None
        if value is None:
            return None
        try:
            return int(value)
        except (TypeError, ValueError):
            return None

    @staticmethod
    def _message_previous_id(row: Any) -> str | None:
        """Return ``previous_message_id`` when present."""
        try:
            value = row["previous_message_id"]
        except (KeyError, IndexError, TypeError):
            return None
        if value is None:
            return None
        text = str(value).strip()
        return text or None

    @classmethod
    def _is_active_at_revision(cls, row: Any, revision: int) -> bool:
        """Return whether *row* is visible in conversation snapshot *revision*."""
        if cls._message_revision_value(row) > revision:
            return False
        superseded = cls._message_superseded_at(row)
        if superseded is not None and superseded <= revision:
            return False
        return True

    @staticmethod
    def _active_at_revision_sql(alias: str = "") -> str:
        """SQL predicate for messages active at a bound revision parameter.

        The predicate expects two identical revision bind values.
        """
        prefix = f"{alias}." if alias else ""
        return (
            f"COALESCE({prefix}conversation_revision, 0) <= ? "
            f"AND ({prefix}superseded_at_revision IS NULL "
            f"OR {prefix}superseded_at_revision > ?)"
        )

    @classmethod
    def _public_message_dict(cls, row: Any) -> dict[str, Any]:
        """Map a messages row to the public chat-message dict shape."""
        meta = _load(row["metadata_text"], {})
        if not isinstance(meta, dict):
            meta = {}
        assessment = _load(row["assessment_text"], None)
        if isinstance(assessment, dict):
            meta["assessment"] = assessment
        cited = _load(row["cited_source_ids_text"], None)
        if cited is not None:
            meta["source_refs"] = cited
        if row["proposed_stage"]:
            meta["proposed_stage"] = row["proposed_stage"]
            meta["pending_transition_id"] = str(row["id"])
        if row["decision_status"]:
            meta["decision_status"] = row["decision_status"]
        return {
            "id": str(row["id"]),
            "role": str(row["role"]),
            "content": row["content"] or "",
            "metadata": meta,
            "created_at": row["created_at"],
            "is_error": bool(row["is_error"]),
            "feedback": None,
            "conversation_revision": cls._message_revision_value(row),
            "previous_message_id": cls._message_previous_id(row),
            "superseded_at_revision": cls._message_superseded_at(row),
        }

    @staticmethod
    def _is_coach_idempotency_marker_meta(meta: Any) -> bool:
        """Return whether *meta* is an internal coach idempotency marker."""
        return (
            isinstance(meta, dict)
            and meta.get("_internal_type") == _COACH_IDEMPOTENCY_MARKER
        )

    @classmethod
    def _message_is_visible(cls, row: Any) -> bool:
        """Return whether a persisted row belongs in the student transcript.

        Coach idempotency reservations and empty assistant transition
        skeletons are implementation details.  Keeping this predicate in the
        store makes full and paginated history projections agree.
        """
        meta = _load(row["metadata_text"], {})
        if cls._is_coach_idempotency_marker_meta(meta):
            return False
        role = str(row["role"] or "").strip().lower()
        if role == "assistant":
            try:
                has_content = bool(str(row["content"] or "").strip())
            except (KeyError, IndexError, TypeError):
                has_content = bool(row["has_content"])
            if not has_content:
                return False
        return True

    @staticmethod
    def _message_source_ids(row: Any, meta: dict[str, Any]) -> list[str]:
        """Extract stable source/attachment ids from one message row."""
        values: list[Any] = []
        cited = _load(row["cited_source_ids_text"], None)
        if cited is not None:
            values.append(cited)
        for key in ("source_ids", "attachment_source_ids", "source_refs", "attachments"):
            if key in meta:
                values.append(meta.get(key))

        source_ids: list[str] = []
        seen: set[str] = set()

        def add(value: Any) -> None:
            if isinstance(value, str):
                candidate = value.strip()
                if candidate and candidate not in seen:
                    seen.add(candidate)
                    source_ids.append(candidate)
                return
            if isinstance(value, dict):
                for key in ("id", "source_id", "sourceId"):
                    if value.get(key):
                        add(value[key])
                        break
                return
            if isinstance(value, (list, tuple, set)):
                for item in value:
                    add(item)

        for value in values:
            add(value)
        return source_ids

    @staticmethod
    def _message_slim_projection(row: Any) -> dict[str, Any]:
        """Build the metadata-only shape consumed by the HMW projection."""
        meta = _load(row["metadata_text"], {})
        if not isinstance(meta, dict):
            meta = {}
        assessment = _load(row["assessment_text"], None)
        if isinstance(assessment, dict):
            meta = dict(meta)
            meta["assessment"] = assessment
        cited = _load(row["cited_source_ids_text"], None)
        if cited is not None:
            meta = dict(meta)
            meta["source_refs"] = cited
        has_content = row["has_content"] if "has_content" in row.keys() else bool(
            str(row["content"] or "").strip()
        )
        return {
            "id": str(row["id"]),
            "role": str(row["role"]),
            "content": "visible" if bool(has_content) else "",
            "metadata": meta,
        }

    @staticmethod
    def _collect_idempotency_keys_from_meta(meta: Any) -> list[str]:
        """Extract non-empty coach/request idempotency keys from message metadata."""
        if not isinstance(meta, dict):
            return []
        keys: list[str] = []
        for field in ("idempotency_key", "coach_idempotency_key"):
            key = str(meta.get(field) or "").strip()
            if key:
                keys.append(key)
        return keys

    @staticmethod
    def _repair_misbound_local_foreign_keys(
        connection: sqlite3.Connection,
    ) -> None:
        """Repair notebooks created by the retired destructive user migration."""
        repair_misbound_notebook_foreign_key(connection)

    @staticmethod
    def _migrate_legacy_workspace(connection: sqlite3.Connection) -> None:
        """Copy legacy local workspace rows into the five production tables.

        The old tables remain untouched as a rollback source. Inserts are
        idempotent, so interrupted startup can safely retry. This compatibility
        path is SQLite-only; production DSQL is bootstrapped directly with the
        five-table schema.
        """

        def _table(name: str) -> bool:
            return connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
                (name,),
            ).fetchone() is not None

        if not _table("threads"):
            return

        user_ids = {
            str(row[0])
            for row in connection.execute("SELECT id FROM users").fetchall()
        }
        identifiers = {
            str(row[1]): str(row[0])
            for row in connection.execute("SELECT id, identifier FROM users").fetchall()
        }
        for row in connection.execute("SELECT * FROM threads").fetchall():
            value = dict(row)
            owner_id = str(value.get("userId") or "")
            if owner_id not in user_ids:
                owner_id = identifiers.get(str(value.get("userIdentifier") or ""), "")
            if not owner_id:
                continue
            metadata = _load(value.get("metadata"), {})
            if not isinstance(metadata, dict):
                metadata = {}
            tags = _load(value.get("tags"), [])
            if isinstance(tags, list):
                metadata["tags"] = tags
            stage, progress_text, settings_text = StudentStore._split_notebook_metadata(
                metadata
            )
            created_at = str(value.get("createdAt") or utc_now())
            connection.execute(
                """
                INSERT OR IGNORE INTO notebooks
                  (id, user_id, title, current_stage, progress_text,
                   settings_text, conversation_revision, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    str(value["id"]),
                    owner_id,
                    value.get("name"),
                    stage,
                    progress_text,
                    settings_text,
                    created_at,
                    created_at,
                ),
            )

        transition_by_id: dict[str, dict[str, Any]] = {}
        if _table("phase_transitions"):
            transition_by_id = {
                str(value["id"]): value
                for value in (
                    dict(row)
                    for row in connection.execute(
                        "SELECT * FROM phase_transitions"
                    ).fetchall()
                )
            }

        if _table("steps"):
            for row in connection.execute(
                "SELECT * FROM steps WHERE type IN ('user_message','assistant_message')"
            ).fetchall():
                value = dict(row)
                notebook_id = str(value.get("threadId") or "")
                if connection.execute(
                    "SELECT 1 FROM notebooks WHERE id=?", (notebook_id,)
                ).fetchone() is None:
                    continue
                metadata = _load(value.get("metadata"), {})
                if not isinstance(metadata, dict):
                    metadata = {}
                assessment = metadata.pop("assessment", None)
                cited = metadata.pop("source_refs", None)
                transition_id = str(metadata.get("pending_transition_id") or "")
                transition = transition_by_id.get(transition_id)
                proposed_stage = transition.get("toStage") if transition else None
                decision_status = transition.get("status") if transition else None
                decision_at = transition.get("resolvedAt") if transition else None
                if transition:
                    metadata.setdefault("from_stage", transition.get("fromStage"))
                    assessment = assessment or _load(transition.get("assessment"), {})
                connection.execute(
                    """
                    INSERT OR IGNORE INTO messages
                      (id, notebook_id, role, content, is_error, assessment_text,
                       cited_source_ids_text, proposed_stage, decision_status,
                       decision_at, metadata_text, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        str(value["id"]),
                        notebook_id,
                        "user" if value.get("type") == "user_message" else "assistant",
                        str(value.get("output") or ""),
                        int(bool(value.get("isError"))),
                        _dump(assessment) if isinstance(assessment, dict) else None,
                        _dump(cited) if cited is not None else None,
                        proposed_stage,
                        decision_status,
                        decision_at,
                        _dump(metadata),
                        str(value.get("createdAt") or utc_now()),
                    ),
                )

        if _table("notebook_sources"):
            for row in connection.execute("SELECT * FROM notebook_sources").fetchall():
                value = dict(row)
                notebook_id = str(value.get("threadId") or "")
                if connection.execute(
                    "SELECT 1 FROM notebooks WHERE id=?", (notebook_id,)
                ).fetchone() is None:
                    continue
                metadata = _load(value.get("metadata"), {})
                if not isinstance(metadata, dict):
                    metadata = {}
                path = str(value.get("path") or "").strip()
                storage_provider = str(metadata.get("storage_provider") or "local")
                object_key = metadata.get("object_key")
                if not object_key and (
                    path.startswith("users/") or storage_provider in {"s3", "memory"}
                ):
                    object_key = path or None
                elif path:
                    metadata.setdefault("local_path", path)
                extracted = str(value.get("extractedText") or "")
                if extracted:
                    # Kept inside the local compatibility row; _source_dict removes
                    # this private key before returning metadata to API callers.
                    metadata["_legacy_extracted_text"] = extracted
                created_at = str(value.get("createdAt") or utc_now())
                connection.execute(
                    """
                    INSERT OR IGNORE INTO sources
                      (id, notebook_id, kind, title, content_type, byte_size,
                       object_key, extracted_text_key, source_url, selected,
                       metadata_text, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
                    """,
                    (
                        str(value["id"]),
                        notebook_id,
                        str(value.get("kind") or "file"),
                        str(value.get("title") or "Untitled source"),
                        str(value.get("mime") or "application/octet-stream"),
                        max(0, int(value.get("size") or 0)),
                        object_key,
                        value.get("sourceUrl"),
                        int(bool(value.get("selected", 1))),
                        _dump(metadata),
                        created_at,
                        str(value.get("updatedAt") or created_at),
                    ),
                )

    def upsert_cognito_user(
        self,
        *,
        cognito_sub: str,
        identifier: str,
        email: str | None,
        display_name: str,
    ) -> dict[str, Any]:
        """Create or update a user row keyed by Cognito ``sub``.

        Never elevates role from client input. Preserves lecturer/admin roles.
        Does not store Cognito tokens.
        """
        from backend.auth_profiles import STUDENT_ROLE, resolve_role

        sub = str(cognito_sub or "").strip()
        if not sub:
            raise ValueError("cognito_sub is required")
        now = utc_now()
        safe_name = (display_name or "Student").strip()[:80] or "Student"
        safe_email = (email or "").strip() or None
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT id, role, display_name, email, preferences_text, cognito_sub "
                "FROM users WHERE cognito_sub = ?",
                (sub,),
            ).fetchone()
            created = False
            if row is None:
                row = connection.execute(
                    "SELECT id, role, display_name, email, preferences_text, cognito_sub "
                    "FROM users WHERE identifier = ?",
                    (identifier,),
                ).fetchone()
                if row is not None:
                    created = not bool(row["cognito_sub"])
            if row:
                existing_role = str(row["role"] or STUDENT_ROLE)
                role = resolve_role(existing_role)
                connection.execute(
                    "UPDATE users SET identifier = ?, cognito_sub = ?, email = ?, "
                    "display_name = ?, role = ?, updated_at = ?, last_login_at = ? "
                    "WHERE id = ?",
                    (
                        identifier,
                        sub,
                        safe_email,
                        safe_name,
                        role,
                        now,
                        now,
                        str(row["id"]),
                    ),
                )
                return {
                    "id": str(row["id"]),
                    "display_name": safe_name,
                    "role": role,
                    "created": created,
                }
            owner_id = str(uuid.uuid4())
            role = STUDENT_ROLE
            prefs = _dump({"role": role, "auth": "cognito"})
            inserted = connection.execute(
                "INSERT OR IGNORE INTO users ("
                "id, identifier, cognito_sub, email, display_name, role, "
                "preferences_text, created_at, updated_at, last_login_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    owner_id,
                    identifier,
                    sub,
                    safe_email,
                    safe_name,
                    role,
                    prefs,
                    now,
                    now,
                    now,
                ),
            )
            canonical = connection.execute(
                "SELECT id, role FROM users WHERE cognito_sub = ?",
                (sub,),
            ).fetchone()
            if canonical is None:
                raise ValueError("Cognito identity could not be linked safely")
            role = resolve_role(str(canonical["role"] or STUDENT_ROLE))
            connection.execute(
                "UPDATE users SET identifier = ?, email = ?, display_name = ?, "
                "role = ?, updated_at = ?, last_login_at = ? WHERE id = ?",
                (
                    identifier,
                    safe_email,
                    safe_name,
                    role,
                    now,
                    now,
                    str(canonical["id"]),
                ),
            )
            return {
                "id": str(canonical["id"]),
                "display_name": safe_name,
                "role": role,
                "created": inserted.rowcount == 1,
            }

    def get_user_by_cognito_sub(self, cognito_sub: str) -> dict[str, Any] | None:
        """Return a user profile dict for the Cognito subject, if present."""
        sub = str(cognito_sub or "").strip()
        if not sub:
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT id, identifier, cognito_sub, email, display_name, role, "
                "created_at, updated_at, last_login_at FROM users WHERE cognito_sub = ?",
                (sub,),
            ).fetchone()
        if not row:
            return None
        return self._user_profile_dict(row)

    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        """Return a user profile dict for the internal user id, if present."""
        owner_id = str(user_id or "").strip()
        if not owner_id:
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT id, identifier, cognito_sub, email, display_name, role, "
                "created_at, updated_at, last_login_at FROM users WHERE id = ?",
                (owner_id,),
            ).fetchone()
        if not row:
            return None
        return self._user_profile_dict(row)

    @staticmethod
    def _user_profile_dict(row: Any) -> dict[str, Any]:
        """Normalize a users row into the public profile shape."""
        return {
            "id": str(row["id"]),
            "identifier": str(row["identifier"]),
            "cognito_sub": row["cognito_sub"],
            "email": row["email"],
            "display_name": row["display_name"],
            "role": row["role"] or "student",
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "last_login_at": row["last_login_at"],
        }

    def save_oauth_login_state(
        self,
        *,
        state: str,
        code_verifier: str,
        created_at: str,
        expires_at: str,
    ) -> None:
        """Persist one-time OAuth state + PKCE verifier until callback."""
        state_value = str(state or "").strip()
        verifier = str(code_verifier or "").strip()
        if not state_value or not verifier:
            raise ValueError("state and code_verifier are required")
        with self._lock, self._connect() as connection:
            # Login is the natural bounded cleanup point; no scheduler is needed
            # for transient states abandoned before the callback.
            connection.execute(
                "DELETE FROM oauth_login_states WHERE expires_at <= ?",
                (created_at,),
            )
            connection.execute(
                """
                INSERT INTO oauth_login_states
                  (state, code_verifier, created_at, expires_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT (state) DO UPDATE SET
                  code_verifier=excluded.code_verifier,
                  created_at=excluded.created_at,
                  expires_at=excluded.expires_at
                """,
                (state_value, verifier, created_at, expires_at),
            )

    def consume_oauth_login_state(
        self, state: str, *, now_iso: str | None = None
    ) -> str | None:
        """Return and delete the PKCE verifier for *state*, or ``None`` if invalid."""
        state_value = str(state or "").strip()
        if not state_value:
            return None
        now_value = now_iso or utc_now()
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT code_verifier, expires_at FROM oauth_login_states WHERE state = ?",
                (state_value,),
            ).fetchone()
            connection.execute(
                "DELETE FROM oauth_login_states WHERE state = ?",
                (state_value,),
            )
            if row is None:
                return None
            if str(row["expires_at"] or "") <= now_value:
                return None
            return str(row["code_verifier"])

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=30)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA journal_mode = WAL")
        return connection

    def _ensure_user(self) -> str:
        with self._lock, self._connect() as connection:
            identifier_row = connection.execute(
                "SELECT id, cognito_sub, preferences_text FROM users "
                "WHERE identifier = ?",
                (self.identifier,),
            ).fetchone()
            if self.identifier.startswith("cognito:"):
                cognito_sub = self.identifier.removeprefix("cognito:").strip()
                if cognito_sub:
                    subject_row = connection.execute(
                        "SELECT id, cognito_sub, preferences_text FROM users "
                        "WHERE cognito_sub = ?",
                        (cognito_sub,),
                    ).fetchone()
                    if subject_row:
                        subject_id = str(subject_row["id"])
                        if (
                            identifier_row
                            and str(identifier_row["id"]) != subject_id
                        ):
                            # Repair the split-owner layout created by the first
                            # five-table local build: the canonical identifier
                            # row had no Cognito subject, while the authenticated
                            # profile remained under its legacy identifier.
                            duplicate_id = str(identifier_row["id"])
                            duplicate_preferences = _load(
                                identifier_row["preferences_text"], {}
                            )
                            subject_preferences = _load(
                                subject_row["preferences_text"], {}
                            )
                            if not isinstance(duplicate_preferences, dict):
                                duplicate_preferences = {}
                            if not isinstance(subject_preferences, dict):
                                subject_preferences = {}
                            connection.execute(
                                "UPDATE notebooks SET user_id=? WHERE user_id=?",
                                (subject_id, duplicate_id),
                            )
                            connection.execute(
                                "UPDATE users SET identifier=? WHERE id=?",
                                (f"legacy-orphan:{duplicate_id}", duplicate_id),
                            )
                            connection.execute(
                                "UPDATE users SET identifier=?, preferences_text=?, "
                                "updated_at=? WHERE id=?",
                                (
                                    self.identifier,
                                    _dump(
                                        {
                                            **duplicate_preferences,
                                            **subject_preferences,
                                        }
                                    ),
                                    utc_now(),
                                    subject_id,
                                ),
                            )
                            return subject_id
                        connection.execute(
                            "UPDATE users SET identifier=?, updated_at=? WHERE id=?",
                            (self.identifier, utc_now(), subject_id),
                        )
                        return subject_id
                    if identifier_row:
                        existing_sub = str(identifier_row["cognito_sub"] or "").strip()
                        if existing_sub and existing_sub != cognito_sub:
                            raise ValueError(
                                "Cognito store identifier is linked to another subject"
                            )
                        connection.execute(
                            "UPDATE users SET cognito_sub=?, updated_at=? WHERE id=?",
                            (cognito_sub, utc_now(), str(identifier_row["id"])),
                        )
                        return str(identifier_row["id"])
            if identifier_row:
                return str(identifier_row["id"])
            owner_id = str(uuid.uuid4())
            connection.execute(
                "INSERT INTO users (id, identifier, preferences_text, created_at, role) "
                "VALUES (?, ?, ?, ?, 'student')",
                (
                    owner_id,
                    self.identifier,
                    _dump({"role": "student", "auth": "none"}),
                    utc_now(),
                ),
            )
            return owner_id

    def get_user_preferences(self) -> dict[str, Any]:
        """Return the local user's preference metadata blob."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT preferences_text FROM users WHERE id = ?",
                (self.owner_id,),
            ).fetchone()
        if not row:
            return {}
        metadata = _load(row["preferences_text"], {})
        return metadata if isinstance(metadata, dict) else {}

    def update_user_preferences(self, patch: dict[str, Any]) -> None:
        """Merge preference keys into the local user's preferences_text."""
        if not patch:
            return
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT preferences_text FROM users WHERE id = ?",
                (self.owner_id,),
            ).fetchone()
            current = _load(row["preferences_text"] if row else None, {})
            if not isinstance(current, dict):
                current = {}
            next_metadata = {**current, **patch}
            connection.execute(
                "UPDATE users SET preferences_text = ?, updated_at = ? WHERE id = ?",
                (_dump(next_metadata), utc_now(), self.owner_id),
            )

    def create_thread(
        self,
        *,
        name: str = "New assignment chat",
        model_id: str,
        support_mode: str,
        assignment: dict[str, str] | None = None,
        quick_chat: bool = False,
        reader_notebook: bool = False,
        parent_notebook_id: str | None = None,
    ) -> str:
        """Create a notebook and return its id (``thread_id`` compatibility).

        New notebooks start on Guide coaching. Quick chats use a
        settings marker written atomically with the conversation root.
        """
        from backend.student_journey import DEFAULT_STAGE

        notebook_id = str(uuid.uuid4())
        now = utc_now()
        settings_blob = {
            "selected_model": model_id,
            "support_mode": support_mode,
            "assignment": assignment or {},
        }
        if reader_notebook:
            settings_blob["reader_notebook"] = True
        if quick_chat:
            settings_blob["quick_chat"] = True
            if parent_notebook_id is not None:
                settings_blob["reader_parent_notebook_id"] = parent_notebook_id
        with self._lock, self._connect() as connection:
            connection.execute(
                """
                INSERT INTO notebooks
                  (id, user_id, title, current_stage, progress_text, settings_text,
                   conversation_revision, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    notebook_id,
                    self.owner_id,
                    name,
                    DEFAULT_STAGE,
                    _dump({"response_detail": DEFAULT_RESPONSE_DETAIL}),
                    _dump(settings_blob),
                    now,
                    now,
                ),
            )
        return notebook_id

    def get_thread(self, thread_id: str) -> dict[str, Any] | None:
        """Return one owned notebook in the legacy thread-shaped dict."""
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT * FROM notebooks
                WHERE id = ? AND user_id = ?
                """,
                (thread_id, self.owner_id),
            ).fetchone()
        return self._thread_dict(row) if row else None

    def ensure_library_thread(self) -> str:
        """Return a stable private storage anchor without creating a user-visible conversation."""
        thread_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f"codesign-library:{self.owner_id}"))
        now = utc_now()
        with self._lock, self._connect() as connection:
            connection.execute(
                """INSERT INTO notebooks
                    (id, user_id, title, current_stage, progress_text, settings_text,
                     conversation_revision, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT (id) DO NOTHING""",
                (thread_id, self.owner_id, "Library storage", DEFAULT_STAGE, "{}",
                 _dump({"reader_library": True}), now, now),
            )
        return thread_id

    def owned_sources(self, source_ids: list[str] | None = None, *,
                      include_extracted_text: bool = False) -> list[dict[str, Any]]:
        """Read only source rows attached to this owner's storage or conversations."""
        if source_ids == []:
            return []
        parameters = [self.owner_id]
        criteria = ""
        if source_ids is not None:
            criteria = " AND s.id IN (" + ",".join("?" for _ in source_ids) + ")"
            parameters.extend(source_ids)
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT s.* FROM sources s JOIN notebooks n ON n.id=s.notebook_id "
                "WHERE n.user_id=?" + criteria + " ORDER BY s.created_at DESC, s.id",
                parameters,
            ).fetchall()
        return [self._source_dict(row, include_extracted_text=include_extracted_text) for row in rows]

    def set_reader_source_link(self, thread_id: str, source_id: str, selected: bool | None) -> None:
        """Merge a source membership or explicit detach into a settings-only update."""
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?", (thread_id, self.owner_id)
                ).fetchone()
                if row is None:
                    raise ValueError("Notebook not found")
                metadata = self._thread_dict(row)["metadata"]
                if metadata.get("reader_library"):
                    raise ValueError("Invalid source destination")
                links = dict(metadata.get("reader_source_links") or {})
                links[source_id] = selected
                metadata["reader_source_links"] = links
                if selected is True:
                    metadata["allow_model_knowledge"] = False
                if self._update_settings_text_only(connection, thread_id, row, metadata):
                    return
        raise ConversationRevisionConflictError("Sources changed. Refresh sources.")

    def list_threads(
        self, search: str = "", folder_id: str | None = None
    ) -> list[dict[str, Any]]:
        """List owned notebooks ordered by recent activity.

        *folder_id* is ignored (folder organization was removed).
        """
        del folder_id
        clauses = ["n.user_id = ?"]
        parameters: list[Any] = [self.owner_id]
        if search.strip():
            needle = f"%{search.strip().lower()}%"
            clauses.append(
                "(LOWER(COALESCE(n.title, '')) LIKE ? OR EXISTS "
                "(SELECT 1 FROM messages m WHERE m.notebook_id=n.id AND "
                "COALESCE(m.conversation_revision, 0) <= "
                "COALESCE(n.conversation_revision, 0) AND "
                "(m.superseded_at_revision IS NULL OR "
                "m.superseded_at_revision > COALESCE(n.conversation_revision, 0)) "
                "AND LOWER(COALESCE(m.content,'')) LIKE ?))"
            )
            parameters.extend([needle, needle])
        with self._connect() as connection:
            rows = connection.execute(
                f"""
                SELECT n.*,
                       COUNT(CASE
                           WHEN m.metadata_text NOT LIKE '%"_internal_type": "coach_idempotency"%'
                            AND COALESCE(m.conversation_revision, 0) <=
                                COALESCE(n.conversation_revision, 0)
                            AND (
                                m.superseded_at_revision IS NULL
                                OR m.superseded_at_revision >
                                   COALESCE(n.conversation_revision, 0)
                            )
                           THEN m.id
                       END) AS messageCount,
                       SUM(CASE
                           WHEN m.role='user'
                            AND COALESCE(m.conversation_revision, 0) <=
                                COALESCE(n.conversation_revision, 0)
                            AND (
                                m.superseded_at_revision IS NULL
                                OR m.superseded_at_revision >
                                   COALESCE(n.conversation_revision, 0)
                            )
                           THEN 1 ELSE 0
                       END) AS studentTurnCount,
                       (
                         SELECT recent.content
                         FROM messages recent
                         WHERE recent.notebook_id=n.id
                           AND recent.role='user'
                           AND COALESCE(recent.conversation_revision, 0) <=
                               COALESCE(n.conversation_revision, 0)
                           AND (
                               recent.superseded_at_revision IS NULL
                               OR recent.superseded_at_revision >
                                  COALESCE(n.conversation_revision, 0)
                           )
                         ORDER BY recent.created_at DESC, recent.id DESC
                         LIMIT 1
                       ) AS latestUserMessage,
                       MAX(CASE
                           WHEN m.role IN ('user', 'assistant')
                                AND m.metadata_text NOT LIKE '%"_internal_type": "coach_idempotency"%'
                                AND COALESCE(m.conversation_revision, 0) <= COALESCE(n.conversation_revision, 0)
                                AND (m.superseded_at_revision IS NULL
                                     OR m.superseded_at_revision > COALESCE(n.conversation_revision, 0))
                           THEN m.created_at
                       END) AS lastMessageAt,
                       MAX(COALESCE(
                           CASE
                               WHEN m.metadata_text NOT LIKE '%"_internal_type": "coach_idempotency"%'
                                AND COALESCE(m.conversation_revision, 0) <=
                                    COALESCE(n.conversation_revision, 0)
                                AND (
                                    m.superseded_at_revision IS NULL
                                    OR m.superseded_at_revision >
                                       COALESCE(n.conversation_revision, 0)
                                )
                               THEN m.created_at
                           END,
                           n.updated_at,
                           n.created_at
                       )) AS lastActivity
                FROM notebooks n
                LEFT JOIN messages m ON m.notebook_id=n.id
                WHERE {' AND '.join(clauses)}
                GROUP BY n.id
                ORDER BY lastActivity DESC
                """,
                parameters,
            ).fetchall()
        threads = [self._thread_dict(row) for row in rows]
        return [thread for thread in threads if not thread["metadata"].get("reader_library")]

    def _thread_dict(self, row: Any) -> dict[str, Any]:
        """Map a notebooks row to the thread-shaped dict expected by callers."""
        progress = _load(row["progress_text"], {})
        if not isinstance(progress, dict):
            progress = {}
        settings_blob = _load(row["settings_text"], {})
        if not isinstance(settings_blob, dict):
            settings_blob = {}
        current_stage = str(row["current_stage"] or DEFAULT_STAGE)
        try:
            conversation_revision = int(row["conversation_revision"] or 0)
        except (KeyError, TypeError, ValueError):
            conversation_revision = 0
        journey = {
            **{key: progress[key] for key in _PROGRESS_KEYS if key in progress},
            "current_stage": current_stage,
            "completed_stages": progress.get("completed_stages") or [],
            "stage_notes": progress.get("stage_notes") or {},
            "working_conclusion": progress.get("working_conclusion") or "",
            "critical_reflection": progress.get("critical_reflection") or "",
            "response_detail": progress.get("response_detail") or DEFAULT_RESPONSE_DETAIL,
        }
        metadata: dict[str, Any] = {
            **settings_blob,
            "learning_journey": journey,
            "thinking_stage": current_stage,
            "response_detail": journey["response_detail"],
            "conversation_revision": conversation_revision,
        }
        for key in (
            "learning_summary",
            "working_conclusion",
            "understanding_change",
            "critical_understanding",
        ):
            if key in progress and progress[key] not in (None, ""):
                metadata[key] = progress[key]
        value = {
            "id": str(row["id"]),
            "name": row["title"],
            "createdAt": row["created_at"],
            "userId": row["user_id"],
            "userIdentifier": self.identifier,
            "tags": settings_blob.get("tags") or [],
            "conversation_revision": conversation_revision,
            "metadata": metadata,
        }
        for key in (
            "messageCount",
            "studentTurnCount",
            "latestUserMessage",
            "lastActivity",
            "lastMessageAt",
        ):
            if key in row.keys():
                value[key] = row[key]
        return value

    def update_thread(
        self,
        thread_id: str,
        *,
        name: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        """Rename and/or merge metadata in one retryable database transaction.

        The owned-row SELECT, Python merge, and UPDATE deliberately share one
        connection. Aurora DSQL can therefore detect an OCC conflict instead of
        allowing a stale settings write to overwrite a newly confirmed stage.
        """
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not row:
                raise ValueError("Chat not found")
            thread = self._thread_dict(row)
            current_meta = dict(thread.get("metadata") or {})
            if metadata:
                current_meta = {**current_meta, **metadata}
                if "learning_journey" in metadata and isinstance(
                    metadata.get("learning_journey"), dict
                ):
                    # Trusted internal journey updates replace the normalized
                    # journey snapshot. Public API models exclude this field.
                    current_meta["learning_journey"] = metadata["learning_journey"]
                journey_meta = dict(current_meta.get("learning_journey") or {})
                for key in _PROGRESS_KEYS:
                    if key in metadata:
                        journey_meta[key] = metadata[key]
                current_meta["learning_journey"] = journey_meta
            current_stage, progress_text, settings_text = self._split_notebook_metadata(
                current_meta
            )
            title = (
                name.strip()[:120]
                if name is not None
                else thread.get("name")
            )
            connection.execute(
                """
                UPDATE notebooks
                SET title=?, current_stage=?, progress_text=?, settings_text=?,
                    updated_at=?
                WHERE id=? AND user_id=?
                """,
                (
                    title,
                    current_stage,
                    progress_text,
                    settings_text,
                    utc_now(),
                    thread_id,
                    self.owner_id,
                ),
            )

    _SETTINGS_MERGE_ATTEMPTS = 8

    def _update_settings_text_only(
        self,
        connection: Any,
        thread_id: str,
        row: Any,
        metadata: dict[str, Any],
    ) -> bool:
        """Write ``settings_text`` without changing stage or conversation revision.

        The live ``current_stage`` column is copied into the metadata blob so
        ``_split_notebook_metadata`` cannot persist a stale journey stage. The
        UPDATE predicate uses ``updated_at`` so a concurrent settings writer
        forces a retry instead of last-write-wins.

        Args:
            connection: Open store connection.
            thread_id: Owned notebook id.
            row: Notebooks row selected in this transaction.
            metadata: Merged metadata after the caller mutated settings keys.

        Returns:
            ``True`` when one owned row was updated.
        """
        live_stage = str(row["current_stage"] or DEFAULT_STAGE)
        journey = dict(metadata.get("learning_journey") or {})
        journey["current_stage"] = live_stage
        metadata["learning_journey"] = journey
        metadata["thinking_stage"] = live_stage
        _, _, settings_text = self._split_notebook_metadata(metadata)
        now = utc_now()
        expected_updated_at = row["updated_at"]
        if expected_updated_at:
            updated = connection.execute(
                """
                UPDATE notebooks
                SET settings_text=?, updated_at=?
                WHERE id=? AND user_id=? AND updated_at=?
                """,
                (
                    settings_text,
                    now,
                    thread_id,
                    self.owner_id,
                    expected_updated_at,
                ),
            )
        else:
            updated = connection.execute(
                """
                UPDATE notebooks
                SET settings_text=?, updated_at=?
                WHERE id=? AND user_id=?
                """,
                (settings_text, now, thread_id, self.owner_id),
            )
        return int(getattr(updated, "rowcount", 0) or 0) > 0

    def start_or_get_deep_review_job(
        self,
        thread_id: str,
        *,
        review_id: str,
        reviewed_revision: int,
        stage_at_start: str,
        source_ids: list[str],
        message_ids: list[str],
        base_checkpoint_revision: int | None = None,
        base_checkpoint_version: int | None = None,
    ) -> tuple[dict[str, Any], bool]:
        """Persist a queued Deep Review job, or return the in-flight job.

        Does not insert transcript rows or change ``current_stage`` /
        ``conversation_revision``. Duplicate starts while a job is queued or
        running reuse that job.

        Args:
            thread_id: Owned notebook id.
            review_id: Candidate id used only when this call creates a job.
            reviewed_revision: Conversation revision frozen at enqueue.
            stage_at_start: Thinking Path stage at enqueue.
            source_ids: Selected source ids frozen at enqueue.
            message_ids: Active message ids frozen at enqueue.
            base_checkpoint_revision: Prior checkpoint revision frozen at
                enqueue, when a checkpoint-capable snapshot exists.
            base_checkpoint_version: Prior checkpoint version frozen at enqueue.

        Returns:
            ``(job, created)`` where *created* is ``True`` only for a new job.

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_KEY,
            deep_review_job_is_active,
            new_deep_review_job,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        if not cleaned_id:
            raise ValueError("review_id is required")
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                existing = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if deep_review_job_is_active(existing):
                    return existing, False
                job = new_deep_review_job(
                    review_id=cleaned_id,
                    reviewed_revision=reviewed_revision,
                    stage_at_start=stage_at_start,
                    source_ids=source_ids,
                    message_ids=message_ids,
                    started_at=utc_now(),
                    base_checkpoint_revision=base_checkpoint_revision,
                    base_checkpoint_version=base_checkpoint_version,
                )
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return job, True
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review could be queued"
        )

    def mark_deep_review_job_running(
        self,
        thread_id: str,
        review_id: str,
        *,
        lease_owner: str | None = None,
        lease_seconds: int | None = None,
        max_attempts: int | None = None,
    ) -> bool:
        """Claim a queued (or expired-lease) Deep Review job for one worker.

        With lease arguments this is an atomic claim: a running job whose
        lease is still valid is owned by another live worker, while an
        expired-lease running job can be reclaimed only before invocation.
        Reclaiming increments ``attempts``. Without lease arguments the legacy
        idempotent behaviour is preserved for uninvoked jobs.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id that must still own the in-flight slot.
            lease_owner: Claimant token persisted for result fencing.
            lease_seconds: Claim lease length; the worker heartbeats it.
            max_attempts: Claim refusal bound for crashed-worker recovery.

        Returns:
            ``True`` when this worker claimed (or already owns) the job.

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_JOB_QUEUED,
            DEEP_REVIEW_JOB_RUNNING,
            _parse_job_timestamp,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                if job.get("invoked_at"):
                    return False
                status = str(job.get("status") or "")
                if status == DEEP_REVIEW_JOB_RUNNING and lease_owner is None:
                    # Legacy compatibility: re-marking a running job succeeds.
                    return True
                if status == DEEP_REVIEW_JOB_RUNNING:
                    lease_expiry = _parse_job_timestamp(job.get("lease_expires_at"))
                    now = datetime.now(timezone.utc)
                    if lease_expiry is not None and lease_expiry > now:
                        return False
                if status not in {
                    DEEP_REVIEW_JOB_QUEUED,
                    DEEP_REVIEW_JOB_RUNNING,
                }:
                    return False
                attempts = int(job.get("attempts") or 0)
                if max_attempts is not None and attempts >= max(1, int(max_attempts)):
                    return False
                job["status"] = DEEP_REVIEW_JOB_RUNNING
                job["attempts"] = attempts + 1
                job["lease_owner"] = str(lease_owner or "").strip() or None
                job["lease_expires_at"] = (
                    (
                        datetime.now(timezone.utc) + timedelta(seconds=int(lease_seconds))
                    ).isoformat()
                    if lease_seconds
                    else None
                )
                job["updated_at"] = utc_now()
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review could start"
        )

    def heartbeat_deep_review_job(
        self,
        thread_id: str,
        review_id: str,
        *,
        lease_owner: str,
        lease_seconds: int,
    ) -> bool:
        """Extend one running Deep Review job's lease for its current owner.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id claimed by ``lease_owner``.
            lease_owner: Claimant token from the successful claim.
            lease_seconds: New lease length from now.

        Returns:
            ``True`` when the lease was extended; ``False`` when the job is
            missing, not running, or claimed by a different owner (the
            caller's claim was superseded and it must not persist results).

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_JOB_RUNNING,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        cleaned_owner = str(lease_owner or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                if str(job.get("status") or "") != DEEP_REVIEW_JOB_RUNNING:
                    return False
                if str(job.get("lease_owner") or "").strip() != cleaned_owner:
                    return False
                job["lease_expires_at"] = (
                    datetime.now(timezone.utc) + timedelta(seconds=int(lease_seconds))
                ).isoformat()
                job["updated_at"] = utc_now()
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the Deep Review lease could renew"
        )

    def complete_deep_review_job(
        self,
        thread_id: str,
        *,
        review_id: str,
        snapshot: dict[str, Any],
        lease_owner: str | None = None,
    ) -> None:
        """Persist a Deep Review snapshot and mark the job completed.

        Resets ``coaching_turns_since_deep_review`` to ``0``. Does not insert
        messages, change ``current_stage``, or require a matching
        ``conversation_revision``. When ``lease_owner`` is supplied, a
        supersedence fence applies: a worker whose claim was re-claimed by a
        newer live lease cannot commit a duplicate or stale result — the
        re-claimed job's own completion is the only authoritative write.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id that must still own the in-flight slot.
            snapshot: Validated ``deep_review_snapshot`` payload.
            lease_owner: Claimant token from the successful claim.

        Raises:
            ValueError: When the notebook is missing.
            ConversationRevisionConflictError: When settings could not be saved.
        """
        from backend.specialists.review_orchestration import (
            COUNTER_SETTINGS_KEY,
            DEEP_REVIEW_JOB_COMPLETED,
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_SNAPSHOT_KEY,
            deep_review_job_is_active,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        if not isinstance(snapshot, dict) or not snapshot:
            raise ValueError("Deep Review snapshot is required")
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return
                if not deep_review_job_is_active(job):
                    return
                if not self._deep_review_lease_held(job, lease_owner):
                    return
                now = utc_now()
                job["status"] = DEEP_REVIEW_JOB_COMPLETED
                job["updated_at"] = now
                job["error_code"] = None
                job["lease_owner"] = None
                job["lease_expires_at"] = None
                metadata[DEEP_REVIEW_JOB_KEY] = job
                metadata[DEEP_REVIEW_SNAPSHOT_KEY] = dict(snapshot)
                metadata[COUNTER_SETTINGS_KEY] = 0
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review could be saved"
        )

    @staticmethod
    def _deep_review_lease_held(job: dict[str, Any], lease_owner: str | None) -> bool:
        """Return whether *lease_owner* may transition one claimed job.

        Administrative callers may omit a token. A worker must still hold
        the persisted token, even when the replacement lease has expired.
        """
        if lease_owner is None:
            return True
        persisted_owner = str(job.get("lease_owner") or "").strip()
        return bool(persisted_owner) and persisted_owner == lease_owner.strip()

    def fail_deep_review_job(
        self,
        thread_id: str,
        *,
        review_id: str,
        error_code: str,
        lease_owner: str | None = None,
    ) -> None:
        """Mark a Deep Review job failed without changing the counter or snapshot.

        The same supersedence fence as completion applies: a worker whose
        claim was re-claimed by a newer live lease cannot overwrite the
        winner's terminal state.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id that must still own the in-flight slot.
            error_code: Privacy-safe failure code such as ``review_timeout``.
            lease_owner: Claimant token from the successful claim, when the
                caller is a worker; administrative callers omit it.

        Raises:
            ValueError: When the notebook is missing.
            ConversationRevisionConflictError: When settings could not be saved.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_FAILED,
            DEEP_REVIEW_JOB_KEY,
            deep_review_job_is_active,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        cleaned_error = str(error_code or "").strip() or "review_failed"
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return
                if not deep_review_job_is_active(job):
                    return
                if not self._deep_review_lease_held(job, lease_owner):
                    return
                job["status"] = DEEP_REVIEW_JOB_FAILED
                job["updated_at"] = utc_now()
                job["error_code"] = cleaned_error
                job["lease_owner"] = None
                job["lease_expires_at"] = None
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review could be marked failed"
        )

    def request_deep_review_cancellation(self, thread_id: str, review_id: str) -> bool:
        """Record the owner's request to cancel one Deep Review job.

        A queued job has not been claimed and cannot have invoked the paid
        model, so it is cancelled immediately. A claimed (running) job first
        records ``cancel_requested`` and keeps its lease: only its live worker
        — at a phase boundary — or lease expiry may move it to a terminal
        state, so a billable invocation is never silently discarded or
        silently re-run.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id to cancel.

        Returns:
            ``True`` when the request was recorded (or was already requested),
            ``False`` for a terminal or missing job.

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_ERROR_CANCELLED,
            DEEP_REVIEW_JOB_CANCEL_REQUESTED,
            DEEP_REVIEW_JOB_CANCELLED,
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_JOB_QUEUED,
            DEEP_REVIEW_JOB_RUNNING,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                status = str(job.get("status") or "")
                if status == DEEP_REVIEW_JOB_CANCEL_REQUESTED:
                    return True
                if status not in {DEEP_REVIEW_JOB_QUEUED, DEEP_REVIEW_JOB_RUNNING}:
                    return False
                now = utc_now()
                job["updated_at"] = now
                if status == DEEP_REVIEW_JOB_QUEUED:
                    job["status"] = DEEP_REVIEW_JOB_CANCELLED
                    job["error_code"] = DEEP_REVIEW_ERROR_CANCELLED
                else:
                    job["status"] = DEEP_REVIEW_JOB_CANCEL_REQUESTED
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review cancellation could be recorded"
        )

    def cancel_deep_review_job(
        self,
        thread_id: str,
        review_id: str,
        *,
        lease_owner: str | None = None,
        error_code: str = "review_cancelled",
    ) -> bool:
        """Move one uninvoked cancel-requested job to ``cancelled``.

        The same supersedence fence as completion applies: only the worker
        that owns the live claim (or an administrative caller without a
        token, e.g. lease-expiry recovery) may acknowledge the request.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id in the ``cancel_requested`` state.
            lease_owner: Claimant token, when the caller is the live worker.
            error_code: Terminal cancellation error code.

        Returns:
            ``True`` when the job became ``cancelled``; ``False`` when it is
            missing, not cancel-requested, or fenced by a newer live claim.

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_CANCEL_REQUESTED,
            DEEP_REVIEW_JOB_CANCELLED,
            DEEP_REVIEW_JOB_KEY,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                if str(job.get("status") or "") != DEEP_REVIEW_JOB_CANCEL_REQUESTED:
                    return False
                if job.get("invoked_at"):
                    return False
                if not self._deep_review_lease_held(job, lease_owner):
                    return False
                job["status"] = DEEP_REVIEW_JOB_CANCELLED
                job["updated_at"] = utc_now()
                job["error_code"] = str(error_code or "").strip() or "review_cancelled"
                job["lease_owner"] = None
                job["lease_expires_at"] = None
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review could be cancelled"
        )

    def mark_deep_review_job_invoked(
        self,
        thread_id: str,
        review_id: str,
        *,
        lease_owner: str,
        lease_seconds: int,
    ) -> bool:
        """Durably mark that the billable provider invocation has started.

        Once ``invoked_at`` is persisted, the external outcome is unknown if
        the worker dies before committing: recovery must surface ambiguity
        instead of blindly re-running the possibly-successful billable call.

        Args:
            thread_id: Owned notebook id.
            review_id: Job id claimed by ``lease_owner``.
            lease_owner: Claimant token from the successful claim.
            lease_seconds: New lease length from now (the invocation is
                covered by the held lease).

        Returns:
            ``True`` when the marker was persisted for the current owner;
            ``False`` when the job is missing, not running, already invoked,
            or the claim was superseded (the caller must not invoke).

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_JOB_RUNNING,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        cleaned_owner = str(lease_owner or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                if str(job.get("status") or "") != DEEP_REVIEW_JOB_RUNNING:
                    return False
                if str(job.get("lease_owner") or "").strip() != cleaned_owner:
                    return False
                if job.get("invoked_at"):
                    return False
                job["invoked_at"] = utc_now()
                job["lease_expires_at"] = (
                    datetime.now(timezone.utc) + timedelta(seconds=int(lease_seconds))
                ).isoformat()
                job["updated_at"] = utc_now()
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the Deep Review invocation could be marked"
        )

    def mark_deep_review_job_ambiguous(
        self,
        thread_id: str,
        review_id: str,
        *,
        error_code: str = "review_outcome_unknown",
    ) -> bool:
        """Mark one invoked job whose external outcome cannot be known.

        Used on recovery only: the job's claim lease has lapsed after the
        billable invocation started but before a result was committed. The
        transition fails closed against a live worker — if the lease is
        still valid (or was renewed by a healthy owner), nothing changes.

        Args:
            thread_id: Owned notebook id.
            review_id: Invoked job id in ``running`` or ``cancel_requested``.
            error_code: Privacy-safe ambiguity code.

        Returns:
            ``True`` when the job became ``ambiguous``; ``False`` otherwise.

        Raises:
            ValueError: When the notebook is missing.
        """
        from backend.specialists.review_orchestration import (
            DEEP_REVIEW_JOB_AMBIGUOUS,
            DEEP_REVIEW_JOB_CANCEL_REQUESTED,
            DEEP_REVIEW_JOB_KEY,
            DEEP_REVIEW_JOB_RUNNING,
            _parse_job_timestamp,
            parse_deep_review_job,
        )

        cleaned_id = str(review_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                job = parse_deep_review_job(metadata.get(DEEP_REVIEW_JOB_KEY))
                if not job or str(job.get("review_id") or "") != cleaned_id:
                    return False
                if job.get("status") not in {
                    DEEP_REVIEW_JOB_RUNNING,
                    DEEP_REVIEW_JOB_CANCEL_REQUESTED,
                } or not job.get("invoked_at"):
                    return False
                lease_expiry = _parse_job_timestamp(job.get("lease_expires_at"))
                if lease_expiry is not None and lease_expiry > datetime.now(timezone.utc):
                    return False
                job["status"] = DEEP_REVIEW_JOB_AMBIGUOUS
                job["updated_at"] = utc_now()
                job["error_code"] = (
                    str(error_code or "").strip() or "review_outcome_unknown"
                )
                job["lease_owner"] = None
                job["lease_expires_at"] = None
                metadata[DEEP_REVIEW_JOB_KEY] = job
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before Deep Review ambiguity could be recorded"
        )

    def start_or_get_stage_review_job(
        self,
        thread_id: str,
        *,
        stage_id: str,
        notebook_revision: int | None = None,
        job_id: str | None = None,
        reason: str = "completion",
        target_token: str | None = None,
        message_ids: list[str] | None = None,
    ) -> tuple[dict[str, Any], bool]:
        """Mark one stage review as queued, or return the in-flight/complete job.

        When a completed checkpoint's ``conversation_revision`` is older than
        ``notebook_revision``, the job is re-queued so a revisit can replace
        that stage's Review slice.

        Args:
            thread_id: Owned notebook id.
            stage_id: Completed Thinking Path stage id.
            notebook_revision: Conversation revision used for revisit refresh.
                Defaults to the notebook's current revision when omitted.
            job_id: Optional durable fencing id. A new id is generated when
                omitted; old callers remain compatible.
            reason: ``completion`` or ``revisit_exit`` metadata for the job.
            target_token: Optional revisit-dirty token represented by the job.
            message_ids: Optional frozen active stage-message ids.

        Returns:
            ``(blob, created)`` where *created* is ``True`` only when this call
            newly queued the stage.

        Raises:
            ValueError: Missing notebook or unknown stage.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_REASON_COMPLETION,
            STAGE_REVIEW_QUEUED,
            STAGE_REVIEW_SCOPE_VERSION,
            parse_journey_stage_reviews,
            stage_review_should_enqueue,
        )
        from backend.student_journey import STAGE_BY_ID

        cleaned_stage = str(stage_id or "").strip()
        if cleaned_stage not in STAGE_BY_ID:
            raise ValueError(f"Unknown thinking stage: {cleaned_stage}")
        now = utc_now()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                thread = self._thread_dict(row)
                metadata = dict(thread.get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                if notebook_revision is None:
                    try:
                        revision = int(thread.get("conversation_revision") or 0)
                    except (TypeError, ValueError):
                        revision = 0
                else:
                    try:
                        revision = int(notebook_revision)
                    except (TypeError, ValueError):
                        revision = 0
                if not stage_review_should_enqueue(
                    blob,
                    stage_id=cleaned_stage,
                    notebook_revision=revision,
                ):
                    return blob, False
                cleaned_job_id = str(job_id or uuid.uuid4()).strip() or str(uuid.uuid4())
                frozen_message_ids = [
                    str(item).strip()
                    for item in (message_ids or [])
                    if str(item).strip()
                ][:256]
                if message_ids is None:
                    frozen_message_ids = self._stage_message_ids(
                        connection,
                        thread_id=thread_id,
                        stage_id=cleaned_stage,
                        active_revision=revision,
                    )
                blob["jobs"][cleaned_stage] = {
                    "status": STAGE_REVIEW_QUEUED,
                    "job_id": cleaned_job_id,
                    "review_id": cleaned_job_id,
                    "reason": str(reason or STAGE_REVIEW_REASON_COMPLETION).strip()
                    or STAGE_REVIEW_REASON_COMPLETION,
                    "target_token": str(target_token or "").strip() or None,
                    "conversation_revision": max(0, revision),
                    "message_ids": frozen_message_ids,
                    "scope_frozen": True,
                    "scope_version": STAGE_REVIEW_SCOPE_VERSION,
                    "updated_at": now,
                    "started_at": None,
                    "lease_token": None,
                    "lease_expires_at": None,
                    "error_code": None,
                }
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return blob, True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review could be queued"
        )

    def _stage_message_ids(
        self,
        connection: Any,
        *,
        thread_id: str,
        stage_id: str,
        active_revision: int,
    ) -> list[str]:
        """Return active message ids evidenced in one Thinking Path stage.

        The list is captured inside the same transaction as a stage transition
        or coach turn.  It is intentionally metadata-based so it works for
        legacy rows and never copies private transcript content into settings.
        """
        rows = connection.execute(
            f"""
            SELECT id, metadata_text, assessment_text
            FROM messages
            WHERE notebook_id=?
              AND {self._active_at_revision_sql()}
            ORDER BY created_at ASC, id ASC
            """,
            (thread_id, active_revision, active_revision),
        ).fetchall()
        ids: list[str] = []
        for row in rows:
            metadata = _load(row["metadata_text"], {})
            if not isinstance(metadata, dict):
                metadata = {}
            assessment = _load(row["assessment_text"], {})
            if not isinstance(assessment, dict):
                assessment = {}
            row_stage = str(metadata.get("thinking_stage") or "").strip()
            assessed_stage = str(assessment.get("current_stage") or "").strip()
            if row_stage != stage_id and assessed_stage != stage_id:
                continue
            message_id = str(row["id"] or "").strip()
            if message_id:
                ids.append(message_id)
        return ids[-256:]

    @staticmethod
    def _stage_review_job_id(job: dict[str, Any] | None) -> str:
        """Return the durable fencing id from one normalized stage job."""
        if not isinstance(job, dict):
            return ""
        return str(job.get("job_id") or job.get("review_id") or "").strip()

    def _queue_stage_review_in_metadata(
        self,
        connection: Any,
        *,
        thread_id: str,
        metadata: dict[str, Any],
        stage_id: str,
        active_revision: int,
        reason: str,
        target_token: str | None = None,
        force: bool = False,
    ) -> tuple[dict[str, Any], bool]:
        """Queue one fenced stage review while the caller owns a DB transaction.

        This helper mutates *metadata* only. The caller must persist the
        notebook row in the same transaction, making stage-change + review
        queue atomic for SQLite and the DSQL OCC wrapper.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_ACTIVE,
            STAGE_REVIEW_REASON_COMPLETION,
            STAGE_REVIEW_REASON_REVISIT_EXIT,
            STAGE_REVIEW_QUEUED,
            STAGE_REVIEW_SCOPE_VERSION,
            parse_journey_stage_reviews,
        )
        from backend.student_journey import STAGE_BY_ID

        cleaned_stage = str(stage_id or "").strip()
        if cleaned_stage not in STAGE_BY_ID:
            raise ValueError(f"Unknown thinking stage: {cleaned_stage}")
        cleaned_reason = str(reason or STAGE_REVIEW_REASON_COMPLETION).strip()
        if cleaned_reason not in {
            STAGE_REVIEW_REASON_COMPLETION,
            STAGE_REVIEW_REASON_REVISIT_EXIT,
        }:
            cleaned_reason = STAGE_REVIEW_REASON_COMPLETION
        blob = parse_journey_stage_reviews(metadata.get(JOURNEY_STAGE_REVIEWS_KEY))
        existing = dict(blob["jobs"].get(cleaned_stage) or {})
        existing_status = str(existing.get("status") or "").strip().lower()
        cleaned_token = str(target_token or "").strip() or None
        dirty = dict(blob.get("revisit_dirty", {}).get(cleaned_stage) or {})
        dirty_token = str(dirty.get("token") or "").strip() or None
        if (
            force
            and cleaned_reason == STAGE_REVIEW_REASON_COMPLETION
            and dirty_token
        ):
            # A re-completion supersedes any older envelope, but its frozen
            # scope must still absorb all substantive work recorded while the
            # stage was complete.  Completion clears this exact token only
            # after the new worker commits successfully.
            cleaned_token = dirty_token
        if existing_status in STAGE_REVIEW_ACTIVE and not (
            force and cleaned_reason == STAGE_REVIEW_REASON_COMPLETION
        ):
            # At most one worker may run a stage job. A newer revisit token is
            # retained in ``revisit_dirty`` and will be flushed after this job
            # completes (or on the next safe read/restart seam).
            return blob, False
        if not force and cleaned_reason == STAGE_REVIEW_REASON_REVISIT_EXIT:
            if not dirty_token:
                return blob, False
            if cleaned_token and cleaned_token != dirty_token:
                return blob, False
            cleaned_token = dirty_token
        if not force and cleaned_reason == STAGE_REVIEW_REASON_COMPLETION:
            # A completion retry is allowed after ``failed``; a complete
            # checkpoint remains idempotent unless the caller explicitly asks
            # for a revisit refresh.
            if existing_status == "complete":
                return blob, False
        frozen_message_ids = self._stage_message_ids(
            connection,
            thread_id=thread_id,
            stage_id=cleaned_stage,
            active_revision=max(0, int(active_revision)),
        )
        now = utc_now()
        new_job_id = str(uuid.uuid4())
        blob["jobs"][cleaned_stage] = {
            "status": STAGE_REVIEW_QUEUED,
            "job_id": new_job_id,
            "review_id": new_job_id,
            "reason": cleaned_reason,
            "target_token": cleaned_token,
            "conversation_revision": max(0, int(active_revision)),
            "message_ids": frozen_message_ids,
            "scope_frozen": True,
            "scope_version": STAGE_REVIEW_SCOPE_VERSION,
            "updated_at": now,
            "started_at": None,
            "lease_token": None,
            "lease_expires_at": None,
            "error_code": None,
        }
        metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
        return blob, True

    def _mark_stage_review_dirty_in_metadata(
        self,
        metadata: dict[str, Any],
        *,
        stage_id: str,
        conversation_revision: int,
    ) -> str:
        """Record one coalesced substantive revisit token in *metadata*."""
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            parse_journey_stage_reviews,
        )

        blob = parse_journey_stage_reviews(metadata.get(JOURNEY_STAGE_REVIEWS_KEY))
        token = str(uuid.uuid4())
        blob["revisit_dirty"][str(stage_id).strip()] = {
            "token": token,
            "conversation_revision": max(0, int(conversation_revision)),
            "updated_at": utc_now(),
        }
        metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
        return token

    def mark_stage_review_running(
        self,
        thread_id: str,
        *,
        stage_id: str,
        job_id: str | None = None,
        lease_token: str | None = None,
    ) -> bool:
        """Atomically claim one queued stage review for a worker.

        ``job_id`` fences stale workers after a newer exit queues a refresh.
        ``lease_token`` prevents two processes from executing the same durable
        queued job concurrently.  The optional arguments preserve old callers.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_QUEUED,
            STAGE_REVIEW_RUNNING,
            parse_journey_stage_reviews,
        )

        cleaned_stage = str(stage_id or "").strip()
        now = utc_now()
        requested_job_id = str(job_id or "").strip()
        requested_lease = str(lease_token or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                job = dict(blob["jobs"].get(cleaned_stage) or {})
                status = str(job.get("status") or "")
                current_job_id = self._stage_review_job_id(job)
                if requested_job_id and current_job_id != requested_job_id:
                    return False
                if status == STAGE_REVIEW_RUNNING:
                    # A running job is owned by the lease token that claimed
                    # it.  A duplicate submit cannot execute concurrently.
                    return bool(
                        requested_lease
                        and str(job.get("lease_token") or "").strip()
                        == requested_lease
                    )
                if status != STAGE_REVIEW_QUEUED:
                    return False
                if not current_job_id:
                    current_job_id = requested_job_id or str(uuid.uuid4())
                worker_lease = requested_lease or str(uuid.uuid4())
                job["status"] = STAGE_REVIEW_RUNNING
                job["job_id"] = current_job_id
                job["review_id"] = current_job_id
                job["updated_at"] = now
                job["started_at"] = now
                job["lease_token"] = worker_lease
                job["lease_expires_at"] = (
                    _utc_now_datetime()
                    + timedelta(
                        seconds=max(1, int(settings.deep_review_job_timeout_seconds))
                    )
                ).isoformat()
                blob["jobs"][cleaned_stage] = job
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review could start"
        )

    def complete_stage_review_job(
        self,
        thread_id: str,
        *,
        stage_id: str,
        checkpoint: dict[str, Any],
        job_id: str | None = None,
        lease_token: str | None = None,
    ) -> bool:
        """Persist one successful Journey stage checkpoint and set unread.

        Completion is fenced by ``job_id`` and, when supplied, the worker
        ``lease_token``. A stale worker therefore cannot overwrite a newer
        checkpoint. The optional arguments preserve the historical method
        shape for local callers.

        Returns:
            ``True`` when this worker completed the current job; ``False`` when
            the job was already replaced or finalized.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_COMPLETE,
            STAGE_REVIEW_RUNNING,
            normalize_stage_checkpoint,
            parse_journey_stage_reviews,
        )

        cleaned_stage = str(stage_id or "").strip()
        cleaned = normalize_stage_checkpoint(checkpoint, stage_id=cleaned_stage)
        if cleaned is None:
            raise ValueError("Stage checkpoint is empty")
        requested_job_id = str(job_id or "").strip()
        requested_lease = str(lease_token or "").strip()
        now = utc_now()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                job = dict(blob["jobs"].get(cleaned_stage) or {})
                current_job_id = self._stage_review_job_id(job)
                if requested_job_id and current_job_id != requested_job_id:
                    return False
                if requested_lease and str(job.get("lease_token") or "").strip() != requested_lease:
                    return False
                status = str(job.get("status") or "").strip().lower()
                if status in {STAGE_REVIEW_COMPLETE, "failed"}:
                    return False
                if requested_job_id and status != STAGE_REVIEW_RUNNING:
                    return False
                if requested_lease and status != STAGE_REVIEW_RUNNING:
                    return False
                blob["reviews"][cleaned_stage] = cleaned
                completed_job = {
                    "status": STAGE_REVIEW_COMPLETE,
                    "job_id": current_job_id or requested_job_id or None,
                    "review_id": current_job_id or requested_job_id or None,
                    "reason": str(job.get("reason") or "completion").strip()
                    or "completion",
                    "target_token": str(job.get("target_token") or "").strip()
                    or None,
                    "conversation_revision": max(
                        0, int(job.get("conversation_revision") or 0)
                    ),
                    "message_ids": list(job.get("message_ids") or [])[:256],
                    "scope_frozen": job.get("scope_frozen") is True,
                    "scope_version": max(
                        0,
                        int(job.get("scope_version") or 0),
                    ),
                    "updated_at": now,
                    "started_at": job.get("started_at"),
                    "lease_token": None,
                    "lease_expires_at": None,
                    "error_code": None,
                }
                blob["jobs"][cleaned_stage] = completed_job
                dirty = dict(blob.get("revisit_dirty", {}).get(cleaned_stage) or {})
                target_token = str(job.get("target_token") or "").strip()
                dirty_token = str(dirty.get("token") or "").strip()
                if target_token and dirty_token == target_token:
                    blob["revisit_dirty"].pop(cleaned_stage, None)
                blob["unread"] = True
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review could be saved"
        )

    def fail_stage_review_job(
        self,
        thread_id: str,
        *,
        stage_id: str,
        error_code: str = "review_failed",
        job_id: str | None = None,
        lease_token: str | None = None,
        queued_only: bool = False,
    ) -> bool:
        """Mark one stage review failed without rolling back completion.

        The job and lease tokens fence failure writes just like successful
        completion writes. ``queued_only`` permits only a matching unclaimed
        queued job to be rejected before executor dispatch. Revisit-dirty work remains durable after failure so
        a later safe read or stage exit can retry it.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_COMPLETE,
            STAGE_REVIEW_FAILED,
            STAGE_REVIEW_RUNNING,
            parse_journey_stage_reviews,
        )

        cleaned_stage = str(stage_id or "").strip()
        requested_job_id = str(job_id or "").strip()
        requested_lease = str(lease_token or "").strip()
        now = utc_now()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                prior_job = dict(blob["jobs"].get(cleaned_stage) or {})
                current_job_id = self._stage_review_job_id(prior_job)
                if requested_job_id and current_job_id != requested_job_id:
                    return False
                if requested_lease and str(prior_job.get("lease_token") or "").strip() != requested_lease:
                    return False
                status = str(prior_job.get("status") or "").strip().lower()
                if status in {STAGE_REVIEW_COMPLETE, STAGE_REVIEW_FAILED}:
                    return False
                if queued_only and (not requested_job_id or status != "queued" or requested_lease):
                    return False
                if requested_job_id and status != STAGE_REVIEW_RUNNING and not queued_only:
                    return False
                if requested_lease and status != STAGE_REVIEW_RUNNING:
                    return False
                blob["jobs"][cleaned_stage] = {
                    "status": STAGE_REVIEW_FAILED,
                    "job_id": current_job_id or requested_job_id or None,
                    "review_id": current_job_id or requested_job_id or None,
                    "reason": str(prior_job.get("reason") or "completion").strip()
                    or "completion",
                    "target_token": str(prior_job.get("target_token") or "").strip()
                    or None,
                    "conversation_revision": max(
                        0, int(prior_job.get("conversation_revision") or 0)
                    ),
                    "message_ids": list(prior_job.get("message_ids") or [])[:256],
                    "scope_frozen": prior_job.get("scope_frozen") is True,
                    "scope_version": max(
                        0,
                        int(prior_job.get("scope_version") or 0),
                    ),
                    "updated_at": now,
                    "started_at": prior_job.get("started_at"),
                    "lease_token": None,
                    "lease_expires_at": None,
                    "error_code": str(error_code or "review_failed").strip()
                    or "review_failed",
                }
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review could be marked failed"
        )

    def requeue_stage_review_job(
        self,
        thread_id: str,
        *,
        stage_id: str,
        job_id: str | None = None,
    ) -> bool:
        """Requeue one stale running stage job under its existing fencing id.

        Requeue is used only after the bounded worker lease has expired. It
        preserves the frozen target token and message ids so restart recovery
        cannot silently broaden the review scope.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_QUEUED,
            STAGE_REVIEW_RUNNING,
            parse_journey_stage_reviews,
        )

        cleaned_stage = str(stage_id or "").strip()
        requested_job_id = str(job_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                job = dict(blob["jobs"].get(cleaned_stage) or {})
                current_job_id = self._stage_review_job_id(job)
                if requested_job_id and current_job_id != requested_job_id:
                    return False
                if str(job.get("status") or "").strip().lower() != STAGE_REVIEW_RUNNING:
                    return False
                job["status"] = STAGE_REVIEW_QUEUED
                job["updated_at"] = utc_now()
                job["started_at"] = None
                job["lease_token"] = None
                job["lease_expires_at"] = None
                job["error_code"] = None
                blob["jobs"][cleaned_stage] = job
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review could be requeued"
        )

    def flush_stage_review_revisit(
        self,
        thread_id: str,
        *,
        stage_id: str,
    ) -> tuple[dict[str, Any], bool]:
        """Queue one durable refresh for a previously marked stage revisit.

        The method is intentionally explicit: callers invoke it only after an
        actual stage exit or after a worker discovers newer dirty work.  A
        missing marker is a no-op, so navigation and idempotent replay cannot
        manufacture a Haiku request.

        Returns:
            ``(journey_stage_reviews, created)``.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_REASON_REVISIT_EXIT,
            parse_journey_stage_reviews,
        )

        cleaned_stage = str(stage_id or "").strip()
        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                thread = self._thread_dict(row)
                metadata = dict(thread.get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                # This is the authoritative atomic exit guard.  A worker may
                # finish after a student turn, but it must not manufacture a
                # refresh while the student is still on the reviewed stage.
                # The notebook row is read in the same write transaction that
                # queues the successor, so a concurrent stage change cannot be
                # decided from a stale service-side snapshot.
                current_stage = str(row["current_stage"] or DEFAULT_STAGE).strip()
                if current_stage == cleaned_stage:
                    return blob, False
                dirty = dict(blob.get("revisit_dirty", {}).get(cleaned_stage) or {})
                token = str(dirty.get("token") or "").strip()
                if not token:
                    return blob, False
                revision = self._notebook_revision_value(row)
                queued_blob, created = self._queue_stage_review_in_metadata(
                    connection,
                    thread_id=thread_id,
                    metadata=metadata,
                    stage_id=cleaned_stage,
                    active_revision=revision,
                    reason=STAGE_REVIEW_REASON_REVISIT_EXIT,
                    target_token=token,
                )
                if not created:
                    return queued_blob, False
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return queued_blob, True
        raise ConversationRevisionConflictError(
            "The notebook was updated before the stage review refresh could be queued"
        )

    def mark_journey_stage_reviews_read(self, thread_id: str) -> dict[str, Any]:
        """Clear the Journey unread flag after the student views Journey.

        Returns:
            The updated ``journey_stage_reviews`` blob.
        """
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            parse_journey_stage_reviews,
        )

        for _ in range(self._SETTINGS_MERGE_ATTEMPTS):
            with self._lock, self._connect() as connection:
                row = connection.execute(
                    "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                ).fetchone()
                if not row:
                    raise ValueError("Notebook not found")
                metadata = dict(self._thread_dict(row).get("metadata") or {})
                blob = parse_journey_stage_reviews(
                    metadata.get(JOURNEY_STAGE_REVIEWS_KEY)
                )
                if not blob["unread"]:
                    return blob
                blob["unread"] = False
                metadata[JOURNEY_STAGE_REVIEWS_KEY] = blob
                if self._update_settings_text_only(
                    connection, thread_id, row, metadata
                ):
                    return blob
        raise ConversationRevisionConflictError(
            "The notebook was updated before Journey unread could be cleared"
        )

    def select_learning_stage(self, thread_id: str, stage_id: str) -> dict[str, Any]:
        """Set the notebook's current stage and reject active pending transitions.

        Updates journey metadata and clears pending ADVANCE recommendations on
        the **active conversation branch only** in one connection so a mid-flight
        failure cannot leave a pending transition pointing at a stage the
        student already left. Superseded historical pendings stay untouched so
        ``get_messages_at_revision`` can reconstruct prior branches faithfully.

        Returns:
            The updated notebook metadata dict (includes ``learning_journey``).

        Raises:
            ValueError: When the notebook is missing, ``stage_id`` is unknown,
                or the stage is beyond the student's unlocked frontier.
        """
        from backend.student_journey import STAGE_BY_ID

        cleaned_stage = str(stage_id or "").strip()
        if cleaned_stage not in STAGE_BY_ID:
            raise ValueError(f"Unknown thinking stage: {cleaned_stage}")

        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not row:
                raise ValueError("Notebook not found")
            thread = self._thread_dict(row)
            current_meta = dict(thread.get("metadata") or {})
            now = utc_now()
            active_revision = self._notebook_revision_value(row)
            prior_journey = dict(current_meta.get("learning_journey") or {})
            prior_stage = str(
                prior_journey.get("current_stage")
                or row["current_stage"]
                or DEFAULT_STAGE
            ).strip()
            current_meta = self._selected_learning_stage_metadata(
                connection,
                thread_id=thread_id,
                metadata=current_meta,
                stage_id=cleaned_stage,
                active_revision=active_revision,
                decision_at=now,
            )
            if prior_stage != cleaned_stage:
                # The marker is written by substantive turns while a completed
                # stage is active.  Only an actual stage change flushes it;
                # selecting the same stage is idempotent navigation.
                self._queue_stage_review_in_metadata(
                    connection,
                    thread_id=thread_id,
                    metadata=current_meta,
                    stage_id=prior_stage,
                    active_revision=active_revision,
                    reason="revisit_exit",
                )
            current_stage, progress_text, settings_text = self._split_notebook_metadata(
                current_meta
            )
            connection.execute(
                """
                UPDATE notebooks
                SET current_stage=?, progress_text=?, settings_text=?, updated_at=?
                WHERE id=? AND user_id=?
                """,
                (
                    current_stage,
                    progress_text,
                    settings_text,
                    now,
                    thread_id,
                    self.owner_id,
                ),
            )
            return current_meta

    def validate_learning_stage_selection(self, thread_id: str, stage_id: str) -> None:
        """Validate a stage selection without changing notebook state.

        This read-only preflight protects idempotency reservations from being
        created for locked exact chat commands.  The transactional
        ``_selected_learning_stage_metadata`` seam remains authoritative and
        repeats the same check immediately before any write.

        Args:
            thread_id: Owned notebook id.
            stage_id: Canonical Thinking Path stage id.

        Raises:
            ValueError: When the notebook is missing, the stage is unknown, or
                the stage is beyond the unlocked frontier.
        """
        from backend.student_journey import (
            STAGE_BY_ID,
            normalize_journey,
            selectable_stage_ids,
        )

        cleaned_stage = str(stage_id or "").strip()
        if cleaned_stage not in STAGE_BY_ID:
            raise ValueError(f"Unknown thinking stage: {cleaned_stage}")
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not row:
                raise ValueError("Notebook not found")
            metadata = self._thread_dict(row).get("metadata") or {}
            journey = normalize_journey(metadata.get("learning_journey"))
            allowed = set(selectable_stage_ids(journey))
            if cleaned_stage not in allowed:
                raise ValueError(f"Thinking stage is locked: {cleaned_stage}")

    def _selected_learning_stage_metadata(
        self,
        connection: Any,
        *,
        thread_id: str,
        metadata: dict[str, Any],
        stage_id: str,
        active_revision: int,
        decision_at: str,
    ) -> dict[str, Any]:
        """Return selected-stage metadata and reject active pending transitions.

        The caller owns the surrounding transaction. Both the standalone
        selection API and a persisted manual-selection chat turn use this
        helper so their journey and pending-transition semantics cannot drift.
        Stage authorization is validated before any pending-transition update
        or metadata mutation, so an illegal request is fail-closed and atomic.
        Pending recommendations grant no stage-selection authority. Only saved
        completion history and the current focus determine navigation access.
        """
        from backend.student_journey import (
            STAGE_BY_ID,
            normalize_journey,
            selectable_stage_ids,
            set_current_stage,
        )

        cleaned_stage = str(stage_id or "").strip()
        if cleaned_stage not in STAGE_BY_ID:
            raise ValueError(f"Unknown thinking stage: {cleaned_stage}")
        journey = normalize_journey(metadata.get("learning_journey"))
        allowed = set(selectable_stage_ids(journey))
        if cleaned_stage not in allowed:
            raise ValueError(f"Thinking stage is locked: {cleaned_stage}")
        if cleaned_stage == journey["current_stage"]:
            return dict(metadata)
        selected = dict(metadata)
        selected["learning_journey"] = set_current_stage(journey, cleaned_stage)
        selected["thinking_stage"] = cleaned_stage
        connection.execute(
            f"""
            UPDATE messages
            SET decision_status='rejected', decision_at=?
            WHERE notebook_id=? AND decision_status='pending'
              AND {self._active_at_revision_sql()}
            """,
            (decision_at, thread_id, active_revision, active_revision),
        )
        return selected

    @staticmethod
    def _split_notebook_metadata(
        metadata: dict[str, Any],
    ) -> tuple[str, str, str]:
        """Split a legacy metadata blob into stage + progress + settings TEXT."""
        from backend.student_journey import DEFAULT_STAGE, STAGE_BY_ID

        journey_raw = metadata.get("learning_journey")
        journey = journey_raw if isinstance(journey_raw, dict) else {}
        stage = (
            journey.get("current_stage")
            or metadata.get("thinking_stage")
            or DEFAULT_STAGE
        )
        stage = str(stage) if str(stage) in STAGE_BY_ID else DEFAULT_STAGE

        progress: dict[str, Any] = {}
        for key in _PROGRESS_KEYS:
            if key in journey:
                progress[key] = journey[key]
            elif key in metadata:
                progress[key] = metadata[key]
        if "response_detail" not in progress:
            progress["response_detail"] = (
                journey.get("response_detail")
                or metadata.get("response_detail")
                or DEFAULT_RESPONSE_DETAIL
            )
        if "completed_stages" not in progress:
            progress["completed_stages"] = journey.get("completed_stages") or []
        if "stage_notes" not in progress:
            progress["stage_notes"] = journey.get("stage_notes") or {}

        settings_blob: dict[str, Any] = {}
        for key in _SETTINGS_KEYS:
            if key in metadata and key != "tags":
                settings_blob[key] = metadata[key]
        if "tags" in metadata:
            settings_blob["tags"] = metadata["tags"]
        if "assignment" not in settings_blob and isinstance(
            metadata.get("assignment"), dict
        ):
            settings_blob["assignment"] = metadata["assignment"]
        return stage, _dump(progress), _dump(settings_blob)

    def delete_thread(self, thread_id: str) -> None:
        """Delete a notebook and its child rows, then purge stored files.

        When the notebook row is already gone (retry after a committed delete),
        still run authenticated-owner prefix cleanup so object storage stays
        consistent. Repeated cleanup is harmless.
        """
        if self.get_thread(thread_id):
            with self._lock, self._connect() as connection:
                for table, predicate in NOTEBOOK_CHILD_DELETE_PLAN:
                    connection.execute(
                        f"DELETE FROM {table} WHERE {predicate}",
                        (thread_id,),
                    )
                connection.execute(
                    "DELETE FROM notebooks WHERE id=? AND user_id=?",
                    (thread_id, self.owner_id),
                )
        self._cleanup_notebook_files(thread_id)

    def _cleanup_notebook_files(self, notebook_id: str) -> None:
        """Remove local and object-storage files owned by a deleted notebook."""
        from backend.persistence.factory import get_file_storage
        from backend.persistence.object_keys import notebook_prefix
        from backend.sources.chunk_cache import invalidate_cached_chunks_for_prefix

        prefix = notebook_prefix(user_id=self.owner_id, notebook_id=notebook_id)
        try:
            if settings.file_storage_provider != "local":
                get_file_storage().delete_prefix(prefix)
                return
            # Local provider: remove both object-key tree (if used) and legacy dirs.
            try:
                get_file_storage().delete_prefix(prefix)
            except Exception:  # noqa: BLE001 - best-effort local cleanup
                pass
            for root, allowed in (
                (settings.files_dir / "threads" / notebook_id, settings.files_dir),
                (settings.workspaces_dir / notebook_id, settings.workspaces_dir),
            ):
                resolved = root.resolve()
                if resolved.exists() and allowed in resolved.parents:
                    shutil.rmtree(resolved, ignore_errors=True)
        finally:
            invalidate_cached_chunks_for_prefix(prefix)

    def add_message(
        self,
        thread_id: str,
        role: str,
        content: str,
        *,
        model_id: str | None = None,
        metadata: dict[str, Any] | None = None,
        message_id: str | None = None,
        is_error: bool = False,
    ) -> str:
        """Persist one chat message; upsert when *message_id* already exists."""
        if role not in {"user", "assistant"}:
            raise ValueError("role must be user or assistant")
        message_id = message_id or str(uuid.uuid4())
        meta = {**(metadata or {})}
        if model_id:
            meta["model"] = model_id
        assessment = meta.pop("assessment", None)
        assessment_text = (
            _dump(assessment) if isinstance(assessment, dict) else None
        )
        cited = meta.pop("source_refs", None)
        if cited is None:
            cited = meta.pop("cited_source_ids", None)
        cited_text = _dump(cited) if cited is not None else None
        proposed_stage = meta.pop("proposed_stage", None)
        decision_status = meta.pop("decision_status", None)
        decision_at = meta.pop("decision_at", None)
        pending_id = meta.pop("pending_transition_id", None)
        if pending_id and not proposed_stage:
            # Compatibility: pending transition id names the assistant message.
            message_id = str(pending_id)
        now = utc_now()
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                "SELECT id, conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not owned:
                raise ValueError("Chat not found")
            stamp_revision = self._notebook_revision_value(owned)
            existing = connection.execute(
                """
                SELECT m.id FROM messages m
                JOIN notebooks n ON n.id = m.notebook_id
                WHERE m.id=? AND m.notebook_id=? AND n.user_id=?
                """,
                (message_id, thread_id, self.owner_id),
            ).fetchone()
            if existing:
                # Bump created_at when materializing a pending-transition skeleton
                # so the assistant reply sorts after the user turn. Anchor on the
                # newest sibling: a bare utc_now() can tie with a user row written
                # in the same microsecond, and the id tiebreaker is a random UUID.
                # Preserve any existing revision stamp / predecessor / superseded
                # markers.
                newest = connection.execute(
                    "SELECT MAX(created_at) AS newest FROM messages "
                    "WHERE notebook_id=? AND id<>?",
                    (thread_id, message_id),
                ).fetchone()
                skeleton_stamp = utc_now_after(
                    str(newest["newest"]) if newest and newest["newest"] else ""
                )
                connection.execute(
                    """
                    UPDATE messages
                    SET content=?, is_error=?,
                        assessment_text=COALESCE(?, assessment_text),
                        cited_source_ids_text=COALESCE(?, cited_source_ids_text),
                        proposed_stage=COALESCE(?, proposed_stage),
                        decision_status=COALESCE(?, decision_status),
                        decision_at=COALESCE(?, decision_at),
                        metadata_text=?,
                        created_at=CASE
                            WHEN content = '' AND ? != '' THEN ?
                            ELSE created_at
                        END
                    WHERE id=? AND notebook_id=?
                    """,
                    (
                        content,
                        int(is_error),
                        assessment_text,
                        cited_text,
                        proposed_stage,
                        decision_status,
                        decision_at,
                        _dump(meta),
                        content,
                        skeleton_stamp,
                        message_id,
                        thread_id,
                    ),
                )
            else:
                connection.execute(
                    """
                    INSERT INTO messages
                      (id, notebook_id, role, content, is_error, assessment_text,
                       cited_source_ids_text, proposed_stage, decision_status,
                       decision_at, metadata_text, created_at,
                       conversation_revision, previous_message_id,
                       superseded_at_revision)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
                    """,
                    (
                        message_id,
                        thread_id,
                        role,
                        content,
                        int(is_error),
                        assessment_text,
                        cited_text,
                        proposed_stage,
                        decision_status,
                        decision_at,
                        _dump(meta),
                        now,
                        stamp_revision,
                    ),
                )
            if role == "user":
                count = connection.execute(
                    """
                    SELECT COUNT(*) AS total FROM messages
                    WHERE notebook_id=? AND role='user'
                      AND COALESCE(conversation_revision, 0) <= ?
                      AND (
                        superseded_at_revision IS NULL
                        OR superseded_at_revision > ?
                      )
                    """,
                    (thread_id, stamp_revision, stamp_revision),
                ).fetchone()["total"]
                if count == 1:
                    from .title_service import NotebookTitleService

                    title = NotebookTitleService.generate(content)
                    connection.execute(
                        """
                        UPDATE notebooks SET title=?, updated_at=?
                        WHERE id=? AND (title IS NULL OR title IN (?, ?))
                        """,
                        (
                            title,
                            now,
                            thread_id,
                            "Untitled notebook",
                            "New assignment chat",
                        ),
                    )
                else:
                    connection.execute(
                        "UPDATE notebooks SET updated_at=? WHERE id=? AND user_id=?",
                        (now, thread_id, self.owner_id),
                    )
            else:
                connection.execute(
                    "UPDATE notebooks SET updated_at=? WHERE id=? AND user_id=?",
                    (now, thread_id, self.owner_id),
                )
        return message_id

    def _coach_marker_id(self, thread_id: str, idempotency_key: str) -> str:
        """Return a deterministic internal message id for one owned request key."""
        return str(
            uuid.uuid5(
                uuid.NAMESPACE_URL,
                f"co-design-coach-request:{self.owner_id}:{thread_id}:{idempotency_key}",
            )
        )

    @staticmethod
    def _coach_request_has_expired(metadata: dict[str, Any]) -> bool:
        """Return whether an internal request lease is absent, invalid, or expired."""
        raw_expiry = str(metadata.get("lease_expires_at") or "")
        try:
            expiry = datetime.fromisoformat(raw_expiry)
        except ValueError:
            return True
        if expiry.tzinfo is None:
            return True
        return expiry <= _utc_now_datetime()

    @staticmethod
    def _pending_lease_is_stranded(metadata: dict[str, Any]) -> bool:
        """Return whether an unreserved pending lease can no longer save a turn.

        The lease is derived from the bounded execution budget, so an expired
        lease plus a small grace means no live worker still owns this request.
        Reporting the key as absent lets a client free a receipt that would
        otherwise stay pending forever; a late commit is still recoverable
        through the ordinary saved-turn lookup.
        """
        raw_expiry = str(metadata.get("lease_expires_at") or "")
        try:
            expiry = datetime.fromisoformat(raw_expiry)
        except ValueError:
            return True
        if expiry.tzinfo is None:
            return True
        return expiry + timedelta(seconds=_PENDING_LEASE_GRACE_SECONDS) <= _utc_now_datetime()

    def _recorded_coach_turn(
        self,
        connection: Any,
        thread_id: str,
        idempotency_key: str,
        *,
        active_revision: int | None = None,
    ) -> dict[str, Any] | None:
        """Recover a committed turn if a process stopped before marking it complete.

        The user and assistant rows are committed atomically by
        :meth:`persist_coach_turn`.  Keeping the request key on both rows lets a
        restarted process promote that durable result without invoking the
        provider again. Superseded historical assistants are ignored when
        *active_revision* is provided.
        """
        rows = connection.execute(
            """
            SELECT * FROM messages
            WHERE notebook_id=? AND role='assistant'
            ORDER BY created_at ASC, id ASC
            """,
            (thread_id,),
        ).fetchall()
        for row in rows:
            if active_revision is not None and not self._is_active_at_revision(
                row, active_revision
            ):
                continue
            metadata = _load(row["metadata_text"], {})
            if not isinstance(metadata, dict) or metadata.get(
                "coach_idempotency_key"
            ) != idempotency_key:
                continue
            assessment = _load(row["assessment_text"], None)
            if not isinstance(assessment, dict):
                continue
            pending_transition: dict[str, Any] | None = None
            if (
                row["proposed_stage"]
                and row["decision_status"] == "pending"
                and metadata.get("from_stage")
            ):
                pending_transition = {
                    "id": str(row["id"]),
                    "thread_id": thread_id,
                    "from_stage": str(metadata["from_stage"]),
                    "to_stage": str(row["proposed_stage"]),
                    "assessment": assessment,
                    "status": "pending",
                    "created_at": str(row["created_at"]),
                    "resolved_at": None,
                }
            return {
                "response_text": str(row["content"] or ""),
                "assessment": assessment,
                "pending_transition": pending_transition,
                "auto_advanced_to": metadata.get("auto_advanced_to"),
            }
        return None

    def lookup_completed_coach_request(
        self,
        thread_id: str,
        *,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        """Return a completed or persist-recovered coach turn for *idempotency_key*.

        Used by revise-and-resubmit so safe retries replay without rewriting
        history or bumping ``conversation_revision`` again. When the user and
        assistant rows already committed but the marker was not yet marked
        complete, promote the recorded active-branch turn onto the marker.
        Revoked keys are treated as absent so a later edit cannot resurrect a
        superseded turn.
        """
        key = str(idempotency_key or "").strip()
        if not key:
            return None
        marker_id = self._coach_marker_id(thread_id, key)
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                "SELECT id, settings_text, conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not owned:
                return None
            settings_blob = _load(owned["settings_text"], {})
            if not isinstance(settings_blob, dict):
                settings_blob = {}
            revoked = settings_blob.get("revoked_coach_idempotency_keys") or []
            if isinstance(revoked, list) and key in {
                str(item).strip() for item in revoked if str(item).strip()
            }:
                return None
            active_revision = self._notebook_revision_value(owned)
            row = connection.execute(
                "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
                (marker_id, thread_id),
            ).fetchone()
            metadata = _load(row["metadata_text"] if row else None, {})
            if (
                isinstance(metadata, dict)
                and metadata.get("_internal_type") == _COACH_IDEMPOTENCY_MARKER
            ):
                turn = metadata.get("turn")
                if isinstance(turn, dict):
                    # persist_coach_turn saves the exact payload atomically
                    # before complete_coach_request marks the lease complete.
                    # Keep this lookup read-only; claim/complete owns promotion.
                    return turn
            recorded = self._recorded_coach_turn(
                connection,
                thread_id,
                key,
                active_revision=active_revision,
            )
            if recorded is None:
                return None
            if row is not None and isinstance(metadata, dict):
                metadata.update({"status": "completed", "turn": recorded})
                metadata.pop("lease_token", None)
                metadata.pop("lease_expires_at", None)
                connection.execute(
                    "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                    (_dump(metadata), marker_id, thread_id),
                )
            return recorded

    def lookup_completed_or_recorded_coach_request(
        self,
        thread_id: str,
        *,
        idempotency_key: str,
    ) -> dict[str, Any] | None:
        """Compatibility alias for durable revise/submit recovery."""
        return self.lookup_completed_coach_request(
            thread_id, idempotency_key=idempotency_key
        )

    def lookup_coach_request_status(
        self,
        thread_id: str,
        *,
        idempotency_key: str,
    ) -> CoachRequestStatus:
        """Return the read-only recovery state for one owned coach request key.

        This is the status seam a client polls after an ambiguous stream: it
        distinguishes a turn that is still reserved (``pending``) from one that
        is durable (``saved``) and one that will never arrive (``absent``). It
        shares the completed lookup's owner, revoked-key, and active-branch
        rules but performs no reservation, promotion, or history write, so a
        poll cannot change what the original turn does.

        Args:
            thread_id: Owned notebook id.
            idempotency_key: The exact client request identity to inspect.

        Returns:
            ``CoachRequestStatus`` with the state, the durable turn payload when
            saved, and the reservation's lease expiry when pending. A key that
            belongs to another owner, a revoked key, a failed reservation and an
            unknown key all report ``absent`` rather than raising.

        Raises:
            ValueError: Never for normal input; malformed storage rows are
                treated as absent so polling cannot fail a student turn.
        """
        key = str(idempotency_key or "").strip()
        if not key:
            return CoachRequestStatus("absent")
        marker_id = self._coach_marker_id(thread_id, key)
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                "SELECT id, settings_text, conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not owned:
                return CoachRequestStatus("absent")
            settings_blob = _load(owned["settings_text"], {})
            if not isinstance(settings_blob, dict):
                settings_blob = {}
            revoked = settings_blob.get("revoked_coach_idempotency_keys") or []
            if isinstance(revoked, list) and key in {
                str(item).strip() for item in revoked if str(item).strip()
            }:
                return CoachRequestStatus("absent")
            active_revision = self._notebook_revision_value(owned)
            row = connection.execute(
                "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
                (marker_id, thread_id),
            ).fetchone()
            metadata = _load(row["metadata_text"] if row else None, {})
            marker = (
                metadata
                if isinstance(metadata, dict)
                and metadata.get("_internal_type") == _COACH_IDEMPOTENCY_MARKER
                else {}
            )
            state = str(marker.get("status") or "").strip().lower()
            if state == "failed":
                return CoachRequestStatus("absent")
            recorded = self._recorded_coach_turn(
                connection,
                thread_id,
                key,
                active_revision=active_revision,
            )
            if recorded is not None:
                # Persistence committed but the marker was not promoted yet.
                # Report it saved without taking the promotion write, and only
                # while the row is still on the active conversation branch.
                return CoachRequestStatus("saved", turn_payload=recorded)
            if state == "completed":
                # The durable marker has no active row any more (the message was
                # revised away); adopting it would resurrect a superseded reply.
                return CoachRequestStatus("absent")
            if state == "pending":
                lease = str(marker.get("lease_expires_at") or "").strip() or None
                if self._pending_lease_is_stranded(marker):
                    # No live worker owns an expired reservation, and nothing will
                    # reclaim it without a retry, so the receipt must be freeable.
                    return CoachRequestStatus("absent")
                return CoachRequestStatus("pending", lease_expires_at=lease)
            return CoachRequestStatus("absent")

    def claim_coach_request(
        self,
        thread_id: str,
        *,
        idempotency_key: str,
        request_fingerprint: str,
        lease_seconds: int | None = None,
    ) -> CoachRequestReservation:
        """Reserve or replay an owned coach request without running a provider.

        An internal marker uses the existing ``messages`` primary key rather
        than adding a sixth production table.  The deterministic id makes the
        reservation unique for the owner, notebook, and caller-provided key on
        both SQLite and Aurora DSQL.  Leases make a request recoverable after a
        worker or container restart; they never represent a completed turn.

        ``lease_seconds`` defaults to
        :attr:`backend.settings.Settings.coach_idempotency_lease_seconds`,
        which is derived from AgentCore and Retrieve timeouts so the
        reservation outlives the timeout-bounded Fast Chat path (two
        Retrieves + two AgentCore invokes). A shorter hard-coded lease can
        be reclaimed while the original worker is still running, which
        discards a successful generation (``CoachRequestLeaseLostError``).

        This DSQL/SQLite lease is the durable mutex. ``CoachRateLimiter`` is
        process-local and must not be the only guard. Single-process
        assumption: production starts one Uvicorn worker. If workers are
        added, each process has its own in-memory limiter, so two workers
        can both pass the notebook slot. Duplicate provider execution is
        then prevented only while this lease is still valid. Keep the
        derived lease above bounded execution; do not add workers without
        treating this marker as the cross-process lock.
        """
        key = str(idempotency_key or "").strip()
        fingerprint = str(request_fingerprint or "").strip()
        if not key or not fingerprint:
            raise ValueError("Coach idempotency key and fingerprint are required")
        if lease_seconds is None:
            lease_seconds = int(settings.coach_idempotency_lease_seconds)
        lease_seconds = int(lease_seconds)
        if lease_seconds < 1:
            raise ValueError("Coach idempotency lease must be positive")
        marker_id = self._coach_marker_id(thread_id, key)
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                "SELECT id, settings_text, conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not owned:
                raise ValueError("Chat not found")
            stamp_revision = self._notebook_revision_value(owned)
            settings_blob = _load(owned["settings_text"], {})
            if not isinstance(settings_blob, dict):
                settings_blob = {}
            revoked = settings_blob.get("revoked_coach_idempotency_keys") or []
            if isinstance(revoked, list) and key in {
                str(item).strip() for item in revoked if str(item).strip()
            }:
                raise CoachIdempotencyConflictError(
                    "This coach request key was invalidated by a conversation revision"
                )
            row = connection.execute(
                "SELECT * FROM messages WHERE id=? AND notebook_id=?",
                (marker_id, thread_id),
            ).fetchone()
            if row is None:
                lease_token = str(uuid.uuid4())
                metadata = {
                    "_internal_type": _COACH_IDEMPOTENCY_MARKER,
                    "idempotency_key": key,
                    "request_fingerprint": fingerprint,
                    "status": "pending",
                    "lease_token": lease_token,
                    "lease_expires_at": (
                        _utc_now_datetime() + timedelta(seconds=lease_seconds)
                    ).isoformat(),
                }
                connection.execute(
                    """
                    INSERT INTO messages
                      (id, notebook_id, role, content, is_error, assessment_text,
                       cited_source_ids_text, proposed_stage, decision_status,
                       decision_at, metadata_text, created_at,
                       conversation_revision, previous_message_id,
                       superseded_at_revision)
                    VALUES (?, ?, 'assistant', '', 0, NULL, NULL, NULL, NULL,
                            NULL, ?, ?, ?, NULL, NULL)
                    ON CONFLICT (id) DO NOTHING
                    """,
                    (
                        marker_id,
                        thread_id,
                        _dump(metadata),
                        utc_now(),
                        stamp_revision,
                    ),
                )
                # A concurrent DSQL claimant may have committed the same
                # deterministic primary key first. Read back the winner in the
                # same retryable DB unit instead of relying on process-local
                # locks or a non-portable JSON unique index.
                row = connection.execute(
                    "SELECT * FROM messages WHERE id=? AND notebook_id=?",
                    (marker_id, thread_id),
                ).fetchone()
                inserted_metadata = _load(
                    row["metadata_text"] if row else None, {}
                )
                if (
                    isinstance(inserted_metadata, dict)
                    and inserted_metadata.get("lease_token") == lease_token
                    and inserted_metadata.get("request_fingerprint") == fingerprint
                ):
                    return CoachRequestReservation("claimed", marker_id, lease_token)

            metadata = _load(row["metadata_text"], {})
            if (
                not isinstance(metadata, dict)
                or metadata.get("_internal_type") != _COACH_IDEMPOTENCY_MARKER
            ):
                raise ValueError("Coach idempotency marker is invalid")
            if metadata.get("request_fingerprint") != fingerprint:
                raise CoachIdempotencyConflictError(
                    "Idempotency key was already used for a different coach request"
                )
            completed = metadata.get("turn")
            if isinstance(completed, dict):
                if metadata.get("status") != "completed":
                    metadata.update({"status": "completed"})
                    metadata.pop("lease_token", None)
                    metadata.pop("lease_expires_at", None)
                    connection.execute(
                        "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                        (_dump(metadata), marker_id, thread_id),
                    )
                return CoachRequestReservation(
                    "completed", marker_id, turn_payload=completed
                )
            recorded = self._recorded_coach_turn(
                connection,
                thread_id,
                key,
                active_revision=stamp_revision,
            )
            if recorded is not None:
                metadata.update({"status": "completed", "turn": recorded})
                metadata.pop("lease_token", None)
                metadata.pop("lease_expires_at", None)
                connection.execute(
                    "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                    (_dump(metadata), marker_id, thread_id),
                )
                return CoachRequestReservation(
                    "completed", marker_id, turn_payload=recorded
                )
            if (
                metadata.get("status") == "pending"
                and not self._coach_request_has_expired(metadata)
            ):
                return CoachRequestReservation("in_progress", marker_id)

            lease_token = str(uuid.uuid4())
            metadata.update(
                {
                    "status": "pending",
                    "lease_token": lease_token,
                    "lease_expires_at": (
                        _utc_now_datetime() + timedelta(seconds=lease_seconds)
                    ).isoformat(),
                }
            )
            metadata.pop("turn", None)
            connection.execute(
                "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                (_dump(metadata), marker_id, thread_id),
            )
            return CoachRequestReservation("claimed", marker_id, lease_token)

    def complete_coach_request(
        self,
        thread_id: str,
        *,
        marker_id: str,
        idempotency_key: str,
        request_fingerprint: str,
        lease_token: str,
        turn_payload: dict[str, Any],
    ) -> None:
        """Durably store the exact completed turn for a reserved request key.

        A waiter or restarted process may promote the marker to ``completed``
        from already-persisted message rows after this worker's
        :meth:`persist_coach_turn` commits but before this method runs. That
        promotion clears the lease on purpose for restart recovery; treat the
        matching completed marker as an idempotent success so the lease owner
        does not raise a false :class:`CoachRequestLeaseLostError`.
        """
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
                (marker_id, thread_id),
            ).fetchone()
            if not row:
                raise ValueError("Coach idempotency marker was not found")
            metadata = _load(row["metadata_text"], {})
            if (
                not isinstance(metadata, dict)
                or metadata.get("_internal_type") != _COACH_IDEMPOTENCY_MARKER
                or metadata.get("idempotency_key") != idempotency_key
                or metadata.get("request_fingerprint") != request_fingerprint
            ):
                raise CoachRequestLeaseLostError(
                    "Coach request lease was claimed by another worker"
                )
            # Waiter/restart promotion already recorded the durable turn.
            if metadata.get("status") == "completed" and isinstance(
                metadata.get("turn"), dict
            ):
                return
            if (
                metadata.get("status") != "pending"
                or metadata.get("lease_token") != lease_token
            ):
                raise CoachRequestLeaseLostError(
                    "Coach request lease was claimed by another worker"
                )
            metadata.update({"status": "completed", "turn": turn_payload})
            metadata.pop("lease_token", None)
            metadata.pop("lease_expires_at", None)
            metadata.pop("failure", None)
            connection.execute(
                "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                (_dump(metadata), marker_id, thread_id),
            )

    def fail_coach_request(
        self,
        thread_id: str,
        *,
        marker_id: str,
        request_fingerprint: str,
        lease_token: str,
    ) -> None:
        """Release a failed request so its key can retry instead of replaying failure."""
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
                (marker_id, thread_id),
            ).fetchone()
            if not row:
                return
            metadata = _load(row["metadata_text"], {})
            if (
                not isinstance(metadata, dict)
                or metadata.get("_internal_type") != _COACH_IDEMPOTENCY_MARKER
                or metadata.get("request_fingerprint") != request_fingerprint
                or metadata.get("status") == "completed"
                or metadata.get("lease_token") != lease_token
            ):
                return
            metadata.update({"status": "failed", "failure": "unavailable"})
            metadata.pop("lease_token", None)
            metadata.pop("lease_expires_at", None)
            connection.execute(
                "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                (_dump(metadata), marker_id, thread_id),
            )

    def persist_coach_turn(
        self,
        thread_id: str,
        *,
        expected_stage: str,
        expected_conversation_revision: int,
        expected_response_detail: str | None = None,
        user_content: str,
        user_metadata: dict[str, Any],
        assistant_content: str,
        assistant_metadata: dict[str, Any],
        summary_metadata: dict[str, Any],
        assistant_message_id: str | None = None,
        generated_title: str | None = None,
        existing_user_message_id: str | None = None,
        supersede_pending_id: str | None = None,
        idempotency_marker_id: str | None = None,
        idempotency_key: str | None = None,
        idempotency_lease_token: str | None = None,
        idempotency_fingerprint: str | None = None,
        idempotency_turn_payload: dict[str, Any] | None = None,
        research_observation: ResearchObservationCreate | None = None,
        auto_advance: AtomicAutoAdvance | None = None,
        validated_completion_stage: str | None = None,
        manual_stage_selection_to: str | None = None,
        mark_stage_review_dirty: bool | None = None,
        review_counter_qualifying: bool | None = None,
        review_counter_deep_succeeded: bool | None = None,
    ) -> tuple[str, str]:
        """Persist one completed coaching turn in a single DB transaction.

        Provider, retrieval, and object-storage work must finish before this
        method is called. The user row, assistant assessment/citations/pending
        decision, optional auto-advance, optional research observation, and
        notebook summary, optional validated Phase 2 completion, and optional
        feature-gated manual stage selection either commit together or roll
        back. A validated Phase 2 completion records the current stage in
        ``completed_stages`` while leaving the focus and pending transition
        unchanged. Research evidence stores offsets into the referenced
        student message rather than a transcript copy.

        When ``existing_user_message_id`` is set (edit/revise path), the user
        message is already durable from the revision transaction. Content is not
        rewritten destructively; metadata may be refreshed without clearing
        lineage columns. An assistant row stamped with the expected revision is
        inserted. Validated completion may still run on that path so a
        replacement ADVANCE re-marks ``completed_stages`` after the revision
        rolled them back.

        The periodic Deep Review counter is recomputed from the notebook
        ``settings_text`` row inside this transaction, not from a
        pre-provider snapshot. The notebook ``updated_at`` value is included
        in the UPDATE predicate so a concurrent replica cannot last-write-wins
        overwrite ``coaching_turns_since_deep_review`` (or the rest of
        settings) while ``conversation_revision`` stays unchanged.

        When ``idempotency_turn_payload`` is provided, the exact completed
        turn is written onto the pending marker in this same transaction.
        Waiters can then replay that payload instead of reconstructing a slim
        assessment from message rows before ``complete_coach_request``.

        When ``mark_stage_review_dirty`` is true and the entry stage was
        already complete, this transaction records a coalesced revisit token.
        That token is flushed into one frozen stage-review job only when the
        student subsequently leaves that stage.

        A reassessed replacement draft can withdraw the exact prior pending
        decision in the same transaction even when no new decision is proposed.
        """
        cleaned_user = user_content.strip()
        cleaned_assistant = assistant_content.strip()
        if not cleaned_user or not cleaned_assistant:
            raise ValueError("Completed coach turns require both messages")
        manual_target = str(manual_stage_selection_to or "").strip() or None
        completion_stage = str(validated_completion_stage or "").strip() or None
        if manual_target is not None:
            from backend.student_journey import STAGE_BY_ID

            if manual_target not in STAGE_BY_ID:
                raise ValueError(f"Unknown thinking stage: {manual_target}")
            if auto_advance is not None:
                raise ValueError("Manual stage selection cannot also auto-advance")
            if existing_user_message_id is not None:
                raise ValueError("Manual stage selection is not available during revision")
        if completion_stage is not None:
            from backend.student_journey import STAGE_BY_ID, THINKING_STAGES

            if completion_stage not in STAGE_BY_ID:
                raise ValueError(f"Unknown completion stage: {completion_stage}")
            if auto_advance is not None or manual_target is not None:
                raise ValueError(
                    "Validated completion cannot combine with a stage mutation"
                )
            # Revision is allowed: edit rolls completed_stages back, then the
            # replacement ADVANCE re-records completion with the new pending.
            if completion_stage != expected_stage:
                raise ValueError("Validated completion stage does not match the coach turn")
        user_id = str(existing_user_message_id or uuid.uuid4())
        assistant_id = assistant_message_id or str(uuid.uuid4())
        assistant_meta = dict(assistant_metadata)
        research_payload: dict[str, Any] | None = None
        if research_observation is not None:
            from .research.models import ResearchObservationCreate

            normalized_research = ResearchObservationCreate.model_validate(
                research_observation
            )
            for evidence in normalized_research.evidence:
                if evidence.end_offset > len(cleaned_user):
                    raise ValueError("Research evidence offsets exceed the student message")
            holistic = normalized_research.holistic_candidate
            if holistic is not None and any(
                span.end_offset > len(cleaned_user)
                for span in holistic.evidence_spans
            ):
                raise ValueError("Research evidence offsets exceed the student message")
            research_payload = normalized_research.model_dump(mode="json")
            assistant_meta["research_coding"] = normalized_research.message_metadata()
        assessment = assistant_meta.pop("assessment", None)
        cited = assistant_meta.pop("source_refs", None)
        proposed_stage = assistant_meta.pop("proposed_stage", None)
        decision_status = assistant_meta.pop("decision_status", None)
        assistant_meta.pop("pending_transition_id", None)
        if completion_stage is not None:
            stage_ids = [stage.id for stage in THINKING_STAGES]
            expected_index = stage_ids.index(completion_stage)
            proposed_stage = str(proposed_stage or "").strip()
            assessment_recommendation = (
                assessment.get("recommendation")
                if isinstance(assessment, dict)
                else None
            )
            is_terminal = completion_stage == THINKING_STAGES[-1].id
            if str(assessment_recommendation or "").strip().lower() != "advance":
                raise ValueError(
                    "Validated completion requires an ADVANCE recommendation"
                )
            if is_terminal:
                # Reflection complete-in-place: no next-stage pending row.
                if decision_status not in {None, "", "pending"}:
                    raise ValueError(
                        "Terminal Reflection completion must not carry a "
                        "confirmed transition"
                    )
                if proposed_stage:
                    raise ValueError(
                        "Terminal Reflection completion cannot propose a next stage"
                    )
            elif (
                decision_status != "pending"
                or expected_index + 1 >= len(stage_ids)
                or proposed_stage != stage_ids[expected_index + 1]
            ):
                raise ValueError(
                    "Validated completion requires a pending ADVANCE recommendation"
                )
        if auto_advance is None and decision_status and decision_status != "pending":
            raise ValueError("New coach transition status must be pending")
        if auto_advance is not None:
            if assistant_id != auto_advance.transition_id:
                raise ValueError("Auto-advance transition id must match the assistant")
            if auto_advance.from_stage != expected_stage:
                raise ValueError("Auto-advance source stage does not match the coach turn")
            if proposed_stage != auto_advance.to_stage:
                raise ValueError("Auto-advance destination does not match the recommendation")
            if decision_status != "confirmed":
                raise ValueError("Auto-advance transition must be confirmed")
        if bool(proposed_stage) != bool(decision_status):
            raise ValueError("Pending coach transitions require a proposed stage")
        expected_detail = (
            str(expected_response_detail or "").strip().lower()
            if expected_response_detail is not None
            else None
        )
        if expected_detail is not None and expected_detail not in {"short", "long"}:
            raise ValueError("Invalid expected response detail")

        with self._lock, self._connect() as connection:
            notebook = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Chat not found")
            active_stage = str(notebook["current_stage"] or DEFAULT_STAGE)
            if active_stage != expected_stage:
                raise ValueError(
                    "The notebook stage changed before the coaching turn was saved"
                )
            thread = self._thread_dict(notebook)
            current_meta = dict(thread.get("metadata") or {})
            entry_stage = active_stage
            entry_journey = dict(current_meta.get("learning_journey") or {})
            entry_completed = {
                str(item).strip()
                for item in (entry_journey.get("completed_stages") or [])
                if str(item).strip()
            }
            entry_stage_was_complete = entry_stage in entry_completed
            summary_metadata = dict(summary_metadata)
            if (
                review_counter_qualifying is not None
                or review_counter_deep_succeeded is not None
            ):
                from backend.specialists.review_orchestration import (
                    COUNTER_SETTINGS_KEY,
                    next_persisted_counter,
                    parse_coaching_turns_since_deep_review,
                )

                summary_metadata[COUNTER_SETTINGS_KEY] = next_persisted_counter(
                    current=parse_coaching_turns_since_deep_review(
                        current_meta.get(COUNTER_SETTINGS_KEY)
                    ),
                    qualifying_coaching_turn=bool(review_counter_qualifying),
                    deep_review_succeeded=bool(review_counter_deep_succeeded),
                )
            current_journey = dict(current_meta.get("learning_journey") or {})
            active_detail = str(
                current_journey.get("response_detail") or DEFAULT_RESPONSE_DETAIL
            ).lower()
            if expected_detail is not None and active_detail != expected_detail:
                raise CoachingStyleConflictError(
                    "The coaching style changed before the turn was saved"
                )
            active_revision = self._notebook_revision_value(notebook)
            if active_revision != int(expected_conversation_revision):
                raise ConversationRevisionConflictError(
                    "The conversation was revised before the coaching turn was saved"
                )
            marker_metadata: dict[str, Any] | None = None
            if idempotency_marker_id is not None:
                marker = connection.execute(
                    "SELECT metadata_text FROM messages WHERE id=? AND notebook_id=?",
                    (idempotency_marker_id, thread_id),
                ).fetchone()
                marker_metadata = _load(
                    marker["metadata_text"] if marker else None, {}
                )
                if (
                    not isinstance(marker_metadata, dict)
                    or marker_metadata.get("_internal_type")
                    != _COACH_IDEMPOTENCY_MARKER
                    or marker_metadata.get("status") != "pending"
                    or marker_metadata.get("idempotency_key") != idempotency_key
                    or marker_metadata.get("request_fingerprint")
                    != idempotency_fingerprint
                    or marker_metadata.get("lease_token") != idempotency_lease_token
                ):
                    raise CoachRequestLeaseLostError(
                        "Coach request lease was claimed by another worker"
                    )

            if manual_target is not None:
                current_meta = self._selected_learning_stage_metadata(
                    connection,
                    thread_id=thread_id,
                    metadata=current_meta,
                    stage_id=manual_target,
                    active_revision=active_revision,
                    decision_at=utc_now(),
                )
                current_journey = dict(current_meta.get("learning_journey") or {})

            user_created_at = utc_now()
            assistant_created_at = utc_now_after(user_created_at)
            if existing_user_message_id:
                owned_user = connection.execute(
                    """
                    SELECT * FROM messages
                    WHERE id=? AND notebook_id=?
                    """,
                    (existing_user_message_id, thread_id),
                ).fetchone()
                if (
                    not owned_user
                    or owned_user["role"] != "user"
                    or not self._is_active_at_revision(owned_user, active_revision)
                ):
                    raise ValueError("User message not found")
                if self._message_revision_value(owned_user) != active_revision:
                    raise ConversationRevisionConflictError(
                        "The conversation was revised before the coaching turn was saved"
                    )
                # Preserve content and lineage; refresh metadata only.
                user_id = existing_user_message_id
                connection.execute(
                    """
                    UPDATE messages
                    SET metadata_text=?
                    WHERE id=? AND notebook_id=?
                    """,
                    (_dump(user_metadata), existing_user_message_id, thread_id),
                )
            else:
                connection.execute(
                    """
                    INSERT INTO messages
                      (id, notebook_id, role, content, is_error, assessment_text,
                       cited_source_ids_text, proposed_stage, decision_status,
                       decision_at, metadata_text, created_at,
                       conversation_revision, previous_message_id,
                       superseded_at_revision)
                    VALUES (?, ?, 'user', ?, 0, NULL, NULL, NULL, NULL, NULL, ?, ?,
                            ?, NULL, NULL)
                    """,
                    (
                        user_id,
                        thread_id,
                        cleaned_user,
                        _dump(user_metadata),
                        user_created_at,
                        active_revision,
                    ),
                )
            if decision_status in {"pending", "confirmed"}:
                connection.execute(
                    f"""
                    UPDATE messages
                    SET decision_status='rejected', decision_at=?
                    WHERE notebook_id=? AND decision_status='pending'
                      AND {self._active_at_revision_sql()}
                    """,
                    (
                        assistant_created_at,
                        thread_id,
                        active_revision,
                        active_revision,
                    ),
                )
            elif supersede_pending_id is not None:
                connection.execute(
                    f"""
                    UPDATE messages
                    SET decision_status='rejected', decision_at=?
                    WHERE id=? AND notebook_id=? AND decision_status='pending'
                      AND {self._active_at_revision_sql()}
                    """,
                    (assistant_created_at, supersede_pending_id, thread_id,
                     active_revision, active_revision),
                )
            connection.execute(
                """
                INSERT INTO messages
                  (id, notebook_id, role, content, is_error, assessment_text,
                   cited_source_ids_text, proposed_stage, decision_status,
                   decision_at, metadata_text, created_at,
                   conversation_revision, previous_message_id,
                   superseded_at_revision)
                VALUES (?, ?, 'assistant', ?, 0, ?, ?, ?, ?, ?, ?, ?,
                        ?, NULL, NULL)
                """,
                (
                    assistant_id,
                    thread_id,
                    cleaned_assistant,
                    _dump(assessment) if isinstance(assessment, dict) else None,
                    _dump(cited) if cited is not None else None,
                    proposed_stage,
                    decision_status,
                    assistant_created_at if decision_status == "confirmed" else None,
                    _dump(assistant_meta),
                    assistant_created_at,
                    active_revision,
                ),
            )
            if research_payload is not None:
                connection.execute(
                    """
                    INSERT INTO research_observations
                      (id, notebook_id, user_message_id, assistant_message_id,
                       conversation_revision, coding_status, coding_version,
                       prompt_version, provider, model_id, coaching_profile,
                       phase_id, dominant_clear, facione_behaviors_text,
                       ethics_concepts_text, evidence_text,
                       holistic_candidate_text, metadata_text, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (assistant_message_id) DO NOTHING
                    """,
                    (
                        str(uuid.uuid4()),
                        thread_id,
                        user_id,
                        assistant_id,
                        active_revision,
                        research_payload["coding_status"],
                        research_payload["coding_version"],
                        research_payload["prompt_version"],
                        research_payload["provider"],
                        research_payload["model_id"],
                        research_payload["coaching_profile"],
                        research_payload["phase_id"],
                        research_payload.get("dominant_clear"),
                        _dump(research_payload.get("facione_behaviors") or []),
                        _dump(research_payload.get("ethics_concepts") or []),
                        _dump(research_payload.get("evidence") or []),
                        (
                            _dump(research_payload["holistic_candidate"])
                            if research_payload.get("holistic_candidate") is not None
                            else None
                        ),
                        _dump(research_payload.get("metadata") or {}),
                        assistant_created_at,
                    ),
                )

            current_meta = {
                **current_meta,
                **summary_metadata,
                "last_workflow_user_message_id": user_id,
                "conversation_revision": active_revision,
            }
            if auto_advance is not None:
                from .student_journey import complete_and_advance, current_stage

                next_journey = complete_and_advance(
                    current_journey,
                    note=auto_advance.contribution_summary,
                )
                if current_stage(next_journey).id != auto_advance.to_stage:
                    raise ValueError(
                        "Auto-advance destination does not match the learning journey"
                    )
                journey_meta = next_journey
                current_meta["thinking_stage"] = auto_advance.to_stage
            elif manual_target is not None:
                journey_meta = current_journey
                current_meta["thinking_stage"] = manual_target
            elif completion_stage is not None:
                from .student_journey import mark_stage_completed

                journey_meta = mark_stage_completed(current_journey, completion_stage)
            else:
                journey_meta = current_journey
            for key in _PROGRESS_KEYS:
                if key in summary_metadata:
                    journey_meta[key] = summary_metadata[key]
            current_meta["learning_journey"] = journey_meta
            if (
                bool(mark_stage_review_dirty)
                and entry_stage_was_complete
                and manual_target is None
            ):
                # This is intentionally after the user/assistant rows have
                # been staged and before the notebook UPDATE. The marker is
                # therefore committed only with a successful coach turn.
                self._mark_stage_review_dirty_in_metadata(
                    current_meta,
                    stage_id=entry_stage,
                    conversation_revision=active_revision,
                )
            target_stage = (
                auto_advance.to_stage
                if auto_advance is not None
                else manual_target or expected_stage
            )
            if target_stage != entry_stage:
                self._queue_stage_review_in_metadata(
                    connection,
                    thread_id=thread_id,
                    metadata=current_meta,
                    stage_id=entry_stage,
                    active_revision=active_revision,
                    reason="revisit_exit",
                )
            # Initial completion checkpoints are queued durably in this same
            # transaction. The post-commit seam only submits already persisted
            # jobs; it never infers a refresh from current_stage.
            from backend.specialists.review_orchestration import (
                STAGE_REVIEW_REASON_COMPLETION,
                newly_completed_stage_ids,
            )

            newly_completed = newly_completed_stage_ids(
                list(entry_completed),
                list(journey_meta.get("completed_stages") or []),
            )
            for completed_stage in newly_completed:
                self._queue_stage_review_in_metadata(
                    connection,
                    thread_id=thread_id,
                    metadata=current_meta,
                    stage_id=completed_stage,
                    active_revision=active_revision,
                    reason=STAGE_REVIEW_REASON_COMPLETION,
                    force=True,
                )
            stage, progress_text, settings_text = self._split_notebook_metadata(
                current_meta
            )
            expected_saved_stage = (
                auto_advance.to_stage
                if auto_advance is not None
                else manual_target or expected_stage
            )
            if stage != expected_saved_stage:
                raise ValueError("Coach summary cannot change the notebook stage")
            title = generated_title or notebook["title"]
            expected_updated_at = notebook["updated_at"]
            if expected_updated_at:
                updated = connection.execute(
                    """
                    UPDATE notebooks
                    SET title=?, current_stage=?, progress_text=?, settings_text=?,
                        updated_at=?
                    WHERE id=? AND user_id=? AND conversation_revision=?
                      AND updated_at=?
                    """,
                    (
                        title,
                        stage,
                        progress_text,
                        settings_text,
                        assistant_created_at,
                        thread_id,
                        self.owner_id,
                        active_revision,
                        expected_updated_at,
                    ),
                )
            else:
                updated = connection.execute(
                    """
                    UPDATE notebooks
                    SET title=?, current_stage=?, progress_text=?, settings_text=?,
                        updated_at=?
                    WHERE id=? AND user_id=? AND conversation_revision=?
                    """,
                    (
                        title,
                        stage,
                        progress_text,
                        settings_text,
                        assistant_created_at,
                        thread_id,
                        self.owner_id,
                        active_revision,
                    ),
                )
            if int(getattr(updated, "rowcount", 0) or 0) == 0:
                raise ConversationRevisionConflictError(
                    "The conversation was revised before the coaching turn was saved"
                )
            if (
                idempotency_marker_id is not None
                and isinstance(marker_metadata, dict)
                and isinstance(idempotency_turn_payload, dict)
            ):
                # Same transaction as the durable user/assistant rows so a
                # waiter cannot reconstruct a slim assessment from messages
                # before complete_coach_request stores the exact turn.
                marker_metadata = dict(marker_metadata)
                marker_metadata["turn"] = idempotency_turn_payload
                connection.execute(
                    "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                    (
                        _dump(marker_metadata),
                        idempotency_marker_id,
                        thread_id,
                    ),
                )
        return user_id, assistant_id

    @staticmethod
    def _research_observation_dict(row: Any) -> dict[str, Any]:
        """Map one joined research observation without returning transcript text."""
        return {
            "id": str(row["id"]),
            "notebook_id": str(row["notebook_id"]),
            "student_user_id": str(row["student_user_id"]),
            "student_display_name": row["student_display_name"],
            "student_email": row["student_email"],
            "is_guest": bool(row["is_guest"]),
            "user_message_id": str(row["user_message_id"]),
            "assistant_message_id": str(row["assistant_message_id"]),
            "conversation_revision": int(row["conversation_revision"] or 0),
            "coding_status": str(row["coding_status"]),
            "coding_version": str(row["coding_version"]),
            "prompt_version": str(row["prompt_version"]),
            "provider": str(row["provider"]),
            "model_id": str(row["model_id"]),
            "coaching_profile": str(row["coaching_profile"]),
            "phase_id": str(row["phase_id"]),
            "dominant_clear": row["dominant_clear"],
            "facione_behaviors": _load(row["facione_behaviors_text"], []),
            "ethics_concepts": _load(row["ethics_concepts_text"], []),
            "evidence": _load(row["evidence_text"], []),
            "holistic_candidate": _load(row["holistic_candidate_text"], None),
            "metadata": _load(row["metadata_text"], {}),
            "created_at": str(row["created_at"]),
        }

    def list_research_observations(
        self,
        *,
        notebook_id: str | None = None,
        active_only: bool = True,
        limit: int = 100,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        """List owner-attributed observations, optionally active-branch only."""
        bounded_limit = max(1, min(500, int(limit)))
        bounded_offset = max(0, int(offset))
        clauses = ["1=1"]
        params: list[Any] = []
        if notebook_id:
            clauses.append("o.notebook_id=?")
            params.append(notebook_id)
        if active_only:
            clauses.extend(
                (
                    "COALESCE(am.conversation_revision, 0) "
                    "<= COALESCE(n.conversation_revision, 0)",
                    "(am.superseded_at_revision IS NULL OR "
                    "am.superseded_at_revision > COALESCE(n.conversation_revision, 0))",
                    "COALESCE(um.conversation_revision, 0) "
                    "<= COALESCE(n.conversation_revision, 0)",
                    "(um.superseded_at_revision IS NULL OR "
                    "um.superseded_at_revision > COALESCE(n.conversation_revision, 0))",
                )
            )
        with self._connect() as connection:
            rows = connection.execute(
                f"""
                SELECT o.*, n.user_id AS student_user_id,
                       u.display_name AS student_display_name,
                       u.email AS student_email,
                       CASE WHEN u.identifier LIKE 'guest:%'
                                  AND COALESCE(u.cognito_sub, '') = ''
                            THEN 1 ELSE 0 END AS is_guest
                FROM research_observations o
                JOIN notebooks n ON n.id=o.notebook_id
                JOIN users u ON u.id=n.user_id
                JOIN messages um ON um.id=o.user_message_id
                JOIN messages am ON am.id=o.assistant_message_id
                WHERE {' AND '.join(clauses)}
                ORDER BY o.created_at DESC, o.id DESC
                LIMIT ? OFFSET ?
                """,
                (*params, bounded_limit, bounded_offset),
            ).fetchall()
        return [self._research_observation_dict(row) for row in rows]

    def get_research_observation(
        self, observation_id: str, *, active_only: bool = True
    ) -> dict[str, Any] | None:
        """Return one observation by id from the research dataset."""
        clauses = ["o.id=?"]
        params: list[Any] = [observation_id]
        if active_only:
            clauses.extend(
                (
                    "COALESCE(am.conversation_revision, 0) "
                    "<= COALESCE(n.conversation_revision, 0)",
                    "(am.superseded_at_revision IS NULL OR "
                    "am.superseded_at_revision > COALESCE(n.conversation_revision, 0))",
                    "COALESCE(um.conversation_revision, 0) "
                    "<= COALESCE(n.conversation_revision, 0)",
                    "(um.superseded_at_revision IS NULL OR "
                    "um.superseded_at_revision > COALESCE(n.conversation_revision, 0))",
                )
            )
        with self._connect() as connection:
            row = connection.execute(
                f"""
                SELECT o.*, n.user_id AS student_user_id,
                       u.display_name AS student_display_name,
                       u.email AS student_email,
                       CASE WHEN u.identifier LIKE 'guest:%'
                                  AND COALESCE(u.cognito_sub, '') = ''
                            THEN 1 ELSE 0 END AS is_guest
                FROM research_observations o
                JOIN notebooks n ON n.id=o.notebook_id
                JOIN users u ON u.id=n.user_id
                JOIN messages um ON um.id=o.user_message_id
                JOIN messages am ON am.id=o.assistant_message_id
                WHERE {' AND '.join(clauses)}
                """,
                tuple(params),
            ).fetchone()
        return self._research_observation_dict(row) if row else None

    @staticmethod
    def _research_review_dict(row: Any) -> dict[str, Any]:
        """Map one append-only human review row."""
        return {
            "id": str(row["id"]),
            "observation_id": str(row["observation_id"]),
            "reviewer_user_id": str(row["reviewer_user_id"]),
            "status": str(row["status"]),
            "coding_status": row["coding_status"],
            "dominant_clear": row["dominant_clear"],
            "facione_behaviors": _load(row["facione_behaviors_text"], None),
            "ethics_concepts": _load(row["ethics_concepts_text"], None),
            "evidence": _load(row["evidence_text"], None),
            "holistic_candidate": _load(row["holistic_candidate_text"], None),
            "notes": row["notes"],
            "supersedes_review_id": row["supersedes_review_id"],
            "metadata": _load(row["metadata_text"], {}),
            "created_at": str(row["created_at"]),
        }

    def append_research_review(self, value: dict[str, Any]) -> dict[str, Any]:
        """Append one review after validating observation, reviewer, and supersession."""
        from .research.models import ResearchReviewCreate

        item = ResearchReviewCreate.model_validate(value)
        review_id, created_at = str(uuid.uuid4()), utc_now()
        with self._lock, self._connect() as connection:
            observation = connection.execute(
                "SELECT id FROM research_observations WHERE id=?",
                (item.observation_id,),
            ).fetchone()
            reviewer = connection.execute(
                "SELECT id FROM users WHERE id=?", (item.reviewer_user_id,)
            ).fetchone()
            if not observation:
                raise ValueError("Research observation not found")
            if not reviewer:
                raise ValueError("Research reviewer not found")
            if item.supersedes_review_id:
                prior = connection.execute(
                    "SELECT id FROM research_reviews WHERE id=? AND observation_id=?",
                    (item.supersedes_review_id, item.observation_id),
                ).fetchone()
                if not prior:
                    raise ValueError("Superseded research review not found")
            connection.execute(
                """
                INSERT INTO research_reviews
                  (id, observation_id, reviewer_user_id, status, coding_status,
                   dominant_clear, facione_behaviors_text, ethics_concepts_text,
                   evidence_text, holistic_candidate_text, notes,
                   supersedes_review_id, metadata_text, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    review_id,
                    item.observation_id,
                    item.reviewer_user_id,
                    item.status,
                    item.coding_status,
                    item.dominant_clear,
                    (
                        _dump(item.facione_behaviors)
                        if item.facione_behaviors is not None
                        else None
                    ),
                    (
                        _dump(item.ethics_concepts)
                        if item.ethics_concepts is not None
                        else None
                    ),
                    (
                        _dump(
                            [
                                entry.model_dump(mode="json")
                                for entry in item.evidence
                            ]
                        )
                        if item.evidence is not None
                        else None
                    ),
                    (
                        _dump(item.holistic_candidate.model_dump(mode="json"))
                        if item.holistic_candidate is not None
                        else None
                    ),
                    item.notes,
                    item.supersedes_review_id,
                    _dump(item.metadata),
                    created_at,
                ),
            )
            row = connection.execute(
                "SELECT * FROM research_reviews WHERE id=?", (review_id,)
            ).fetchone()
        return self._research_review_dict(row)

    def list_research_reviews(self, observation_id: str) -> list[dict[str, Any]]:
        """Return append-only reviews in creation order."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT * FROM research_reviews WHERE observation_id=? "
                "ORDER BY created_at, id",
                (observation_id,),
            ).fetchall()
        return [self._research_review_dict(row) for row in rows]

    @staticmethod
    def _research_adjudication_dict(row: Any) -> dict[str, Any]:
        """Map one append-only adjudication row."""
        return {
            "id": str(row["id"]),
            "observation_id": str(row["observation_id"]),
            "adjudicator_user_id": str(row["adjudicator_user_id"]),
            "decision": str(row["decision"]),
            "coding_status": row["coding_status"],
            "dominant_clear": row["dominant_clear"],
            "facione_behaviors": _load(row["facione_behaviors_text"], None),
            "ethics_concepts": _load(row["ethics_concepts_text"], None),
            "evidence": _load(row["evidence_text"], None),
            "holistic_candidate": _load(row["holistic_candidate_text"], None),
            "notes": row["notes"],
            "supersedes_adjudication_id": row["supersedes_adjudication_id"],
            "referenced_review_ids": _load(row["referenced_review_ids_text"], []),
            "metadata": _load(row["metadata_text"], {}),
            "created_at": str(row["created_at"]),
        }

    def append_research_adjudication(self, value: dict[str, Any]) -> dict[str, Any]:
        """Append one adjudication without mutating prior review decisions."""
        from .research.models import ResearchAdjudicationCreate

        item = ResearchAdjudicationCreate.model_validate(value)
        adjudication_id, created_at = str(uuid.uuid4()), utc_now()
        with self._lock, self._connect() as connection:
            if not connection.execute(
                "SELECT id FROM research_observations WHERE id=?",
                (item.observation_id,),
            ).fetchone():
                raise ValueError("Research observation not found")
            if not connection.execute(
                "SELECT id FROM users WHERE id=?",
                (item.adjudicator_user_id,),
            ).fetchone():
                raise ValueError("Research adjudicator not found")
            if item.supersedes_adjudication_id and not connection.execute(
                "SELECT id FROM research_adjudications WHERE id=? AND observation_id=?",
                (item.supersedes_adjudication_id, item.observation_id),
            ).fetchone():
                raise ValueError("Superseded research adjudication not found")
            if item.referenced_review_ids:
                placeholders = ",".join("?" for _ in item.referenced_review_ids)
                rows = connection.execute(
                    "SELECT id FROM research_reviews WHERE observation_id=? "
                    f"AND id IN ({placeholders})",
                    (item.observation_id, *item.referenced_review_ids),
                ).fetchall()
                if {str(row["id"]) for row in rows} != set(item.referenced_review_ids):
                    raise ValueError("Referenced research review not found")
            connection.execute(
                """INSERT INTO research_adjudications
                (id, observation_id, adjudicator_user_id, decision, coding_status,
                 dominant_clear, facione_behaviors_text, ethics_concepts_text,
                 evidence_text, holistic_candidate_text, notes,
                 supersedes_adjudication_id, referenced_review_ids_text,
                 metadata_text, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    adjudication_id,
                    item.observation_id,
                    item.adjudicator_user_id,
                    item.decision,
                    item.coding_status,
                    item.dominant_clear,
                    (
                        _dump(item.facione_behaviors)
                        if item.facione_behaviors is not None
                        else None
                    ),
                    (
                        _dump(item.ethics_concepts)
                        if item.ethics_concepts is not None
                        else None
                    ),
                    (
                        _dump(
                            [
                                entry.model_dump(mode="json")
                                for entry in item.evidence
                            ]
                        )
                        if item.evidence is not None
                        else None
                    ),
                    (
                        _dump(item.holistic_candidate.model_dump(mode="json"))
                        if item.holistic_candidate is not None
                        else None
                    ),
                    item.notes,
                    item.supersedes_adjudication_id,
                    _dump(item.referenced_review_ids),
                    _dump(item.metadata),
                    created_at,
                ),
            )
            row = connection.execute(
                "SELECT * FROM research_adjudications WHERE id=?",
                (adjudication_id,),
            ).fetchone()
        return self._research_adjudication_dict(row)

    def list_research_adjudications(self, observation_id: str) -> list[dict[str, Any]]:
        """Return append-only adjudications in creation order."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT * FROM research_adjudications WHERE observation_id=? "
                "ORDER BY created_at, id",
                (observation_id,),
            ).fetchall()
        return [self._research_adjudication_dict(row) for row in rows]

    def record_research_access_event(self, value: dict[str, Any]) -> dict[str, Any]:
        """Persist one audit event; callers intentionally fail closed on errors."""
        from .research.models import ResearchAccessEventCreate

        item = ResearchAccessEventCreate.model_validate(value)
        event_id, created_at = str(uuid.uuid4()), utc_now()
        with self._lock, self._connect() as connection:
            if not connection.execute(
                "SELECT id FROM users WHERE id=?", (item.actor_user_id,)
            ).fetchone():
                raise ValueError("Research access actor not found")
            connection.execute(
                """INSERT INTO research_access_events
                (id, actor_user_id, action, scope, request_id, target_user_id,
                 target_count, notebook_id, observation_id, filters_text,
                 metadata_text, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    event_id,
                    item.actor_user_id,
                    item.action,
                    item.scope,
                    item.request_id,
                    item.target_user_id,
                    item.target_count,
                    item.notebook_id,
                    item.observation_id,
                    _dump(item.filters),
                    _dump(item.metadata),
                    created_at,
                ),
            )
        return {"id": event_id, **item.model_dump(mode="json"), "created_at": created_at}

    def get_system_metadata(self, key: str) -> dict[str, Any] | None:
        """Return one internal system metadata value."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT value_text FROM system_metadata WHERE key=?", (key,)
            ).fetchone()
        value = _load(row["value_text"] if row else None, None)
        return value if isinstance(value, dict) else None

    def set_system_metadata(self, key: str, value: dict[str, Any]) -> None:
        """Set one internal metadata marker through an explicit write boundary."""
        cleaned_key = str(key).strip()
        if not cleaned_key or len(cleaned_key) > 160:
            raise ValueError("Invalid system metadata key")
        with self._lock, self._connect() as connection:
            connection.execute(
                """INSERT INTO system_metadata (key, value_text, updated_at)
                VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE
                SET value_text=excluded.value_text, updated_at=excluded.updated_at""",
                (cleaned_key, _dump(value), utc_now()),
            )

    def research_workflow_contract_ready(self) -> bool:
        """Return whether persisted research data uses the required phase contract."""
        marker = self.get_system_metadata(RESEARCH_WORKFLOW_CONTRACT_KEY) or {}
        return workflow_contract_is_ready(marker)

    def get_message_bookmarks(self, thread_id: str) -> tuple[int, list[dict[str, Any]]]:
        """Read owned active stars and their revision from one database snapshot.

        Return chronological visible messages; missing ownership raises ValueError.
        Metadata is returned only to the application, which allowlists public fields.
        """
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN")
            notebook = connection.execute(
                "SELECT conversation_revision FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Notebook not found")
            revision = int(notebook["conversation_revision"] or 0)
            rows = connection.execute(
                f"SELECT * FROM messages WHERE notebook_id=? AND {self._active_at_revision_sql()} ORDER BY created_at, id",
                (thread_id, revision, revision),
            ).fetchall()
            messages = []
            for row in rows:
                if not self._message_is_visible(row) or row["role"] not in {"user", "assistant"}:
                    continue
                message = self._public_message_dict(row)
                metadata = message["metadata"]
                if metadata.get("starred") is True and not metadata.get("kind") and not metadata.get("_internal_type"):
                    messages.append(message)
        return revision, messages

    def set_message_star(self, thread_id: str, message_id: str, starred: bool) -> bool:
        """Merge a desired bookmark state into an owned active visible message.

        Acquire write authority before reading so concurrent receipts, appends and
        revisions cannot be lost. Missing or replaced messages raise ValueError.
        """
        with self._lock, self._connect() as connection:
            if isinstance(connection, sqlite3.Connection):
                connection.execute("BEGIN IMMEDIATE")
            notebook = connection.execute(
                "SELECT conversation_revision FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            row = connection.execute(
                "SELECT * FROM messages WHERE id=? AND notebook_id=?",
                (message_id, thread_id),
            ).fetchone()
            if (not notebook or not row or not self._message_is_visible(row)
                    or row["role"] not in {"user", "assistant"}
                    or not self._is_active_at_revision(row, int(notebook["conversation_revision"] or 0))):
                raise ValueError("Message not found")
            metadata = _load(row["metadata_text"], {})
            if not isinstance(metadata, dict):
                metadata = {}
            if metadata.get("kind") or metadata.get("_internal_type"):
                raise ValueError("Message not found")
            metadata["starred"] = starred
            connection.execute(
                "UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?",
                (_dump(metadata), message_id, thread_id),
            )
        return starred

    def record_learning_signal(self, thread_id: str, message_id: str, kind: str) -> dict[str, Any]:
        """Save an idempotent, bounded receipt on an owned active assistant answer.

        The latest explicit rating replaces the previous rating. Other receipts
        keep their first server timestamp. No text or client identity is accepted.
        Missing, foreign, revised-away and ineligible messages raise ValueError.
        """
        from backend.learning_signals import LearningSignal, learning_receipts

        signal = LearningSignal(kind=kind)
        with self._lock, self._connect() as connection:
            # SQLite's implicit transaction begins at UPDATE, after a stale read
            # could already have lost a concurrent receipt or revision. DSQL's
            # whole-operation OCC wrapper owns its transaction instead.
            if isinstance(connection, sqlite3.Connection):
                connection.execute('BEGIN IMMEDIATE')
            notebook = connection.execute(
                'SELECT conversation_revision FROM notebooks WHERE id=? AND user_id=?',
                (thread_id, self.owner_id),
            ).fetchone()
            row = connection.execute(
                'SELECT * FROM messages WHERE id=? AND notebook_id=?',
                (message_id, thread_id),
            ).fetchone()
            if (not notebook or not row or row['role'] != 'assistant' or row['is_error']
                    or not self._is_active_at_revision(row, int(notebook['conversation_revision'] or 0))):
                raise ValueError('Answer not found')
            metadata = _load(row['metadata_text'], {})
            if metadata.get('kind') or metadata.get('_internal_type'):
                raise ValueError('Answer not found')
            if signal.kind == 'recommendation_displayed':
                if not row['proposed_stage']:
                    raise ValueError('Recommendation not found')
            elif metadata.get('interaction_intent') not in ('lecture_help', 'improve_design'):
                raise ValueError('Answer not found')
            if signal.kind == 'evidence_opened' and not _load(row['cited_source_ids_text'], []):
                raise ValueError('Cited answer not found')
            receipts = learning_receipts(metadata.get('learning_signals'))
            if signal.kind in {'useful', 'not_useful'}:
                if (receipts.get('rating') or {}).get('kind') != signal.kind:
                    receipts['rating'] = {'kind': signal.kind, 'at': utc_now()}
            else:
                receipts.setdefault(signal.kind, utc_now())
            metadata['learning_signals'] = receipts
            connection.execute('UPDATE messages SET metadata_text=? WHERE id=? AND notebook_id=?',
                               (_dump(metadata), message_id, thread_id))
        return receipts

    def update_message(self, message_id: str, content: str) -> None:
        """Refuse destructive in-place content replacement for chat messages.

        Student edits must use :meth:`revise_conversation_from_user_message`
        (append-only revision). This method remains only so accidental callers
        fail loudly instead of silently rewriting history.

        Raises:
            ValueError: Always, for owned or missing messages alike after the
                ownership check — content is never updated in place.
        """
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                """
                SELECT m.id, m.role FROM messages m
                JOIN notebooks n ON n.id=m.notebook_id
                WHERE m.id=? AND n.user_id=?
                """,
                (message_id, self.owner_id),
            ).fetchone()
            if not owned:
                raise ValueError("Message not found")
        raise ValueError(
            "Destructive message content updates are not supported; "
            "use append-only revise_conversation_from_user_message"
        )

    def _find_active_replacement_user(
        self,
        connection: Any,
        thread_id: str,
        original_message_id: str,
        content: str,
        revision: int,
    ) -> Any | None:
        """Return an active replacement user descended from *original_message_id*.

        Walks ``previous_message_id`` edges so a provider-failure retry can resume
        the already-inserted replacement without re-superseding or bumping again.
        """
        cleaned = content.strip()
        frontier = [str(original_message_id)]
        seen: set[str] = set()
        while frontier:
            current = frontier.pop()
            if current in seen:
                continue
            seen.add(current)
            children = connection.execute(
                """
                SELECT * FROM messages
                WHERE notebook_id=? AND previous_message_id=?
                ORDER BY created_at ASC, id ASC
                """,
                (thread_id, current),
            ).fetchall()
            for child in children:
                child_id = str(child["id"])
                if self._is_active_at_revision(child, revision):
                    if (
                        child["role"] == "user"
                        and str(child["content"] or "").strip() == cleaned
                    ):
                        return child
                frontier.append(child_id)
        return None

    def _history_dicts_at_revision(
        self,
        connection: Any,
        thread_id: str,
        revision: int,
    ) -> list[dict[str, Any]]:
        """Return active non-marker messages at *revision* (connection-bound)."""
        rows = connection.execute(
            f"""
            SELECT * FROM messages
            WHERE notebook_id=?
              AND {self._active_at_revision_sql()}
            ORDER BY created_at ASC, id ASC
            """,
            (thread_id, revision, revision),
        ).fetchall()
        history: list[dict[str, Any]] = []
        for row in rows:
            meta = _load(row["metadata_text"], {})
            if self._is_coach_idempotency_marker_meta(meta):
                continue
            if not isinstance(meta, dict):
                meta = {}
            history.append(
                {
                    "id": str(row["id"]),
                    "role": str(row["role"]),
                    "content": str(row["content"] or ""),
                    "metadata": meta,
                }
            )
        return history

    def try_resume_revision_result(
        self,
        thread_id: str,
        message_id: str,
        content: str,
    ) -> ConversationRevisionResult | None:
        """Return an already-applied append-only edit tip, if one matches.

        Used by revise-and-resubmit after a provider failure so retries can reuse
        the replacement user without CAS-bumping again. Concurrent first-time
        edits must still go through :meth:`revise_conversation_from_user_message`
        so the loser observes a conflict / inactive target.
        """
        cleaned = content.strip()
        if not cleaned:
            return None
        with self._lock, self._connect() as connection:
            notebook = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                return None
            revision = self._notebook_revision_value(notebook)
            target = connection.execute(
                "SELECT * FROM messages WHERE id=? AND notebook_id=?",
                (message_id, thread_id),
            ).fetchone()
            if not target or target["role"] != "user":
                return None
            if self._is_active_at_revision(target, revision):
                return None
            replacement = self._find_active_replacement_user(
                connection, thread_id, message_id, cleaned, revision
            )
            if replacement is None:
                return None
            from backend.student_journey import STAGE_BY_ID

            restored_stage = str(notebook["current_stage"] or DEFAULT_STAGE)
            if restored_stage not in STAGE_BY_ID:
                restored_stage = DEFAULT_STAGE
            return ConversationRevisionResult(
                thread_id=thread_id,
                edited_message_id=str(replacement["id"]),
                conversation_revision=revision,
                current_stage=restored_stage,
                surviving_history=self._history_dicts_at_revision(
                    connection, thread_id, revision
                ),
            )

    def revise_conversation_from_user_message(
        self,
        thread_id: str,
        message_id: str,
        content: str,
        *,
        model_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> ConversationRevisionResult:
        """Append-only revise a user turn and bump ``conversation_revision``.

        Supersedes the target user message and every currently-active later
        message (rows retained; content unchanged). Inserts a replacement user
        row at ``N+1``. Deletes coach idempotency marker rows only. Pending
        decisions on superseded assistants are rejected in place. Raises
        ``ConversationRevisionConflictError`` on CAS miss so SQLite rolls back.
        """
        from backend.student_journey import STAGE_BY_ID, THINKING_STAGES, normalize_journey
        from backend.specialists.review_orchestration import (
            JOURNEY_STAGE_REVIEWS_KEY,
            STAGE_REVIEW_ACTIVE,
            parse_journey_stage_reviews,
        )

        cleaned = content.strip()
        if not cleaned:
            raise ValueError("Message cannot be empty")
        with self._lock, self._connect() as connection:
            notebook = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Notebook not found")
            previous_revision = self._notebook_revision_value(notebook)
            next_revision = previous_revision + 1
            target = connection.execute(
                """
                SELECT * FROM messages
                WHERE id=? AND notebook_id=?
                """,
                (message_id, thread_id),
            ).fetchone()
            if not target or target["role"] != "user":
                raise ValueError("User message not found")
            if not self._is_active_at_revision(target, previous_revision):
                raise ConversationRevisionConflictError(
                    "The conversation was revised before this edit could be saved"
                )

            target_created = str(target["created_at"] or "")
            target_meta = _load(target["metadata_text"], {})
            if not isinstance(target_meta, dict):
                target_meta = {}
            restored_stage = str(
                target_meta.get("thinking_stage")
                or notebook["current_stage"]
                or DEFAULT_STAGE
            ).strip()
            if restored_stage not in STAGE_BY_ID:
                restored_stage = DEFAULT_STAGE

            # Latest active surviving assistant assessment before the target.
            prior_assistants = connection.execute(
                f"""
                SELECT assessment_text, metadata_text FROM messages
                WHERE notebook_id=? AND role='assistant'
                  AND {self._active_at_revision_sql()}
                  AND (
                    created_at < ?
                    OR (created_at = ? AND id < ?)
                  )
                ORDER BY created_at DESC, id DESC
                """,
                (
                    thread_id,
                    previous_revision,
                    previous_revision,
                    target_created,
                    target_created,
                    message_id,
                ),
            ).fetchall()
            surviving_assessment: dict[str, Any] | None = None
            for row in prior_assistants:
                meta = _load(row["metadata_text"], {})
                if self._is_coach_idempotency_marker_meta(meta):
                    continue
                assessment = _load(row["assessment_text"], None)
                if isinstance(assessment, dict):
                    surviving_assessment = assessment
                    break

            # Collect keys from the branch being superseded, then delete markers.
            superseded_candidates = connection.execute(
                f"""
                SELECT id, metadata_text FROM messages
                WHERE notebook_id=?
                  AND {self._active_at_revision_sql()}
                  AND (
                    id = ?
                    OR created_at > ?
                    OR (created_at = ? AND id > ?)
                  )
                """,
                (
                    thread_id,
                    previous_revision,
                    previous_revision,
                    message_id,
                    target_created,
                    target_created,
                    message_id,
                ),
            ).fetchall()
            revoked_keys: list[str] = []
            for row in superseded_candidates:
                revoked_keys.extend(
                    self._collect_idempotency_keys_from_meta(
                        _load(row["metadata_text"], {})
                    )
                )

            marker_rows = connection.execute(
                """
                SELECT id, metadata_text FROM messages
                WHERE notebook_id=?
                """,
                (thread_id,),
            ).fetchall()
            for row in marker_rows:
                meta = _load(row["metadata_text"], {})
                if not self._is_coach_idempotency_marker_meta(meta):
                    continue
                revoked_keys.extend(self._collect_idempotency_keys_from_meta(meta))
                connection.execute(
                    "DELETE FROM messages WHERE id=? AND notebook_id=?",
                    (row["id"], thread_id),
                )

            now = utc_now()
            # Reject pending decisions on the superseded branch, then mark it.
            connection.execute(
                f"""
                UPDATE messages
                SET decision_status='rejected', decision_at=?
                WHERE notebook_id=?
                  AND decision_status='pending'
                  AND {self._active_at_revision_sql()}
                  AND (
                    id = ?
                    OR created_at > ?
                    OR (created_at = ? AND id > ?)
                  )
                """,
                (
                    now,
                    thread_id,
                    previous_revision,
                    previous_revision,
                    message_id,
                    target_created,
                    target_created,
                    message_id,
                ),
            )
            connection.execute(
                f"""
                UPDATE messages
                SET superseded_at_revision=?
                WHERE notebook_id=?
                  AND {self._active_at_revision_sql()}
                  AND (
                    id = ?
                    OR created_at > ?
                    OR (created_at = ? AND id > ?)
                  )
                """,
                (
                    next_revision,
                    thread_id,
                    previous_revision,
                    previous_revision,
                    message_id,
                    target_created,
                    target_created,
                    message_id,
                ),
            )

            replacement_id = str(uuid.uuid4())
            next_metadata = {
                **target_meta,
                **(metadata or {}),
                "thinking_stage": restored_stage,
            }
            # A revision is a new text selection and must earn its own bookmark.
            next_metadata.pop("starred", None)
            if model_id:
                next_metadata["model"] = model_id
            connection.execute(
                """
                INSERT INTO messages
                  (id, notebook_id, role, content, is_error, assessment_text,
                   cited_source_ids_text, proposed_stage, decision_status,
                   decision_at, metadata_text, created_at,
                   conversation_revision, previous_message_id,
                   superseded_at_revision)
                VALUES (?, ?, 'user', ?, 0, NULL, NULL, NULL, NULL, NULL, ?, ?,
                        ?, ?, NULL)
                """,
                (
                    replacement_id,
                    thread_id,
                    cleaned,
                    _dump(next_metadata),
                    now,
                    next_revision,
                    message_id,
                ),
            )

            thread = self._thread_dict(notebook)
            current_meta = dict(thread.get("metadata") or {})
            journey = normalize_journey(current_meta.get("learning_journey"))
            stage_order = [stage.id for stage in THINKING_STAGES]
            restored_index = stage_order.index(restored_stage)
            journey["current_stage"] = restored_stage
            journey["completed_stages"] = [
                stage_id
                for stage_id in journey.get("completed_stages") or []
                if stage_id in STAGE_BY_ID
                and stage_order.index(stage_id) < restored_index
            ]
            journey["stage_notes"] = {
                stage_id: note
                for stage_id, note in (journey.get("stage_notes") or {}).items()
                if stage_id in STAGE_BY_ID
                and (
                    stage_id in journey["completed_stages"]
                    or stage_order.index(stage_id) < restored_index
                )
            }
            if surviving_assessment:
                current_meta["learning_summary"] = surviving_assessment.get(
                    "learning_summary"
                ) or current_meta.get("learning_summary")
                current_meta["working_conclusion"] = surviving_assessment.get(
                    "working_conclusion"
                ) or ""
                current_meta["understanding_change"] = surviving_assessment.get(
                    "understanding_change"
                ) or ""
                current_meta["critical_understanding"] = surviving_assessment.get(
                    "critical_understanding_level"
                ) or current_meta.get("critical_understanding")
                journey["working_conclusion"] = current_meta.get(
                    "working_conclusion"
                ) or journey.get("working_conclusion") or ""
                journey["critical_reflection"] = surviving_assessment.get(
                    "understanding_change"
                ) or journey.get("critical_reflection") or ""
                journey["learning_summary"] = current_meta.get("learning_summary") or ""
            else:
                for key in (
                    "learning_summary",
                    "working_conclusion",
                    "understanding_change",
                    "critical_understanding",
                ):
                    current_meta.pop(key, None)
                journey["working_conclusion"] = ""
                journey["critical_reflection"] = ""
                journey.pop("learning_summary", None)

            # Revision is append-only, but it also rolls the active learning
            # frontier back to the replacement message's entry stage.  Any
            # revisit marker or in-flight checkpoint for a stage that is no
            # longer completed belongs to the superseded branch.  Pruning the
            # active envelope fences its worker by job id (and dropping the
            # marker prevents a later exit from manufacturing a duplicate).
            review_blob = parse_journey_stage_reviews(
                current_meta.get(JOURNEY_STAGE_REVIEWS_KEY)
            )
            completed_after = {
                str(stage_id).strip()
                for stage_id in (journey.get("completed_stages") or [])
                if str(stage_id).strip()
            }
            for stage_id in list(review_blob.get("revisit_dirty") or {}):
                if stage_id not in completed_after:
                    review_blob["revisit_dirty"].pop(stage_id, None)
            for stage_id, job in list((review_blob.get("jobs") or {}).items()):
                status = str((job or {}).get("status") or "").strip().lower()
                if stage_id not in completed_after and status in STAGE_REVIEW_ACTIVE:
                    review_blob["jobs"].pop(stage_id, None)
            current_meta[JOURNEY_STAGE_REVIEWS_KEY] = review_blob

            current_meta["learning_journey"] = journey
            current_meta["thinking_stage"] = restored_stage
            current_meta["last_workflow_user_message_id"] = replacement_id
            prior_revoked = current_meta.get("revoked_coach_idempotency_keys") or []
            if not isinstance(prior_revoked, list):
                prior_revoked = []
            merged_revoked = []
            seen_keys: set[str] = set()
            for key in [*prior_revoked, *revoked_keys]:
                cleaned_key = str(key or "").strip()
                if not cleaned_key or cleaned_key in seen_keys:
                    continue
                seen_keys.add(cleaned_key)
                merged_revoked.append(cleaned_key)
            current_meta["revoked_coach_idempotency_keys"] = merged_revoked[-64:]
            stage, progress_text, settings_text = self._split_notebook_metadata(
                current_meta
            )
            updated = connection.execute(
                """
                UPDATE notebooks
                SET current_stage=?, progress_text=?, settings_text=?,
                    conversation_revision=?, updated_at=?
                WHERE id=? AND user_id=? AND conversation_revision=?
                """,
                (
                    stage,
                    progress_text,
                    settings_text,
                    next_revision,
                    now,
                    thread_id,
                    self.owner_id,
                    previous_revision,
                ),
            )
            if int(getattr(updated, "rowcount", 0) or 0) == 0:
                raise ConversationRevisionConflictError(
                    "The conversation was revised before this edit could be saved"
                )

            surviving_rows = connection.execute(
                f"""
                SELECT * FROM messages
                WHERE notebook_id=?
                  AND {self._active_at_revision_sql()}
                ORDER BY created_at ASC, id ASC
                """,
                (thread_id, next_revision, next_revision),
            ).fetchall()
            surviving_history: list[dict[str, Any]] = []
            for row in surviving_rows:
                meta = _load(row["metadata_text"], {})
                if self._is_coach_idempotency_marker_meta(meta):
                    continue
                surviving_history.append(self._public_message_dict(row))

            return ConversationRevisionResult(
                thread_id=thread_id,
                edited_message_id=replacement_id,
                conversation_revision=next_revision,
                current_stage=restored_stage,
                surviving_history=surviving_history,
            )

    def revise_user_message(
        self,
        thread_id: str,
        message_id: str,
        content: str,
        *,
        model_id: str,
        metadata: dict[str, Any],
    ) -> list[dict[str, Any]]:
        """Compatibility wrapper: revise and return prior history only.

        Prefer :meth:`revise_conversation_from_user_message` for coach edits.
        """
        result = self.revise_conversation_from_user_message(
            thread_id,
            message_id,
            content,
            model_id=model_id,
            metadata=metadata,
        )
        prior: list[dict[str, Any]] = []
        for message in result.surviving_history:
            if message.get("id") == result.edited_message_id:
                break
            prior.append(
                {
                    "role": str(message.get("role") or ""),
                    "content": str(message.get("content") or ""),
                }
            )
        return prior

    def get_message_metadata(self, thread_id: str) -> list[dict[str, Any]]:
        """Return active message metadata without loading transcript bodies.

        This narrow projection exists for compatibility maintenance such as
        importing legacy upload descriptors.  It is owner- and current
        revision-bound and deliberately omits ``content`` so large histories
        are not rehydrated merely to inspect attachments.
        """
        with self._lock, self._connect() as connection:
            # Keep ownership, revision, and the metadata projection in one
            # read transaction.  This prevents a concurrent revision from
            # changing the active branch between the two reads.
            connection.execute("BEGIN")
            thread_row = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not thread_row:
                raise ValueError("Notebook not found")
            rows = connection.execute(
                """
                SELECT m.id, m.role, m.metadata_text
                FROM messages AS m
                JOIN notebooks AS n ON n.id = m.notebook_id
                WHERE n.id=? AND n.user_id=?
                  AND COALESCE(m.conversation_revision, 0) <=
                      COALESCE(n.conversation_revision, 0)
                  AND (m.superseded_at_revision IS NULL OR
                       m.superseded_at_revision >
                       COALESCE(n.conversation_revision, 0))
                  AND LOWER(COALESCE(m.metadata_text, '')) LIKE '%"uploads"%'
                ORDER BY m.created_at ASC, m.id ASC
                """,
                (thread_id, self.owner_id),
            ).fetchall()
        metadata_rows: list[dict[str, Any]] = []
        for row in rows:
            metadata = _load(row["metadata_text"], {})
            if not isinstance(metadata, dict):
                metadata = {}
            if self._is_coach_idempotency_marker_meta(metadata):
                continue
            # The SQL filter is a cheap candidate reduction; the JSON check
            # keeps malformed or unrelated metadata from reaching backfill.
            if not isinstance(metadata.get("uploads"), list):
                continue
            metadata_rows.append(
                {
                    "id": str(row["id"]),
                    "role": str(row["role"]),
                    "metadata": metadata,
                }
            )
        return metadata_rows

    def has_messages(self, thread_id: str) -> bool:
        """Return whether an owned notebook has a visible active message.

        This is an existence-only projection for notebook-open welcome seeding.
        It does not select message bodies or metadata rows, and it treats the
        internal idempotency marker plus empty assistant skeletons as absent.

        Raises:
            ValueError: When the notebook is missing or not owned.
        """
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN")
            row = connection.execute(
                """
                SELECT CASE WHEN EXISTS (
                    SELECT 1
                    FROM messages AS m
                    WHERE m.notebook_id=n.id
                      AND COALESCE(m.conversation_revision, 0) <=
                          COALESCE(n.conversation_revision, 0)
                      AND (m.superseded_at_revision IS NULL OR
                           m.superseded_at_revision >
                           COALESCE(n.conversation_revision, 0))
                      AND NOT (
                          LOWER(COALESCE(m.role, ''))='assistant'
                          AND TRIM(COALESCE(m.content, ''))=''
                      )
                      AND LOWER(COALESCE(m.metadata_text, '')) NOT LIKE
                          '%"_internal_type": "coach_idempotency"%'
                      AND LOWER(COALESCE(m.metadata_text, '')) NOT LIKE
                          '%"_internal_type":"coach_idempotency"%'
                ) THEN 1 ELSE 0 END AS has_messages
                FROM notebooks AS n
                WHERE n.id=? AND n.user_id=?
                """,
                (thread_id, self.owner_id),
            ).fetchone()
        if not row:
            raise ValueError("Notebook not found")
        return bool(row["has_messages"])

    def get_oldest_user_messages(
        self, thread_id: str, *, limit: int = 2
    ) -> list[str]:
        """Return a bounded oldest-user prompt projection for title migration.

        This intentionally selects at most two user bodies and never hydrates
        assistant replies or the remainder of a long notebook transcript.
        """
        thread = self.get_thread(thread_id)
        if not thread:
            raise ValueError("Notebook not found")
        bounded_limit = max(1, min(2, int(limit)))
        revision = int(thread.get("conversation_revision") or 0)
        with self._connect() as connection:
            rows = connection.execute(
                f"""
                SELECT content
                FROM messages
                WHERE notebook_id=? AND role='user'
                  AND {self._active_at_revision_sql()}
                ORDER BY created_at ASC, id ASC
                LIMIT ?
                """,
                (thread_id, revision, revision, bounded_limit),
            ).fetchall()
        return [str(row["content"] or "") for row in rows]

    def get_message_page(
        self,
        thread_id: str,
        *,
        limit: int = _MESSAGE_PAGE_DEFAULT_LIMIT,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """Return a newest-first keyset page projected chronologically.

        The cursor carries the notebook id and current conversation revision;
        stale, foreign, malformed, or tampered cursors fail closed.  Rows are
        filtered before becoming public messages, while aggregate source and
        HMW state are computed from metadata-only active rows.
        """
        try:
            page_limit = int(limit)
        except (TypeError, ValueError) as error:
            raise ValueError("Invalid message page limit") from error
        if page_limit < 1 or page_limit > _MESSAGE_PAGE_MAX_LIMIT:
            raise ValueError("Invalid message page limit")

        position: dict[str, Any] | None = None
        if cursor is not None:
            try:
                position = _decode_message_page_cursor(cursor)
            except ValueError as error:
                raise MessagePageCursorError(str(error)) from error
            # Validation and all projections below intentionally share one
            # connection/read transaction with the notebook revision lookup.

        with self._lock, self._connect() as connection:
            connection.execute("BEGIN")
            notebook_row = connection.execute(
                "SELECT * FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook_row:
                raise ValueError("Notebook not found")
            thread = self._thread_dict(notebook_row)
            revision = int(notebook_row["conversation_revision"] or 0)
            if position is not None:
                if position["thread_id"] != str(thread_id):
                    raise MessagePageCursorError("Invalid message cursor")
                if position["revision"] != revision:
                    raise MessagePageRevisionConflictError(
                        "The notebook changed; reload the latest messages"
                    )
                anchor = connection.execute(
                    f"""
                    SELECT * FROM messages
                    WHERE notebook_id=? AND id=? AND created_at=?
                      AND {self._active_at_revision_sql()}
                    """,
                    (
                        thread_id,
                        position["message_id"],
                        position["created_at"],
                        revision,
                        revision,
                    ),
                ).fetchone()
                if anchor is None or not self._message_is_visible(anchor):
                    raise MessagePageCursorError("Invalid message cursor")

            # The SQL page is intentionally a little wider than the public
            # page: internal rows and empty assistant skeletons must not consume
            # slots.
            fetch_limit = max(page_limit + 16, 32)
            visible_rows: list[Any] = []
            created_before = position["created_at"] if position else None
            id_before = position["message_id"] if position else None
            while True:
                clauses = [
                    "notebook_id=?",
                    self._active_at_revision_sql(),
                ]
                parameters: list[Any] = [thread_id, revision, revision]
                if created_before is not None and id_before is not None:
                    clauses.append("(created_at < ? OR (created_at = ? AND id < ?))")
                    parameters.extend([created_before, created_before, id_before])
                batch = connection.execute(
                    f"""
                    SELECT * FROM messages
                    WHERE {' AND '.join(clauses)}
                    ORDER BY created_at DESC, id DESC
                    LIMIT ?
                    """,
                    (*parameters, fetch_limit),
                ).fetchall()
                if not batch:
                    break
                visible_rows.extend(row for row in batch if self._message_is_visible(row))
                last = batch[-1]
                created_before = str(last["created_at"] or "")
                id_before = str(last["id"])
                if len(visible_rows) >= page_limit + 1 or len(batch) < fetch_limit:
                    break

            page_desc = visible_rows[: page_limit + 1]
            has_more = len(page_desc) > page_limit
            page_rows_desc = page_desc[:page_limit]
            messages = [
                self._public_message_dict(row)
                for row in reversed(page_rows_desc)
            ]

            # Compute exact visible count, source ids, and HMW state from the
            # same revision snapshot without selecting aggregate message bodies.
            aggregate_rows = connection.execute(
                f"""
                SELECT id, role, metadata_text, assessment_text,
                       cited_source_ids_text,
                       CASE WHEN TRIM(COALESCE(content, '')) <> ''
                            THEN 1 ELSE 0 END AS has_content
                FROM messages
                WHERE notebook_id=?
                  AND {self._active_at_revision_sql()}
                ORDER BY created_at ASC, id ASC
                """,
                (thread_id, revision, revision),
            ).fetchall()
            owned_source_rows = connection.execute(
                "SELECT id FROM sources WHERE notebook_id=?",
                (thread_id,),
            ).fetchall()
            owned_source_ids = {str(row["id"]) for row in owned_source_rows}
            total_count = 0
            source_ids: list[str] = []
            seen_source_ids: set[str] = set()
            slim_messages: list[dict[str, Any]] = []
            for row in aggregate_rows:
                if not self._message_is_visible(row):
                    continue
                total_count += 1
                slim_messages.append(self._message_slim_projection(row))

            # Only return source identifiers referenced by this page. They are
            # validated against this owner's notebook before crossing the API
            # boundary; older-page identifiers arrive when that page is loaded.
            for row in page_rows_desc:
                metadata = _load(row["metadata_text"], {})
                if not isinstance(metadata, dict):
                    metadata = {}
                for source_id in self._message_source_ids(row, metadata):
                    if source_id in owned_source_ids and source_id not in seen_source_ids:
                        seen_source_ids.add(source_id)
                        source_ids.append(source_id)

            from .learning.hmw import hmw_scaffold_anchor_message, hmw_scaffold_projection

            journey = normalize_journey(
                (thread.get("metadata") or {}).get("learning_journey")
            )
            hmw_scaffold = hmw_scaffold_projection(
                journey.get("current_stage"),
                slim_messages,
                enabled=settings.hmw_scaffold_enabled,
                response_detail=journey.get("response_detail"),
            )
            anchor = (
                hmw_scaffold_anchor_message(slim_messages)
                if hmw_scaffold.get("available")
                else None
            )
            hmw_scaffold = {
                **hmw_scaffold,
                "anchor_message_id": (
                    str(anchor.get("id") or "") if isinstance(anchor, dict) else ""
                ),
            }
            next_cursor = None
            if has_more and page_rows_desc:
                oldest = page_rows_desc[-1]
                next_cursor = _encode_message_page_cursor(
                    thread_id=thread_id,
                    revision=revision,
                    created_at=str(oldest["created_at"] or ""),
                    message_id=str(oldest["id"]),
                )
            return {
                "messages": messages,
                "next_cursor": next_cursor,
                "total_count": total_count,
                "conversation_revision": revision,
                "source_ids": source_ids,
                "hmw_scaffold": hmw_scaffold,
            }

    def get_messages_page(
        self,
        thread_id: str,
        *,
        limit: int = _MESSAGE_PAGE_DEFAULT_LIMIT,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """Compatibility alias for :meth:`get_message_page`."""
        return self.get_message_page(thread_id, limit=limit, cursor=cursor)

    def get_active_message(self, thread_id: str, message_id: str) -> dict[str, Any] | None:
        """Return one visible owned message at the transaction-current notebook revision.

        An exact primary-key lookup bounds citation authorization work regardless of
        transcript length. Missing, superseded and internal rows return ``None``.
        """
        with self._connect() as connection:
            row = connection.execute(
                """SELECT m.* FROM messages AS m
                JOIN notebooks AS n ON n.id=m.notebook_id
                WHERE m.id=? AND n.id=? AND n.user_id=?
                  AND COALESCE(m.conversation_revision, 0) <= COALESCE(n.conversation_revision, 0)
                  AND (m.superseded_at_revision IS NULL
                       OR m.superseded_at_revision > COALESCE(n.conversation_revision, 0))""",
                (message_id, thread_id, self.owner_id),
            ).fetchone()
        if row is None or self._is_coach_idempotency_marker_meta(_load(row["metadata_text"], {})):
            return None
        if not str(row["content"] or "").strip():
            return None
        return self._public_message_dict(row)

    def get_message_context(self, thread_id: str, message_id: str) -> list[dict[str, Any]] | None:
        """Read a saved message and nearby visible turns under one owned revision."""
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN")
            notebook = connection.execute(
                "SELECT conversation_revision FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if notebook is None:
                return None
            revision = self._notebook_revision_value(notebook)
            active = self._active_at_revision_sql()
            anchor = connection.execute(
                f"SELECT * FROM messages WHERE notebook_id=? AND id=? AND {active}",
                (thread_id, message_id, revision, revision),
            ).fetchone()
            if anchor is None or not self._message_is_visible(anchor):
                return None

            def neighbours(operator: str, order: str) -> list[Any]:
                rows = connection.execute(
                    f"""SELECT * FROM messages WHERE notebook_id=? AND {active}
                      AND (created_at {operator} ? OR (created_at=? AND id {operator} ?))
                      ORDER BY created_at {order}, id {order} LIMIT 24""",
                    (thread_id, revision, revision, anchor["created_at"], anchor["created_at"], message_id),
                ).fetchall()
                return [row for row in rows if self._message_is_visible(row)][:6]

            before = neighbours("<", "DESC")
            after = neighbours(">", "ASC")
            return [self._public_message_dict(row) for row in (*reversed(before), anchor, *after)]

    def get_messages(self, thread_id: str) -> list[dict[str, Any]]:
        """Return messages active at the notebook's current conversation revision."""
        thread = self.get_thread(thread_id)
        if not thread:
            return []
        revision = int(thread.get("conversation_revision") or 0)
        return self.get_messages_at_revision(thread_id, revision)

    def get_messages_at_revision(
        self,
        thread_id: str,
        revision: int,
    ) -> list[dict[str, Any]]:
        """Reconstruct messages active at a specific owned notebook revision.

        Active rows satisfy ``COALESCE(conversation_revision,0) <= revision`` and
        ``superseded_at_revision IS NULL OR superseded_at_revision > revision``.
        Internal coach-idempotency markers are hidden.
        """
        with self._connect() as connection:
            notebook = connection.execute(
                "SELECT conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Notebook not found")
            current_revision = self._notebook_revision_value(notebook)
            try:
                requested = int(revision)
            except (TypeError, ValueError) as error:
                raise ValueError("Invalid conversation revision") from error
            if requested < 0 or requested > current_revision:
                raise ValueError("Invalid conversation revision")
            rows = connection.execute(
                f"""
                SELECT * FROM messages
                WHERE notebook_id=?
                  AND {self._active_at_revision_sql()}
                ORDER BY created_at ASC, id ASC
                """,
                (thread_id, requested, requested),
            ).fetchall()
        messages: list[dict[str, Any]] = []
        for row in rows:
            # Preserve the legacy full-history contract: only internal
            # idempotency reservations are hidden here. Empty assistant
            # skeletons are filtered only by the bounded page projection.
            meta = _load(row["metadata_text"], {})
            if self._is_coach_idempotency_marker_meta(meta):
                continue
            messages.append(self._public_message_dict(row))
        return messages

    def create_phase_transition(self, transition: dict[str, Any]) -> dict[str, Any]:
        """Persist a pending stage recommendation on a new assistant message row.

        The transition id becomes the assistant message id. Content is filled in
        later when the coach reply is stored via ``add_message``.
        """
        thread_id = str(transition.get("thread_id") or "")
        record = {
            "id": str(transition.get("id") or uuid.uuid4()),
            "thread_id": thread_id,
            "from_stage": str(transition.get("from_stage") or ""),
            "to_stage": str(transition.get("to_stage") or ""),
            "assessment": transition.get("assessment") or {},
            "status": str(transition.get("status") or "pending"),
            "created_at": str(transition.get("created_at") or utc_now()),
            "resolved_at": transition.get("resolved_at"),
        }
        if not record["from_stage"] or not record["to_stage"]:
            raise ValueError("Transition stages are required")
        assessment = record["assessment"]
        if hasattr(assessment, "model_dump"):
            assessment = assessment.model_dump(mode="json")
        with self._lock, self._connect() as connection:
            owned = connection.execute(
                "SELECT id, conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not owned:
                raise ValueError("Chat not found")
            stamp_revision = self._notebook_revision_value(owned)
            connection.execute(
                f"""
                UPDATE messages
                SET decision_status='rejected', decision_at=?
                WHERE notebook_id=? AND decision_status='pending'
                  AND {self._active_at_revision_sql()}
                """,
                (utc_now(), thread_id, stamp_revision, stamp_revision),
            )
            connection.execute(
                """
                INSERT INTO messages
                  (id, notebook_id, role, content, is_error, assessment_text,
                   cited_source_ids_text, proposed_stage, decision_status,
                   decision_at, metadata_text, created_at,
                   conversation_revision, previous_message_id,
                   superseded_at_revision)
                VALUES (?, ?, 'assistant', '', 0, ?, NULL, ?, 'pending', NULL, ?, ?,
                        ?, NULL, NULL)
                """,
                (
                    record["id"],
                    record["thread_id"],
                    _dump(assessment if isinstance(assessment, dict) else {}),
                    record["to_stage"],
                    _dump(
                        {
                            "from_stage": record["from_stage"],
                            "workflow": "langgraph",
                            "pending_transition_id": record["id"],
                        }
                    ),
                    record["created_at"],
                    stamp_revision,
                ),
            )
        return record

    def get_pending_phase_transition(self, thread_id: str) -> dict[str, Any] | None:
        """Return the newest unresolved stage recommendation for a notebook."""
        thread = self.get_thread(thread_id)
        if not thread:
            return None
        revision = int(thread.get("conversation_revision") or 0)
        with self._connect() as connection:
            row = connection.execute(
                f"""
                SELECT * FROM messages
                WHERE notebook_id=? AND decision_status='pending'
                  AND proposed_stage IS NOT NULL
                  AND {self._active_at_revision_sql()}
                ORDER BY created_at DESC, id DESC
                LIMIT 1
                """,
                (thread_id, revision, revision),
            ).fetchone()
        return self._phase_transition_from_message(row) if row else None

    def resolve_phase_transition(
        self,
        thread_id: str,
        transition_id: str,
        status: str,
    ) -> dict[str, Any]:
        """Record a student's confirmation or rejection without advancing journey."""
        if status not in {"confirmed", "rejected"}:
            raise ValueError("Transition status must be confirmed or rejected")
        with self._lock, self._connect() as connection:
            notebook = connection.execute(
                "SELECT conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Pending transition not found")
            revision = self._notebook_revision_value(notebook)
            row = connection.execute(
                f"""
                SELECT m.* FROM messages m
                JOIN notebooks n ON n.id=m.notebook_id
                WHERE m.id=? AND m.notebook_id=? AND n.user_id=?
                  AND m.decision_status='pending'
                  AND {self._active_at_revision_sql('m')}
                """,
                (
                    transition_id,
                    thread_id,
                    self.owner_id,
                    revision,
                    revision,
                ),
            ).fetchone()
            if not row:
                raise ValueError("Pending transition not found")
            resolved_at = utc_now()
            connection.execute(
                "UPDATE messages SET decision_status=?, decision_at=? WHERE id=?",
                (status, resolved_at, transition_id),
            )
            value = dict(row)
            value["decision_status"] = status
            value["decision_at"] = resolved_at
        return self._phase_transition_from_message(value)

    def apply_phase_transition_decision(
        self,
        thread_id: str,
        transition_id: str,
        *,
        accepted: bool,
        metadata_patch: dict[str, Any] | None = None,
        expected_from_stage: str | None = None,
        expected_progress: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Apply one pending decision and its completion in a single transaction.

        ``expected_progress`` is the service's pre-decision progress snapshot.
        Fields changed by another tab since that read take precedence over the
        recommendation's older summaries; completion uses the latest journey.
        """
        status = "confirmed" if accepted else "rejected"
        if accepted and not metadata_patch:
            raise ValueError("Accepted transitions require a journey metadata patch")
        with self._lock, self._connect() as connection:
            notebook = connection.execute(
                "SELECT current_stage, progress_text, settings_text, "
                "conversation_revision FROM notebooks "
                "WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if not notebook:
                raise ValueError("Notebook not found")
            revision = self._notebook_revision_value(notebook)
            row = connection.execute(
                f"""
                SELECT m.* FROM messages m
                JOIN notebooks n ON n.id=m.notebook_id
                WHERE m.id=? AND m.notebook_id=? AND n.user_id=?
                  AND m.decision_status='pending'
                  AND {self._active_at_revision_sql('m')}
                """,
                (
                    transition_id,
                    thread_id,
                    self.owner_id,
                    revision,
                    revision,
                ),
            ).fetchone()
            if not row:
                raise ValueError("Pending transition not found")
            if accepted and expected_from_stage is not None:
                active_stage = str(notebook["current_stage"] or DEFAULT_STAGE)
                if active_stage != expected_from_stage:
                    raise ValueError(
                        "The notebook stage changed; request a new recommendation"
                    )
            resolved_at = utc_now()
            decision = connection.execute(
                "UPDATE messages SET decision_status=?, decision_at=? "
                "WHERE id=? AND decision_status='pending'",
                (status, resolved_at, transition_id),
            )
            # Separate API processes have separate Python locks. The persisted
            # pending predicate decides which tab wins, within this transaction.
            if decision.rowcount != 1:
                raise ValueError("Pending transition not found")
            # Revisions may retain historical pending rows. A decision must
            # still belong to the active branch after acquiring write authority.
            notebook = connection.execute(
                "SELECT current_stage, progress_text, settings_text, "
                "conversation_revision FROM notebooks WHERE id=? AND user_id=?",
                (thread_id, self.owner_id),
            ).fetchone()
            if self._notebook_revision_value(notebook) != revision:
                raise ValueError("Pending transition not found")
            if (
                accepted
                and expected_from_stage is not None
                and notebook["current_stage"] != expected_from_stage
            ):
                raise ValueError(
                    "The notebook stage changed; request a new recommendation"
                )
            if accepted and metadata_patch:
                from backend.coaching.progress_fields import overlay_progress_fields
                from backend.student_journey import complete_and_advance, normalize_journey

                progress = _load(notebook["progress_text"], {})
                if not isinstance(progress, dict):
                    progress = {}
                settings_blob = _load(notebook["settings_text"], {})
                if not isinstance(settings_blob, dict):
                    settings_blob = {}
                current_meta = {
                    **settings_blob,
                    "learning_journey": {
                        **progress,
                        "current_stage": notebook["current_stage"],
                    },
                    "thinking_stage": notebook["current_stage"],
                }
                assessment = _load(row["assessment_text"], {})
                journey_blob = complete_and_advance(
                    normalize_journey(current_meta["learning_journey"]),
                    note=str(assessment.get("contribution_summary") or ""),
                )
                if journey_blob["current_stage"] != metadata_patch.get("thinking_stage"):
                    raise ValueError("Confirmed transition does not match the learning journey")
                preserved = overlay_progress_fields(progress, metadata_patch)
                # Milestone recaps ride the same atomic transaction as the
                # confirmed stage; they are bounded settings metadata, not
                # progress fields, so they pass through untouched.
                recaps_patch = metadata_patch.get("milestone_recaps")
                if isinstance(recaps_patch, list):
                    preserved = {**preserved, "milestone_recaps": recaps_patch}
                if expected_progress is not None:
                    # A newer same-stage contribution wins over an older
                    # recommendation; unchanged fields retain normal confirm semantics.
                    for key, expected_value in expected_progress.items():
                        if progress.get(key) != expected_value:
                            preserved.update(
                                overlay_progress_fields({}, {key: progress.get(key)})
                            )
                journey_blob.update(preserved)
                next_meta = {
                    **current_meta, **preserved,
                    "learning_journey": journey_blob,
                    "thinking_stage": journey_blob["current_stage"],
                }
                source_stage = str(
                    notebook["current_stage"] or DEFAULT_STAGE
                ).strip()
                target_stage = str(
                    (journey_blob or {}).get("current_stage")
                    or next_meta.get("thinking_stage")
                    or source_stage
                ).strip()
                if target_stage != source_stage:
                    # Flush only durable substantive revisit work. Rejected
                    # decisions and same-stage confirmations never queue a
                    # refresh, and this write remains atomic with the stage
                    # transition itself.
                    self._queue_stage_review_in_metadata(
                        connection,
                        thread_id=thread_id,
                        metadata=next_meta,
                        stage_id=source_stage,
                        active_revision=revision,
                        reason="revisit_exit",
                    )
                from backend.specialists.review_orchestration import (
                    STAGE_REVIEW_REASON_COMPLETION,
                    newly_completed_stage_ids,
                )

                prior_progress = _load(notebook["progress_text"], {})
                if not isinstance(prior_progress, dict):
                    prior_progress = {}
                completed_before = list(
                    prior_progress.get("completed_stages") or []
                )
                completed_after = list(
                    (journey_blob or {}).get("completed_stages") or []
                )
                for completed_stage in newly_completed_stage_ids(
                    completed_before,
                    completed_after,
                ):
                    self._queue_stage_review_in_metadata(
                        connection,
                        thread_id=thread_id,
                        metadata=next_meta,
                        stage_id=completed_stage,
                        active_revision=revision,
                        reason=STAGE_REVIEW_REASON_COMPLETION,
                        force=True,
                    )
                stage, progress_text, settings_text = self._split_notebook_metadata(
                    next_meta
                )
                connection.execute(
                    """
                    UPDATE notebooks
                    SET current_stage=?, progress_text=?, settings_text=?, updated_at=?
                    WHERE id=? AND user_id=?
                    """,
                    (
                        stage,
                        progress_text,
                        settings_text,
                        resolved_at,
                        thread_id,
                        self.owner_id,
                    ),
                )
            value = dict(row)
            value["decision_status"] = status
            value["decision_at"] = resolved_at
        return self._phase_transition_from_message(value)

    def _phase_transition_from_message(self, row: Any) -> dict[str, Any]:
        """Convert a messages row carrying a decision into PendingPhaseTransition shape."""
        meta = _load(row["metadata_text"], {})
        if not isinstance(meta, dict):
            meta = {}
        assessment = _load(row["assessment_text"], {})
        if not isinstance(assessment, dict):
            assessment = {}
        from_stage = str(
            meta.get("from_stage")
            or assessment.get("current_stage")
            or ""
        )
        return {
            "id": str(row["id"]),
            "thread_id": str(row["notebook_id"]),
            "from_stage": from_stage,
            "to_stage": str(row["proposed_stage"] or ""),
            "assessment": assessment,
            "status": str(row["decision_status"] or "pending"),
            "created_at": str(row["created_at"]),
            "resolved_at": row["decision_at"],
        }

    def _load_extracted_text(self, extracted_text_key: str | None) -> str:
        """Load extracted text bytes from object storage."""
        return self._bound_operations().sources.load_extracted_text(extracted_text_key)

    def add_source(
        self,
        thread_id: str,
        *,
        kind: str,
        title: str,
        mime: str = "text/plain",
        path: str | None = None,
        source_url: str | None = None,
        extracted_text_key: str | None = None,
        size: int = 0,
        selected: bool = True,
        metadata: dict[str, Any] | None = None,
        source_id: str | None = None,
    ) -> str:
        """Add source metadata whose extracted text is already in file storage.

        This method performs database work only so DSQL may safely retry the
        whole write transaction. Source services must store extracted text
        first and pass its deterministic object key.
        """
        return self._bound_operations().sources.add(
            thread_id,
            kind=kind,
            title=title,
            mime=mime,
            path=path,
            source_url=source_url,
            extracted_text_key=extracted_text_key,
            size=size,
            selected=selected,
            metadata=metadata,
            source_id=source_id,
            serialize=_dump,
        )

    def list_sources(
        self,
        thread_id: str,
        *,
        selected_only: bool = False,
        include_extracted_text: bool = True,
    ) -> list[dict[str, Any]]:
        """List owned sources for a notebook.

        Args:
            thread_id: Owned notebook id.
            selected_only: When True, only selected rows are returned.
            include_extracted_text: When False, skip object-storage reads of
                ``extracted.txt``. SQLite legacy extracted text is still
                returned when present.

        Returns:
            Normalized source dictionaries.
        """
        return self._bound_operations().sources.list(
            thread_id,
            selected_only=selected_only,
            include_extracted_text=include_extracted_text,
            normalize=lambda row: self._source_dict(
                row, include_extracted_text=include_extracted_text
            ),
        )

    def create_artifact(self, thread_id: str, title: str, document: Any,
                        kind: str = 'notes',
                        references: list[dict[str, Any]] | None = None, *,
                        origin: str | None = None,
                        request_id: str | None = None) -> dict[str, Any]:
        """Create one owned persistent student artifact anchored to this notebook.

        Keyword-only ``origin`` records provenance (default editor) and
        ``request_id`` makes a retried create replay the original row.
        """
        return self._bound_operations().artifacts.create(
            thread_id, title, document, kind, references,
            origin=origin, request_id=request_id)

    def get_artifact(self, artifact_id: str) -> dict[str, Any] | None:
        """Return one owned artifact with its canonical document, or None."""
        return self._bound_operations().artifacts.get(artifact_id)

    def list_artifacts(self, thread_id: str) -> list[dict[str, Any]]:
        """List one owned notebook's artifacts, newest first, without document bodies."""
        return self._bound_operations().artifacts.list(thread_id)

    def update_artifact(self, artifact_id: str, document: Any, revision: int,
                        title: str | None = None,
                        references: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        """Apply one revision-guarded explicit save for an owned artifact."""
        return self._bound_operations().artifacts.update(artifact_id, document, revision, title,
                                                         references=references)

    def duplicate_artifact(self, artifact_id: str) -> dict[str, Any]:
        """Copy one owned artifact with its kind, title and canonical document."""
        return self._bound_operations().artifacts.duplicate(artifact_id)

    def delete_artifact(self, artifact_id: str, confirmed: bool) -> None:
        """Delete one owned artifact after an explicit confirmation."""
        return self._bound_operations().artifacts.delete(artifact_id, confirmed)

    def list_artifact_versions(self, artifact_id: str) -> list[dict[str, Any]]:
        """List one owned artifact's bounded version metadata, newest first."""
        return self._bound_operations().artifacts.list_versions(artifact_id)

    def get_artifact_version(self, artifact_id: str, revision: int) -> dict[str, Any] | None:
        """Return one owned version's readable preview, or None."""
        return self._bound_operations().artifacts.get_version(artifact_id, revision)

    def restore_artifact(self, artifact_id: str, version_revision: int, seen_revision: int) -> dict[str, Any]:
        """Restore an older version as a new revision guarded by the current one."""
        return self._bound_operations().artifacts.restore(artifact_id, version_revision, seen_revision)

    def create_canvas(self, thread_id: str, title: str, graph: Any) -> dict[str, Any]:
        """Create one owned persistent design canvas anchored to this notebook."""
        return self._bound_operations().canvases.create(thread_id, title, graph)

    def get_canvas(self, canvas_id: str) -> dict[str, Any] | None:
        """Return one owned canvas with its canonical graph, or None."""
        return self._bound_operations().canvases.get(canvas_id)

    def list_canvases(self, thread_id: str) -> list[dict[str, Any]]:
        """List one owned notebook's canvases, newest first, without graph bodies."""
        return self._bound_operations().canvases.list(thread_id)

    def update_canvas(self, canvas_id: str, graph: Any, revision: int,
                      title: str | None = None) -> dict[str, Any]:
        """Apply one revision-guarded explicit save for an owned canvas."""
        return self._bound_operations().canvases.update(canvas_id, graph, revision, title)

    def delete_canvas(self, canvas_id: str, revision: int, confirmed: bool) -> None:
        """Delete one owned canvas and its history after revision-bound confirmation."""
        self._bound_operations().canvases.delete(canvas_id, revision, confirmed)

    def list_canvas_versions(self, canvas_id: str) -> list[dict[str, Any]]:
        """List one owned canvas's bounded version metadata, newest first."""
        return self._bound_operations().canvases.list_versions(canvas_id)

    def get_canvas_version(self, canvas_id: str, revision: int) -> dict[str, Any] | None:
        """Return one owned canvas version's readable preview, or None."""
        return self._bound_operations().canvases.get_version(canvas_id, revision)

    def restore_canvas(self, canvas_id: str, version_revision: int, seen_revision: int) -> dict[str, Any]:
        """Restore an older canvas version as a new revision guarded by the current one."""
        return self._bound_operations().canvases.restore(canvas_id, version_revision, seen_revision)

    def get_source(
        self,
        thread_id: str,
        source_id: str,
        *,
        include_extracted_text: bool = True,
    ) -> dict[str, Any] | None:
        """Return one owned source or ``None``.

        Args:
            thread_id: Owned notebook id.
            source_id: Source id to load.
            include_extracted_text: When False, skip object-storage reads of
                ``extracted.txt``. UI callers keep the default True.

        Returns:
            The normalized source dictionary, or ``None`` when missing.
        """
        return self._bound_operations().sources.get(
            thread_id,
            source_id,
            normalize=lambda row: self._source_dict(
                row, include_extracted_text=include_extracted_text
            ),
        )

    def find_source_by_path(
        self,
        thread_id: str,
        path: str,
    ) -> dict[str, Any] | None:
        """Find a source by object key or legacy local path."""
        return self._bound_operations().sources.find_by_path(
            thread_id,
            path,
            normalize=self._source_dict,
        )

    def _source_dict(
        self, row: Any, *, include_extracted_text: bool = True
    ) -> dict[str, Any]:
        """Normalize a sources row for callers (legacy keys preserved).

        Args:
            row: One ``sources`` database row.
            include_extracted_text: When False, skip object-storage hydration.

        Returns:
            A source dictionary with legacy response keys preserved.
        """
        return self._bound_operations().sources.as_dict(
            row,
            deserialize=_load,
            load_extracted=self._load_extracted_text,
            include_extracted_text=include_extracted_text,
        )

    def set_source_selected(
        self,
        thread_id: str,
        source_id: str,
        selected: bool,
    ) -> None:
        """Toggle one personal source selection flag.

        Locked course materials (Lecture Notes / Readings) stay selected and
        cannot be cleared through this API.
        """
        self._bound_operations().sources.set_selected(
            thread_id,
            source_id,
            selected,
            source=self.get_source(thread_id, source_id),
        )

    def set_all_sources_selected(self, thread_id: str, selected: bool) -> None:
        """Select or deselect personal sources in an owned notebook.

        Locked course materials are never cleared. When selecting all, any
        locked row that somehow became unselected is forced back on.
        """
        self._bound_operations().sources.set_all_selected(
            thread_id,
            selected,
            deserialize=_load,
        )

    def rename_source(self, thread_id: str, source_id: str, title: str) -> None:
        """Rename a personal notebook source. Locked course materials stay fixed."""
        self._bound_operations().sources.rename(
            thread_id,
            source_id,
            title,
            source=self.get_source(thread_id, source_id),
        )

    def delete_source(
        self,
        thread_id: str,
        source_id: str,
        *,
        force: bool = False,
    ) -> None:
        """Delete a notebook source unless it is managed course material.

        While metadata exists, ownership and locked-course checks apply and the
        DB delete runs first. After a successful DB unit (or when the row is
        already absent on retry), always purge the deterministic
        authenticated-owner source object prefix. Never uses metadata-supplied
        keys for that cleanup. Repeated successful deletes are harmless.
        """
        self._bound_operations().sources.delete(
            thread_id,
            source_id,
            force=force,
            source=self.get_source(thread_id, source_id),
            cleanup_local=self._cleanup_source_local_file,
            cleanup_prefix=self._cleanup_source_object_prefix,
        )

    def _cleanup_source_object_prefix(self, thread_id: str, source_id: str) -> None:
        """Delete object-storage keys under the authenticated owner's source prefix.

        Always derived from ``self.owner_id`` plus the requested notebook/source
        ids — never from metadata ``object_key`` values — so retries cannot
        target another user's prefix.
        """
        self._bound_operations().sources.cleanup_object_prefix(thread_id, source_id)

    def _cleanup_source_local_file(
        self,
        source: dict[str, Any],
        *,
        thread_id: str,
    ) -> None:
        """Remove a managed legacy local file when metadata still named one.

        Only runs when the source row was present (so a trusted ``local_path``
        is known). Absent-row retries rely solely on object-prefix cleanup and
        do not guess unrelated local paths.
        """
        self._bound_operations().sources.cleanup_local_file(
            source,
            thread_id=thread_id,
        )
