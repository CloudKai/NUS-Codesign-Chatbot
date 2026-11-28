"""Readiness regressions for the DSQL authoring tables.

`DsqlStudentStore.ping()` is what `/api/v1/ready` calls, so it must fail closed
when the deployed schema is behind the image. These tests use a catalog-backed
fake connection (no AWS, no network) that raises the same undefined
table/column categories Aurora DSQL raises, and they pin the required column
list to the canonical DDL.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from backend.persistence.dsql_schema import (
    DSQL_SCHEMA,
    WORKSPACE_RUNTIME_COLUMNS,
    iter_dsql_ddl_statements,
)
from backend.persistence.dsql_student_store import (
    DsqlStudentStore,
    RuntimeSchemaNotReady,
)

# Relations the runtime probed before the authoring tables existed. Readiness
# keeps requiring all of them; the authoring tables are additive.
_PRE_EXISTING_TABLES = (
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
)

_SYSTEM_METADATA_COLUMNS = {"key", "value_text", "updated_at"}


class UndefinedTable(Exception):
    """Stand-in for psycopg.errors.UndefinedTable."""


class UndefinedColumn(Exception):
    """Stand-in for psycopg.errors.UndefinedColumn."""


class InsufficientPrivilege(Exception):
    """Stand-in for psycopg.errors.InsufficientPrivilege."""


class _Rows:
    """Minimal result object exposing the fetch methods ping uses."""

    def __init__(self, rows: list[Any]):
        self._rows = rows

    def fetchall(self) -> list[Any]:
        return list(self._rows)

    def fetchone(self) -> Any | None:
        return self._rows[0] if self._rows else None


class CatalogConnection:
    """Fake DSQL connection that validates SELECTs against an in-memory catalog."""

    def __init__(
        self,
        *,
        tables: dict[str, set[str]] | None = None,
        recorder: list[str] | None = None,
        research_ready: bool = True,
        deny_privilege: set[str] | None = None,
    ):
        self.tables = {
            name.lower(): {column.lower() for column in columns}
            for name, columns in (tables or {}).items()
        }
        self.recorder = recorder if recorder is not None else []
        self.research_ready = research_ready
        self.deny_privilege = {name.lower() for name in (deny_privilege or set())}

    def execute(self, sql: str, params: Any = None) -> _Rows:
        statement = " ".join(sql.split())
        self.recorder.append(statement)
        if statement.upper().startswith(
            "SELECT VALUE_TEXT FROM SYSTEM_METADATA WHERE KEY"
        ):
            payload = (
                '{"version":"cde2300-five-phase-v1"}' if self.research_ready else None
            )
            return _Rows([{"value_text": payload}] if payload else [])
        select = re.fullmatch(
            r"SELECT\s+(.+?)\s+FROM\s+([A-Za-z_]+)\s+LIMIT\s+0", statement, re.IGNORECASE
        )
        if select is None:
            return _Rows([])
        columns_text, table = select.group(1).strip(), select.group(2).lower()
        if table in self.deny_privilege:
            raise InsufficientPrivilege(f"permission denied for table {table}")
        if table not in self.tables:
            raise UndefinedTable(f'relation "{table}" does not exist')
        if columns_text != "*":
            missing = [
                column.strip().lower()
                for column in columns_text.split(",")
                if column.strip().lower() not in self.tables[table]
            ]
            if missing:
                raise UndefinedColumn(f'column "{missing[0]}" does not exist')
        return _Rows([])

    def __enter__(self) -> "CatalogConnection":
        return self

    def __exit__(self, *_: Any) -> bool:
        return False

    def commit(self) -> None:
        """No-op: readiness performs reads only."""

    def rollback(self) -> None:
        """No-op: readiness performs reads only."""

    def close(self) -> None:
        """No-op: the fake owns no connection."""


def _canonical_catalog() -> dict[str, set[str]]:
    """Every relation the runtime needs, with the authoring columns pinned."""
    catalog: dict[str, set[str]] = {name: set() for name in _PRE_EXISTING_TABLES}
    catalog["system_metadata"] = set(_SYSTEM_METADATA_COLUMNS)
    for table, columns in WORKSPACE_RUNTIME_COLUMNS.items():
        catalog[table] = set(columns)
    return catalog


def _store(connection: Any) -> DsqlStudentStore:
    """Build a store over the fake catalog connection (structurally proxy-like)."""
    return DsqlStudentStore(
        identifier="__readiness__",
        ensure_owner=False,
        connection_factory=lambda: connection,
    )


def test_readiness_passes_with_the_canonical_authoring_schema() -> None:
    recorder: list[str] = []
    store = _store(CatalogConnection(tables=_canonical_catalog(), recorder=recorder))

    store.ping()

    probed = "\n".join(recorder).lower()
    for table, columns in WORKSPACE_RUNTIME_COLUMNS.items():
        assert f"select {', '.join(columns)} from {table} limit 0" in probed
    assert "select value_text from system_metadata where key" in probed


def test_readiness_fails_when_only_the_authoring_tables_are_absent() -> None:
    """The observed production shape: old relations exist, authoring tables do not."""
    catalog = {name: set() for name in _PRE_EXISTING_TABLES}
    catalog["system_metadata"] = set(_SYSTEM_METADATA_COLUMNS)
    store = _store(CatalogConnection(tables=catalog))

    with pytest.raises(RuntimeSchemaNotReady, match="student_artifacts") as failure:
        store.ping()

    assert failure.value.table == "student_artifacts"
    assert failure.value.category == "undefined-table"
    assert isinstance(failure.value.__cause__, UndefinedTable)


@pytest.mark.parametrize("table", sorted(WORKSPACE_RUNTIME_COLUMNS))
def test_readiness_fails_for_each_missing_authoring_table(table: str) -> None:
    catalog = _canonical_catalog()
    catalog.pop(table)
    store = _store(CatalogConnection(tables=catalog))

    with pytest.raises(RuntimeSchemaNotReady, match=table) as failure:
        store.ping()

    assert failure.value.table == table
    assert failure.value.category == "undefined-table"
    assert isinstance(failure.value.__cause__, UndefinedTable)


@pytest.mark.parametrize(
    ("table", "column"),
    [
        ("student_artifacts", "kind"),
        ("student_artifacts", "references_text"),
        ("student_artifact_versions", "restored_from"),
        ("student_canvases", "graph_text"),
        ("student_canvas_versions", "restored_from"),
    ],
)
def test_readiness_fails_when_a_table_exists_without_a_required_column(
    table: str, column: str
) -> None:
    catalog = _canonical_catalog()
    catalog[table].discard(column)
    store = _store(CatalogConnection(tables=catalog))

    with pytest.raises(RuntimeSchemaNotReady, match=table) as failure:
        store.ping()

    assert failure.value.table == table
    assert failure.value.category == "undefined-column"
    assert isinstance(failure.value.__cause__, UndefinedColumn)


def test_readiness_names_the_table_when_the_runtime_role_lacks_select() -> None:
    store = _store(
        CatalogConnection(
            tables=_canonical_catalog(), deny_privilege={"student_canvases"}
        )
    )

    with pytest.raises(RuntimeSchemaNotReady, match="student_canvases") as failure:
        store.ping()

    assert failure.value.category == "insufficient-privilege"
    assert isinstance(failure.value.__cause__, InsufficientPrivilege)


def test_readiness_still_requires_the_research_workflow_contract_marker() -> None:
    store = _store(CatalogConnection(tables=_canonical_catalog(), research_ready=False))

    with pytest.raises(RuntimeError, match="workflow contract"):
        store.ping()


def _ddl_columns() -> dict[str, list[str]]:
    """Return column names per table parsed from the canonical DDL."""
    tables: dict[str, list[str]] = {}
    for statement in iter_dsql_ddl_statements():
        table = re.match(
            r"CREATE TABLE IF NOT EXISTS\s+([a-z_]+)\s*\(", statement.strip(), re.IGNORECASE
        )
        if table is None:
            continue
        body = statement[statement.index("(") + 1 : statement.rindex(")")]
        columns: list[str] = []
        for line in body.splitlines():
            entry = line.strip()
            if not entry:
                continue
            name = entry.split()[0].rstrip(",")
            if name.upper() in {"PRIMARY", "UNIQUE", "CONSTRAINT", "CHECK", "FOREIGN"}:
                continue
            columns.append(name)
        tables[table.group(1).lower()] = columns
    return tables


def test_required_column_list_matches_the_canonical_ddl() -> None:
    """Guards the readiness list against DDL drift (new or renamed columns)."""
    parsed = _ddl_columns()
    assert set(parsed) >= set(WORKSPACE_RUNTIME_COLUMNS)
    for table, required in WORKSPACE_RUNTIME_COLUMNS.items():
        assert list(required) == parsed[table], table
    assert "student_artifacts" in DSQL_SCHEMA


_SENTINEL = "SENTINEL-PRIVATE-9f3a"


class _SentinelUndefinedTable(Exception):
    """Provider-shaped failure whose text must never leave the process."""


def _drifted_readiness_error() -> RuntimeSchemaNotReady:
    """Build the production-shaped failure with a private sentinel in its cause."""
    try:
        raise _SentinelUndefinedTable(
            "relation \"student_artifacts\" does not exist "
            f"(statement values: '{_SENTINEL}')"
        )
    except _SentinelUndefinedTable as cause:
        error = RuntimeSchemaNotReady("student_artifacts", "undefined-table")
        error.__cause__ = cause
        return error


def test_ready_endpoint_returns_503_and_logs_only_the_safe_schema_detail(
    tmp_path, caplog
) -> None:
    """A drifted authoring schema fails `/api/v1/ready` without leaking cause text."""
    import logging

    from fastapi.testclient import TestClient

    from backend.api import create_app
    from backend.student_store import StudentStore

    class _DriftedSchemaStore(StudentStore):
        """SQLite store whose readiness reports the production drift."""

        def ping(self) -> None:
            raise _drifted_readiness_error()

    client = TestClient(
        create_app(_DriftedSchemaStore(tmp_path / "drifted-readiness.sqlite3"))
    )

    with caplog.at_level(logging.WARNING):
        response = client.get("/api/v1/ready")

    body = response.text
    assert response.status_code == 503
    assert "Database not ready" in response.json()["detail"]
    assert "student_artifacts" in response.json()["detail"]
    assert "undefined-table" in response.json()["detail"]
    messages = "\n".join(record.getMessage() for record in caplog.records)
    assert "Database readiness check failed: RuntimeSchemaNotReady" in messages
    assert "student_artifacts (undefined-table)" in messages
    assert _SENTINEL not in body
    assert _SENTINEL not in messages


def test_readiness_failure_keeps_the_cause_internally_but_never_exposes_it() -> None:
    """Production detail stays generic; the raw cause survives only in the chain."""
    from backend.http.app import (
        _database_not_ready_detail,
        _database_readiness_log_line,
    )

    error = _drifted_readiness_error()

    assert str(error) == "Runtime schema is not ready: student_artifacts (undefined-table)"
    assert error.readiness_detail == "student_artifacts (undefined-table)"
    assert _SENTINEL not in str(error)
    assert _database_not_ready_detail(error, production_mode=True) == "Database not ready"
    local_detail = _database_not_ready_detail(error, production_mode=False)
    assert "student_artifacts (undefined-table)" in local_detail
    assert _SENTINEL not in local_detail
    assert _SENTINEL not in _database_readiness_log_line(error)
    assert isinstance(error.__cause__, _SentinelUndefinedTable)
    assert _SENTINEL in str(error.__cause__)
