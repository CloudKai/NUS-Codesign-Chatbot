# How reviews work

The app has several features that look at a student's work: the coach's
stage suggestion, background stage feedback, the Review panel, the project
brief, confirmed decisions and Deep Review. They share one rule. **Nothing
here grades the student, and only the student's confirmation moves a stage.**

This page explains what each feature does, when it runs, what it saves and
who sees it. For the student's view, read the
[student guide](guides/STUDENT_GUIDE.md). For routes, read the
[API overview](API.md). For prompt wording, read
[prompt architecture](PROMPT_ARCHITECTURE.md).

## From one turn to every review

```mermaid
flowchart TD
  T[Student sends a Design coaching turn] --> C[One coach model call]
  C --> A[Structured assessment: reply, stay or advance, rationale]
  A -->|stay| K[Student keeps working in the stage]
  A -->|advance| P[Pending stage suggestion saved]
  P --> D{Student decides}
  D -->|Stay here| K
  D -->|Move to next stage| M[Stage changes in one transaction]
  M --> R[Confirmed decisions: recap saved, no model call]
  M --> Q[Stage feedback job queued]
  Q --> F[Background model call]
  F --> S[Review: stage feedback in Summary]
  M --> B[Reflection opening quotes the student's earlier words]
  K --> E[Optional: Evaluate my HMW, a critique in chat]
  S -->|Outside CDE2300| PB[Project brief on request]
  M -->|after Reflection is confirmed| DR[Deep Review unlocks: Streamlit panel and API]
```

## Each feature

| Feature | When it runs | Model call | What it saves | Student sees | Lecturer sees | If it fails |
| --- | --- | --- | --- | --- | --- | --- |
| **Stage suggestion** | Every Design coaching turn | The same single coach call as the reply | Assessment metadata on the reply; a pending transition when the coach recommends advance | A card: "Your work", Move to … and Stay here, and "What you're confirming (N)" | The suggestion and the decision in the student workspace view | The reply is not saved; the student's text returns to the composer |
| **Student confirmation** | The student clicks Move to … or Stay here | None | Journey metadata and transition status, atomically | The stage changes, or the coach keeps coaching the current stage | The decision and its time | A conflict (409) asks the student to refresh |
| **Confirmed decisions** | Each confirmed move | None | One recap per confirmed stage in `milestone_recaps` | Outside CDE2300, a closed section in Review Summary, newest first, with Find this message when the saved work is known | Not shown separately | Malformed saved recaps are dropped from the view |
| **Stage feedback** | After a move or a revisit, as a durable background job | One background call per job (`stage_checkpoint` usage) | Strengths and areas to revisit per stage | Review → Summary → Stage feedback | Review for the student's workspace | The job fails without changing the stage; the feedback does not appear |
| **Review panel** | Opened by the student | None to open | Reads saved data | Progression (stages and decisions), Summary (skills and stage feedback in CDE2300, with additional guidance in other courses), My work (starred messages) | Similar Progression and Review tabs in the workspace view | Shows the last saved data |
| **Project brief** | Outside CDE2300, the student opens **Project brief** in Summary and clicks **Summarise chat** | One call, cached until the active chat changes | A cached brief keyed to the active messages | Who and why, problem, current idea, what matters and still to explore | Not shown separately | "Could not summarise this chat. Try again." with an explicit retry |
| **Evaluate my HMW** | The student asks, by button or typed request | Part of that turn's single call | The reply only; it never opens a pending move on its own | Pros and cons of the student's draft and a question about their choice | The turn in the transcript | Same as any turn |
| **Deep Review** | Started explicitly after the Thinking Path is complete, including Reflection. The React workspace does not show it (`DeepReview.tsx` exists but is not rendered); it is reachable from the Streamlit panel and the API | One background call on a separate model (`review_deep`) | A Deep Review snapshot | In Streamlit: status while it runs and the full review when it completes | Whether a Deep Review ran | Job states below |

### Deep Review job states

`queued` → `running` → `completed` or `failed`. A student can cancel: queued
jobs become `cancelled`; running jobs become `cancel_requested`, then
`cancelled` at the next safe point. `ambiguous` means the billable call
started but no result was saved, so the outcome is unknown. The app never
re-runs an ambiguous job silently; the student starts a new one. Code:
[`backend/http/reader_deep_review.py`](../backend/http/reader_deep_review.py),
[`backend/specialists/review_orchestration.py`](../backend/specialists/review_orchestration.py),
[`backend/coaching/deep_review_context.py`](../backend/coaching/deep_review_context.py).

## Rules that apply to all of them

- **The student decides.** The coach's `advance` is a suggestion. The stage
  changes only through the resolve route after the student confirms. Code:
  [`backend/learning_service.py`](../backend/learning_service.py).
- **The HMW must be the student's own.** In Problem Identification a workable
  How Might We statement written by the student in chat lets the coach
  suggest moving on. "Next" or "skip" alone never does. An HMW found only
  inside an uploaded file gets feedback, then the coach asks the student to
  state it in chat. Prompt rules:
  [`problem_identification.md`](../agentcore_runtime/prompts/stages/problem_identification.md)
  and [`backend/prompts/composer.py`](../backend/prompts/composer.py).
- **No grades.** The [CDE2300 Summary](guides/STUDENT_GUIDE.md#where-to-find-your-six-ratings)
  shows six Facione skills with saved ratings out of four and optional tips.
  A missing rating stays unassessed.
  The coach's written strengths and areas for improvement are saved per
  stage and shown separately under **Stage feedback**. In CDE2300 the reader
  uses the display name locally, skips guest labels and email addresses, and
  adapts exact demo placeholders without rewriting saved assessments.
  Research codes such as CLEAR and
  lecturer Facione tags remain in the research workbench. See
  [learning measures](LEARNING_BASELINE.md).
- **One workflow.** Every stage runs through the same LangGraph workflow; there
  is no agent per stage. See the [architecture](LOCAL_DEMO_IMPLEMENTATION.md).

## What happens after a student confirms a stage

1. The student clicks **Move to Concept generation**.
2. The app saves the new stage and the transition status together.
3. A recap is saved for **Confirmed decisions**. No model call.
4. A stage feedback job is queued and runs in the background. Its result
   appears in Review when it finishes.
5. The chat shows a short briefing for the new stage. Entering Reflection,
   it quotes something the student wrote earlier ("You wrote earlier: …")
   and asks what changed.
6. The composer does not show the new stage's "no work yet" check-in until
   the student shares something there.

## Known limits

- **Stage feedback cost.** In the 2026-12-10 live check one stage feedback
  call used 10,521 input and 1,938 output tokens, the size of a chat turn, to
  produce a few feedback items (one measurement, synthetic chat). It is the
  clearest cost target.
- **Optional-field repair.** The Bedrock adapter trims over-long optional
  assessment fields and drops guidance items that are not questions before
  validation, so a billed reply is not lost. It never changes the reply text,
  the recommendation or the stage, and it logs only field names. Code:
  [`backend/bedrock_provider.py`](../backend/bedrock_provider.py).
- **Live evidence.** Stage confirmation and stage feedback were exercised
  once against Bedrock Haiku 4.5 on 2026-12-10 with synthetic data. See
  [implementation status](IMPLEMENTATION_STATUS.md).
