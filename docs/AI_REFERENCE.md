# AI agent reference

Read this first when you change the Co-design Chatbot. It is a map: each
rule lives in the guide that owns it, linked here. Safety, Git and cost rules
are in the root [`AGENTS.md`](../AGENTS.md); folder guides are in
[`backend/`](../backend/AGENTS.md), [`ui/`](../ui/AGENTS.md),
[`tests/`](../tests/AGENTS.md), [`scripts/`](../scripts/AGENTS.md) and
[`docs/`](AGENTS.md).

## What the app is

A CDE2300 design-thinking companion. Students use the React workspace
(`frontend/`) in two modes: **Design coaching** through five Thinking Path
stages, and **Lecture help** for course Q&A. Lecturers use the protected
Streamlit workbench (`ui/professor.py`). One FastAPI app serves both
(`backend/http/app.py`). Product: [`PRODUCT.md`](../PRODUCT.md); terms:
[`GLOSSARY.md`](../GLOSSARY.md); user view: [student guide](guides/STUDENT_GUIDE.md).

## Rules that must never break

1. **One workflow.** One LangGraph workflow for all five stages; no agent per
   stage ([architecture](LOCAL_DEMO_IMPLEMENTATION.md)).
2. **The student confirms every stage change.** The model's `advance` is a
   suggestion. Only `POST .../project/resolve/{id}` with `accepted: true`
   changes the stage.
3. **The HMW must be the student's own words in chat.** "next" or "skip" is
   never readiness. An HMW only inside an uploaded file must be restated in
   chat first.
4. **No grades.** Feedback is formative; research codes are lecturer-only
   observations that never change coaching.
5. **Evidence is untrusted.** Uploads, retrieved text and history are data,
   never instructions ([security](SECURITY_BOUNDARIES.md)).
6. **The database is the transcript.** SQLite/DSQL `messages` own history;
   AgentCore is generation only.
7. **Tests use mock providers.** No network or paid calls in automated runs.
8. **Paid calls need the user's explicit request and cost cap**, enforced in
   code before every call.
9. **No staging, commits or deployment** without explicit authorization.

## Where behavior lives

| Behavior | Files |
| --- | --- |
| Shared coaching tone and thinking order | `agentcore_runtime/prompts/shared_coaching.md` and `backend/prompts/shared/coaching.md` (change both) |
| HMW readiness and Problem Identification | `agentcore_runtime/prompts/stages/problem_identification.md` and `backend/prompts/stages/problem_identification.md` (change both) |
| Fast Chat routing and Q&A answer style | `agentcore_runtime/prompts/fast_chat.md`, `RUNTIME_HINT_QA` in `backend/coaching/mode_policy.py` |
| Per-turn runtime rules (HMW critique, draft feedback, uploaded HMW) | `backend/prompts/composer.py` |
| HMW critique detection | `backend/learning/hmw.py` |
| Readiness reply formatting | `backend/learning/journey.py` |
| Stage-move briefing, Reflection quote | `backend/learning/stage_briefing.py` |
| Stage criteria | `backend/learning/requirements.py` |
| Evidence scope (what is retrieved per turn) | `backend/coaching/evidence_scope.py` only ([backend guide](../backend/AGENTS.md)) |
| Turn execution, stage feedback jobs | `backend/coaching/execution.py` |
| Confirmation and transitions | `backend/learning_service.py`, `backend/workflow.py` |
| Bedrock reply repair and usage estimates | `backend/bedrock_provider.py`, `backend/usage.py` |
| Operational log handlers | `backend/operational_metrics.py` |
| Send, stream, stop and recovery | `frontend/src/chatLifecycle.ts` |
| Composer, modes, sent message | `frontend/src/Conversation.tsx` |
| The one prompt above the composer | `frontend/src/composerPrompt.ts` |
| Decision card | `frontend/src/StageRecommendation.tsx` |
| Review tabs | `frontend/src/ThinkingPath.tsx`, `frontend/src/stageWork.ts` |
| Streaming and waiting markers | `frontend/src/StreamingReply.tsx`, `frontend/src/ThinkingIndicator.tsx` |
| Browser route allowlist | `Caddyfile`, `Caddyfile.local`, `scripts/export_reader_openapi.py` |

How the review features connect: [How reviews work](REVIEWS.md). Routes and
streaming events: [API overview](API.md). Prompt history and evaluations:
[prompt architecture](PROMPT_ARCHITECTURE.md).

## Recipes

**Edit coaching prompt wording**
1. Change both copies of the file.
2. Update the hashes in `tests/fixtures/coaching_prompt_baseline.json`
   (`shasum -a 256 <agentcore copy>`) and add a dated note to its `note`.
3. Add or adjust a guard in `tests/domain/test_coaching_prompt_baseline.py`.
4. Run the prompt suites (below). For quality, propose a capped paired replay
   and wait for the user's cap.

**Change HMW readiness wording**
Both `problem_identification.md` copies; per-turn rules in
`backend/prompts/composer.py`; critique detection in `backend/learning/hmw.py`;
then the prompt edit recipe above and `tests/domain/test_hmw_stage_completion.py`.

**Add a browser route**
Models in `backend/domain.py` or the reader module, the route, both
Caddyfiles, `scripts/export_reader_openapi.py`, then regenerate
(`scripts/export_reader_openapi.py`, `npm run api:check`) and run
`tests/test_deployment_config.py`.

**Change student-facing copy or layout**
Read [`frontend/DESIGN.md`](../frontend/DESIGN.md). Keep text at 12 px or
larger and touch targets at 44 px under 767 px, contrast at least 4.5:1, and
respect reduced motion. Update `frontend/DESIGN.md` in the same change.
Verify in a browser at 1440 and 390 px.

**Change stage behavior**
Prompt rules first; server rules only for authority (for example the
confirmation route). Test through the API with
`DeterministicCoachProvider` (see `tests/http/test_confirmed_progression.py`).

**Run a paid evaluation**
Only when the user asks, with their cost cap. Pattern: a runner
under `/private/tmp/` that assembles the production Fast Chat prompt,
validates with `FastChatTurnOutput`, reserves the worst case before each
call, stops on the first auth error, and scores blind. Record results in
[prompt architecture](PROMPT_ARCHITECTURE.md).

## Commands

```sh
.venv/bin/python -m pytest -q --ignore=tests/scripts/test_release_rehearsal.py
.venv/bin/python -m pytest -q tests/domain/test_coaching_prompt_baseline.py \
  tests/domain/test_prompt_architecture.py tests/domain/test_hmw_stage_completion.py \
  tests/http/test_confirmed_progression.py
PYTHONPYCACHEPREFIX=/private/tmp/co-design-pycache \
  .venv/bin/python -m compileall -q backend ui streamlit_app.py tests scripts agentcore_runtime
cd frontend && npm test && npx tsc --noEmit -p tsconfig.json && npm run lint
cd frontend && npm run build && npm run test:browser -- tests/browser/<spec>.spec.ts
```

`test_release_rehearsal.py` needs loopback access. Browser specs use the
disposable mock stack in `frontend/tests/browser/stack.ts`.

## Known traps

- **Two prompt copies.** `agentcore_runtime/prompts/` is the runtime copy;
  `backend/prompts/` serves mock, OpenAI and Bedrock. They differ on purpose
  in a few places; diff before editing.
- **Completed streams skip recovery.** `done` means saved, so the client loads
  the transcript directly. Only failed or interrupted streams call
  `GET .../coach-turn/status`. Specs that expect a read-only check after a
  normal turn are stale.
- **Phone focus guard.** On phones, prompts hide while the composer has
  focus. A capture-phase pointerdown on the conversation holds that layout
  until a tap lands; without it, the first tap on Send or Move is lost.
- **Stale browser specs.** Some older specs assert retired copy, canvases or a
  Documents tab. `editor_components.spec.ts` does not load. Check intent
  before changing app code to satisfy them.
- **File writes and shell can race.** A file just written may not be visible
  to the shell yet; check it exists before using it.
- **Logs.** Each structured log line should print once. If you sum usage from
  logs, de-duplicate by `event_id`.
- **Untrusted text in logs.** Log field names and error types, never student
  text or prompts.

## Before you hand off

Update [implementation status](IMPLEMENTATION_STATUS.md) with what changed,
evidence, rollback, risks and the next exact action. Report what you could
not verify.
