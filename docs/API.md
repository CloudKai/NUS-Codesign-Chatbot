# API overview

This page groups the FastAPI routes by what they do and explains the rules
they share. It does not list every field. For exact request and response
shapes, read the generated contract
[`frontend/openapi/reader.json`](../frontend/openapi/reader.json) or the
generated route inventory (see [Regenerate](#regenerate-the-contract-and-inventory)).

All routes are served by one FastAPI app created in
[`backend/http/app.py`](../backend/http/app.py). Lecturer and student routes
share it on purpose ([backend guide](../backend/AGENTS.md)).

## Edge and base paths

| Prefix | Who uses it | Notes |
| --- | --- | --- |
| `/api/v1/reader/...` | The React student workspace | Allow-listed in [`Caddyfile`](../Caddyfile) by method and path. Anything not listed is not reachable from the browser in production. |
| `/api/v1/auth/...` | Sign-in, guest access, refresh, logout | Each auth route is listed separately in the Caddyfile. |
| `/api/v1/professor/...` | The Streamlit lecturer surface | Requires a verified lecturer or admin role (below). |
| `/api/v1/threads/...`, `/api/v1/coach/...` | Streamlit and compatibility paths | Kept for existing data and the Streamlit client in [`backend/api_client.py`](../backend/api_client.py). |
| `/api/v1/health` | Health checks | No auth. |

When you add a browser route, add it to both Caddyfiles and to
[`scripts/export_reader_openapi.py`](../scripts/export_reader_openapi.py).
`tests/test_deployment_config.py` checks the allowlist.

## Who can call what

- **Owner.** Every reader route resolves the signed-in owner (registered or
  guest) on the server and only returns that owner's notebooks. Client
  stage, history and source values are never trusted; the server reads them
  from the store. Code: `reader_owner` in
  [`backend/http/notebook_reader.py`](../backend/http/notebook_reader.py) and
  `current_owner` in `app.py`.
- **Lecturer.** `current_professor` requires the Cognito cookie, then reloads
  the role from the database. Role claims in the token are not trusted, so
  revoking staff access takes effect without waiting for token expiry. An
  unauthenticated request gets 401; a signed-in student gets 403
  "Professor access required".
- **Same origin.** Writes (`POST`, `PUT`, `PATCH`, `DELETE`) must come from
  the configured site, checked with `Sec-Fetch-Site` and `Origin`. Failures
  return 403 "Same-origin request required". Code:
  [`backend/http/origin.py`](../backend/http/origin.py).

More detail: [security boundaries](SECURITY_BOUNDARIES.md).

## Route groups

### Session and preferences

`GET /reader/session`, `GET /reader/bootstrap`, `GET|POST /reader/preferences`,
and the guest routes `POST /auth/guest/start|renew|probe` and
`/auth/guest/claim/preview|confirm|cancel` (claiming moves a guest workspace
into a registered account). Code: [`backend/http/reader_workspace.py`](../backend/http/reader_workspace.py).

### Notebooks and chats

`GET|POST /reader/threads`, `GET /reader/threads/{id}/workspace`,
`GET|POST .../settings`, `POST .../move`, `POST .../remove`,
`GET .../messages/page` (cursor paging), `GET .../messages/{message_id}/context`
(the active owned message and up to six visible neighbours on each side),
`POST .../messages/{message_id}/star`,
`GET .../bookmarks`.

### Coach turns and streaming

Each turn is one streamed POST. The route sets the mode:

| Route | Mode |
| --- | --- |
| `POST .../project/stream` | Design coaching (can produce a stage suggestion) |
| `POST .../lecture/stream` | Lecture help (course Q&A; never moves stages) |
| `POST .../improve/stream` | Former Improve my design; kept for legacy saved receipts (Streamlit uses `/api/v1/coach/turn` and `/api/v1/coach/turn/stream`) |
| `POST /api/v1/threads/{id}/messages/{message_id}/revise/stream` | Edit an earlier message and ask again |

The body carries `student_message`, an `idempotency_key` chosen by the
client, and optional `attachment_source_ids`. The response is
newline-delimited JSON (`application/x-ndjson`). Events, in order:

| Event | Meaning |
| --- | --- |
| `started` | The server accepted the turn under this key |
| `status` | Progress: `queued`, `retrieving`, `thinking`, `saving` |
| `reply_delta` | Unvalidated reply text, only when the request sends `X-Coach-Reply-Deltas: 1` and the setting is on |
| `reply_discard` | Throw away the streamed text (validation or a retry replaced it) |
| `reply_ready` | The validated reply is ready and is being saved |
| `done` | The turn is saved; carries the saved turn |
| `error` | A terminal failure with `status`, `category` and optional `retry_after` |

`done` is sent only after the turn is saved. Streamed text is never saved by
itself. Code: [`backend/coaching/streaming.py`](../backend/coaching/streaming.py).

**Recovery.** If a stream breaks, the client asks
`GET .../coach-turn/status?idempotency_key=…`, which returns `pending`,
`saved` or `absent`. It never resends while a turn is pending, so a turn is
saved at most once. `GET .../coach-turn?idempotency_key=…` returns the saved
turn and is kept for older edges. Client logic:
[`frontend/src/chatLifecycle.ts`](../frontend/src/chatLifecycle.ts).

### Project, Review and stage decisions

`GET .../project` returns the stages, saved student work per stage, the
pending suggestion, `hmw_evaluation_available`, Review data and confirmed
decision recaps. `POST .../project/resolve/{transition_id}` with
`{"accepted": true|false}` confirms or declines a suggestion.
`POST .../project/select-stage` revisits an unlocked stage when
`STUDENT_STAGE_SELECTION` is on; a locked or unavailable stage returns 409. `POST .../project/brief` generates the whole-chat brief.
`GET .../thinking-map` is a read-only map of the chat. Code:
[`backend/http/notebook_reader.py`](../backend/http/notebook_reader.py).
How these fit together: [How reviews work](REVIEWS.md).

### Sources, uploads and attachments

`GET .../sources`, `GET .../sources/{source_id}`, and
`POST .../sources/{source_id}/select|remove|link` manage a chat's sources.
`POST .../uploads` submits files (202); `GET .../uploads` and
`POST .../uploads/{upload_id}/retry|discard` track the background work. Composer attachments are posted to
`POST .../attachments` (the Streamlit client uses `/api/v1/threads/{id}/attachments`)
and then sent once with a turn as `attachment_source_ids`. Code: [`backend/http/reader_sources.py`](../backend/http/reader_sources.py).
Retrieval rules: [RAG architecture](RAG_ARCHITECTURE.md).

### Documents and Deep Review

Artifacts (student documents): `GET|POST .../artifacts`,
`GET|PUT .../artifacts/{artifact_id}` (guarded by revision),
`.../delete`, `.../duplicate`, `.../versions`, `.../versions/{revision}`,
`.../versions/{revision}/restore` and `.../export`. Code: [`backend/http/reader_artifacts.py`](../backend/http/reader_artifacts.py).
Deep Review: `GET|POST .../deep-review` and `POST .../deep-review/cancel`.
Starting returns 400 until the Thinking Path is complete. Code:
[`backend/http/reader_deep_review.py`](../backend/http/reader_deep_review.py).
Canvas creation is retired; `reader_canvases.py` now serves only the thinking
map and a development-only seed.

### Lecturer and research

All under `/api/v1/professor/`:

| Route | Purpose |
| --- | --- |
| `GET overview`, `GET critical-thinking`, `GET engagement`, `GET learning-funnel` | Class-level summaries |
| `GET students`, `GET students/{student_id}` | Student list and detail |
| `GET students/{student_id}/conversations/{notebook_id}` plus `/workspace`, `/messages`, `/sources`, `/journey`, `/review`, and source or attachment downloads | One student's workspace, read-only |
| `GET research/summary`, `GET research/queue`, `GET research/notebooks/{notebook_id}` | Provisional research observations |
| `POST research/reviews`, `POST research/adjudications` | Human review and adjudication, audited |
| `GET research/export.csv` | Audited export |

Services: [`backend/professor_analytics/`](../backend/professor_analytics/).
What lecturers see: [lecturer guide](guides/LECTURER_GUIDE.md).

## Errors

| Status | Meaning |
| --- | --- |
| 400 | Invalid request, or an action not allowed yet (for example Deep Review before the Thinking Path is complete) |
| 401 | Not signed in |
| 403 | Wrong owner, not a lecturer, or not same-origin |
| 404 | Notebook or resource not found for this owner |
| 409 | Conflict: a newer revision, a superseded suggestion, a locked or unavailable stage, or a turn already in progress under the key |
| 422 | Validation failure, including unsafe uploads |
| 429 | The coach is busy (with `retry_after`) or the monthly allowance is used (`generation_budget`) |
| 503 | The model provider failed or returned an invalid turn; nothing is saved |

Error bodies are generic and never include student text or secrets
([privacy logging tests](../tests/http/test_privacy_logging.py)).

## Usage events

Every model attempt writes one `generation_usage` log line: `kind` (chat,
stage_checkpoint, project_brief, deep_review), provider, model, success and
token meters. When a billed call ends before the provider reports usage, for
example a stopped stream, the meters stay null and `estimated_input_tokens`
and `estimated_output_tokens` record a labelled estimate. Cost accounting
never prices an estimate as metered usage. Code:
[`backend/usage.py`](../backend/usage.py); policy:
[cost accounting](COST_ACCOUNTING.md).

## Regenerate the contract and inventory

```sh
.venv/bin/python scripts/export_reader_openapi.py --check   # fails if reader.json is stale
.venv/bin/python scripts/export_reader_openapi.py           # rewrite reader.json
cd frontend && npm run api:check                             # generated client matches
.venv/bin/python docs/learning/build_reference.py           # route inventory and tables
```

`build_reference.py` writes `docs/learning/REFERENCE.md`, which git ignores.
