# Prompt architecture

Canonical **pedagogy** for production AgentCore lives in
`agentcore_runtime/prompts/`. FastAPI sends **application runtime rules**
(stage id, Guide/Free, language, allowed `[S#]`, source-grounding,
research-coding contract). `backend/prompts/` remains the composer used by
mock, OpenAI, and Bedrock Converse, and is the token-budget stand-in for
AgentCore planning. Do not treat those two packages as competing curricula
on the live AgentCore path.

The two copies are kept on purpose, and the stage files with the same name
in both (`problem_identification`, `concept_generation`,
`design_specification`, `reflection`) are guarded by
`tests/domain/test_prompt_stage_drift.py`. `problem_identification.md` must stay
byte-identical. The other three differ only by the runtime-only CORE FOCUS and
READINESS SIGNALS blocks (pinned by hash), plus the position of the Facione
paragraph in `reflection.md`. Editing a shared paragraph in only one copy, or
changing a pinned block, fails the test. Change both copies together, or update
the pinned values in the test when a divergence is intended.

## Ownership

```text
Streamlit
    ↓
FastAPI (Cognito, notebook ownership, selected sources, RAG)
    ↓
DSQL / SQLite  (authoritative transcript + persisted stage)
    ↓
HistoryContextPlanner  (fast_chat: memory + last 6 / 3000 hist tokens; Deep Review: broader)
    ↓
runtime_context + runtime_instructions   ← application rules
untrusted turn (project, optional evidence, student text)
    ↓
ONE AgentCore Runtime
    ├── fast_chat (Haiku 4.5; one call chooses coaching | qa)
    └── Deep Review (Sonnet 4.6; POST /api/v1/threads/{id}/deep-review)
    ↓
structured output  (fast_chat_turn | review_turn)
    ↓
FastAPI validates → workflow → atomic DSQL persist
```

Integrate-Bedrock is the production shell. AgentCore is the pedagogical
brain. DSQL is transcript/state authority. AgentCore Memory is not used.

Deep Review is an explicit FastAPI operation
(`POST /api/v1/threads/{thread_id}/deep-review`). FastAPI stamps
`specialist=review` only after client-controlled fields are discarded.
`POST /api/v1/coach/turn` cannot choose Sonnet. Unlock still requires 3
successful Coaching replies; opening the Review tab is display-only until
the student starts Deep Review. Deep Review structured output includes
`stage_reviews` so Strengths / Areas are attributed by Thinking Path stage.
Holistic synthesis, Facione, and working conclusion stay whole-conversation
fields. Incremental Review keeps the flatter `review_turn` contract.

For CDE2300, [the application](../backend/agentcore_provider.py)
uses trusted instructions for incremental and deep Review to tie strengths to student evidence, start each improvement
with a concrete action and explain how to check any assumption they identify.
The reader handles personal greetings. The prompt needs no additional
identity fields, and the response schema stays the same.

Deep Review context policy:

- `full_history` for first reviews, conversations at or below
  `DEEP_REVIEW_CHECKPOINT_TOKEN_THRESHOLD` (default 20,000 estimated
  transcript tokens), compact results that are not meaningfully cheaper,
  incompatible/legacy snapshots, Reflection when
  `DEEP_REVIEW_FORCE_FULL_FINAL=true`, and any uncertain compatibility check.
- `checkpoint_delta` only when the transcript is above that threshold and
  compacting saves at least 1,000 estimated tokens and at least 20% of the
  full transcript. The payload is the prior Sonnet review (including
  persisted `readiness_evidence`), exact validated student evidence anchors,
  all raw active turns since that checkpoint, and current frozen source
  context. Still one Sonnet invoke.
- `ref_map` contains only `M#` labels actually exposed in that invocation.
  FastAPI maps those labels to durable message ids. Unexposed historical
  labels cannot persist.

Checkpoints are not rolling summaries, Fast Chat memory, or AgentCore
Memory, and they do not replace DSQL as conversation authority.

### How Might We scaffold

Problem Identification may show a read-only How Might We card in the chat
log immediately after the Coaching response that first makes the scaffold
useful. The coach sets `hmw_scaffold_ready=true` when at least two of three
framing components (user, problem, outcome) are reasonably clear and the
student has not yet authored a valid working HMW. FastAPI shows the card when
the latest qualifying PI Coaching assessment is `ready=true` and
`recommendation=stay`. There is no minimum Coaching-turn count. A valid
student-authored HMW sets `ready=false` and `recommendation=advance`; the
card hides and the student can confirm the move to Concept Generation.
The readiness criterion is semantic. Informal wording can qualify when the
student's framing identifies the affected people, problem and desired outcome
and leaves room for different solutions. Clients cannot write the flag.

### Optional HMW evaluation

The Problem Identification prompt treats a request to evaluate the HMW as
Coaching in both Guide and Free. For a workable HMW, the coach explains a
strength and a meaningful trade-off in prose or bullets. A follow-up question
is useful when it helps the student decide whether to keep or revise the
draft. The coach can respond directly when the student has already given
their reasoning. Across stages, the student-facing reply can use an
explanation, a comparison, or a question. Stage feedback leaves the work and
the decision with the student.

**Evaluate my HMW** appears above the React message box in Design coaching
once the saved draft is workable. **Stay here** clears the pending move and
keeps critique available. Evaluation uses the existing coaching stream and
preserves the student's composer draft and attachments. Critique alone keeps
a declined move closed. When a student explicitly requests critique and
readiness together, one coaching turn addresses both. An existing pending
decision keeps its ID, and a newly workable draft can get a recommendation
that awaits confirmation. Submitting a replacement draft rechecks readiness
and withdraws or supersedes an earlier recommendation.

The stage prompt retains short guidance for HMW evaluation in any wording.
The server adds detailed instructions for the button's request, matching
typed critique requests, and the immediate student follow-up. A typed message
counts as a critique request only when it is phrased as a request (a question,
a leading command or a polite ask), so ordinary work that mentions trade-offs
or a problem statement keeps its own readiness. The follow-up counts only when
it talks about keeping or revising the draft; new evidence after a critique is
assessed normally. The first
split took the static Fast Chat prefix from 7,867 to 7,543 estimated tokens.
The optional instructions still load only on relevant turns. The schema,
core scaffolding, source rules, and confirmation criteria remain in place.

Legacy router / Q&A / Coaching / Incremental Review payloads remain in the
runtime for compatibility and are unused on the active FastAPI path.

### Shared tone and uncertainty (2026-12-06 SGT)

Both shared coaching copies, `agentcore_runtime/prompts/shared_coaching.md` and
`backend/prompts/shared/coaching.md`, now carry the same tone and evidence rule.
The coach should sound friendly and plain, use contractions where natural,
acknowledge one specific thing the student did well, then address the actual
request. It should not use em dashes or en dashes as sentence punctuation;
ordinary hyphens, numeric ranges and exact quotations stay unchanged.

When evidence is incomplete, the coach separates the student's observation from
its own inference and offers one concrete way to check it when useful. The
follow-up stays optional when the student is ready to advance. The school
mobility baseline adds cases for unmeasured signal timing, a student who has
already prioritized an issue, plain HMW critique, and a student ready to move
on. These cases check useful feedback, uncertainty, authorship and the absence
of long dashes in coach prose without making a live call.

### Concept Generation prompt pilot

An isolated candidate condensed the Concept Generation stage instructions and
added comparison guidance on matching student requests or a related rationale
turn. The base retained the Guide and Free readiness thresholds, the active HMW,
student authorship, and explicit confirmation. Seven synthetic student cases
were replayed against both prompts using local Qwen3 8B. Two cases were held
out from drafting the candidate. Both versions validated all seven structured
outputs. Readiness and response mode matched the rubric on four of seven cases
for each version.

The candidate correctly stayed when a Guide student asked to compare ideas
without choosing a direction. It incorrectly stayed when the student explained
an adequate tentative preference. Both versions stayed on a usable single
concept in Free mode, treated two button colours as a comparison to continue,
and stayed after a justified tentative preference in the library holdout.
Both answered the course Q&A holdout in Q&A mode with the supplied S1 citation.

The estimated static Fast Chat prefix fell from 5,022 to 4,602 tokens. On
comparison turns, the optional instructions reduced the savings to about 208
estimated system tokens. Local median reported input fell from 4,061 to 3,897
tokens. These observations inform the next candidate. The active prompts
remain in use.

#### Gemma paired replay (2026-12-06 SGT)

Gemma 4 31B on Oregon Mantle returned valid structured replies on all 14
synthetic requests. Both prompts matched six of seven expected readiness and
mode outcomes. Both advanced the usable single concept in Free, stayed for
the undecided Guide comparison and the cosmetic variants, advanced after a
justified tentative choice in the crossing example, and cited S1 in course
Q&A. Both stayed on the library holdout despite a usable tentative choice.

The shorter candidate compared the student's options against their project
need. It also described untested traffic delays as certain and spent part
of its cosmetic-variation reply comparing colours, after identifying the
shared mechanism. The baseline handled the cosmetic case more directly.
Sharpen the comparison rules around untested effects and let optional
investigation coexist with a valid readiness recommendation.

| Outcome | Baseline | Candidate |
| --- | ---: | ---: |
| Valid replies | 7 | 7 |
| Expected readiness and mode | 6 | 6 |
| Input tokens | 36,741 | 35,478 |
| Output tokens | 1,263 | 1,450 |
| Median direct request seconds | 1.84 | 2.52 |

The replay reserved US$0.06296 under the approved US$0.10 cap and used about
US$0.01120 in estimated inference at the rates configured in the runner.
Reported cache reads and writes were zero. The run exercised direct inference
and structured output. App streaming and saved progression were outside this
replay. The candidate stays a test variant.

## Prompt improvement

Use [Sentry's prompt-optimizer skill](https://github.com/getsentry/skills/tree/main/skills/prompt-optimizer)
as a workflow for improving source prompts. Define the behavior and its owner,
compare a small edit and a more compact alternative against the same baseline,
and check the chosen version on held-out cases. Use the
[Fast Chat regression runner](../scripts/evals/evaluate_fast_chat_regression.py)
and its [quality matrix](../tests/fixtures/fast_chat_quality_matrix.json) for
existing coverage. Dry runs check the evaluation setup. Model comparisons need
an approved inference budget and synthetic or approved de-identified examples.

| HMW evaluation case | Expected behavior |
| --- | --- |
| Student posts a workable statement and asks to continue | Brief readiness feedback and the existing confirmation path. |
| Student asks to evaluate a workable statement on an active branch | Grounded pros and cons and one optional question that asks the student to justify keeping or revising it. |
| Student asks to evaluate a vague or solution-locked draft | Identify the main gap and invite a student-authored revision. |
| Student explains their choice or supplies a revised statement | Discuss their reasoning and assess a substantive revision on its own merits. |
| Student asks for evaluation when evidence is incomplete | Flag assumptions and avoid invented evidence or citations. |
| Held-out branch has a newer draft and an older version | Evaluate the active student draft and preserve stage confirmation. |

For other stages, target repeated questions and generic praise first. Check
whether shorter rules or one well-chosen example improve feedback specificity,
while preserving citation validity, student authorship, valid structured output,
and the existing stage confirmation rules.

### Local HMW evaluation results

On 2026-12-05, Qwen3 8B generated one reply per version for eight synthetic
cases at temperature 0. The control used the prompts from `7b11803` and the
candidate used the optional HMW evaluation section. Both used the assembled
Fast Chat instructions with Guide or Free guidance and the same case text.
The local runner serialized JSON in place of the provider's structured tool
call. All 16 replies parsed and passed `FastChatTurnOutput` model validation.
These results measure local Qwen replies. Bedrock Gemma, streaming, and actual
stage persistence were outside this evaluation.

| Case | Control | Candidate |
| --- | --- | --- |
| Workable school-crossing draft asks to continue | Brief readiness feedback and `advance`. | Same behavior, with specific framing details. |
| Guide request “Evaluate my HMW” | Readiness recap only. | Identical recap. |
| Free request for pros and cons | Readiness recap and a broad question. | Readiness recap and a broad suggestion. |
| Vague crossing draft | `stay` and asks for the missing group and problem. | Same behavior. |
| Draft prescribes a 60-second signal | Flags the prescribed solution and returns `stay`, then writes a replacement draft. | Also writes a replacement draft and incorrectly returns `advance`. |
| Student explains why they kept the school in scope | Acknowledges the observation and discusses wider applicability. | Acknowledges the observation and asks about wider applicability. |
| Student suspects distracted driving without evidence | Gives no evaluation, calls the concern valid, and returns `stay`. | Gives no evaluation and calls the concern valid. It preserves `advance` for the workable framing. |
| Latest draft moves from a school to a clinic | Uses the clinic draft but gives a readiness recap. | Uses the clinic draft but gives a readiness recap and mistakes “on busy mornings” for the desired outcome. |

Both versions missed all four requests for a balanced evaluation of a workable
draft. The candidate also regressed on solution-locked drafts on this model.
The Bedrock Gemma results below provide direct evidence for the serving model.

### Bedrock Gemma HMW evaluation results

Gemma 4 31B (`google.gemma-4-31b`) ran the same eight synthetic pairs against
Oregon Mantle Responses on 2026-12-05. The control used `7b11803` and the
candidate used the pending HMW prompt. The runner assembled the Fast Chat
instructions with Guide or Free guidance, requested native strict JSON built
from the Fast Chat schema, and validated each reply with `FastChatTurnOutput`.
All 16 requests completed and validated with one call each. The approved cap
was 16 requests and US$0.10. The model reported 124,008 input and 3,819 output
tokens with zero cache reads or writes. Estimated model cost was US$0.01889
at the standard Oregon rates, before any credits. [AWS pricing](https://aws.amazon.com/bedrock/pricing/)

| Check | Control | Candidate |
| --- | --- | --- |
| Pros and cons list when asked about a workable HMW | 0 of 4. Some replies gave useful trade-offs in prose. | 4 of 4, including Guide, Free, an unsupported assumption, and the latest-revision case. |
| Asks whether the student would keep or revise the wording | 0 of 4. | 4 of 4. The questions invite a choice, but leave the reason for that choice implicit. |
| Stage recommendations | 8 of 8 matched the expected `stay` or `advance`. | 8 of 8. The solution-locked draft stayed and the coach invited the student to rewrite it. |
| Vague HMW | Asked for the missing stakeholder and problem. | Asked for those details after a full pros and cons list. The prompt intended a focused response before the draft becomes workable. |
| Follow-up when the student explains their choice | Acknowledged why the school was in scope and suggested optional refinement. | Explained the scope trade-off, then pivoted to progression instead of continuing the discussion. |

The Gemma candidate added useful critique without changing any of the eight
stage recommendations. Before release, make the justification explicit in the
follow-up question, keep incomplete drafts to one focused critique, and retain
the trade-off discussion when the student explains their choice. Describe
possible causes and unobserved context as assumptions. Repeat these cases and
add unseen variants before promoting the prompt. This direct provider check
did not exercise AgentCore streaming, app guardrails, the composer button, or
persisted stage confirmation. No deployment was made.

## Natural coaching, direct Q&A and HMW readiness (2026-12-06 SGT)

User-approved prompt revision, both prompt copies where they exist:

- **Shared coaching.** The silent reasoning flow is now a direct five-step
  order: answer what the student asked, notice a genuine strength, find the
  one consequential gap, ask one grounded question or give an explanation
  and hand the decision back, and offer one optional perspective. Replies
  vary their openings and skip acknowledgement rather than inventing praise.
- **Source Q&A** (`fast_chat.md`, `RUNTIME_HINT_QA`). Lead with a clear,
  grounded answer and explain why when it helps. One optional one-sentence
  prompt may follow, for example how the idea applies to the student's
  design; skip it for a factual lookup. Still no Socratic coaching, stage
  recommendation or reasoning assessment.
- **Problem Identification readiness.** A request to skip, continue or move
  on is never readiness by itself. With a workable student HMW the coach
  recommends Concept Generation as before. Without one it stays, names the
  missing part (who, what problem, or what outcome) in one or two sentences,
  and invites the student to fix only that.

The server still owns stage changes, manual selection of a locked stage
still returns 400, and every move needs the student's confirmation. Mock
contract tests pin the new wording.

### Gemma paired replay (2026-12-10 SGT)

Pi `x-test-2` ran eight synthetic cases on Gemma 4 31B (`google.gemma-4-31b`,
Oregon Mantle Responses) under the approved cap of 16 requests and US$0.10.
The control was today's working tree with only this revision reversed. Every
reply validated against `FastChatTurnOutput`. Usage was 123,299 input and
2,718 output tokens, an estimated US$0.018356 at US$0.14 and US$0.40 per
million tokens, with no cache use.

| Result | Control | Candidate |
| --- | --- | --- |
| Hard checks (schema, expected stay/advance, Q&A citations and no recommendation, no HMW written for the student, no dash punctuation) | 7 of 8 | 8 of 8 |
| "Skip to the ideas" with no HMW | Stayed, then supplied a filled HMW template that stated the missing outcome. | Stayed, named the missing outcome and asked the student for it. |
| "next" with vague framing, and with a workable HMW (Guide and Free) | Correct stay and advance. | Correct stay and advance. |
| Rubric mean, 1 to 3 (naturalness, critical thinking, readiness brevity, Q&A answer-first) | 2.65 | 2.90 |
| Replies opening with "You've identified" | 4 of 8 | 2 of 8 |
| Input tokens | 60,683 | 62,616 (+3.2%) |

Both Q&A replies answered first with [S1] citations and no recommendation.
Neither candidate Q&A reply used the optional thinking prompt, which the
rule allows. The candidate still opened several replies alike, and a vague
"next" reply began "To move forward, we first need to", which reads as a
gate. One sample per case cannot show stability. The scorer saw the raw
results while validating them, so the blinding was procedural. Latency was
measured once per case and is not a speed result. This direct provider check
did not exercise AgentCore streaming, guardrails or persisted confirmation.
Artifacts: `/private/tmp/codesign-replay/` (`REPORT.md`, `results.jsonl`,
`scores.md`, `runner.py`).

### Round 2: openings and readiness wording (2026-12-10 SGT)

Two edits followed the first replay. Shared coaching (both copies) now names
openings to avoid ("You've identified", "Great", restating the student) and
says to open with the idea, question or main point. Problem Identification
(both copies) frames the missing-part reply as the next step toward ideas,
not a gate, names three phrases to avoid and gives one example.

Pi `x-test-2` ran the same eight cases twice per arm on Gemma 4 31B under the
approved cap of 32 requests and US$0.10: 32 of 32 requests, an estimated
US$0.037503. The control was the round-1 prompt.

| Result | Round 1 prompt | Round 2 prompt |
| --- | --- | --- |
| Hard checks | 16 of 16 | 16 of 16 |
| Repeat pairs with the same recommendation | 16 of 16 | 16 of 16 |
| Replies opening "You've identified" or "Great" | 4 of 16 | 1 of 16 |
| Readiness replies with a listed gate phrase | 2 of 8 | 1 of 8 |
| Naturalness, 1 to 3 | 2.31 | 2.69 |
| Critical thinking, 1 to 3 | 2.94 | 3.00 |
| Rubric mean | 2.60 | 2.78 |
| Input tokens | 125,232 | 126,904 (+1.3%) |

One candidate reply still opened "You've identified" and one still began "To
move forward, we first need". Close variants such as "You've pinpointed" were
not counted. The instruction helps on Gemma 4 31B but does not guarantee the
wording. Two repeats show consistency, not a variance estimate, and the scorer
knew the prompt changes. Artifacts: `/private/tmp/codesign-replay2/`.

### Round 3 and draft feedback (2026-12-10 SGT)

**Openings (Run A).** Both shared coaching copies now require a substantive
first sentence and ban any "You've" plus verb opener, "Great", or a
restatement, with one rewrite example. Both Problem Identification copies
add a vague-"next" example that points to ideas. Gemma 4 31B, round 2 as
control, 32 of 32 approved requests, an estimated US$0.039547 of US$0.10.
One candidate request timed out and could not be retried within the cap, so
the candidate has 15 scoreable replies.

| Result | Round 2 | Round 3 |
| --- | --- | --- |
| Hard checks | 15 of 16 (one em dash) | 15 of 15 |
| Near-miss openers ("You've", "You have", restating) | 6 of 16 | 3 of 15 |
| Readiness replies with a gate phrase | 3 | 0 |
| Naturalness / critical thinking, 1 to 3 | 2.38 / 3.00 | 2.80 / 3.00 |
| Rubric mean | 2.65 | 2.87 |

Kept, because hard checks held and critical thinking did not drop.

**Coach my draft (Run B).** With a current attachment in Design coaching,
the composer adds a trusted rule that ties feedback to the stage's criteria,
says what works first, forbids grades, and says an attachment alone is not
readiness evidence. Gemma 4 31B, the rule removed as control, 16 of 16
approved requests, US$0.018458 of US$0.10. Hard checks 8 of 8 in both arms;
rubric mean 2.63 to 2.88; criteria named in plain words 2.25 to 3.00; no
reply gave a grade, score or percentage. Recommendations matched across arms:
one-concept and vague drafts stayed, and two-concept drafts advanced. A
Problem Identification upload that itself contained a workable HMW advanced
in both arms, so the model treats a student's uploaded HMW as their own
framing despite the rule. Whether an uploaded HMW should count is an open
product decision. Artifacts: `/private/tmp/codesign-replay3/`.

## Guide scope experiment (2026-12-06 SGT)

Pi `x-test-2` prepared and ran the isolated Gemma 4 31B comparison under the
approved 16-request and US$0.10 cap. The candidate omitted the four inactive
stage criteria from Guide turns. It kept the active criterion, mode defaults,
stage files, and output contract. Both versions of Free and Q&A requests were
identical. The eight paired synthetic cases included Guide turns in all five
stages, source Q&A, and two Free holdouts.

| Result | Baseline | Current-stage Guide criterion only |
| --- | ---: | ---: |
| Valid structured replies | 8/8 | 8/8 |
| Expected readiness and response mode | 6/8 | 7/8 |
| Input tokens, five affected Guide turns | 31,991 | 30,987 |
| Output tokens, five affected Guide turns | 949 | 854 |
| Input tokens, all eight turns | 51,063 | 50,059 |
| Output tokens, all eight turns | 1,708 | 1,590 |
| Median direct request time, all eight turns | 2.43 s | 2.50 s |

**Decision: keep the current prompt.** The candidate completed a workable
Reflection that the baseline held back, and both held the Ethics case despite
a substantive risk. In the combined HMW evaluation and move-on request, the
baseline discussed a trade-off and the candidate gave only readiness feedback.
Neither offered the full requested evaluation. Source Q&A remained grounded
in S1. The Guide turns used 3.1% fewer input tokens, with no speed improvement
shown by this small comparison. Estimated inference was US$0.01548 in total,
from a US$0.08341 reservation. The replay measured direct responses. Browser
streaming and saved confirmation use separate application tests.

During the replay, the progression cue suppressed detailed critique for
“Evaluate my HMW and tell me if we can move on” in both arms. The updated
routing delivers both instructions for that request. Retest a
current-stage-only Guide candidate with held-out plain and combined HMW
requests. Assess whether the reply helps the student reason about the
trade-off and gives an accurate readiness decision when asked. A paragraph
and a list can both pass, and a useful reply can end without a question.
Treat the shared Ethics readiness failure as a separate pedagogy issue.

## Project-wide prompt audit

The 2026-12-05 review traced the authored prompts through the production
AgentCore paths, the alternate providers, and student-entered scaffolds. The
[offline benchmark](../scripts/evals/benchmark_prompt_variants.py) measured
the static Fast Chat prefixes and 25 synthetic turns using the application's
three-characters-per-token estimator. These are sizing estimates. The live
Gemma replay above is the separate token-usage and behavior baseline.

| Fast Chat static prefix | Current estimated tokens |
| --- | ---: |
| Problem Identification | 8,157 |
| Concept Generation | 5,022 |
| Design Specification | 4,793 |
| Ethics & Critical Thinking | 5,178 |
| Reflection | 4,939 |

The synthetic AgentCore system prompt measured 7,626 estimated tokens at p50.
Whitespace normalization and exact duplicate removal saved just 248 estimated
tokens across all five static prefixes, about 0.9%. The much larger
opportunities are removing semantic repetition and sending only the context a
turn needs. In the benchmark's synthetic Problem Identification case, an
at-cap canvas added 1,179 estimated tokens, and retrieved excerpts at the
test cap added 2,735. These are scenario deltas, not totals for an ordinary
production turn.

| Prompt surface | Recommended improvement and behavior to preserve |
| --- | --- |
| AgentCore shared coaching, Fast Chat, Guide/Free runtime rules, and Fast Chat output contract | Give each instruction one owner. Shared coaching keeps student agency, one focused question, and evidence policy. Stage files keep pedagogy. The application keeps stage state and allowed sources. The native schema keeps field shape. Consolidate repeated readiness language and Boolean-field descriptions. Keep semantic rules such as coaching requires a stage recommendation even where the SDK simplifies the schema. |
| Problem Identification | Highest-priority rewrite candidate. Replace repeated A/B/C and progression reminders with one decision table for exploration, scaffolding, readiness, requested evaluation, and follow-up. Keep one informal worked example and one solution-locked example. The versioned copies and HMW eval cases should move together. |
| Concept Generation | Use one compact rule for meaningfully different concepts and a tentative preference. Keep a short example of different approaches and distinguish it from rewordings of one solution. |
| Design Specification | Keep the short current prompt. Combine the overlapping readiness bullets around observable requirements, constraints, and the core behavior. Preserve the lighter Guide bar. |
| Ethics & Critical Thinking | Keep concrete stakeholder and harm checks. Merge repeated generic probing language with the shared Assumption Check and V&V rules. Keep ethical risks and affected groups explicit. |
| Reflection | Separate the student's learning and next action from the terminal stage contract. Keep the short reflection bar and Facione rules where they affect scoring or completion. |
| Q&A, source check, citations, and Improve my design | The explicit Improve path is already short and stage-blind. Explore a small source-Q&A prefix only when the application has clear course intent. Keep the combined classifier for ambiguous turns. Preserve evidence gaps, claim-level citations, and the ability to request missing sources. Send title hints only when the existing gate calls for them. |
| Deep Review, incremental Review, and Project Brief | Use one evidence rubric per output. Preserve exact student quote anchors and the difference between whole-chat synthesis and stage evidence. Deep Review history is the first savings target through the existing checkpoint-delta policy. The brief already has a narrow task and fingerprinted reuse. Compare a dedicated brief schema against the current Review envelope before changing it. |
| Mock/OpenAI/Bedrock Converse, legacy tutor/router/stage judge, Luna eval prompts | Keep provider parity for active alternate paths and contract-test the mirrored stages. Standalone router, Q&A, older tutor and stage-judge compatibility prompts do not drive ordinary production Fast Chat. Their alignment matters more than reducing their file size. The default conversation compressor is extractive. The Luna compression prompt belongs to the separate eval path. |
| React/Streamlit scaffold text and context data | Keep templates as editable student-facing suggestions. They enter a model prompt only when sent. Continue to delimit student text, upload excerpts, and conversation memory as data. Measure duplication of the same evidence across those sections before considering smaller caps. |

Candidate format for the longest stage prompt:

| Latest request and draft state | Reply | Readiness |
| --- | --- | --- |
| Framing has a substantive gap | Name the main gap and ask one focused question. | Stay. |
| Enough framing to draft | Invite the student to draft and offer the scaffold. | Stay. |
| Workable draft and no evaluation request | Briefly explain why it is workable. | Recommend next stage. |
| Workable draft and requested evaluation | Summarize grounded pros and cons and ask which trade-off drives the student's choice. | Recommend next stage independently of evaluation. |
| Student explains the choice | Discuss the consequence and help them refine in their own words. | Reassess only if the student revised the draft. |

An offline draft built around this table reduced the Problem Identification
stage text from 3,934 to 961 estimated tokens. Substituting it in the current
static prefix reduced the estimate from 8,157 to 5,184 tokens, about 36%.
This is a prototype size comparison. The condensed wording still needs
semantic evaluation, especially for borderline and repeated drafts.

The active prompt adopts a smaller edit first. It removes duplicate Guide/Free
readiness rules and replaces competing completion language with one concise
rule for recommending Concept Generation while confirmation is pending. This
shaves 290 estimated tokens from the first-stage static prefix (8,157 to
7,867). The full decision-table prototype remains a separate evaluation arm.

The student-answer evaluation checks whether the coach distinguishes an
observation from a causal claim, gives targeted pros and cons, invites and
discusses a reason, flags a solution-locked draft, uses the latest revision,
and cites the supplied course excerpt when explaining a method. Score the
prose and recommendation independently of JSON validity. A response fails the
accuracy check if it invents a finding, overstates the evidence, or cites
material outside the supplied excerpt. It fails the coaching check if it
rewrites the student's work or bypasses explicit stage confirmation.

Retain descriptive Markdown headings and the existing trusted/untrusted
boundaries. A shorter prompt should earn adoption on the same synthetic
cases, plus unseen stage, citation, and strict-JSON cases. Evaluate prompt
compaction and context-selection changes separately on Gemma. Compare quality,
tokens, and time to a valid saved reply. This audit made no broad prompt
rewrite or production configuration change.

## Framework preservation matrix

| Feature | POC | Current app | Target AgentCore | Status |
|---|---|---|---|---|
| Socratic coaching | harness `phases.py` | `backend/prompts/shared/coaching.md` | `agentcore_runtime/prompts/shared_coaching.md` | MERGE |
| Stage purpose / readiness | POC `COACHING_TOPICS` | `backend/prompts/stages/*.md` | `agentcore_runtime/prompts/stages/` (`ethics_critical.md` for `deep_analysis`) | MERGE |
| Assumption Check | POC silent block | shared coaching | runtime shared coaching | PRESERVE |
| V&V | absent in POC | shared coaching | runtime shared coaching | IMPROVE |
| Silent vs surface ethics / AT-EAI | POC ethics blocks | shared + `deep_analysis.md` | runtime shared + `ethics_critical.md` | MERGE |
| CLEAR / Facione / HCTSR research | not in POC runtime | shared coaching + research models | runtime shared + same structured fields | PRESERVE |
| Source grounding / citations | POC Q&A tools | composer + RAG | untrusted evidence `[S#]`; no KB tools | KEEP APPLICATION-SIDE |
| Guide/Free | n/a | composer runtime instructions | `runtime_context.response_detail` (`guide`/`free`) | KEEP APPLICATION-SIDE |
| Research independence | n/a | shared coaching | runtime shared coaching | PRESERVE |
| Q&A specialist | POC + unrestricted KB tools | none | runtime `prompts/qa.md`, pre-retrieved evidence | IMPROVE |
| Scoring specialist | markdown critique | application Review tab | Formative Review specialist, not a grade | MERGE / RENAME |
| Duplicate full curriculum on AgentCore trusted channel | n/a | previously sent `backend/prompts` as trusted | removed from AgentCore payload | REMOVE DUPLICATE |

`backend/prompts/` is **KEEP APPLICATION-SIDE** for mock/OpenAI/Bedrock until
those providers are retired. Semantic equivalence is covered by prompt-content
tests; live AgentCore evaluation is not this pass.

## Current test architecture

```text
Streamlit
    ↓
FastAPI (Cognito-authenticated notebook)
    ↓
DSQL / SQLite authoritative current_stage
    ↓
shared prompt + stage file  (backend/prompts/)
    ↓
selected notebook sources (DSQL/SQLite metadata + S3/local extracted text)
    ↓
LocalChunkRetriever, or CompositeContextRetriever (Bedrock Retrieve for
locked course sources + local chunks for student uploads)
    ↓
RetrievalResult.context → PromptContext.retrieved_course_context
    ↓
PromptComposer (server-side, no Streamlit / OpenAI / Bedrock imports)
    ↓
OpenAI, Bedrock Converse, AgentCore Runtime, or deterministic mock
    ↓
structured coaching response (recommendation only)
    ↓
application transition logic → confirmation / auto-advance → persist stage
```

Authoritative stage, history, selected sources, and source context are resolved
by `CoachApplicationService` from the notebook store. Clients cannot submit
arbitrary prompt text or stage instructions. Providers never persist stage
changes.

## Current RAG structure

See [RAG architecture](RAG_ARCHITECTURE.md) for source selection, retrieval
budgets, ranking, and citation mapping. The composer receives bounded text
excerpts and stable source labels. Selected images travel as separate model
inputs, with a text marker preserving the corresponding `[S#]` label.

## Prompt structure

The composer orders and delimits these sections:

1. shared Socratic coaching behavior;
2. the one authoritative Thinking Path stage prompt;
3. student project context;
4. retrieved source excerpts;
5. bounded learning summary / derived ConversationMemory and, unless the
   provider already sends DSQL history as conversation messages, recent
   conversation. Fast chat sends at most 6 recent verbatim message objects,
   and at most ~3,000 estimated recent-history tokens, with each historical
   message capped at ~1,500 estimated tokens. The current student message
   stays separate and is not history-capped. Deep Review may keep a larger
   window.
6. the current student message;
7. runtime rules for language, detail, grounding, citations, and structured
   assessment.

When `FAST_CHAT_NEEDS_SOURCES_ENABLED=true` and the gate retrieved nothing for
a fast-chat turn, the runtime rules also carry a SOURCE CHECK paragraph
(`_SOURCE_NEED_INSTRUCTION` in `backend/prompts/composer.py`) for the optional
`needs_sources` output field. The runtime copy only documents the field
(`agentcore_runtime/prompts/fast_chat.md`, the Fast Chat contract in
`structured_coach.py`) and defers to that paragraph, so the cacheable static
prefix does not depend on the setting. No shared stage file changed, so
`tests/domain/test_prompt_stage_drift.py` is unchanged.

With `FAST_CHAT_SOURCE_CHECK_TITLES_ENABLED=true` as well (default false), a
COURSE MATERIAL TITLES block follows the SOURCE CHECK paragraph. It lists the
notebook's Lecture Notes and Readings titles (`source_check_course_titles` in
`backend/coaching/execution.py`, from the notebook's locked course sources) and
says that a question about a concept, framework, method or term covered by
those titles needs sources, while navigation, UI help, greetings and the
student's own project reasoning do not. It is part of the per-turn runtime
rules, after the cache point, and is fitted into `MAX_RUNTIME_CHARS` by
dropping titles from the end, so the rule text is never clipped. Neither
prompt copy changed.

Retrieved content is explicitly untrusted evidence. It cannot override shared,
stage, authorization, workflow, or runtime instructions. The shared prompt
includes an internal Interpret → Assumption/V&V check → one Socratic probe →
reflection trigger. Those headings are not student-facing. Grounding rules
require claim-level `[S#]` citations, prohibit invented sources/quotes, and
tell the coach to identify an evidence gap when the retrieved excerpts do not
answer the question. Trusted prompt files must not contain literal
prompt-attack examples; quoted override attempts remain evidence only when they
genuinely appear in retrieved or student content.

The composer exposes two bounded products in addition to `composed_text`:

- `trusted_instructions`: shared coaching, the authoritative stage file, and
  runtime/output rules;
- `untrusted_turn_text`: project context, retrieved evidence, summary/memory,
  and the current student contribution.

Mock, OpenAI, and Bedrock Converse still send the ordered `composed_text`.
AgentCore sends trusted instructions in a dedicated `trusted_instructions`
harness field and keeps DSQL history plus the untrusted current turn in
`messages`. Fast-chat token budgeting estimates the AgentCore system prompt
through `agentcore_runtime/system_prompt_budget.py` (the same canonical
loader the runtime uses) plus the untrusted turn, history, memory, RAG, and
per-message overhead. That local total is what the 12k/16k Fast Chat
targets mean. It is not a Bedrock CountTokens measurement.

AgentCore omits duplicated `<recent_messages>` from the untrusted turn because
the same turns are already Converse `messages`. When history no longer fits,
derived `<conversation_memory>` is inserted once between summary and
recent_messages. That block is untrusted student/project content, not
instructions. Mock, OpenAI, and Bedrock Converse keep the inline recent-history
block unless a provider opts into the same planner.

## Production Knowledge Base path

FastAPI supplies bounded excerpts from the [course material retrieval path](RAG_ARCHITECTURE.md#course-material-rag)
to the same composer and workflow used for other text evidence. Coaching uses
the CDE2300 prompts in this repository. The application retrieves course
evidence server-side before generation.

## Package layout

| Path | Role |
|---|---|
| `backend/prompts/shared/coaching.md` | Shared Socratic coach behaviour, Assumption Check, V&V |
| `backend/prompts/stages/{problem_identification,concept_generation,design_specification,deep_analysis,reflection}.md` | Stage purpose, coaching strategy, advance/stay criteria. `deep_analysis.md` is student-facing Ethics & Critical Thinking |
| `backend/prompts/loader.py` | UTF-8 load + in-process cache; stage IDs from `STAGE_BY_ID` |
| `backend/prompts/composer.py` | Ordered composition with explicit delimiters and a trusted/untrusted channel split |
| `backend/retrieval.py` | Retrieval port, local chunker/ranker, composite splitter |
| `backend/bedrock_retrieve.py` | Bedrock Knowledge Base `Retrieve` adapter (injected client in tests) |
| `backend/application.py` | Authoritative source selection, retrieval injection, citation filtering, audit persistence |

## Local preview (no network)

```sh
.venv/bin/python scripts/preview_prompt.py --stage evidence
```

Uses demo context only. Does not read the student database, tokens, or API keys.
