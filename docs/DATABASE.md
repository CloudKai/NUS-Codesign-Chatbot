# Database and persistence

## Logical model

SQLite and Aurora DSQL implement the same five-table application model:

```text
users
  ├── notebooks
  │     ├── messages
  │     ├── sources
  │     ├── student_artifacts
  │     ├── student_artifact_versions
  │     ├── student_canvases
  │     └── student_canvas_versions
  └── preferences_text

oauth_login_states           pre-authentication, one-time state/PKCE data
```

| Table | Responsibility |
|---|---|
| `users` | Stable application identity, Cognito subject, profile, role, preferences |
| `oauth_login_states` | Expiring one-time OAuth state and PKCE verifier; never session tokens |
| `notebooks` | Owner-scoped conversation root, settings, learning metadata, active conversation revision |
| `messages` | Active/historical turns, assessments, transition decisions, source snapshots, internal idempotency reservations |
| `sources` | Notebook-scoped source metadata, selection, extracted text/object references |
| `student_artifacts` | Owner-anchored persistent Tiptap documents: course-aligned kind, canonical validated document JSON, evidence `references_text`, schema version, revision for stale-save detection, timestamps and editor provenance |
| `student_artifact_versions` | Bounded per-artifact version checkpoints (document and reference snapshots with provenance and restore lineage); deleted with their artifact |
| `student_canvases` | Owner-anchored persistent design canvases: canonical validated node/relationship graph JSON, schema version, revision for stale-save detection, timestamps and editor provenance |
| `student_canvas_versions` | Bounded per-canvas version checkpoints (graph snapshots with provenance and restore lineage); deleted with their canvas |

There is no application-session or standalone phase-transition table. Cognito
owns browser authentication. Pending/resolved transition records and durable
coach-idempotency reservations use structured internal message rows that normal
history/count queries filter out.

Confirmed canvas deletion guards the displayed revision and removes the
canvas and checkpoints in one transaction. References in other saved work
retain their original identifiers. Evidence resolution reports the deleted
target as unavailable. The operation uses the existing SQLite and DSQL tables.

Deep Review retains its invocation marker in notebook metadata. Once marked,
an expired job cannot be claimed for another invocation. Recovery records an
ambiguous outcome when the external result cannot be confirmed, and late
workers cannot replace terminal state.

Claiming a Guest workspace transfers the owner IDs on its artifacts, canvases
and both version histories in the same transaction as the notebooks. IDs,
revisions and evidence references are preserved, and the account can reopen
the saved work through the existing owner-scoped interfaces.

## System of record

SQLite locally and Aurora DSQL in production are the **only** durable chat
transcript. Do not store student messages in:

- AgentCore Runtime session memory (in-process LRU, lost on cold start)
- AgentCore Memory strategies (semantic / summarization)
- DynamoDB
- a JSON file such as the POC ``poc_store.json``

Each AgentCore invoke is transcript-stateless: FastAPI sends bounded canonical
history and persists the turn in ``messages`` after structured validation.
With affinity disabled, each invoke uses a fresh ``runtimeSessionId``; optional
FastAPI-owned affinity may reuse an opaque compute id that is never a notebook
id. Student ``transcript.txt`` download is a projection of ``get_messages``,
not a second store.

## Ownership and relationships

Ownership is derived, not copied onto every child row:

```text
messages.notebook_id -> notebooks.user_id -> users.id
sources.notebook_id  -> notebooks.user_id -> users.id
```

SQLite enforces declared foreign keys. Aurora DSQL does not provide the same
foreign-key/cascade behavior, so application transactions validate ownership
and delete children in an explicit order. Never trust a client-supplied user ID
or raw storage path.

Source objects use generated owner/notebook/source prefixes. Raw uploads and
derived extracted text use separate namespaces. Database deletion commits
before retryable object-prefix cleanup; a repeated owner-scoped delete can
finish cleanup safely.

## Conversation revisions and idempotency

User-message Edit creates an append-only conversation revision. It does not
rewrite or truncate historical message content.

- `notebooks.conversation_revision` identifies the active branch.
- `messages.conversation_revision` records the branch on which a row was added.
- `previous_message_id` records replacement lineage.
- `superseded_at_revision` removes a row from later active projections without
  deleting it.
- revision compare-and-swap prevents a stale worker from committing.

Coach requests reserve an owner/notebook-scoped idempotency key with a request
fingerprint and lease. Exact completed retries replay the persisted `CoachTurn`;
changed-payload reuse conflicts; expired/stale workers cannot commit after a
new worker acquires the lease.

## Transaction boundaries

The important atomic units are:

- coaching user row + assistant row + assessment + pending/automatic
  transition + notebook metadata;
- transition acceptance plus journey metadata update;
- append-only revise branch creation plus replacement turn;
- idempotency lease verification plus turn persistence;
- owner/profile reconciliation and SQLite compatibility repair.

Provider and S3 network work must not occur inside a retryable DSQL OCC callback
when a retry could repeat the external side effect. SQLSTATE `40001` retries the
whole database unit with a bounded policy.

## SQLite lifecycle and compatibility

Opening `StudentStore` ensures the current schema and performs known additive,
idempotent compatibility migrations. Tests cover legacy camelCase users/OAuth
state, legacy workspace copies, split Cognito owners, foreign-key repair, and
conversation-revision columns.

The public `StudentStore` remains stable while implementation is incrementally
split under `backend.persistence.store`: shared contracts and JSON helpers,
SQLite schema text, compatibility migrations, and bound source operations.
`DsqlStudentStore` binds the same operation objects even though it intentionally
does not call the SQLite constructor. Existing `_connect`, lock, serialization,
metadata-splitting, revision-SQL and idempotency-marker compatibility seams are
retained until their consumers can move behind explicit repository contracts.

These automatic compatibility steps are not permission to reset data. Before a
new migration:

1. inspect the existing database and Git state;
2. back up the SQLite file and associated source objects;
3. add a synthetic legacy-schema regression fixture;
4. make the migration additive and rerunnable;
5. prove IDs, owners, messages, sources, learning state, and extracted text
   survive;
6. document rollback without destructive `DROP`/recreate operations.

`scripts/init_db.py` is an explicit initialization helper. It refuses an
existing database unless `--force` is deliberately supplied. Normal validation
must not invoke it against developer data.

## Aurora DSQL lifecycle

Application startup never performs DDL. `scripts/init_dsql.py` is the stable
admin-only entrypoint; planning, catalog inspection, bounded backfill and
execution live in `scripts.dsql.cli`. It uses DbConnectAdmin. Runtime uses
`co_design_app` with
DbConnect and object-level SELECT/INSERT/UPDATE/DELETE grants only.

DSQL migrations must account for:

- one DDL statement per transaction;
- asynchronous index jobs;
- catalog inspection before additive ALTERs;
- bounded NULL backfill batches;
- OCC serialization failures;
- no assumption of PostgreSQL foreign keys, cascades, or unrestricted DDL.

The deterministic suite verifies SQL adaptation and transaction policy with
fakes/proxies. It does not prove wire-level Aurora behavior. Live DSQL writes
require explicit approval, the guarded smoke command, disposable records, and
cleanup in `finally`.

### Runtime schema readiness for the authoring tables

`GET /api/v1/ready` calls `DsqlStudentStore.ping()`, which requires the ten
relations it already probed (identity, OAuth state, notebooks, messages,
sources, research/audit, `system_metadata`) plus the four authoring tables
(`student_artifacts`, `student_artifact_versions`, `student_canvases`,
`student_canvas_versions`) and the explicit column set each of those needs
(`backend/persistence/dsql_schema.py::WORKSPACE_RUNTIME_COLUMNS`).
`SELECT * ... LIMIT 0` is not sufficient on its own: a relation created before a
post-rollout column passes it and then fails on the first save, so those names
are probed explicitly (read-only, no DDL). Readiness also still requires the
research workflow contract marker in `system_metadata`.

`guest_sessions` is deliberately outside the readiness set: the existing
readiness contract predates Guest access, the table is created by the same admin
bootstrap as everything else, and Guest scripts can be disabled by
configuration. A missing `guest_sessions` surfaces on guest start (or on the
claim transfer), not on every healthcheck. The Guest claim path also writes the
authoring tables, so that dependency is covered by the new probes. Widening
readiness to optional-feature tables is a separate decision.

The 2026-11-27 production incident is the case this closes: the app image was
current, `guest_sessions` and the older relations existed, `/api/v1/ready`
returned 200, and the Documents and Canvas tabs returned 500 with
`psycopg.errors.UndefinedTable: relation "student_artifacts" does not exist`.
A deployment whose schema is behind its image now fails readiness with 503
instead of serving those 500s. The readiness log line names the exception class,
the allowlisted relation and a bounded category (`undefined-table`,
`undefined-column`, `insufficient-privilege`, `unavailable`); the raw provider
message is retained only as the internal exception cause, so SQL text and values
never reach the log or the HTTP response. Production responses stay the generic
`Database not ready`.

Bring a drifted cluster forward with the existing admin entrypoint (additive,
one DDL per transaction, no data rewrite):

```sh
# 1. Read-only: inspect the catalog and print the planned statements.
.venv/bin/python scripts/init_dsql.py --workspace-tables-only --dry-run
# 2. Apply as admin (never the runtime role) after reviewing the plan.
.venv/bin/python scripts/init_dsql.py --workspace-tables-only
# 3. Recheck readiness from the host, then exercise one disposable guest
#    document and canvas; delete them afterwards.
```

Rollback: these statements only create absent relations, so no data rollback is
needed and no `DROP` is appropriate. If a relation exists with the wrong shape,
stop — do not drop it in production. Record its actual columns, plan additive
`ALTER TABLE ... ADD COLUMN` (DSQL accepts one name and type per statement, with
no `NOT NULL`/`DEFAULT`), and backfill NULL legacy rows with the bounded
workspace backfill in `scripts.dsql.cli`. Restore from the cluster backup only
for a destructive accident, with the release checklist's rollback acceptance.

### Connection strategy and pooling evidence

The runtime adapter opens one fresh IAM-token connection per transaction
(`connect_dsql` inside `run_dsql_transaction`); connections are never held
across model inference. Ticket 38 built an offline harness —
`scripts/benchmark_dsql_connections.py` (tests:
`tests/scripts/test_benchmark_dsql_connections.py`) — that separates
controlled synthetic connect/auth cost from real local SQL/transaction time,
compares that fresh-connection strategy against a script-local bounded pool
candidate, runs nine executable pool-contract checks (bounded
acquisition/size/lifetime, unhealthy replacement, context-manager release,
rollback reset, whole-transaction OCC retry, no cross-owner contamination,
clean shutdown), and records actual local numbers with an explicit
"not live DSQL results" limit note. Live mode is refused without
`DSQL_BENCH_ALLOW_LIVE=1`; live measurement stays separately approved and
capped.

Documented Aurora DSQL constraints verified 2026-11-25 against AWS's
"Connection pooling strategies in Amazon Aurora DSQL" blog and the
`aurora-dsql-connectors` Python README: 100 new connections/second rate limit
(burst 1,000), a hard 1-hour maximum connection age, server-side per-transaction
connection multiplexing (client pools remain useful but PgBouncer-style proxies
are redundant), recommended psycopg `ConnectionPool` bounds (min_size 2–5,
max_size 10–20 per instance, 30 s acquisition timeout, max_lifetime 55 min with
jitter), per-connection token generation as a local signing operation, and
`sslmode=verify-full`. **Decision: keep the fresh-connection default.** No
pooling default is adopted without a separately approved live run showing
connect/auth overhead dominating p95 latency; the harness is the operator's
entry point for that measurement.

## Query and index review

Important query shapes are owner lookup, notebook activity ordering, active
branch message history, pending transition lookup, selected notebook sources,
and source activity ordering. DSQL bootstrap creates explicit asynchronous
indexes for these paths. When adding a query, verify both adapters, ownership
scope, deterministic ordering, and whether the index exists before claiming
production scalability.

## Schema-change checklist

- No destructive migration or user-data reset.
- SQLite and DSQL semantics remain aligned.
- Fresh schema and legacy upgrade are both tested.
- Migration is idempotent and interruption-safe.
- Backup and rollback are documented.
- Runtime DSQL role cannot execute DDL.
- API/persistence contracts remain backward-compatible.
- Any new relation or column is added to readiness probes
  (`WORKSPACE_RUNTIME_COLUMNS` for the authoring tables) so a schema behind the
  image fails `/api/v1/ready` instead of serving 500s.
- No secret, token, private path, or source content enters logs.
