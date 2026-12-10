---
name: codesign-chatbot-audit
description: Audit the Co-design Chatbot against its research objectives and current implementation. Use for read-only architecture, token and prompt efficiency, student learning UX, memory and retrieval, latency, model cost, reliability, security, and evaluation reviews, or when preparing a phased improvement plan for approval.
---

# Co-design Chatbot audit

## Start with the project contract

1. Locate the Co-design Chatbot repository. Read `AGENTS.md`, its applicable nested guides, `docs/LOCAL_DEMO_IMPLEMENTATION.md`, and the current phase in `docs/IMPLEMENTATION_STATUS.md`. Use `docs/README.md` for topic guides and earlier audit evidence.
2. Record the checked-out revision, dirty-worktree status, audit date, and which entry points and provider configurations are in scope. Treat checked-in configuration and historical operations records as distinct from a verified running deployment.
3. Preserve the five research-aligned stages, student-authored decisions, explicit progression confirmation, grounded citations, the canonical transcript, existing saved data, React student and protected Streamlit entry points, and lecturer research boundaries. Keep the runtime read-only during the audit. Use disposable mock tests and synthetic inputs. A live model experiment requires its own approved cap.

## Route by question

Start with `agents-best-practices`. Use its architecture, trusted-boundary, or evaluation reference according to the audit question. Resolve upstream provenance once per audit and record the snapshot used. For each task, open only the matching reference or skill below. Consult additional references when a finding depends on them.

| Question | Skill or reference to open |
| --- | --- |
| Which component owns a decision, persistence, or recovery? | Agents Best Practices `architecture.md`. Add `workflow-orchestration.md` for lifecycle or retry questions. |
| What occupies the request, and can it be dropped or reused? | Context Engineering `context-optimization` or `context-compression`. Add Agents Best Practices `prompt-caching-and-cost.md` for provider cache economics. Use `tool-design` only for an actual tool surface. |
| Can a specific prompt be simplified without weakening coaching? | Sentry `prompt-optimizer`, starting with `meta-optimization-loop.md`. Keep paired inputs and contracts fixed, grade learner value, and retain failed variants in the decision record. |
| Can an older decision be restored safely? | Context Engineering `memory-systems` and, if needed, Agents Best Practices `context-memory-compaction.md`. For MemTrace, read the paper's sections on MTG–RSG projection and validated restoration. |
| Is the input or action authorized and correctly scoped? | Agents Best Practices `security-observability.md`. Use Context Engineering `instruction-surface-security` for instruction and evidence boundaries. Keep verification defensive and synthetic. |
| Do changes improve student learning or runtime behavior? | Agents Best Practices `evals.md`. Open Context Engineering `evaluation` for rubric design and `advanced-evaluation` only for an unresolved grading or comparison issue. |

Find related installed skills under the active client's skill roots, including `~/.codex/skills` for Codex. If a needed skill is unavailable, name the gap and use directly verified documentation or the upstream text. Use the [audit baseline](../docs/operations/CO_DESIGN_CHATBOT_AUDIT.md) to find earlier experiments before repeating them.

## Gather and reconcile evidence

- Trace a student turn from composer to API, owner checks, evidence selection, model request, stream, and saved reply. Follow Review and confirmation separately. Compare current code with specifications and historical results.
- Inspect request composition by layer. Quantify estimated versus provider-reported tokens, cache reads and writes, and the number of model calls. Distinguish provider first text from first usable browser text and durable completion.
- Check that restored context matches the active owner, notebook, revision, source visibility, and current decision. Separate original excerpts, derived memory, and research checkpoints. Use superseded or corrected synthetic cases to test applicability. Introduce a memory graph only if simpler validated restoration fails measured cases.
- Walk the student experience with disposable state at desktop and narrow mobile widths where feasible. Check feedback, authored revisions, uncertainty, recovery, explicit progression, and a useful next action. Identify which observations come from code, browser evidence, mock output, or a real model.
- When the user explicitly requests Pi workers, use the environment's Herdr runbook. Give each `x-test-2` worker an independent read-only slice and ask for one completion report with artifact paths. Verify important claims against source and reconcile contradictory results before publishing.

## Deliver a reviewable decision record

For every finding give an ID, dimension, severity, priority, code and test references, evidence and its limits, smallest reasonable recommendation, benefits and trade-offs, effort, and a reproducible check. Mark hypotheses and unknowns. Keep proven controls and rejected proposals visible so a later audit can avoid repeating them. Separate security and functional invariants from flexible coaching style.

Order implementation by dependencies and risk. Define measurable promotion and rollback checks, decisions that need review, and the first exact implementation entry point. Keep the resulting report and phase record in the repository's documentation. Make application changes only after the findings and proposed changes have been reviewed and the user authorizes implementation.
